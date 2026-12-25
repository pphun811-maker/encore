use std::path::{Path, PathBuf};
use std::sync::Arc;
#[cfg(windows)]
use std::sync::atomic::{AtomicU64, Ordering};
#[cfg(windows)]
use std::sync::Mutex;
#[cfg(windows)]
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
#[cfg(windows)]
use tauri::{Emitter, Manager};

use crate::local::LocalLibrary;
use crate::ncm::NcmClient;

const TICKS_PER_SECOND: f64 = 10_000_000.0;
const MAX_COVER_BYTES: usize = 8 * 1024 * 1024;
#[cfg(windows)]
const TIMELINE_SYNC_INTERVAL: Duration = Duration::from_secs(2);

/// Track metadata pushed from the frontend to Windows SMTC (`smtc_set_metadata`).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtcMetadata {
    pub track_id: u64,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub cover_url: String,
    pub is_local: bool,
    pub duration_ms: u64,
}

/// System media transport control command forwarded to the frontend (`smtc:control`).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SmtcControlEvent {
    pub action: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub position_sec: Option<f64>,
}

impl SmtcControlEvent {
    fn simple(action: &str) -> Self {
        Self {
            action: action.to_string(),
            position_sec: None,
        }
    }

    fn seek(position_sec: f64) -> Self {
        Self {
            action: "seek".to_string(),
            position_sec: Some(position_sec.max(0.0)),
        }
    }
}

fn secs_to_ticks(secs: f64) -> i64 {
    if !secs.is_finite() || secs <= 0.0 {
        return 0;
    }
    (secs * TICKS_PER_SECOND).round().clamp(0.0, i64::MAX as f64) as i64
}

fn ticks_to_secs(ticks: i64) -> f64 {
    if ticks <= 0 {
        0.0
    } else {
        ticks as f64 / TICKS_PER_SECOND
    }
}

fn normalize_cover_url(raw: &str) -> Option<reqwest::Url> {
    let mut parsed = reqwest::Url::parse(raw.trim()).ok()?;
    match parsed.scheme() {
        "http" | "https" => {}
        _ => return None,
    }
    let host = parsed.host_str()?.to_ascii_lowercase();
    const ALLOWED_DOMAINS: &[&str] = &[
        "126.net",
        "163.com",
        "gtimg.cn",
        "qq.com",
        "qpic.cn",
        "qlogo.cn",
        "mzstatic.com",
        "dzcdn.net",
        "coverartarchive.org",
        "archive.org",
        "kugou.com",
    ];
    let allowed = ALLOWED_DOMAINS
        .iter()
        .any(|domain| crate::cover_enrich::host_matches_domain(&host, domain));
    if !allowed {
        return None;
    }
    let is_netease = crate::cover_enrich::host_matches_domain(&host, "126.net")
        || crate::cover_enrich::host_matches_domain(&host, "163.com");
    if is_netease && parsed.query().is_none() {
        parsed.set_query(Some("param=300y300"));
    }
    Some(parsed)
}

fn parse_local_custom_cover_id(raw: &str) -> Option<u64> {
    let rest = raw.trim().strip_prefix("local://custom-cover/")?;
    let id_part = rest
        .split(|ch| ch == '?' || ch == '#' || ch == '/')
        .next()?;
    id_part.parse::<u64>().ok().filter(|album_id| *album_id > 0)
}

async fn read_custom_cover_bytes(dir: &Path, album_id: u64) -> Option<Vec<u8>> {
    for ext in ["jpg", "jpeg", "png", "webp"] {
        let path = dir.join(format!("{album_id}.{ext}"));
        let Ok(bytes) = tokio::fs::read(&path).await else {
            continue;
        };
        if !bytes.is_empty() && bytes.len() <= MAX_COVER_BYTES {
            return Some(bytes);
        }
    }
    None
}

