pub mod am;
pub mod audio_engine;
pub mod audio_proxy;
pub mod bpm;
pub mod cover_enrich;
pub mod cover_export;
pub mod karaoke;
pub mod local;
pub mod ncm;
pub mod qq;
pub mod smtc;
pub mod state;
pub mod storage;
#[cfg(windows)]
pub mod taskbar;
pub mod tray;
#[cfg(windows)]
pub mod window_backdrop;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use tauri::{Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tokio::sync::RwLock;

use crate::am::player::{
    am_player_destroy, am_player_init, am_player_load, am_player_pause, am_player_play,
    am_player_probe_drm, am_player_seek, am_player_set_volume, am_player_stop, AmPlayerBridge,
};
use crate::am::{extract_media_user_token, AmClient};
use crate::audio_engine::source::MultiSourceUrlResolver;
use crate::audio_engine::types::TrackSpec;
use crate::audio_engine::{AudioEngine, TauriEventSink};
use crate::audio_proxy::cache::{new_in_flight_downloads, AudioCache, CacheStats};
use crate::audio_proxy::start_audio_proxy;
use crate::cover_enrich::{
    CoverCandidate, CoverEnrichResult, CoverEnrichService, CoverOverrideClearedEvent,
    CoverOverrideEntry, CoverOverrideUpdatedEvent,
};
use crate::karaoke::runtime::KaraokeRuntimeStatus;
use crate::karaoke::{KaraokeManager, KaraokeStartResult};
use crate::local::{LocalLibrary, LocalLibrarySnapshot};
use crate::ncm::models::{
    AlbumDetail, AmAccountInfo, ArtistAlbumsPage, ArtistDetail, ListenStats, LyricData,
    NcmSubAlbumSyncResult, PlayReportResult, PlaylistDetail, PlaylistOriginBatchResult,
    PlaylistOriginRequest, PlaylistSummary, QrCheckResponse, QrKeyResponse, SearchResult,
    SearchSuggestResult, SongUrlData, Track, UserProfile,
};
use crate::ncm::NcmClient;
use crate::qq::{has_qq_auth_cookies, QqClient};
use crate::smtc::{SmtcController, SmtcMetadata};
use crate::state::AppState;
use crate::storage::{AlbumWallState, AppSettings, PersistedPlaybackState, Storage};

#[tauri::command]
fn get_local_library(state: State<'_, AppState>) -> LocalLibrarySnapshot {
    state.local_library.snapshot()
}

#[tauri::command]
async fn pick_folder(title: Option<String>) -> Result<Option<String>, String> {
    let title = title.unwrap_or_else(|| "选择文件夹".to_string());
    let result = tokio::task::spawn_blocking(move || {
        rfd::FileDialog::new()
            .set_title(title)
            .pick_folder()
            .map(|path| path.to_string_lossy().to_string())
    })
    .await
    .map_err(|err| format!("打开文件夹选择器失败: {err}"))?;
    Ok(result)
}

#[tauri::command]
async fn pick_local_music_folder() -> Result<Option<String>, String> {
    tracing::info!("local folder picker requested");
    let result = tokio::task::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("选择本地音乐文件夹")
            .pick_folder()
            .map(|path| path.to_string_lossy().to_string())
    })
    .await
    .map_err(|err| format!("打开文件夹选择器失败: {err}"))?;
    tracing::info!(?result, "local folder picker finished");
    Ok(result)
}

#[tauri::command]
async fn scan_local_music(
    state: State<'_, AppState>,
    folder: Option<String>,
) -> Result<LocalLibrarySnapshot, String> {
    let root = folder
        .or_else(|| state.local_library.root())
        .ok_or_else(|| "请先选择本地音乐文件夹".to_string())?;
    let cover_dir = state.storage.local_cover_dir();
    let local_library = state.local_library.clone();
    let root_path = std::path::PathBuf::from(root);
    let (snapshot, entries) =
        tokio::task::spawn_blocking(move || local::scan_library(&root_path, &cover_dir))
            .await
            .map_err(|err| format!("扫描本地音乐失败: {err}"))??;
    local_library.replace(snapshot.clone(), entries)?;
    Ok(snapshot)
}

#[tauri::command]
fn local_lyric(state: State<'_, AppState>, track_id: u64) -> Result<LyricData, String> {
    state.local_library.get_lyrics(track_id)
}

#[tauri::command]
async fn get_track_bpm(
    state: State<'_, AppState>,
    track_id: u64,
    is_local: bool,
    level: Option<String>,
    source: Option<String>,
    source_id: Option<String>,
    media_mid: Option<String>,
) -> Result<Option<u16>, String> {
    let eff_source = if is_local || source.as_deref() == Some("local") {
        "local"
    } else if source.as_deref() == Some("qq") {
        "qq"
    } else {
        "ncm"
    };
    let bpm_key = if eff_source == "qq" {
        track_id ^ 0x5151_0000_0000_0000
    } else {
        track_id
    };

    // 1. Instant persistent cache hit (0ms)
    if let Some(&cached_bpm) = state.bpm_cache.read().await.get(&bpm_key) {
        return Ok(Some(cached_bpm));
    }

    let detected = if eff_source == "local" {
        let Some(entry) = state.local_library.resolve(track_id) else {
            return Ok(None);
        };
        let path = entry.audio_path;
        tokio::task::spawn_blocking(move || bpm::analyze_file_bpm(&path))
            .await
            .map_err(|err| format!("BPM 分析线程失败: {err}"))?
    } else {
        // 2. Check if already in local disk audio-cache (40-100ms, zero network)
        let preferred = level.as_deref().unwrap_or("lossless");
        let candidate_levels = [preferred, "standard", "exhigh", "lossless", "hires"];
        let cached_path = candidate_levels
            .iter()
            .find_map(|lvl| state.cache.lookup_for(eff_source, track_id, lvl).map(|c| c.path));

        if let Some(path) = cached_path {
            tokio::task::spawn_blocking(move || bpm::analyze_file_bpm(&path))
                .await
                .map_err(|err| format!("BPM 分析线程失败: {err}"))?
        } else {
            // 3. Fast path for uncached online tracks: request a lightweight ~960KB slice
            let (url_info, http_client, referer) = if eff_source == "qq" {
                let Some(mid) = source_id.as_deref().filter(|s| !s.trim().is_empty()) else {
                    return Ok(None);
                };
                let info = match state
                    .qq
                    .song_url(track_id, mid, media_mid.as_deref(), "standard")
                    .await
                {
                    Ok(info) if info.url.is_some() => Ok(info),
                    _ => {
                        state
                            .qq
                            .song_url(track_id, mid, media_mid.as_deref(), preferred)
                            .await
                    }
                };
                (info, state.qq.http_client(), "https://y.qq.com/")
            } else {
                let info = match state.ncm.song_url(track_id, "standard").await {
                    Ok(info) if info.url.is_some() => Ok(info),
                    _ => state.ncm.song_url(track_id, preferred).await,
                }
                .map_err(|e| e.to_string());
                (info, state.ncm.http_client(), "https://music.163.com")
            };
            let Ok(info) = url_info else {
                return Ok(None);
            };
            let Some(url) = info.url else {
                return Ok(None);
            };

            let resp = http_client
                .get(&url)
                .header("Referer", referer)
                .header("Range", "bytes=0-983039")
                .send()
                .await;
            let Ok(mut resp) = resp else {
                return Ok(None);
            };
            if !resp.status().is_success() {
                return Ok(None);
            }

            let mut bytes = Vec::<u8>::with_capacity(262_144);
            while let Ok(Some(chunk)) = resp.chunk().await {
                let remaining = 1_048_576usize.saturating_sub(bytes.len());
                if remaining == 0 {
                    break;
                }
                let take = chunk.len().min(remaining);
                bytes.extend_from_slice(&chunk[..take]);
                if bytes.len() >= 1_048_576 {
                    break;
                }
            }

            let ext = info.file_type;
            tokio::task::spawn_blocking(move || bpm::analyze_bytes_bpm(bytes, Some(&ext)))
                .await
                .map_err(|err| format!("BPM 分析线程失败: {err}"))?
        }
    };

    if let Some(bpm_val) = detected {
        let mut guard = state.bpm_cache.write().await;
        if guard.len() > 2000 {
            guard.clear();
        }
        guard.insert(bpm_key, bpm_val);
        let snapshot = guard.clone();
        drop(guard);
        let storage = state.storage.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let _ = storage.save_bpm_cache(&snapshot);
        })
        .await;
    }

    Ok(detected)
}