#[cfg(windows)]
mod win_impl {
    use super::*;
    use windows::core::{w, GUID, HSTRING, Interface, PCWSTR};
    use windows::Foundation::{TimeSpan, TypedEventHandler};
    use windows::Media::{
        MediaPlaybackStatus, MediaPlaybackType, PlaybackPositionChangeRequestedEventArgs,
        SystemMediaTransportControls, SystemMediaTransportControlsButton,
        SystemMediaTransportControlsButtonPressedEventArgs,
        SystemMediaTransportControlsTimelineProperties,
    };
    use windows::Storage::Streams::{
        DataWriter, IOutputStream, InMemoryRandomAccessStream, RandomAccessStreamReference,
    };
    use windows::Win32::Foundation::{HWND, PROPERTYKEY, RPC_E_CHANGED_MODE};
    use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER,
        COINIT_APARTMENTTHREADED, COINIT_MULTITHREADED,
    };
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_WRITE,
        REG_OPTION_NON_VOLATILE, REG_SZ,
    };
    use windows::Win32::System::WinRT::ISystemMediaTransportControlsInterop;
    use windows::Win32::UI::Shell::PropertiesSystem::{
        IPropertyStore, SHGetPropertyStoreForWindow,
    };
    use windows::Win32::UI::Shell::{
        IShellLinkW, SHChangeNotify, SetCurrentProcessExplicitAppUserModelID, ShellLink,
        SHCNE_UPDATEITEM, SHCNF_PATHW,
    };

    /// `System.AppUserModel.ID` (`{9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}`, pid 5).
    const PKEY_APP_USER_MODEL_ID: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID::from_u128(0x9F4C2855_9F79_4B39_A8D0_E1D42DE1D5F3),
        pid: 5,
    };
    const ENCORE_AUMID: &str = "com.encore.app";

    fn to_wide_null(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn write_reg_sz(key: HKEY, name: PCWSTR, value: &str) {
        let wide = to_wide_null(value);
        let bytes = unsafe {
            std::slice::from_raw_parts(wide.as_ptr() as *const u8, wide.len() * 2)
        };
        unsafe {
            let _ = RegSetValueExW(key, name, Some(0), REG_SZ, Some(bytes));
        }
    }

    fn write_aumid_registry(icon_path: Option<&Path>) {
        let mut hkey = HKEY::default();
        let create_res = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                w!("Software\\Classes\\AppUserModelId\\com.encore.app"),
                Some(0),
                None,
                REG_OPTION_NON_VOLATILE,
                KEY_WRITE,
                None,
                &mut hkey,
                None,
            )
        };
        if create_res.is_err() {
            return;
        }

        write_reg_sz(hkey, w!("DisplayName"), "Encore");
        write_reg_sz(hkey, w!("IconBackgroundColor"), "0");
        if let Some(icon) = icon_path {
            write_reg_sz(hkey, w!("IconUri"), &icon.to_string_lossy());
        } else if let Ok(exe) = std::env::current_exe() {
            write_reg_sz(hkey, w!("IconUri"), &exe.to_string_lossy());
        }
        unsafe {
            let _ = RegCloseKey(hkey);
        }
    }

    /// Creates/updates `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Encore.lnk` stamped with
    /// `System.AppUserModel.ID = "com.encore.app"`. Windows 11's Quick Settings SMTC flyout
    /// resolves unpackaged desktop app names & icons via `shell:AppsFolder` (Start Menu `.lnk`
    /// shortcuts with matching AUMID), NOT the registry key alone.
    fn ensure_start_menu_shortcut(icon_path: Option<&Path>) {
        let Ok(exe_path) = std::env::current_exe() else {
            return;
        };
        let Some(appdata) = std::env::var_os("APPDATA") else {
            return;
        };
        let programs_dir = std::path::PathBuf::from(appdata)
            .join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs");
        if std::fs::create_dir_all(&programs_dir).is_err() {
            return;
        }
        let lnk_path = programs_dir.join("Encore.lnk");

        unsafe {
            let com_hr = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            struct StaGuard(bool);
            impl Drop for StaGuard {
                fn drop(&mut self) {
                    if self.0 {
                        unsafe {
                            CoUninitialize();
                        }
                    }
                }
            }
            let _com_guard = StaGuard(com_hr.is_ok());

            let Ok(link) = CoCreateInstance::<_, IShellLinkW>(&ShellLink, None, CLSCTX_INPROC_SERVER)
            else {
                return;
            };

            let exe_w = to_wide_null(&exe_path.to_string_lossy());
            let _ = link.SetPath(PCWSTR(exe_w.as_ptr()));
            if let Some(parent) = exe_path.parent() {
                let dir_w = to_wide_null(&parent.to_string_lossy());
                let _ = link.SetWorkingDirectory(PCWSTR(dir_w.as_ptr()));
            }
            let _ = link.SetDescription(w!("Encore"));
            let icon_target = icon_path
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_else(|| exe_path.to_string_lossy().into_owned());
            let icon_w = to_wide_null(&icon_target);
            let _ = link.SetIconLocation(PCWSTR(icon_w.as_ptr()), 0);

            if let Ok(store) = link.cast::<IPropertyStore>() {
                let prop = PROPVARIANT::from(ENCORE_AUMID);
                let _ = store.SetValue(&PKEY_APP_USER_MODEL_ID, &prop);
                let _ = store.Commit();
            }

            if let Ok(persist) = link.cast::<IPersistFile>() {
                let lnk_w = to_wide_null(&lnk_path.to_string_lossy());
                if persist.Save(PCWSTR(lnk_w.as_ptr()), true).is_ok() {
                    SHChangeNotify(
                        SHCNE_UPDATEITEM,
                        SHCNF_PATHW,
                        Some(lnk_w.as_ptr() as *const std::ffi::c_void),
                        None,
                    );
                }
            }
        }
    }

    fn bind_window_aumid(hwnd: HWND) {
        unsafe {
            if let Ok(store) = SHGetPropertyStoreForWindow::<IPropertyStore>(hwnd) {
                let prop = PROPVARIANT::from(ENCORE_AUMID);
                let _ = store.SetValue(&PKEY_APP_USER_MODEL_ID, &prop);
                let _ = store.Commit();
            }
        }
    }

    /// Registers Encore's user-scope AppUserModelID (`com.encore.app` -> `"Encore"`) and binds
    /// it to the current process BEFORE window/SMTC creation so Windows 11 SMTC shows "Encore"
    /// and its icon instead of "Unknown App" / "未知应用" for unpackaged portable builds.
    pub fn register_process_app_identity(icon_path: Option<&Path>) {
        write_aumid_registry(icon_path);
        unsafe {
            let _ = SetCurrentProcessExplicitAppUserModelID(w!("com.encore.app"));
        }
    }

    pub fn update_app_identity_icon(icon_path: &Path) {
        write_aumid_registry(Some(icon_path));
        ensure_start_menu_shortcut(Some(icon_path));
    }

    struct ComMtaGuard {
        should_uninit: bool,
    }

    impl ComMtaGuard {
        fn enter() -> Self {
            let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            let should_uninit = hr.is_ok();
            if hr.is_err() && hr != RPC_E_CHANGED_MODE {
                tracing::warn!("smtc: CoInitializeEx(MTA) returned {hr:?}");
            }
            Self { should_uninit }
        }
    }

    impl Drop for ComMtaGuard {
        fn drop(&mut self) {
            if self.should_uninit {
                unsafe { CoUninitialize() };
            }
        }
    }

    struct SmtcState {
        controls: SystemMediaTransportControls,
        button_token: i64,
        position_token: i64,
        last_playing: Option<bool>,
        last_timeline: Option<(f64, f64, Instant)>,
    }

    impl Drop for SmtcState {
        fn drop(&mut self) {
            let _ = self.controls.RemoveButtonPressed(self.button_token);
            let _ = self
                .controls
                .RemovePlaybackPositionChangeRequested(self.position_token);
            let _ = self.controls.SetIsEnabled(false);
        }
    }

    pub struct SmtcController {
        inner: Option<Arc<Mutex<SmtcState>>>,
        cover_version: Arc<AtomicU64>,
        local_library: Arc<LocalLibrary>,
        ncm: NcmClient,
        custom_covers_dir: PathBuf,
        rt_handle: tokio::runtime::Handle,
    }

    impl SmtcController {
        pub fn new(
            app: &AppHandle,
            local_library: Arc<LocalLibrary>,
            ncm: NcmClient,
            custom_covers_dir: PathBuf,
            rt_handle: tokio::runtime::Handle,
        ) -> Self {
            let inner = init_smtc_for_main_window(app).map(|state| Arc::new(Mutex::new(state)));
            Self {
                inner,
                cover_version: Arc::new(AtomicU64::new(0)),
                local_library,
                ncm,
                custom_covers_dir,
                rt_handle,
            }
        }

        /// Two-stage metadata update:
        /// 1. Synchronously clear old thumbnail and commit title/artist/album + timeline.
        /// 2. Asynchronously fetch/read cover bytes under a monotonic version guard and commit
        ///    the thumbnail only if still current.
        pub fn set_metadata(&self, meta: Option<SmtcMetadata>) {
            let version = self.cover_version.fetch_add(1, Ordering::SeqCst) + 1;
            let Some(inner) = self.inner.as_ref() else {
                return;
            };

            let Some(meta) = meta else {
                if let Ok(mut guard) = inner.lock() {
                    let _ = guard.controls.SetPlaybackStatus(MediaPlaybackStatus::Closed);
                    if let Ok(updater) = guard.controls.DisplayUpdater() {
                        let _ = updater.ClearAll();
                        let _ = updater.Update();
                    }
                    guard.last_playing = None;
                    guard.last_timeline = None;
                }
                return;
            };

            // Stage 1: synchronous text update + clear stale thumbnail immediately.
            if let Ok(mut guard) = inner.lock() {
                if let Ok(updater) = guard.controls.DisplayUpdater() {
                    let _ = updater.ClearAll();
                    let _ = updater.SetType(MediaPlaybackType::Music);
                    if let Ok(props) = updater.MusicProperties() {
                        let _ = props.SetTitle(&HSTRING::from(meta.title.as_str()));
                        let _ = props.SetArtist(&HSTRING::from(meta.artist.as_str()));
                        let _ = props.SetAlbumTitle(&HSTRING::from(meta.album.as_str()));
                    }
                    let _ = updater.Update();
                }

                if meta.duration_ms > 0 {
                    let duration_sec = meta.duration_ms as f64 / 1000.0;
                    apply_timeline(&guard.controls, 0.0, duration_sec);
                    guard.last_timeline = Some((0.0, duration_sec, Instant::now()));
                } else {
                    guard.last_timeline = None;
                }
            }

            // Stage 2: asynchronous cover load + WinRT InMemoryRandomAccessStream thumbnail update.
            let inner_clone = Arc::clone(inner);
            let version_counter = Arc::clone(&self.cover_version);
            let local_library = Arc::clone(&self.local_library);
            let ncm = self.ncm.clone();
            let custom_covers_dir = self.custom_covers_dir.clone();

            self.rt_handle.spawn(async move {
                let Some(bytes) =
                    load_cover_bytes(&meta, &local_library, &ncm, &custom_covers_dir).await
                else {
                    return;
                };
                if version_counter.load(Ordering::SeqCst) != version {
                    return;
                }

                let _ = tokio::task::spawn_blocking(move || {
                    if version_counter.load(Ordering::SeqCst) != version {
                        return;
                    }
                    let _com = ComMtaGuard::enter();
                    let Some(thumb_ref) = build_thumbnail_ref(&bytes) else {
                        return;
                    };

                    if let Ok(guard) = inner_clone.lock() {
                        if version_counter.load(Ordering::SeqCst) != version {
                            return;
                        }
                        if let Ok(updater) = guard.controls.DisplayUpdater() {
                            let _ = updater.SetThumbnail(&thumb_ref);
                            let _ = updater.Update();
                        }
                    }
                })
                .await;
            });
        }

        pub fn set_playing(&self, playing: bool) {
            let Some(inner) = self.inner.as_ref() else {
                return;
            };
            if let Ok(mut guard) = inner.lock() {
                if guard.last_playing == Some(playing) {
                    return;
                }
                let status = if playing {
                    MediaPlaybackStatus::Playing
                } else {
                    MediaPlaybackStatus::Paused
                };
                let _ = guard.controls.SetPlaybackStatus(status);
                guard.last_playing = Some(playing);
            }
        }

        pub fn set_stopped(&self) {
            let Some(inner) = self.inner.as_ref() else {
                return;
            };
            if let Ok(mut guard) = inner.lock() {
                let _ = guard
                    .controls
                    .SetPlaybackStatus(MediaPlaybackStatus::Stopped);
                guard.last_playing = Some(false);
            }
        }

        /// Sync playback status and timeline from `AudioEngine` clock snapshots.
        /// Updates status immediately on transition; throttles periodic timeline writes to avoid
        /// unnecessary WinRT traffic while reflecting seeks/track changes immediately.
        pub fn sync_clock(&self, position_sec: f64, duration_sec: f64, is_playing: bool) {
            let Some(inner) = self.inner.as_ref() else {
                return;
            };
            let Ok(mut guard) = inner.lock() else {
                return;
            };

            let status_changed = guard.last_playing != Some(is_playing);
            if status_changed {
                let status = if is_playing {
                    MediaPlaybackStatus::Playing
                } else {
                    MediaPlaybackStatus::Paused
                };
                let _ = guard.controls.SetPlaybackStatus(status);
                guard.last_playing = Some(is_playing);
            }

            if !duration_sec.is_finite() || duration_sec <= 0.0 {
                return;
            }

            let now = Instant::now();
            let should_update_timeline = match guard.last_timeline {
                None => true,
                Some((last_pos, last_dur, last_at)) => {
                    let dur_changed = (duration_sec - last_dur).abs() > 0.5;
                    let expected_pos = if is_playing {
                        last_pos + last_at.elapsed().as_secs_f64()
                    } else {
                        last_pos
                    };
                    let jumped = (position_sec - expected_pos).abs() > 1.25;
                    status_changed
                        || dur_changed
                        || jumped
                        || now.duration_since(last_at) >= TIMELINE_SYNC_INTERVAL
                }
            };

            if should_update_timeline {
                apply_timeline(&guard.controls, position_sec, duration_sec);
                guard.last_timeline = Some((position_sec, duration_sec, now));
            }
        }
    }

    fn init_smtc_for_main_window(app: &AppHandle) -> Option<SmtcState> {
        let window = app.get_webview_window("main")?;
        let raw_hwnd = window.hwnd().ok()?;
        let hwnd = HWND(raw_hwnd.0);

        unsafe {
            // Main thread is already STA under Tauri/WebView2; ignore RPC_E_CHANGED_MODE.
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        }
        bind_window_aumid(hwnd);

        let interop = match windows::core::factory::<
            SystemMediaTransportControls,
            ISystemMediaTransportControlsInterop,
        >() {
            Ok(factory) => factory,
            Err(err) => {
                tracing::warn!("smtc: failed to obtain ISystemMediaTransportControlsInterop: {err}");
                return None;
            }
        };

        let controls: SystemMediaTransportControls = match unsafe { interop.GetForWindow(hwnd) } {
            Ok(ctrl) => ctrl,
            Err(err) => {
                tracing::warn!("smtc: GetForWindow failed: {err}");
                return None;
            }
        };

        let _ = controls.SetIsEnabled(true);
        let _ = controls.SetIsPlayEnabled(true);
        let _ = controls.SetIsPauseEnabled(true);
        let _ = controls.SetIsNextEnabled(true);
        let _ = controls.SetIsPreviousEnabled(true);
        let _ = controls.SetIsStopEnabled(true);
        let _ = controls.SetPlaybackStatus(MediaPlaybackStatus::Stopped);

        let app_btn = app.clone();
        let button_handler = TypedEventHandler::<
            SystemMediaTransportControls,
            SystemMediaTransportControlsButtonPressedEventArgs,
        >::new(move |_sender, args| {
            // Runs on a WinRT threadpool thread: only emit lightweight Tauri event, never block.
            if let Some(args) = args.as_ref() {
                if let Ok(button) = args.Button() {
                    let action = match button {
                        SystemMediaTransportControlsButton::Play => Some("play"),
                        SystemMediaTransportControlsButton::Pause => Some("pause"),
                        SystemMediaTransportControlsButton::Stop => Some("pause"),
                        SystemMediaTransportControlsButton::Next => Some("next"),
                        SystemMediaTransportControlsButton::Previous => Some("prev"),
                        _ => None,
                    };
                    if let Some(action) = action {
                        let _ = app_btn.emit("smtc:control", SmtcControlEvent::simple(action));
                    }
                }
            }
            Ok(())
        });

        let button_token = match controls.ButtonPressed(&button_handler) {
            Ok(token) => token,
            Err(err) => {
                tracing::warn!("smtc: ButtonPressed registration failed: {err}");
                return None;
            }
        };

        let app_pos = app.clone();
        let position_handler = TypedEventHandler::<
            SystemMediaTransportControls,
            PlaybackPositionChangeRequestedEventArgs,
        >::new(move |_sender, args| {
            if let Some(args) = args.as_ref() {
                if let Ok(pos) = args.RequestedPlaybackPosition() {
                    let sec = ticks_to_secs(pos.Duration);
                    let _ = app_pos.emit("smtc:control", SmtcControlEvent::seek(sec));
                }
            }
            Ok(())
        });

        let position_token = match controls.PlaybackPositionChangeRequested(&position_handler) {
            Ok(token) => token,
            Err(err) => {
                tracing::warn!("smtc: PlaybackPositionChangeRequested registration failed: {err}");
                let _ = controls.RemoveButtonPressed(button_token);
                return None;
            }
        };

        Some(SmtcState {
            controls,
            button_token,
            position_token,
            last_playing: None,
            last_timeline: None,
        })
    }

    fn apply_timeline(
        controls: &SystemMediaTransportControls,
        position_sec: f64,
        duration_sec: f64,
    ) {
        let Ok(props) = SystemMediaTransportControlsTimelineProperties::new() else {
            return;
        };
        let dur_ticks = secs_to_ticks(duration_sec);
        let pos_ticks = secs_to_ticks(position_sec).clamp(0, dur_ticks);
        let zero = TimeSpan { Duration: 0 };
        let dur = TimeSpan {
            Duration: dur_ticks,
        };
        let pos = TimeSpan {
            Duration: pos_ticks,
        };
        let _ = props.SetStartTime(zero);
        let _ = props.SetMinSeekTime(zero);
        let _ = props.SetEndTime(dur);
        let _ = props.SetMaxSeekTime(dur);
        let _ = props.SetPosition(pos);
        let _ = controls.UpdateTimelineProperties(&props);
    }

    async fn load_cover_bytes(
        meta: &SmtcMetadata,
        local_library: &LocalLibrary,
        ncm: &NcmClient,
        custom_covers_dir: &Path,
    ) -> Option<Vec<u8>> {
        if meta.cover_url.starts_with("local://custom-cover/") {
            let album_id = parse_local_custom_cover_id(&meta.cover_url)?;
            return read_custom_cover_bytes(custom_covers_dir, album_id).await;
        }

        if meta.is_local {
            let entry = local_library.resolve(meta.track_id)?;
            let path = entry.cover_path?;
            if entry.cover_mime.to_ascii_lowercase().contains("svg") {
                return None;
            }
            let bytes = tokio::fs::read(&path).await.ok()?;
            if bytes.is_empty() || bytes.len() > MAX_COVER_BYTES {
                return None;
            }
            return Some(bytes);
        }

        let target = normalize_cover_url(&meta.cover_url)?;
        let referer = crate::cover_enrich::cover_referer_for_url(target.as_str());
        let mut request = ncm
            .http_client()
            .get(target)
            .timeout(Duration::from_secs(8));
        if let Some(referer) = referer {
            request = request.header("Referer", referer);
        }
        let resp = request.send().await.ok()?;

        if !resp.status().is_success() {
            return None;
        }
        if let Some(len) = resp.content_length() {
            if len as usize > MAX_COVER_BYTES {
                return None;
            }
        }
        let bytes = resp.bytes().await.ok()?;
        if bytes.is_empty() || bytes.len() > MAX_COVER_BYTES {
            return None;
        }
        Some(bytes.to_vec())
    }

    fn build_thumbnail_ref(bytes: &[u8]) -> Option<RandomAccessStreamReference> {
        let stream = InMemoryRandomAccessStream::new().ok()?;
        let out_stream: IOutputStream = stream.cast().ok()?;
        let writer = DataWriter::CreateDataWriter(&out_stream).ok()?;
        writer.WriteBytes(bytes).ok()?;
        writer.StoreAsync().ok()?.join().ok()?;
        writer.FlushAsync().ok()?.join().ok()?;
        let _ = writer.DetachStream();
        stream.Seek(0).ok()?;
        RandomAccessStreamReference::CreateFromStream(&stream).ok()
    }
}