#[tauri::command]
fn get_proxy_port(state: State<'_, AppState>) -> u16 {
    state.proxy_port
}

#[tauri::command]
fn get_proxy_token(state: State<'_, AppState>) -> String {
    state.proxy_token.clone()
}

#[tauri::command]
async fn get_settings(state: State<'_, AppState>) -> Result<AppSettings, String> {
    Ok(state.settings.read().await.clone())
}

#[tauri::command]
async fn save_settings(
    state: State<'_, AppState>,
    mut settings: AppSettings,
) -> Result<AppSettings, String> {
    let previous_model_dir = state.settings.read().await.karaoke_model_dir.clone();
    settings.cover_enrich_mode = match settings.cover_enrich_mode.trim() {
        "off" => "off",
        _ => "smart",
    }
    .to_string();
    state
        .cover_enrich
        .set_auto_enabled(settings.cover_enrich_mode != "off");
    state.cache.set_max_mb(settings.max_cache_mb);
    state.storage.save_settings(&settings)?;
    state
        .close_to_tray
        .store(settings.close_to_tray, Ordering::Release);
    if previous_model_dir.trim() != settings.karaoke_model_dir.trim() {
        let dir = state
            .storage
            .resolve_karaoke_runtime_dir(&settings.karaoke_model_dir);
        state.karaoke.set_runtime_dir(dir);
    }
    *state.settings.write().await = settings.clone();
    Ok(settings)
}

#[tauri::command]
fn get_playback_state(state: State<'_, AppState>) -> PersistedPlaybackState {
    state.storage.load_playback()
}

#[tauri::command]
async fn save_playback_state(
    state: State<'_, AppState>,
    playback: PersistedPlaybackState,
) -> Result<(), String> {
    let storage = state.storage.clone();
    tokio::task::spawn_blocking(move || storage.save_playback(&playback))
        .await
        .map_err(|e| format!("保存播放状态任务异常: {e}"))?
}

#[tauri::command]
fn set_taskbar_playing(app: tauri::AppHandle, state: State<'_, AppState>, playing: bool) {
    state.smtc.set_playing(playing);
    #[cfg(windows)]
    taskbar::set_playing(&app, playing);
    #[cfg(not(windows))]
    {
        let _ = (app, playing);
    }
}

#[tauri::command]
fn set_taskbar_cover(
    app: tauri::AppHandle,
    width: u32,
    height: u32,
    rgba_base64: Option<String>,
) {
    #[cfg(windows)]
    taskbar::set_cover(&app, width, height, rgba_base64.as_deref());
    #[cfg(not(windows))]
    {
        let _ = (app, width, height, rgba_base64);
    }
}

#[tauri::command]
fn smtc_set_metadata(state: State<'_, AppState>, meta: Option<SmtcMetadata>) {
    state.smtc.set_metadata(meta);
}

#[tauri::command]
fn smtc_sync_playback(
    state: State<'_, AppState>,
    position_sec: f64,
    duration_sec: f64,
    is_playing: bool,
) {
    state.smtc.sync_clock(position_sec, duration_sec, is_playing);
}

#[tauri::command]
fn set_locale(app: tauri::AppHandle, locale: String) {
    tray::set_locale(&app, &locale);
    #[cfg(windows)]
    taskbar::set_locale(&app, &locale);
}

#[tauri::command]
fn get_cache_stats(state: State<'_, AppState>) -> CacheStats {
    state.cache.stats()
}

#[tauri::command]
fn clear_audio_cache(state: State<'_, AppState>) -> CacheStats {
    state.cache.clear_all()
}

#[tauri::command]
async fn audio_load_track(
    state: State<'_, AppState>,
    spec: TrackSpec,
    start_sec: f64,
    auto_play: bool,
) -> Result<(), String> {
    state
        .audio_engine
        .load_track(spec, start_sec, auto_play)
        .await
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn audio_set_next(state: State<'_, AppState>, spec: Option<TrackSpec>) {
    state.audio_engine.set_next(spec);
}

#[tauri::command]
fn audio_play(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.audio_engine.play().map_err(|e| e.to_string())?;
    state.smtc.set_playing(true);
    #[cfg(windows)]
    taskbar::set_playing(&app, true);
    #[cfg(not(windows))]
    let _ = app;
    Ok(())
}

#[tauri::command]
fn audio_pause(app: tauri::AppHandle, state: State<'_, AppState>) {
    state.audio_engine.pause();
    state.smtc.set_playing(false);
    #[cfg(windows)]
    taskbar::set_playing(&app, false);
    #[cfg(not(windows))]
    let _ = app;
}

#[tauri::command]
fn audio_seek(state: State<'_, AppState>, seconds: f64) -> Result<(), String> {
    state
        .audio_engine
        .seek(seconds)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn audio_set_volume(state: State<'_, AppState>, volume: f32, muted: bool) {
    state.audio_engine.set_volume(volume, muted);
}

#[tauri::command]
fn audio_stop(app: tauri::AppHandle, state: State<'_, AppState>) {
    state.audio_engine.stop();
    state.smtc.set_stopped();
    #[cfg(windows)]
    taskbar::set_playing(&app, false);
    #[cfg(not(windows))]
    let _ = app;
}

#[tauri::command]
fn audio_set_karaoke(
    state: State<'_, AppState>,
    stem_key: Option<String>,
    vocal_level: f32,
) -> Result<(), String> {
    state
        .audio_engine
        .set_karaoke(stem_key, vocal_level)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn audio_set_karaoke_vocal_level(state: State<'_, AppState>, vocal_level: f32) {
    state.audio_engine.set_karaoke_vocal_level(vocal_level);
}

#[tauri::command]
fn audio_set_visualizer_active(state: State<'_, AppState>, active: bool) {
    state.audio_engine.set_visualizer_active(active);
}

#[tauri::command]
async fn karaoke_status(
    state: State<'_, AppState>,
    quality: Option<String>,
) -> Result<KaraokeRuntimeStatus, String> {
    let q_str = match quality {
        Some(q) => q,
        None => state.settings.read().await.karaoke_quality.clone(),
    };
    Ok(state
        .karaoke
        .runtime_status(crate::karaoke::runtime::KaraokeQuality::from_str_lossy(&q_str)))
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn karaoke_start(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    track_id: u64,
    is_local: bool,
    level: Option<String>,
    quality: Option<String>,
    source: Option<String>,
    source_id: Option<String>,
    media_mid: Option<String>,
) -> Result<KaraokeStartResult, String> {
    let lvl = level.unwrap_or_else(|| "lossless".to_string());
    let q_str = match quality {
        Some(q) => q,
        None => state.settings.read().await.karaoke_quality.clone(),
    };
    let q = crate::karaoke::runtime::KaraokeQuality::from_str_lossy(&q_str);
    Ok(state.karaoke.start_separation(
        app, track_id, is_local, source, source_id, media_mid, lvl, q,
    ))
}

#[tauri::command]
fn karaoke_cancel(state: State<'_, AppState>, job_id: Option<u64>) {
    state.karaoke.cancel_job(job_id);
}

#[tauri::command]
fn karaoke_release_session(state: State<'_, AppState>) {
    state.karaoke.release_session_now();
}

#[tauri::command]
async fn ncm_qr_key(state: State<'_, AppState>) -> Result<QrKeyResponse, String> {
    state.ncm.login_qr_key().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_qr_check(
    state: State<'_, AppState>,
    key: String,
) -> Result<QrCheckResponse, String> {
    let resp = state
        .ncm
        .login_qr_check(&key)
        .await
        .map_err(|e| e.to_string())?;
    tracing::info!(
        "QR check code={} msg='{}' has_session={}",
        resp.code,
        resp.message,
        state.ncm.has_session().await
    );
    if resp.code == 803 {
        let cookies = state.ncm.export_cookies().await;
        if !cookies.contains_key("MUSIC_U") {
            return Err("授权返回 803 但未获取到 MUSIC_U Cookie，请改用「官方网页登录」".to_string());
        }
        let _ = state.storage.save_cookies(&cookies);
    }
    Ok(resp)
}

const NCM_COOKIE_DOMAINS: &[&str] = &["163.com", "126.net", "netease.com"];
const QQ_COOKIE_DOMAINS: &[&str] = &["qq.com"];
const AM_COOKIE_DOMAINS: &[&str] = &["apple.com", "music.apple.com", "idmsa.apple.com"];

fn cookie_domain_matches(domain: &str, targets: &[&str]) -> bool {
    let normalized = domain.trim().trim_start_matches('.').to_ascii_lowercase();
    if normalized.is_empty() {
        return false;
    }
    targets.iter().any(|target| {
        normalized == *target
            || normalized
                .strip_suffix(target)
                .map(|prefix| prefix.ends_with('.'))
                .unwrap_or(false)
    })
}

async fn clear_webview_cookies_for_domains(
    app: &tauri::AppHandle,
    domains: &'static [&'static str],
) {
    let Some(win) = app.get_webview_window("main") else {
        return;
    };
    let _ = tokio::task::spawn_blocking(move || {
        // Run off the main thread on Windows WebView2 to avoid deadlock.
        let Ok(cookies) = win.cookies() else {
            return;
        };
        for cookie in cookies {
            if let Some(domain) = cookie.domain() {
                if cookie_domain_matches(domain, domains) {
                    let _ = win.delete_cookie(cookie);
                }
            }
        }
    })
    .await;
}

async fn build_web_login_window(
    app: &tauri::AppHandle,
    label: &str,
    url: &str,
    title: &str,
    width: f64,
    height: f64,
    cookie_domains: &'static [&'static str],
    err_prefix: &str,
) -> Result<(), String> {
    if let Some(existing) = app.get_webview_window(label) {
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        return Ok(());
    }

    // Clear stale WebView2 cookies for this platform before navigating so
    // reopening the login window after logout does not silently auto-login.
    clear_webview_cookies_for_domains(app, cookie_domains).await;

    let parsed_url = url.parse().map_err(|e| format!("无效 URL: {e}"))?;

    let mut builder = WebviewWindowBuilder::new(app, label, WebviewUrl::External(parsed_url))
        .title(title)
        .inner_size(width, height)
        .center();

    // Match the main window's WebView2 browser args so Windows does not reject
    // creating a second webview in the shared user data directory with 0x8007139F.
    #[cfg(windows)]
    if let Some(args) = app
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == "main")
        .and_then(|w| w.additional_browser_args.as_deref())
    {
        builder = builder.additional_browser_args(args);
    }

    builder
        .build()
        .map_err(|e| format!("{err_prefix}: {e}"))?;

    Ok(())
}

#[tauri::command]
async fn ncm_open_web_login(app: tauri::AppHandle) -> Result<(), String> {
    build_web_login_window(
        &app,
        "ncm-web-login",
        "https://music.163.com/",
        "登录网易云音乐 — 登录后会自动同步",
        980.0,
        680.0,
        NCM_COOKIE_DOMAINS,
        "打开官方登录窗口失败",
    )
    .await
}

#[tauri::command]
async fn ncm_check_web_login(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<UserProfile>, String> {
    let Some(win) = app.get_webview_window("ncm-web-login") else {
        return Ok(None);
    };

    let target_url: tauri::Url = "https://music.163.com/"
        .parse()
        .map_err(|e| format!("无效 URL: {e}"))?;

    // Must run off main thread on Windows WebView2 to avoid deadlock
    let cookies = tokio::task::spawn_blocking(move || win.cookies_for_url(target_url))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("读取登录态失败: {e}"))?;

    let mut pairs: Vec<String> = Vec::new();
    let mut has_music_u = false;
    for c in cookies {
        let name = c.name();
        let value = c.value();
        if name == "MUSIC_U" && !value.is_empty() {
            has_music_u = true;
        }
        if !value.is_empty() {
            pairs.push(format!("{name}={value}"));
        }
    }

    if !has_music_u {
        return Ok(None);
    }

    let raw_cookie = pairs.join("; ");
    state.ncm.import_cookie_string(&raw_cookie).await;
    match state.ncm.account_info().await {
        Ok(Some(profile)) => {
            let exported = state.ncm.export_cookies().await;
            let _ = state.storage.save_cookies(&exported);
            if let Some(w) = app.get_webview_window("ncm-web-login") {
                let _ = w.close();
            }
            Ok(Some(profile))
        }
        _ => Ok(None),
    }
}

#[tauri::command]
async fn ncm_close_web_login(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("ncm-web-login") {
        let _ = w.close();
    }
    Ok(())
}

#[tauri::command]
async fn ncm_login_cookie(
    state: State<'_, AppState>,
    raw_cookie: String,
) -> Result<UserProfile, String> {
    state.ncm.import_cookie_string(&raw_cookie).await;
    match state.ncm.account_info().await {
        Ok(Some(profile)) => {
            let cookies = state.ncm.export_cookies().await;
            let _ = state.storage.save_cookies(&cookies);
            Ok(profile)
        }
        Ok(None) => {
            state.ncm.clear_cookies().await;
            Err("Cookie 无效或已过期，请确认包含有效的 MUSIC_U".to_string())
        }
        Err(e) => {
            state.ncm.clear_cookies().await;
            Err(e.to_string())
        }
    }
}

#[tauri::command]
async fn ncm_logout(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.ncm.clear_cookies().await;
    if let Some(w) = app.get_webview_window("ncm-web-login") {
        let _ = w.close();
    }
    clear_webview_cookies_for_domains(&app, NCM_COOKIE_DOMAINS).await;
    let empty = std::collections::HashMap::new();
    state.storage.save_cookies(&empty)
}

#[tauri::command]
async fn ncm_account_info(state: State<'_, AppState>) -> Result<Option<UserProfile>, String> {
    state.ncm.account_info().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_user_playlists(
    state: State<'_, AppState>,
    uid: u64,
) -> Result<Vec<PlaylistSummary>, String> {
    state
        .ncm
        .user_playlists(uid)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_playlist_detail(
    state: State<'_, AppState>,
    id: u64,
) -> Result<PlaylistDetail, String> {
    let mut detail = state
        .ncm
        .playlist_detail(id)
        .await
        .map_err(|e| e.to_string())?;
    state.cover_enrich.apply_to_tracks(&mut detail.tracks).await;
    Ok(detail)
}

#[tauri::command]
async fn ncm_daily_songs(state: State<'_, AppState>) -> Result<Vec<Track>, String> {
    let mut tracks = state.ncm.daily_songs().await.map_err(|e| e.to_string())?;
    state.cover_enrich.apply_to_tracks(&mut tracks).await;
    Ok(tracks)
}

#[tauri::command]
async fn ncm_recommend_playlists(
    state: State<'_, AppState>,
) -> Result<Vec<PlaylistSummary>, String> {
    state
        .ncm
        .recommend_playlists()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_personal_fm(state: State<'_, AppState>) -> Result<Vec<Track>, String> {
    let mut tracks = state.ncm.personal_fm().await.map_err(|e| e.to_string())?;
    state.cover_enrich.apply_to_tracks(&mut tracks).await;
    Ok(tracks)
}

#[tauri::command]
async fn ncm_fm_trash(state: State<'_, AppState>, song_id: u64) -> Result<(), String> {
    state.ncm.fm_trash(song_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_liked_ids(state: State<'_, AppState>, uid: u64) -> Result<Vec<u64>, String> {
    state.ncm.liked_song_ids(uid).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_like_song(
    state: State<'_, AppState>,
    song_id: u64,
    like: bool,
) -> Result<(), String> {
    state
        .ncm
        .like_song(song_id, like)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_playlist_track_ids(
    state: State<'_, AppState>,
    playlist_id: u64,
) -> Result<Vec<u64>, String> {
    state
        .ncm
        .playlist_track_ids(playlist_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_collected_album_origins(
    state: State<'_, AppState>,
    playlists: Vec<PlaylistOriginRequest>,
    force: Option<bool>,
) -> Result<PlaylistOriginBatchResult, String> {
    let mut result = state
        .ncm
        .collected_album_origins(&playlists, force.unwrap_or(false))
        .await
        .map_err(|e| e.to_string())?;
    state
        .cover_enrich
        .apply_to_collected_origins(&mut result.items)
        .await;
    Ok(result)
}

#[tauri::command]
async fn ncm_playlist_add_track(
    state: State<'_, AppState>,
    playlist_id: u64,
    song_id: u64,
) -> Result<(), String> {
    state
        .ncm
        .playlist_add_track(playlist_id, song_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_playlist_add_tracks(
    state: State<'_, AppState>,
    playlist_id: u64,
    song_ids: Vec<u64>,
) -> Result<(), String> {
    state
        .ncm
        .playlist_add_tracks(playlist_id, &song_ids)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_playlist_remove_track(
    state: State<'_, AppState>,
    playlist_id: u64,
    song_id: u64,
) -> Result<(), String> {
    state
        .ncm
        .playlist_remove_track(playlist_id, song_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_playlist_reorder_tracks(
    state: State<'_, AppState>,
    playlist_id: u64,
    track_ids: Vec<u64>,
) -> Result<(), String> {
    state
        .ncm
        .playlist_reorder_tracks(playlist_id, &track_ids)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_playlist_create(state: State<'_, AppState>, name: String) -> Result<u64, String> {
    state
        .ncm
        .playlist_create(&name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_playlist_delete(state: State<'_, AppState>, playlist_id: u64) -> Result<(), String> {
    state
        .ncm
        .playlist_delete(playlist_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_playlist_subscribe(
    state: State<'_, AppState>,
    playlist_id: u64,
    subscribe: bool,
) -> Result<(), String> {
    state
        .ncm
        .playlist_subscribe(playlist_id, subscribe)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_playlist_set_cover(
    state: State<'_, AppState>,
    playlist_id: u64,
    image_base64: String,
    file_name: String,
) -> Result<(), String> {
    use base64::Engine as _;
    // 前端传 data URL 或纯 base64 都可以：只取逗号后的负载。
    let payload = image_base64
        .rsplit_once(',')
        .map(|(_, b)| b)
        .unwrap_or(&image_base64);
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(payload.trim())
        .map_err(|e| format!("封面图片解码失败: {e}"))?;
    state
        .ncm
        .playlist_set_cover(playlist_id, &bytes, &file_name)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_playlist_update(
    state: State<'_, AppState>,
    playlist_id: u64,
    name: String,
    description: String,
) -> Result<(), String> {
    state
        .ncm
        .playlist_update(playlist_id, &name, &description)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_search(
    state: State<'_, AppState>,
    keyword: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<SearchResult, String> {
    let mut res = state
        .ncm
        .search(&keyword, limit.unwrap_or(40), offset.unwrap_or(0))
        .await
        .map_err(|e| e.to_string())?;
    state.cover_enrich.apply_to_search_result(&mut res).await;
    Ok(res)
}

#[tauri::command]
async fn ncm_search_suggest(
    state: State<'_, AppState>,
    keyword: String,
) -> Result<SearchSuggestResult, String> {
    let mut res = state
        .ncm
        .search_suggest(&keyword)
        .await
        .map_err(|e| e.to_string())?;
    state.cover_enrich.apply_to_search_suggest(&mut res).await;
    Ok(res)
}

#[tauri::command]
async fn ncm_lyric(state: State<'_, AppState>, song_id: u64) -> Result<LyricData, String> {
    state.ncm.lyric(song_id).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_song_url(
    state: State<'_, AppState>,
    song_id: u64,
    level: String,
) -> Result<SongUrlData, String> {
    state
        .ncm
        .song_url(song_id, &level)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_artist_detail(
    state: State<'_, AppState>,
    id: u64,
) -> Result<ArtistDetail, String> {
    let mut detail = state
        .ncm
        .artist_detail(id)
        .await
        .map_err(|e| e.to_string())?;
    state
        .cover_enrich
        .apply_to_tracks(&mut detail.hot_songs)
        .await;
    Ok(detail)
}

#[tauri::command]
async fn ncm_artist_albums(
    state: State<'_, AppState>,
    id: u64,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Result<ArtistAlbumsPage, String> {
    let mut albums = state
        .ncm
        .artist_albums(id)
        .await
        .map_err(|e| e.to_string())?;
    state
        .cover_enrich
        .apply_to_album_summaries(&mut albums)
        .await;
    let total = albums.len() as u64;
    let offset = offset.unwrap_or(0) as usize;
    let limit = limit.unwrap_or(12).max(1) as usize;
    let page: Vec<_> = albums.into_iter().skip(offset).take(limit).collect();
    let has_more = offset + page.len() < total as usize;
    Ok(ArtistAlbumsPage {
        total,
        albums: page,
        has_more,
    })
}

#[tauri::command]
async fn ncm_artist_songs(
    state: State<'_, AppState>,
    id: u64,
) -> Result<Vec<Track>, String> {
    let mut tracks = state
        .ncm
        .artist_songs(id)
        .await
        .map_err(|e| e.to_string())?;
    state.cover_enrich.apply_to_tracks(&mut tracks).await;
    Ok(tracks)
}

#[tauri::command]
async fn ncm_album_detail(
    state: State<'_, AppState>,
    id: u64,
) -> Result<AlbumDetail, String> {
    let mut detail = state
        .ncm
        .album_detail(id)
        .await
        .map_err(|e| e.to_string())?;
    state.cover_enrich.apply_to_album_detail(&mut detail).await;
    Ok(detail)
}

#[tauri::command]
async fn ncm_album_subscribe(
    state: State<'_, AppState>,
    album_id: u64,
    subscribe: bool,
) -> Result<(), String> {
    state
        .ncm
        .album_subscribe(album_id, subscribe)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_sync_sub_albums(
    state: State<'_, AppState>,
    cached_count: Option<u64>,
    cached_paid_count: Option<u64>,
    cached_head_id: Option<u64>,
    cached_head_sub_time: Option<i64>,
    force: Option<bool>,
) -> Result<NcmSubAlbumSyncResult, String> {
    state
        .ncm
        .sync_subscribed_albums(
            cached_count,
            cached_paid_count,
            cached_head_id,
            cached_head_sub_time,
            force.unwrap_or(false),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn get_album_wall_state(state: State<'_, AppState>) -> AlbumWallState {
    state.storage.load_album_wall()
}

#[tauri::command]
async fn get_cover_overrides(
    state: State<'_, AppState>,
) -> Result<HashMap<u64, String>, String> {
    Ok(state.cover_enrich.active_overrides_map().await)
}

#[tauri::command]
async fn get_album_cover_override_info(
    state: State<'_, AppState>,
    album_id: u64,
) -> Result<Option<CoverOverrideEntry>, String> {
    Ok(state.cover_enrich.get_override(album_id).await)
}

#[tauri::command]
async fn auto_enrich_ncm_album(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    album_id: u64,
    album_name: String,
    artist_name: String,
    original_pic_url: String,
    force_original: Option<bool>,
    track_name: Option<String>,
) -> Result<CoverEnrichResult, String> {
    let configured_mode = state.settings.read().await.cover_enrich_mode.clone();
    let result = state
        .cover_enrich
        .auto_enrich(
            album_id,
            &album_name,
            &artist_name,
            &original_pic_url,
            &configured_mode,
            force_original,
            track_name.as_deref(),
        )
        .await?;
    if result.status == "resolved" && state.cover_enrich.is_auto_enabled() {
        if let Some(cover_url) = result.cover_url.clone() {
            let _ = app.emit(
                "cover-override:updated",
                CoverOverrideUpdatedEvent {
                    album_id,
                    cover_url: Some(cover_url),
                    source: result.source.clone(),
                    kind: Some("auto".to_string()),
                },
            );
        }
    }
    Ok(result)
}

#[tauri::command]
async fn search_album_cover_candidates(
    state: State<'_, AppState>,
    album_name: String,
    artist_name: String,
    query_override: Option<String>,
) -> Result<Vec<CoverCandidate>, String> {
    state
        .cover_enrich
        .search_candidates(&album_name, &artist_name, query_override.as_deref())
        .await
}

#[tauri::command]
async fn set_album_cover_override(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    album_id: u64,
    cover_url: String,
    source: String,
) -> Result<CoverOverrideEntry, String> {
    let entry = state
        .cover_enrich
        .set_manual_override(album_id, &cover_url, &source)
        .await?;
    let _ = app.emit(
        "cover-override:updated",
        CoverOverrideUpdatedEvent {
            album_id: entry.album_id,
            cover_url: Some(entry.cover_url.clone()),
            source: Some(entry.source.clone()),
            kind: Some(entry.kind.clone()),
        },
    );
    Ok(entry)
}

#[tauri::command]
async fn pick_and_set_local_album_cover(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    album_id: u64,
) -> Result<Option<CoverOverrideEntry>, String> {
    let picked = tokio::task::spawn_blocking(|| {
        rfd::FileDialog::new()
            .set_title("选择专辑封面图片")
            .add_filter("图片", &["jpg", "jpeg", "png", "webp"])
            .pick_file()
    })
    .await
    .map_err(|err| format!("打开图片选择器失败: {err}"))?;
    let Some(path) = picked else {
        return Ok(None);
    };
    let entry = state.cover_enrich.save_local_cover(album_id, &path).await?;
    let _ = app.emit(
        "cover-override:updated",
        CoverOverrideUpdatedEvent {
            album_id: entry.album_id,
            cover_url: Some(entry.cover_url.clone()),
            source: Some(entry.source.clone()),
            kind: Some(entry.kind.clone()),
        },
    );
    Ok(Some(entry))
}

#[tauri::command]
async fn reset_album_cover_override(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    album_id: u64,
    pin_original: bool,
) -> Result<(), String> {
    state
        .cover_enrich
        .reset_override(album_id, pin_original)
        .await?;
    let _ = app.emit(
        "cover-override:updated",
        CoverOverrideUpdatedEvent {
            album_id,
            cover_url: None,
            source: pin_original.then(|| "original".to_string()),
            kind: pin_original.then(|| "pinned-original".to_string()),
        },
    );
    Ok(())
}

#[tauri::command]
async fn clear_auto_cover_cache(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let cleared = state.cover_enrich.clear_auto_cache().await?;
    let _ = app.emit(
        "cover-override:cleared",
        CoverOverrideClearedEvent { cleared },
    );
    Ok(cleared)
}

#[tauri::command]
fn save_album_wall_state(
    state: State<'_, AppState>,
    wall: AlbumWallState,
) -> Result<(), String> {
    state.storage.save_album_wall(&wall)
}

#[tauri::command]
async fn export_album_cover(
    state: State<'_, AppState>,
    cover_url: String,
    album_name: String,
    artist_name: Option<String>,
    dialog_title: Option<String>,
) -> Result<Option<crate::cover_export::ExportCoverResult>, String> {
    crate::cover_export::export_album_cover(
        &state.storage,
        &state.local_library,
        &cover_url,
        &album_name,
        artist_name.as_deref(),
        dialog_title.as_deref(),
    )
    .await
}

#[tauri::command]
fn open_exported_covers_dir(state: State<'_, AppState>) -> Result<String, String> {
    crate::cover_export::open_exported_covers_dir(&state.storage)
}

#[tauri::command]
fn reveal_in_explorer(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let target = std::path::PathBuf::from(path.trim())
        .canonicalize()
        .map_err(|e| format!("无法访问路径: {e}"))?;
    let Some(root_str) = state.local_library.root() else {
        return Err("尚未配置本地音乐目录".to_string());
    };
    let root = std::path::PathBuf::from(root_str)
        .canonicalize()
        .map_err(|e| format!("无法访问本地音乐目录: {e}"))?;
    if !target.starts_with(&root) {
        return Err("路径不在本地音乐目录内".to_string());
    }
    #[cfg(windows)]
    {
        let display_target = strip_windows_verbatim_prefix(&target);
        let mut cmd = std::process::Command::new("explorer.exe");
        if target.is_file() {
            cmd.arg(format!("/select,{}", display_target.display()));
        } else {
            cmd.arg(&display_target);
        }
        cmd.spawn().map_err(|e| format!("打开资源管理器失败: {e}"))?;
        return Ok(());
    }
    #[cfg(not(windows))]
    {
        let _ = target;
        Err("当前平台暂不支持".to_string())
    }
}

#[cfg(windows)]
fn strip_windows_verbatim_prefix(path: &std::path::Path) -> std::path::PathBuf {
    let raw = path.to_string_lossy();
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        std::path::PathBuf::from(format!(r"\\{unc}"))
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        std::path::PathBuf::from(stripped)
    } else {
        path.to_path_buf()
    }
}

#[cfg(all(test, windows))]
mod path_prefix_tests {
    use super::strip_windows_verbatim_prefix;
    use std::path::{Path, PathBuf};

    #[test]
    fn strips_windows_verbatim_and_unc_prefixes() {
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\E:\Music\Track.flac")),
            PathBuf::from(r"E:\Music\Track.flac")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"\\?\UNC\nas\share\Track.flac")),
            PathBuf::from(r"\\nas\share\Track.flac")
        );
        assert_eq!(
            strip_windows_verbatim_prefix(Path::new(r"E:\Music\Track.flac")),
            PathBuf::from(r"E:\Music\Track.flac")
        );
    }
}

#[tauri::command]
async fn ncm_report_start_play(
    state: State<'_, AppState>,
    track: Track,
    source: String,
    source_id: u64,
    session_id: Option<String>,
    audio_level: Option<String>,
) -> Result<i64, String> {
    state
        .ncm
        .report_start_play(
            &track,
            &source,
            source_id,
            session_id.as_deref(),
            audio_level.as_deref(),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn ncm_report_play(
    state: State<'_, AppState>,
    track: Track,
    played_seconds: u64,
    total_seconds: u64,
    source: String,
    source_id: u64,
    end_reason: String,
    send_startplay: Option<bool>,
    session_id: Option<String>,
    audio_level: Option<String>,
) -> Result<PlayReportResult, String> {
    state
        .ncm
        .report_play(
            &track,
            played_seconds,
            total_seconds,
            &source,
            source_id,
            &end_reason,
            send_startplay.unwrap_or(true),
            session_id.as_deref(),
            audio_level.as_deref(),
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn app_ready_to_quit(app: tauri::AppHandle) {
    app.exit(0);
}

pub(crate) fn request_graceful_quit(app: &tauri::AppHandle) {
    let already_quitting = app
        .try_state::<AppState>()
        .map(|s| s.quitting.swap(true, Ordering::SeqCst))
        .unwrap_or(false);
    if already_quitting {
        return;
    }

    if let Some(win) = app.get_webview_window("main") {
        let _ = win.emit("app:before-quit", ());
        let handle = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Some(state) = handle.try_state::<AppState>() {
                state.am_player.destroy(&handle).await;
            }
            tokio::time::sleep(std::time::Duration::from_millis(1800)).await;
            handle.exit(0);
        });
    } else {
        app.exit(0);
    }
}

#[tauri::command]
async fn ncm_listen_stats(state: State<'_, AppState>) -> Result<ListenStats, String> {
    state.ncm.listen_stats().await.map_err(|e| e.to_string())
}

// ==================== QQ Music Commands ====================

#[tauri::command]
async fn qq_open_web_login(app: tauri::AppHandle) -> Result<(), String> {
    build_web_login_window(
        &app,
        "qq-web-login",
        "https://y.qq.com/",
        "登录 QQ 音乐 — 登录后会自动同步",
        1020.0,
        720.0,
        QQ_COOKIE_DOMAINS,
        "打开 QQ 音乐登录窗口失败",
    )
    .await
}

#[tauri::command]
async fn qq_check_web_login(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<UserProfile>, String> {
    let Some(win) = app.get_webview_window("qq-web-login") else {
        return Ok(None);
    };

    let y_url: tauri::Url = "https://y.qq.com/"
        .parse()
        .map_err(|e| format!("无效 URL: {e}"))?;
    let u_url: tauri::Url = "https://u.y.qq.com/"
        .parse()
        .map_err(|e| format!("无效 URL: {e}"))?;

    let cookies = tokio::task::spawn_blocking(move || {
        let mut all = win.cookies_for_url(y_url).unwrap_or_default();
        if let Ok(extra) = win.cookies_for_url(u_url) {
            all.extend(extra);
        }
        all
    })
    .await
    .map_err(|e| e.to_string())?;

    let mut map = std::collections::HashMap::<String, String>::new();
    for c in cookies {
        let name = c.name().trim().to_string();
        let value = c.value().trim().to_string();
        if !name.is_empty() && !value.is_empty() {
            map.insert(name, value);
        }
    }

    if !has_qq_auth_cookies(&map) {
        return Ok(None);
    }

    let raw_cookie = map
        .iter()
        .map(|(k, v)| format!("{k}={v}"))
        .collect::<Vec<_>>()
        .join("; ");
    state.qq.import_cookie_string(&raw_cookie).await;
    match state.qq.account_info().await {
        Ok(Some(profile)) => {
            let exported = state.qq.export_cookies().await;
            let _ = state.storage.save_qq_cookies(&exported);
            if let Some(w) = app.get_webview_window("qq-web-login") {
                let _ = w.close();
            }
            Ok(Some(profile))
        }
        _ => Ok(None),
    }
}

#[tauri::command]
async fn qq_close_web_login(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("qq-web-login") {
        let _ = w.close();
    }
    Ok(())
}

#[tauri::command]
async fn qq_login_cookie(
    state: State<'_, AppState>,
    raw_cookie: String,
) -> Result<UserProfile, String> {
    state.qq.import_cookie_string(&raw_cookie).await;
    match state.qq.account_info().await {
        Ok(Some(profile)) => {
            let exported = state.qq.export_cookies().await;
            let _ = state.storage.save_qq_cookies(&exported);
            Ok(profile)
        }
        Ok(None) => {
            state.qq.clear_cookies().await;
            Err("Cookie 无效或已过期，请确认包含 uin（或 wxuin）和 qqmusic_key / qm_keyst".to_string())
        }
        Err(err) => {
            state.qq.clear_cookies().await;
            Err(err)
        }
    }
}

#[tauri::command]
async fn qq_logout(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.qq.clear_cookies().await;
    if let Some(w) = app.get_webview_window("qq-web-login") {
        let _ = w.close();
    }
    clear_webview_cookies_for_domains(&app, QQ_COOKIE_DOMAINS).await;
    state.storage.save_qq_cookies(&std::collections::HashMap::new())?;
    Ok(())
}

#[tauri::command]
async fn qq_account_info(state: State<'_, AppState>) -> Result<Option<UserProfile>, String> {
    state.qq.account_info().await
}

#[tauri::command]
async fn qq_user_playlists(state: State<'_, AppState>) -> Result<Vec<PlaylistSummary>, String> {
    state.qq.user_playlists().await
}

#[tauri::command]
async fn qq_playlist_detail(
    state: State<'_, AppState>,
    id: u64,
) -> Result<PlaylistDetail, String> {
    state.qq.playlist_detail(id).await
}

#[tauri::command]
async fn qq_playlist_subscribe(
    state: State<'_, AppState>,
    playlist_id: u64,
    subscribe: bool,
) -> Result<(), String> {
    state
        .qq
        .set_playlist_subscribed(playlist_id, subscribe)
        .await
}

#[tauri::command]
async fn qq_playlist_update(
    state: State<'_, AppState>,
    playlist_id: u64,
    name: String,
    description: String,
    cover_data_url: Option<String>,
) -> Result<Option<String>, String> {
    state
        .qq
        .update_playlist(playlist_id, &name, &description, cover_data_url.as_deref())
        .await
}

#[tauri::command]
async fn qq_playlist_reorder_tracks(
    state: State<'_, AppState>,
    playlist_id: u64,
    song_ids: Vec<u64>,
) -> Result<(), String> {
    state.qq.reorder_playlist(playlist_id, &song_ids).await
}

#[tauri::command]
async fn qq_playlist_remove_track(
    state: State<'_, AppState>,
    playlist_id: u64,
    song_id: u64,
) -> Result<(), String> {
    state.qq.remove_playlist_track(playlist_id, song_id).await
}

#[tauri::command]
async fn qq_playlist_delete(
    state: State<'_, AppState>,
    playlist_id: u64,
) -> Result<(), String> {
    state.qq.delete_playlist(playlist_id).await
}

#[tauri::command]
async fn qq_liked_mids(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    state.qq.liked_song_mids().await
}

#[tauri::command]
async fn qq_like_song(
    state: State<'_, AppState>,
    song_id: u64,
    song_mid: String,
    like: bool,
) -> Result<(), String> {
    state.qq.like_song(song_id, &song_mid, like).await
}

#[tauri::command]
async fn qq_search(
    state: State<'_, AppState>,
    keyword: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<SearchResult, String> {
    state
        .qq
        .search(&keyword, limit.unwrap_or(40), offset.unwrap_or(0))
        .await
}

#[tauri::command]
async fn qq_search_suggest(
    state: State<'_, AppState>,
    keyword: String,
) -> Result<SearchSuggestResult, String> {
    state.qq.search_suggest(&keyword).await
}

#[tauri::command]
async fn qq_lyric(
    state: State<'_, AppState>,
    song_id: u64,
    song_mid: String,
) -> Result<LyricData, String> {
    state.qq.lyric(song_id, &song_mid).await
}

#[tauri::command]
async fn qq_song_url(
    state: State<'_, AppState>,
    song_id: u64,
    song_mid: String,
    media_mid: Option<String>,
    level: String,
) -> Result<SongUrlData, String> {
    state
        .qq
        .song_url(song_id, &song_mid, media_mid.as_deref(), &level)
        .await
}

#[tauri::command]
async fn qq_artist_detail(
    state: State<'_, AppState>,
    mid: String,
) -> Result<ArtistDetail, String> {
    state.qq.artist_detail(&mid).await
}

#[tauri::command]
async fn qq_artist_albums(
    state: State<'_, AppState>,
    mid: String,
    offset: Option<u32>,
    limit: Option<u32>,
) -> Result<ArtistAlbumsPage, String> {
    state
        .qq
        .artist_albums(&mid, offset.unwrap_or(0), limit.unwrap_or(12))
        .await
}

#[tauri::command]
async fn qq_artist_songs(
    state: State<'_, AppState>,
    mid: String,
) -> Result<Vec<Track>, String> {
    state.qq.artist_songs(&mid).await
}

#[tauri::command]
async fn qq_album_detail(
    state: State<'_, AppState>,
    mid: String,
) -> Result<AlbumDetail, String> {
    state.qq.album_detail(&mid).await
}

// ==================== Apple Music Commands ====================

#[tauri::command]
async fn am_open_web_login(app: tauri::AppHandle) -> Result<(), String> {
    build_web_login_window(
        &app,
        "am-web-login",
        "https://music.apple.com/",
        "登录 Apple Music — 登录后点击同步",
        1080.0,
        740.0,
        AM_COOKIE_DOMAINS,
        "打开 Apple Music 登录窗口失败",
    )
    .await
}

#[tauri::command]
async fn am_check_web_login(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<AmAccountInfo>, String> {
    let Some(win) = app.get_webview_window("am-web-login") else {
        return Ok(None);
    };

    let target_url: tauri::Url = "https://music.apple.com/"
        .parse()
        .map_err(|e| format!("无效 URL: {e}"))?;

    // Must run off the main thread on Windows WebView2 to avoid deadlock.
    let cookies = tokio::task::spawn_blocking(move || win.cookies_for_url(target_url))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("读取 Apple Music 登录态失败: {e}"))?;

    let raw_token = cookies.into_iter().find_map(|c| {
        if c.name().trim().eq_ignore_ascii_case("media-user-token") {
            extract_media_user_token(c.value())
        } else {
            None
        }
    });

    let Some(token) = raw_token else {
        return Ok(None);
    };

    state.am.import_token(&token).await?;
    match state.am.account_info().await {
        Ok(Some(info)) => {
            if let Some(w) = app.get_webview_window("am-web-login") {
                let _ = w.close();
            }
            Ok(Some(info))
        }
        Ok(None) => Ok(None),
        Err(err) => Err(err),
    }
}

#[tauri::command]
async fn am_close_web_login(app: tauri::AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window("am-web-login") {
        let _ = w.close();
    }
    Ok(())
}

#[tauri::command]
async fn am_import_token(
    state: State<'_, AppState>,
    token: String,
) -> Result<AmAccountInfo, String> {
    state.am.import_token(&token).await?;
    match state.am.account_info().await {
        Ok(Some(info)) => Ok(info),
        Ok(None) => {
            let _ = state.am.clear_session().await;
            Err("media-user-token 无效或已过期，请重新从 music.apple.com 复制".to_string())
        }
        Err(err) => {
            let _ = state.am.clear_session().await;
            Err(err)
        }
    }
}

#[tauri::command]
async fn am_logout(app: tauri::AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.am_player.destroy(&app).await;
    if let Some(w) = app.get_webview_window("am-web-login") {
        let _ = w.close();
    }
    clear_webview_cookies_for_domains(&app, AM_COOKIE_DOMAINS).await;
    state.am.clear_session().await?;
    Ok(())
}

#[tauri::command]
async fn am_account_info(state: State<'_, AppState>) -> Result<Option<AmAccountInfo>, String> {
    state.am.account_info().await
}

#[tauri::command]
async fn am_user_playlists(state: State<'_, AppState>) -> Result<Vec<PlaylistSummary>, String> {
    state.am.user_playlists().await
}

#[tauri::command]
async fn am_playlist_detail(
    state: State<'_, AppState>,
    playlist_id: String,
) -> Result<PlaylistDetail, String> {
    state.am.playlist_detail(&playlist_id).await
}

#[tauri::command]
async fn am_playlist_subscribe(
    state: State<'_, AppState>,
    playlist_id: String,
    subscribe: bool,
) -> Result<(), String> {
    state
        .am
        .set_playlist_subscribed(&playlist_id, subscribe)
        .await
}

#[tauri::command]
async fn am_playlist_favorite(
    state: State<'_, AppState>,
    playlist_id: String,
    favorite: bool,
) -> Result<(), String> {
    state
        .am
        .set_playlist_favorite(&playlist_id, favorite)
        .await
}

#[tauri::command]
async fn am_playlist_update(
    state: State<'_, AppState>,
    playlist_id: String,
    name: String,
    description: String,
) -> Result<(), String> {
    state
        .am
        .update_playlist(&playlist_id, &name, &description)
        .await
}

#[tauri::command]
async fn am_playlist_reorder_tracks(
    state: State<'_, AppState>,
    playlist_id: String,
    track_ids: Vec<String>,
) -> Result<(), String> {
    state.am.reorder_playlist(&playlist_id, &track_ids).await
}

#[tauri::command]
async fn am_playlist_remove_track(
    state: State<'_, AppState>,
    playlist_id: String,
    track_id: String,
) -> Result<(), String> {
    state.am.remove_playlist_track(&playlist_id, &track_id).await
}

#[tauri::command]
async fn am_playlist_delete(
    state: State<'_, AppState>,
    playlist_id: String,
) -> Result<(), String> {
    state.am.delete_playlist(&playlist_id).await
}

#[tauri::command]
async fn am_liked_ids(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    state.am.liked_ids().await
}

#[tauri::command]
async fn am_like_song(
    state: State<'_, AppState>,
    song_id: String,
    like: bool,
) -> Result<(), String> {
    state.am.like_song(&song_id, like).await
}

#[tauri::command]
async fn am_search(
    state: State<'_, AppState>,
    keywords: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<SearchResult, String> {
    state
        .am
        .search(&keywords, limit.unwrap_or(25), offset.unwrap_or(0))
        .await
}

#[tauri::command]
async fn am_search_suggest(
    state: State<'_, AppState>,
    keywords: String,
) -> Result<SearchSuggestResult, String> {
    state.am.search_suggest(&keywords).await
}

#[tauri::command]
async fn am_album_detail(
    state: State<'_, AppState>,
    album_id: String,
) -> Result<AlbumDetail, String> {
    state.am.album_detail(&album_id).await
}

#[tauri::command]
async fn am_artist_detail(
    state: State<'_, AppState>,
    artist_id: String,
) -> Result<ArtistDetail, String> {
    state.am.artist_detail(&artist_id).await
}

#[tauri::command]
async fn am_artist_albums(
    state: State<'_, AppState>,
    artist_id: String,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<ArtistAlbumsPage, String> {
    state
        .am
        .artist_albums(&artist_id, limit.unwrap_or(25), offset.unwrap_or(0))
        .await
}

#[tauri::command]
async fn am_library_albums(
    state: State<'_, AppState>,
    limit: Option<u32>,
    offset: Option<u32>,
) -> Result<ArtistAlbumsPage, String> {
    state
        .am
        .library_albums(limit.unwrap_or(50), offset.unwrap_or(0))
        .await
}

#[tauri::command]
async fn am_lyrics(state: State<'_, AppState>, song_id: String) -> Result<LyricData, String> {
    state.am.lyrics(&song_id).await
}

#[tauri::command]
fn updater_is_configured(app: tauri::AppHandle) -> bool {
    app.config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_max_level(tracing::Level::INFO)
        .try_init();

    // Register AppUserModelID before creating windows / WebView2 / SMTC so Windows 11
    // displays "Encore" instead of "Unknown App" / "未知应用" in the SMTC flyout.
    smtc::register_process_app_identity(None);

    tauri::Builder::default()
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            // 仅在配置了有效签名公钥时挂载官方更新插件；未配置密钥前不影响本地开发与启动。
            let has_updater_pubkey = app
                .config()
                .plugins
                .0
                .get("updater")
                .and_then(|v| v.get("pubkey"))
                .and_then(|v| v.as_str())
                .map(|s| !s.trim().is_empty())
                .unwrap_or(false);
            if has_updater_pubkey {
                app.handle()
                    .plugin(tauri_plugin_updater::Builder::new().build())?;
            }
            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("encore"));
            let _ = std::fs::create_dir_all(&data_dir);
            let app_icon_path = data_dir.join("app-icon.ico");
            let icon_bytes = include_bytes!("../icons/icon.ico");
            let needs_icon_write = std::fs::metadata(&app_icon_path)
                .map(|m| m.len() != icon_bytes.len() as u64)
                .unwrap_or(true);
            if needs_icon_write {
                let _ = std::fs::write(&app_icon_path, icon_bytes);
            }
            smtc::update_app_identity_icon(&app_icon_path);
            let storage = Arc::new(Storage::new(data_dir));
            let cookies = storage.load_cookies();
            let device_id = storage
                .load_or_create_device_id(cookies.get("deviceId").map(String::as_str));
            let settings = storage.load_settings();
            let karaoke_runtime_dir =
                storage.resolve_karaoke_runtime_dir(&settings.karaoke_model_dir);
            let karaoke_cache_dir = crate::karaoke::runtime::current_karaoke_cache_dir();
            tracing::info!(
                path = %karaoke_cache_dir.display(),
                "karaoke accompaniment cache directory"
            );
            let cache = Arc::new(AudioCache::new_with_karaoke_dir(
                storage.audio_cache_dir(),
                karaoke_cache_dir,
                settings.max_cache_mb,
            ));
            cache.migrate_karaoke_stems_from(&storage.karaoke_runtime_dir().join("karaoke-cache"));
            cache.migrate_karaoke_stems_from(&karaoke_runtime_dir.join("karaoke-cache"));
            let ncm = NcmClient::new_with_device_id(cookies, Some(device_id));
            let qq = QqClient::new(storage.load_qq_cookies());
            let am = AmClient::new(storage.load_am_session(), storage.clone());
            let am_player = Arc::new(AmPlayerBridge::new());

            let local_library = Arc::new(LocalLibrary::new(
                storage.local_library_path(),
                storage.local_cover_dir(),
            ));
            let custom_covers_dir = storage.custom_covers_dir();
            let cover_enrich = Arc::new(CoverEnrichService::new(storage.clone()));
            cover_enrich.set_auto_enabled(settings.cover_enrich_mode != "off");
            let in_flight = new_in_flight_downloads();
            let karaoke = Arc::new(KaraokeManager::new(
                karaoke_runtime_dir,
                cache.clone(),
                in_flight.clone(),
                local_library.clone(),
                ncm.clone(),
                qq.clone(),
            ));

            let (proxy_port, proxy_token) = tauri::async_runtime::block_on(start_audio_proxy(
                ncm.clone(),
                cache.clone(),
                local_library.clone(),
                in_flight.clone(),
                custom_covers_dir.clone(),
            ))
            .expect("failed to start local audio proxy");

            let rt_handle = tauri::async_runtime::handle().inner().clone();
            let resolver = Arc::new(MultiSourceUrlResolver::new(ncm.clone(), qq.clone()));
            let audio_engine = Arc::new(
                AudioEngine::with_resolver(
                    cache.clone(),
                    local_library.clone(),
                    in_flight.clone(),
                    resolver,
                    rt_handle.clone(),
                    Arc::new(TauriEventSink::new(app.handle().clone())),
                )
                .expect("failed to start native audio engine"),
            );

            let smtc = Arc::new(SmtcController::new(
                app.handle(),
                local_library.clone(),
                ncm.clone(),
                custom_covers_dir,
                rt_handle.clone(),
            ));

            let bpm_cache = storage.load_bpm_cache();

            let close_to_tray_initial = settings.close_to_tray;
            app.manage(AppState {
                ncm,
                qq,
                am,
                am_player,
                cache,
                in_flight,
                local_library,
                karaoke,
                cover_enrich,
                audio_engine,
                smtc,
                proxy_port,
                proxy_token,
                storage,
                settings: RwLock::new(settings),
                close_to_tray: AtomicBool::new(close_to_tray_initial),
                bpm_cache: RwLock::new(bpm_cache),
                quitting: AtomicBool::new(false),
            });

            tray::setup_tray(app)?;
            #[cfg(windows)]
            taskbar::setup_taskbar(app);
            #[cfg(windows)]
            window_backdrop::setup(app);
            Ok(())
        })
        .on_window_event({
            let last_visible = Arc::new(AtomicBool::new(true));
            let last_maximized = Arc::new(AtomicBool::new(false));
            let last_fullscreen = Arc::new(AtomicBool::new(false));
            move |window, event| {
                if window.label() != "main" {
                    return;
                }
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        let close_to_tray = window
                            .app_handle()
                            .try_state::<AppState>()
                            .map(|s| s.close_to_tray.load(Ordering::Acquire))
                            .unwrap_or(true);
                        if close_to_tray {
                            api.prevent_close();
                            if last_visible.swap(false, Ordering::SeqCst) {
                                let _ = window.emit("window:visibility", false);
                            }
                            let _ = window.hide();
                        } else {
                            let quitting = window
                                .app_handle()
                                .try_state::<AppState>()
                                .map(|s| s.quitting.load(Ordering::SeqCst))
                                .unwrap_or(false);
                            if !quitting {
                                api.prevent_close();
                                request_graceful_quit(window.app_handle());
                            }
                        }
                    }
                    WindowEvent::Resized(_) => {
                        let is_minimized = window.is_minimized().unwrap_or(false);
                        let is_visible = window.is_visible().unwrap_or(true);
                        let active = is_visible && !is_minimized;
                        let active_changed =
                            last_visible.swap(active, Ordering::SeqCst) != active;
                        if active_changed {
                            let _ = window.emit("window:visibility", active);
                        }

                        let is_maximized = window.is_maximized().unwrap_or(false);
                        let is_fullscreen = window.is_fullscreen().unwrap_or(false);
                        let max_changed =
                            last_maximized.swap(is_maximized, Ordering::SeqCst) != is_maximized;
                        let fs_changed =
                            last_fullscreen.swap(is_fullscreen, Ordering::SeqCst) != is_fullscreen;
                        if max_changed || fs_changed {
                            let _ = window.emit(
                                "window:state",
                                serde_json::json!({
                                    "maximized": is_maximized,
                                    "fullscreen": is_fullscreen,
                                }),
                            );
                        }

                        // Fullscreen / maximize / restore rebuild the non-client
                        // frame, which drops the window's DWM transparency and
                        // turns the rounded app corners into black squares.
                        // Plain drag-resizes do not rebuild the non-client frame,
                        // so only re-apply DWM state on actual state transitions.
                        #[cfg(windows)]
                        if active_changed || max_changed || fs_changed {
                            window_backdrop::schedule(window.app_handle().clone());
                        }
                    }
                    WindowEvent::ScaleFactorChanged { .. } => {
                        #[cfg(windows)]
                        window_backdrop::schedule(window.app_handle().clone());
                    }
                    WindowEvent::Focused(true) => {
                        let is_minimized = window.is_minimized().unwrap_or(false);
                        let active = !is_minimized;
                        if active && !last_visible.swap(true, Ordering::SeqCst) {
                            let _ = window.emit("window:visibility", true);
                        }
                    }
                    _ => {}
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_proxy_port,
            get_proxy_token,
            get_settings,
            save_settings,
            get_playback_state,
            save_playback_state,
            get_cache_stats,
            clear_audio_cache,
            audio_load_track,
            audio_set_next,
            audio_play,
            audio_pause,
            audio_seek,
            audio_set_volume,
            audio_stop,
            audio_set_karaoke,
            audio_set_karaoke_vocal_level,
            audio_set_visualizer_active,
            karaoke_status,
            karaoke_start,
            karaoke_cancel,
            karaoke_release_session,
            get_local_library,
            pick_folder,
            pick_local_music_folder,
            scan_local_music,
            local_lyric,
            get_track_bpm,
            ncm_qr_key,
            ncm_qr_check,
            ncm_open_web_login,
            ncm_check_web_login,
            ncm_close_web_login,
            ncm_login_cookie,
            ncm_logout,
            ncm_account_info,
            ncm_user_playlists,
            ncm_playlist_detail,
            ncm_daily_songs,
            ncm_recommend_playlists,
            ncm_personal_fm,
            ncm_fm_trash,
            ncm_liked_ids,
            ncm_like_song,
            ncm_playlist_track_ids,
            ncm_collected_album_origins,
            ncm_playlist_add_track,
            ncm_playlist_add_tracks,
            ncm_playlist_remove_track,
            ncm_playlist_reorder_tracks,
            ncm_playlist_create,
            ncm_playlist_update,
            ncm_playlist_delete,
            ncm_playlist_subscribe,
            ncm_playlist_set_cover,
            ncm_search,
            ncm_search_suggest,
            ncm_lyric,
            ncm_song_url,
            ncm_artist_detail,
            ncm_artist_albums,
            ncm_artist_songs,
            ncm_album_detail,
            ncm_album_subscribe,
            ncm_sync_sub_albums,
            get_cover_overrides,
            get_album_cover_override_info,
            auto_enrich_ncm_album,
            search_album_cover_candidates,
            set_album_cover_override,
            pick_and_set_local_album_cover,
            reset_album_cover_override,
            clear_auto_cover_cache,
            get_album_wall_state,
            save_album_wall_state,
            export_album_cover,
            open_exported_covers_dir,
            reveal_in_explorer,
            ncm_report_start_play,
            ncm_report_play,
            ncm_listen_stats,
            qq_open_web_login,
            qq_check_web_login,
            qq_close_web_login,
            qq_login_cookie,
            qq_logout,
            qq_account_info,
            qq_user_playlists,
            qq_playlist_detail,
            qq_playlist_subscribe,
            qq_playlist_update,
            qq_playlist_reorder_tracks,
            qq_playlist_remove_track,
            qq_playlist_delete,
            qq_liked_mids,
            qq_like_song,
            qq_search,
            qq_search_suggest,
            qq_lyric,
            qq_song_url,
            qq_artist_detail,
            qq_artist_albums,
            qq_artist_songs,
            qq_album_detail,
            am_open_web_login,
            am_check_web_login,
            am_close_web_login,
            am_import_token,
            am_logout,
            am_account_info,
            am_user_playlists,
            am_playlist_detail,
            am_playlist_subscribe,
            am_playlist_favorite,
            am_playlist_update,
            am_playlist_reorder_tracks,
            am_playlist_remove_track,
            am_playlist_delete,
            am_liked_ids,
            am_like_song,
            am_search,
            am_search_suggest,
            am_album_detail,
            am_artist_detail,
            am_artist_albums,
            am_library_albums,
            am_lyrics,
            am_player_probe_drm,
            am_player_init,
            am_player_load,
            am_player_play,
            am_player_pause,
            am_player_seek,
            am_player_set_volume,
            am_player_stop,
            am_player_destroy,
            updater_is_configured,
            app_ready_to_quit,
            set_taskbar_playing,
            set_taskbar_cover,
            smtc_set_metadata,
            smtc_sync_playback,
            set_locale,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Encore");
}