#[cfg(not(windows))]
mod stub_impl {
    use super::*;

    pub fn register_process_app_identity(_icon_path: Option<&Path>) {}
    pub fn update_app_identity_icon(_icon_path: &Path) {}

    pub struct SmtcController;

    impl SmtcController {
        pub fn new(
            _app: &AppHandle,
            _local_library: Arc<LocalLibrary>,
            _ncm: NcmClient,
            _custom_covers_dir: PathBuf,
            _rt_handle: tokio::runtime::Handle,
        ) -> Self {
            Self
        }

        pub fn set_metadata(&self, _meta: Option<SmtcMetadata>) {}
        pub fn set_playing(&self, _playing: bool) {}
        pub fn set_stopped(&self) {}
        pub fn sync_clock(&self, _position_sec: f64, _duration_sec: f64, _is_playing: bool) {}
    }
}

#[cfg(windows)]
pub use win_impl::{register_process_app_identity, update_app_identity_icon, SmtcController};
#[cfg(not(windows))]
pub use stub_impl::{register_process_app_identity, update_app_identity_icon, SmtcController};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_smtc_ticks_conversion() {
        assert_eq!(secs_to_ticks(0.0), 0);
        assert_eq!(secs_to_ticks(-5.0), 0);
        assert_eq!(secs_to_ticks(f64::NAN), 0);
        assert_eq!(secs_to_ticks(12.5), 125_000_000);
        assert!((ticks_to_secs(125_000_000) - 12.5).abs() < 1e-9);
        assert_eq!(ticks_to_secs(-10), 0.0);
    }

    #[test]
    fn test_smtc_cover_url_normalization() {
        let u = normalize_cover_url("https://p1.music.126.net/abc/123.jpg").unwrap();
        assert_eq!(u.as_str(), "https://p1.music.126.net/abc/123.jpg?param=300y300");

        let keep = normalize_cover_url("http://p4.music.126.net/xyz.png?param=500y500").unwrap();
        assert_eq!(
            keep.as_str(),
            "http://p4.music.126.net/xyz.png?param=500y500"
        );

        let netease_163 = normalize_cover_url("https://p1.music.163.com/a.jpg").unwrap();
        assert_eq!(
            netease_163.as_str(),
            "https://p1.music.163.com/a.jpg?param=300y300"
        );

        let qq = normalize_cover_url(
            "https://y.gtimg.cn/music/photo_new/T002R800x800M000abc.jpg",
        )
        .unwrap();
        assert_eq!(
            qq.as_str(),
            "https://y.gtimg.cn/music/photo_new/T002R800x800M000abc.jpg"
        );

        let qq_web = normalize_cover_url("https://p.qpic.cn/music_cover/abc/300").unwrap();
        assert_eq!(qq_web.as_str(), "https://p.qpic.cn/music_cover/abc/300");

        let mzstatic = normalize_cover_url(
            "https://is1-ssl.mzstatic.com/image/thumb/abc/600x600bb.jpg",
        )
        .unwrap();
        assert_eq!(
            mzstatic.as_str(),
            "https://is1-ssl.mzstatic.com/image/thumb/abc/600x600bb.jpg"
        );

        let deezer = normalize_cover_url(
            "https://cdn-images.dzcdn.net/images/cover/abc/1000x1000.jpg",
        )
        .unwrap();
        assert_eq!(
            deezer.as_str(),
            "https://cdn-images.dzcdn.net/images/cover/abc/1000x1000.jpg"
        );

        let caa = normalize_cover_url(
            "https://coverartarchive.org/release-group/abc/front-500",
        )
        .unwrap();
        assert_eq!(
            caa.as_str(),
            "https://coverartarchive.org/release-group/abc/front-500"
        );

        let archive = normalize_cover_url(
            "https://ia800.us.archive.org/BookReader/abc/front.jpg",
        )
        .unwrap();
        assert_eq!(
            archive.as_str(),
            "https://ia800.us.archive.org/BookReader/abc/front.jpg"
        );

        let kugou = normalize_cover_url(
            "https://imge.kugou.com/stdmusic/400/20200101/abc.jpg",
        )
        .unwrap();
        assert_eq!(
            kugou.as_str(),
            "https://imge.kugou.com/stdmusic/400/20200101/abc.jpg"
        );

        assert!(normalize_cover_url("https://evil-kugou.com/a.jpg").is_none());
        assert!(normalize_cover_url("https://evil-mzstatic.com/a.jpg").is_none());
        assert!(normalize_cover_url("https://evil.example.com/a.jpg").is_none());
        assert!(normalize_cover_url("file:///C:/Windows/win.ini").is_none());
        assert!(normalize_cover_url("").is_none());
    }

    #[test]
    fn test_smtc_local_custom_cover_id() {
        assert_eq!(
            parse_local_custom_cover_id("local://custom-cover/42?v=1700000000000"),
            Some(42)
        );
        assert_eq!(
            parse_local_custom_cover_id("local://custom-cover/42"),
            Some(42)
        );
        assert_eq!(parse_local_custom_cover_id("local://custom-cover/0"), None);
        assert_eq!(
            parse_local_custom_cover_id("local://custom-cover/abc?v=1"),
            None
        );
        assert_eq!(
            parse_local_custom_cover_id("https://p1.music.126.net/a.jpg"),
            None
        );
    }

    #[test]
    fn test_smtc_event_and_metadata_serde() {
        let play = serde_json::to_value(SmtcControlEvent::simple("play")).unwrap();
        assert_eq!(play, serde_json::json!({ "action": "play" }));

        let seek = serde_json::to_value(SmtcControlEvent::seek(42.5)).unwrap();
        assert_eq!(
            seek,
            serde_json::json!({ "action": "seek", "positionSec": 42.5 })
        );

        let meta: SmtcMetadata = serde_json::from_value(serde_json::json!({
            "trackId": 1001,
            "title": "Time",
            "artist": "Pink Floyd",
            "album": "The Dark Side of the Moon",
            "coverUrl": "https://p1.music.126.net/cover.jpg",
            "isLocal": false,
            "durationMs": 413000
        }))
        .unwrap();
        assert_eq!(meta.track_id, 1001);
        assert_eq!(meta.duration_ms, 413000);
        assert!(!meta.is_local);
    }
}
