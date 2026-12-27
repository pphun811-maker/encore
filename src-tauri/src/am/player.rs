use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
#[cfg(windows)]
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::ncm::models::AmDrmStatus;
use crate::state::AppState;

pub const AM_PLAYER_WINDOW_LABEL: &str = "am-player";
/// Reclaim the hidden Apple Music WebView2 + DRM process after staying unused
/// for 90 seconds (e.g. after switching back to NetEase / QQ / Local playback).
#[cfg(windows)]
const AM_IDLE_DESTROY_DELAY: Duration = Duration::from_secs(90);
#[cfg(windows)]
const AM_PLAYER_URL: &str = "https://music.apple.com/__encore_player";
#[cfg(windows)]
const AM_PLAYER_FILTER: &str = "https://music.apple.com/__encore_player*";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmClockEvent {
    pub track_nonce: u64,
    pub position_sec: f64,
    pub duration_sec: f64,
    pub is_playing: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmStateEvent {
    pub track_nonce: u64,
    pub buffering: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AmEndedEvent {
    pub track_nonce: u64,
    pub duration_sec: f64,
}

#[cfg(windows)]
#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum BridgeIncomingMessage {
    Boot,
    Ready {
        supported: bool,
        #[serde(rename = "keySystem", default)]
        key_system: String,
        widevine: bool,
        playready: bool,
        authorized: bool,
        #[serde(default)]
        storefront: String,
        #[serde(default)]
        error: Option<String>,
    },
    Probe {
        supported: bool,
        #[serde(rename = "keySystem", default)]
        key_system: String,
        widevine: bool,
        playready: bool,
        authorized: bool,
        #[serde(default)]
        storefront: String,
        #[serde(default)]
        error: Option<String>,
    },
    Clock {
        #[serde(rename = "trackNonce")]
        track_nonce: u64,
        #[serde(rename = "positionSec")]
        position_sec: f64,
        #[serde(rename = "durationSec")]
        duration_sec: f64,
        #[serde(rename = "isPlaying")]
        is_playing: bool,
    },
    State {
        #[serde(rename = "trackNonce")]
        track_nonce: u64,
        buffering: bool,
        #[serde(default)]
        error: Option<String>,
    },
    Ended {
        #[serde(rename = "trackNonce")]
        track_nonce: u64,
        #[serde(rename = "durationSec")]
        duration_sec: f64,
    },
}

#[derive(Debug, Clone)]
struct SessionSnapshot {
    dev_token: String,
    media_user_token: Option<String>,
    storefront: String,
}

pub struct AmPlayerBridge {
    op_lock: tokio::sync::Mutex<()>,
    active: AtomicBool,
    initialized: AtomicBool,
    page_loaded: AtomicBool,
    boot_waiter: Mutex<Option<tokio::sync::oneshot::Sender<()>>>,
    ready_waiter: Mutex<Option<tokio::sync::oneshot::Sender<AmDrmStatus>>>,
    probe_waiter: Mutex<Option<tokio::sync::oneshot::Sender<AmDrmStatus>>>,
    last_track_nonce: AtomicU64,
    idle_destroy_gen: AtomicU64,
    last_drm: Mutex<Option<AmDrmStatus>>,
    last_session: Mutex<Option<SessionSnapshot>>,
    volume_state: Mutex<(f64, bool)>,
}

impl Default for AmPlayerBridge {
    fn default() -> Self {
        Self::new()
    }
}

impl AmPlayerBridge {
    pub fn new() -> Self {
        Self {
            op_lock: tokio::sync::Mutex::new(()),
            active: AtomicBool::new(false),
            initialized: AtomicBool::new(false),
            page_loaded: AtomicBool::new(false),
            boot_waiter: Mutex::new(None),
            ready_waiter: Mutex::new(None),
            probe_waiter: Mutex::new(None),
            last_track_nonce: AtomicU64::new(0),
            idle_destroy_gen: AtomicU64::new(0),
            last_drm: Mutex::new(None),
            last_session: Mutex::new(None),
            volume_state: Mutex::new((0.8, false)),
        }
    }

    pub fn is_active(&self) -> bool {
        self.active.load(Ordering::Acquire)
    }

    fn reset_runtime_flags(&self) {
        self.active.store(false, Ordering::Release);
        self.initialized.store(false, Ordering::Release);
        self.page_loaded.store(false, Ordering::Release);
        self.last_track_nonce.store(0, Ordering::Release);
        if let Ok(mut g) = self.boot_waiter.lock() {
            let _ = g.take();
        }
        if let Ok(mut g) = self.ready_waiter.lock() {
            let _ = g.take();
        }
        if let Ok(mut g) = self.probe_waiter.lock() {
            let _ = g.take();
        }
        if let Ok(mut g) = self.last_drm.lock() {
            *g = None;
        }
        if let Ok(mut g) = self.last_session.lock() {
            *g = None;
        }
    }

    #[cfg(windows)]
    fn handle_incoming(&self, app: &AppHandle, raw: &str) {
        let Ok(msg) = serde_json::from_str::<BridgeIncomingMessage>(raw) else {
            tracing::debug!("am-player: ignoring unrecognized bridge message");
            return;
        };

        match msg {
            BridgeIncomingMessage::Boot => {
                self.page_loaded.store(true, Ordering::Release);
                if let Ok(mut g) = self.boot_waiter.lock() {
                    if let Some(tx) = g.take() {
                        let _ = tx.send(());
                    }
                }
            }
            BridgeIncomingMessage::Ready {
                supported,
                key_system,
                widevine,
                playready,
                authorized,
                storefront,
                error,
            } => {
                let status = AmDrmStatus {
                    supported,
                    key_system,
                    widevine,
                    playready,
                    authorized,
                    storefront,
                    error,
                };
                if let Ok(mut g) = self.last_drm.lock() {
                    *g = Some(status.clone());
                }
                self.initialized
                    .store(status.error.is_none(), Ordering::Release);
                if let Ok(mut g) = self.ready_waiter.lock() {
                    if let Some(tx) = g.take() {
                        let _ = tx.send(status.clone());
                    }
                }
                let _ = app.emit_to("main", "am:ready", status);
            }
            BridgeIncomingMessage::Probe {
                supported,
                key_system,
                widevine,
                playready,
                authorized,
                storefront,
                error,
            } => {
                let status = AmDrmStatus {
                    supported,
                    key_system,
                    widevine,
                    playready,
                    authorized,
                    storefront,
                    error,
                };
                if let Ok(mut g) = self.probe_waiter.lock() {
                    if let Some(tx) = g.take() {
                        let _ = tx.send(status.clone());
                    }
                }
                let _ = app.emit_to("main", "am:ready", status);
            }
            BridgeIncomingMessage::Clock {
                track_nonce,
                position_sec,
                duration_sec,
                is_playing,
            } => {
                if !self.active.load(Ordering::Acquire) {
                    return;
                }
                let expected = self.last_track_nonce.load(Ordering::Acquire);
                if expected != 0 && track_nonce != expected {
                    return;
                }
                let event = AmClockEvent {
                    track_nonce,
                    position_sec: position_sec.max(0.0),
                    duration_sec: if duration_sec.is_finite() && duration_sec > 0.0 {
                        duration_sec
                    } else {
                        0.0
                    },
                    is_playing,
                };
                if let Some(state) = app.try_state::<AppState>() {
                    state.smtc.set_playing(event.is_playing);
                    state
                        .smtc
                        .sync_clock(event.position_sec, event.duration_sec, event.is_playing);
                }
                let _ = app.emit_to("main", "am:clock", event);
            }
            BridgeIncomingMessage::State {
                track_nonce,
                buffering,
                error,
            } => {
                if !self.active.load(Ordering::Acquire) && track_nonce != 0 {
                    return;
                }
                let expected = self.last_track_nonce.load(Ordering::Acquire);
                if expected != 0 && track_nonce != 0 && track_nonce != expected {
                    return;
                }
                let event = AmStateEvent {
                    track_nonce,
                    buffering,
                    error,
                };
                let _ = app.emit_to("main", "am:state", event);
            }
            BridgeIncomingMessage::Ended {
                track_nonce,
                duration_sec,
            } => {
                if !self.active.load(Ordering::Acquire) {
                    return;
                }
                let expected = self.last_track_nonce.load(Ordering::Acquire);
                if expected != 0 && track_nonce != expected {
                    return;
                }
                let event = AmEndedEvent {
                    track_nonce,
                    duration_sec: if duration_sec.is_finite() && duration_sec > 0.0 {
                        duration_sec
                    } else {
                        0.0
                    },
                };
                let _ = app.emit_to("main", "am:ended", event);
            }
        }
    }

    #[cfg(windows)]
    async fn ensure_window(
        &self,
        app: &AppHandle,
        media_user_token: Option<String>,
    ) -> Result<tauri::WebviewWindow, String> {
        if let Some(existing) = app.get_webview_window(AM_PLAYER_WINDOW_LABEL) {
            if !self.page_loaded.load(Ordering::Acquire) {
                let (boot_tx, boot_rx) = tokio::sync::oneshot::channel();
                if let Ok(mut g) = self.boot_waiter.lock() {
                    *g = Some(boot_tx);
                }
                if !self.page_loaded.load(Ordering::Acquire) {
                    let _ = tokio::time::timeout(Duration::from_secs(12), boot_rx).await;
                } else if let Ok(mut g) = self.boot_waiter.lock() {
                    let _ = g.take();
                }
            }
            return Ok(existing);
        }

        self.page_loaded.store(false, Ordering::Release);
        let blank_url: tauri::Url = "about:blank"
            .parse()
            .map_err(|e| format!("无效内部 URL: {e}"))?;

        let mut builder = WebviewWindowBuilder::new(
            app,
            AM_PLAYER_WINDOW_LABEL,
            WebviewUrl::External(blank_url),
        )
        .title("Encore Apple Music Bridge")
        .inner_size(16.0, 16.0)
        .visible(false)
        .skip_taskbar(true)
        .decorations(false)
        .focused(false);

        // Match the main window's WebView2 browser args so Windows does not reject
        // creating a second webview in the shared user data directory with 0x8007139F.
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

        let win = builder
            .build()
            .map_err(|e| format!("创建 Apple Music 播放桥窗口失败: {e}"))?;

        let (tx, rx) = tokio::sync::oneshot::channel::<Result<(), String>>();
        let tx = Arc::new(Mutex::new(Some(tx)));
        let tx_hook = tx.clone();
        let app_msg = app.clone();
        let token_for_cookie = media_user_token;

        win.with_webview(move |platform_webview| {
            let res = unsafe {
                setup_webview2_bridge(platform_webview.controller(), app_msg, token_for_cookie)
            };
            if let Ok(mut slot) = tx_hook.lock() {
                if let Some(sender) = slot.take() {
                    let _ = sender.send(res);
                }
            }
        })
        .map_err(|e| format!("访问 WebView2 实例失败: {e}"))?;

        match tokio::time::timeout(Duration::from_secs(10), rx).await {
            Ok(Ok(Ok(()))) => {}
            Ok(Ok(Err(err))) => {
                let _ = win.close();
                return Err(err);
            }
            Ok(Err(_)) => {
                let _ = win.close();
                return Err("WebView2 初始化回调异常中断".to_string());
            }
            Err(_) => {
                let _ = win.close();
                return Err("WebView2 初始化超时".to_string());
            }
        }

        let target_url: tauri::Url = AM_PLAYER_URL
            .parse()
            .map_err(|e| format!("无效 Apple Music 桥地址: {e}"))?;
        let (boot_tx, boot_rx) = tokio::sync::oneshot::channel();
        if let Ok(mut g) = self.boot_waiter.lock() {
            *g = Some(boot_tx);
        }
        win.navigate(target_url)
            .map_err(|e| format!("加载 Apple Music 播放桥失败: {e}"))?;

        if !self.page_loaded.load(Ordering::Acquire) {
            match tokio::time::timeout(Duration::from_secs(12), boot_rx).await {
                Ok(Ok(())) => {}
                Ok(Err(_)) => return Err("Apple Music 播放桥启动等待被中断".to_string()),
                Err(_) => return Err("Apple Music 播放桥脚本启动超时".to_string()),
            }
        } else if let Ok(mut g) = self.boot_waiter.lock() {
            let _ = g.take();
        }

        Ok(win)
    }

    #[cfg(windows)]
    async fn sync_cookie_on_window(
        &self,
        win: &tauri::WebviewWindow,
        media_user_token: Option<String>,
    ) {
        let (tx, rx) = tokio::sync::oneshot::channel::<()>();
        let tx = Arc::new(Mutex::new(Some(tx)));
        let _ = win.with_webview(move |platform_webview| {
            unsafe {
                use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_2;
                use windows::core::Interface;
                if let Ok(webview) = platform_webview.controller().CoreWebView2() {
                    if let Ok(w2) = webview.cast::<ICoreWebView2_2>() {
                        if let Ok(cm) = w2.CookieManager() {
                            apply_mut_cookie(&cm, media_user_token.as_deref());
                        }
                    }
                }
            }
            if let Ok(mut slot) = tx.lock() {
                if let Some(sender) = slot.take() {
                    let _ = sender.send(());
                }
            }
        });
        let _ = tokio::time::timeout(Duration::from_secs(3), rx).await;
    }

    #[cfg(windows)]
    fn eval_cmd(win: &tauri::WebviewWindow, cmd: &serde_json::Value) -> Result<(), String> {
        let cmd_json = serde_json::to_string(cmd).map_err(|e| e.to_string())?;
        let mut js_arg = serde_json::to_string(&cmd_json).map_err(|e| e.to_string())?;
        if js_arg.contains('\u{2028}') {
            js_arg = js_arg.replace('\u{2028}', "\\u2028");
        }
        if js_arg.contains('\u{2029}') {
            js_arg = js_arg.replace('\u{2029}', "\\u2029");
        }
        let script = format!("window.__encoreAmCmd && window.__encoreAmCmd({js_arg});");
        win.eval(&script)
            .map_err(|e| format!("发送 Apple Music 播放指令失败: {e}"))
    }

    #[cfg(windows)]
    async fn init_locked(
        &self,
        app: &AppHandle,
        state: &AppState,
        force: bool,
    ) -> Result<AmDrmStatus, String> {
        let dev_token = state.am.ensure_dev_token().await?;
        let media_user_token = state.am.media_user_token().await;
        let storefront = state.am.storefront().await;

        let same_session = self
            .last_session
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .map(|prev| {
                prev.dev_token == dev_token
                    && prev.media_user_token == media_user_token
                    && prev.storefront == storefront
            })
            .unwrap_or(false);

        if !force && same_session && self.initialized.load(Ordering::Acquire) {
            if app.get_webview_window(AM_PLAYER_WINDOW_LABEL).is_some() {
                if let Some(cached) = self.last_drm.lock().ok().and_then(|g| g.clone()) {
                    return Ok(cached);
                }
            }
        }

        let win = self.ensure_window(app, media_user_token.clone()).await?;
        self.sync_cookie_on_window(&win, media_user_token.clone())
            .await;

        let (volume, muted) = self
            .volume_state
            .lock()
            .ok()
            .map(|g| *g)
            .unwrap_or((0.8, false));

        let (ready_tx, ready_rx) = tokio::sync::oneshot::channel();
        if let Ok(mut g) = self.ready_waiter.lock() {
            *g = Some(ready_tx);
        }
        let cmd = serde_json::json!({
            "type": "init",
            "developerToken": dev_token,
            "mediaUserToken": media_user_token,
            "storefront": storefront,
            "volume": volume,
            "muted": muted,
        });
        if let Err(err) = Self::eval_cmd(&win, &cmd) {
            if let Ok(mut g) = self.ready_waiter.lock() {
                let _ = g.take();
            }
            return Err(err);
        }

        let status = match tokio::time::timeout(Duration::from_secs(20), ready_rx).await {
            Ok(Ok(s)) => s,
            Ok(Err(_)) => return Err("Apple Music DRM 初始化等待被中断".to_string()),
            Err(_) => return Err("Apple Music MusicKit 初始化超时".to_string()),
        };

        if let Ok(mut g) = self.last_session.lock() {
            *g = Some(SessionSnapshot {
                dev_token,
                media_user_token,
                storefront,
            });
        }
        Ok(status)
    }

    pub async fn probe_drm(&self, app: &AppHandle, state: &AppState) -> Result<AmDrmStatus, String> {
        #[cfg(windows)]
        {
            let _guard = self.op_lock.lock().await;
            let media_user_token = state.am.media_user_token().await;
            let storefront = state.am.storefront().await;
            let win = self.ensure_window(app, media_user_token).await?;
            let (probe_tx, probe_rx) = tokio::sync::oneshot::channel();
            if let Ok(mut g) = self.probe_waiter.lock() {
                *g = Some(probe_tx);
            }
            let cmd = serde_json::json!({
                "type": "probe",
                "storefront": storefront,
            });
            if let Err(err) = Self::eval_cmd(&win, &cmd) {
                if let Ok(mut g) = self.probe_waiter.lock() {
                    let _ = g.take();
                }
                return Err(err);
            }
            match tokio::time::timeout(Duration::from_secs(10), probe_rx).await {
                Ok(Ok(s)) => Ok(s),
                Ok(Err(_)) => Err("Apple Music DRM 探测等待被中断".to_string()),
                Err(_) => Err("Apple Music DRM 探测超时".to_string()),
            }
        }
        #[cfg(not(windows))]
        {
            let _ = (app, state);
            Ok(AmDrmStatus {
                supported: false,
                key_system: String::new(),
                widevine: false,
                playready: false,
                authorized: false,
                storefront: "us".to_string(),
                error: Some("Apple Music 播放桥仅支持 Windows WebView2".to_string()),
            })
        }
    }

    pub async fn init(&self, app: &AppHandle, state: &AppState) -> Result<AmDrmStatus, String> {
        self.idle_destroy_gen.fetch_add(1, Ordering::SeqCst);
        #[cfg(windows)]
        {
            let _guard = self.op_lock.lock().await;
            self.init_locked(app, state, false).await
        }
        #[cfg(not(windows))]
        {
            let _ = (app, state);
            Err("Apple Music 播放桥仅支持 Windows WebView2".to_string())
        }
    }

    pub async fn load(
        &self,
        app: &AppHandle,
        state: &AppState,
        track_nonce: u64,
        song_id: String,
        catalog_id: Option<String>,
        start_sec: f64,
        auto_play: bool,
    ) -> Result<(), String> {
        self.idle_destroy_gen.fetch_add(1, Ordering::SeqCst);
        #[cfg(windows)]
        {
            let _guard = self.op_lock.lock().await;
            let status = self.init_locked(app, state, false).await?;
            if let Some(err) = status.error {
                return Err(err);
            }
            if !status.supported {
                return Err("当前 WebView2 环境不支持 Widevine 或 PlayReady DRM".to_string());
            }
            let Some(win) = app.get_webview_window(AM_PLAYER_WINDOW_LABEL) else {
                return Err("Apple Music 播放桥窗口未就绪".to_string());
            };
            let (volume, muted) = self
                .volume_state
                .lock()
                .ok()
                .map(|g| *g)
                .unwrap_or((0.8, false));
            self.last_track_nonce.store(track_nonce, Ordering::Release);
            self.active.store(true, Ordering::Release);
            let cmd = serde_json::json!({
                "type": "load",
                "trackNonce": track_nonce,
                "songId": song_id,
                "catalogId": catalog_id,
                "startSec": start_sec.max(0.0),
                "autoPlay": auto_play,
                "volume": volume,
                "muted": muted,
            });
            Self::eval_cmd(&win, &cmd)
        }
        #[cfg(not(windows))]
        {
            let _ = (app, state, track_nonce, song_id, catalog_id, start_sec, auto_play);
            Err("Apple Music 播放桥仅支持 Windows WebView2".to_string())
        }
    }

    pub async fn play(&self, app: &AppHandle) -> Result<(), String> {
        self.idle_destroy_gen.fetch_add(1, Ordering::SeqCst);
        #[cfg(windows)]
        {
            let Some(win) = app.get_webview_window(AM_PLAYER_WINDOW_LABEL) else {
                return Err("Apple Music 播放桥未初始化".to_string());
            };
            self.active.store(true, Ordering::Release);
            Self::eval_cmd(&win, &serde_json::json!({ "type": "play" }))
        }
        #[cfg(not(windows))]
        {
            let _ = app;
            Err("Apple Music 播放桥仅支持 Windows WebView2".to_string())
        }
    }

    pub async fn pause(&self, app: &AppHandle) -> Result<(), String> {
        #[cfg(windows)]
        {
            if let Some(win) = app.get_webview_window(AM_PLAYER_WINDOW_LABEL) {
                Self::eval_cmd(&win, &serde_json::json!({ "type": "pause" }))?;
            }
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let _ = app;
            Ok(())
        }
    }

    pub async fn seek(&self, app: &AppHandle, position_sec: f64) -> Result<(), String> {
        #[cfg(windows)]
        {
            if let Some(win) = app.get_webview_window(AM_PLAYER_WINDOW_LABEL) {
                Self::eval_cmd(
                    &win,
                    &serde_json::json!({
                        "type": "seek",
                        "positionSec": position_sec.max(0.0),
                    }),
                )?;
            }
            Ok(())
        }
        #[cfg(not(windows))]
        {
            let _ = (app, position_sec);
            Ok(())
        }
    }

    pub async fn set_volume(&self, app: &AppHandle, volume: f64, muted: bool) -> Result<(), String> {
        let clamped = if volume.is_finite() {
            volume.clamp(0.0, 1.0)
        } else {
            0.0
        };
        if let Ok(mut g) = self.volume_state.lock() {
            *g = (clamped, muted);
        }
        #[cfg(windows)]
        {
            // Never lazy-spawn the hidden WebView2 just to update volume.
            if let Some(win) = app.get_webview_window(AM_PLAYER_WINDOW_LABEL) {
                let _ = Self::eval_cmd(
                    &win,
                    &serde_json::json!({
                        "type": "volume",
                        "volume": clamped,
                        "muted": muted,
                    }),
                );
            }
        }
        #[cfg(not(windows))]
        let _ = app;
        Ok(())
    }

    pub async fn stop(&self, app: &AppHandle) -> Result<(), String> {
        self.active.store(false, Ordering::Release);
        self.last_track_nonce.store(0, Ordering::Release);
        let gen = self.idle_destroy_gen.fetch_add(1, Ordering::SeqCst) + 1;
        #[cfg(windows)]
        {
            if let Some(win) = app.get_webview_window(AM_PLAYER_WINDOW_LABEL) {
                let _ = Self::eval_cmd(&win, &serde_json::json!({ "type": "stop" }));
                let app_handle = app.clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(AM_IDLE_DESTROY_DELAY).await;
                    if let Some(state) = app_handle.try_state::<AppState>() {
                        if state.am_player.idle_destroy_gen.load(Ordering::SeqCst) == gen
                            && !state.am_player.active.load(Ordering::Acquire)
                        {
                            tracing::info!("am-player: reclaiming idle hidden WebView2 bridge");
                            state.am_player.destroy(&app_handle).await;
                        }
                    }
                });
            }
        }
        #[cfg(not(windows))]
        let _ = (app, gen);
        Ok(())
    }

    pub async fn destroy(&self, app: &AppHandle) {
        self.idle_destroy_gen.fetch_add(1, Ordering::SeqCst);
        let was_active = self.active.load(Ordering::Acquire);
        self.reset_runtime_flags();
        #[cfg(windows)]
        {
            if let Some(win) = app.get_webview_window(AM_PLAYER_WINDOW_LABEL) {
                let _ = Self::eval_cmd(&win, &serde_json::json!({ "type": "stop" }));
                let _ = win.close();
            }
            if was_active {
                if let Some(state) = app.try_state::<AppState>() {
                    state.smtc.set_stopped();
                }
            }
        }
        #[cfg(not(windows))]
        let _ = (app, was_active);
    }
}

#[cfg(windows)]
unsafe fn apply_mut_cookie(
    cookie_manager: &webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2CookieManager,
    token: Option<&str>,
) {
    use std::time::{SystemTime, UNIX_EPOCH};
    use webview2_com::Microsoft::Web::WebView2::Win32::COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE;
    use windows::core::HSTRING;

    let name = HSTRING::from("media-user-token");
    let domain = HSTRING::from(".music.apple.com");
    let path = HSTRING::from("/");

    let cleaned = token.map(str::trim).filter(|s| !s.is_empty());
    let Some(value) = cleaned else {
        let _ = cookie_manager.DeleteCookiesWithDomainAndPath(&name, &domain, &path);
        return;
    };

    let value_h = HSTRING::from(value);
    if let Ok(cookie) = cookie_manager.CreateCookie(&name, &value_h, &domain, &path) {
        let _ = cookie.SetIsSecure(true);
        let _ = cookie.SetIsHttpOnly(false);
        let _ = cookie.SetSameSite(COREWEBVIEW2_COOKIE_SAME_SITE_KIND_NONE);
        if let Ok(dur) = SystemTime::now().duration_since(UNIX_EPOCH) {
            let expires = dur.as_secs_f64() + 180.0 * 86_400.0;
            let _ = cookie.SetExpires(expires);
        }
        let _ = cookie_manager.AddOrUpdateCookie(&cookie);
    }
}

#[cfg(windows)]
unsafe fn setup_webview2_bridge(
    controller: webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Controller,
    app: AppHandle,
    media_user_token: Option<String>,
) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2, ICoreWebView2_2, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL,
    };
    use webview2_com::{take_pwstr, WebMessageReceivedEventHandler, WebResourceRequestedEventHandler};
    use windows::core::{HSTRING, Interface, PWSTR};
    use windows::Win32::UI::Shell::SHCreateMemStream;

    let webview: ICoreWebView2 = controller
        .CoreWebView2()
        .map_err(|e| format!("获取 CoreWebView2 失败: {e}"))?;
    let webview2: ICoreWebView2_2 = webview
        .cast()
        .map_err(|e| format!("获取 ICoreWebView2_2 失败: {e}"))?;
    let env = webview2
        .Environment()
        .map_err(|e| format!("获取 WebView2 Environment 失败: {e}"))?;

    if let Ok(settings) = webview.Settings() {
        let _ = settings.SetAreDefaultContextMenusEnabled(false);
        let _ = settings.SetIsStatusBarEnabled(false);
    }

    if let Ok(cm) = webview2.CookieManager() {
        apply_mut_cookie(&cm, media_user_token.as_deref());
    }

    let filter = HSTRING::from(AM_PLAYER_FILTER);
    webview
        .AddWebResourceRequestedFilter(&filter, COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)
        .map_err(|e| format!("注册 WebResourceRequestedFilter 失败: {e}"))?;

    let mut req_token = 0i64;
    webview
        .add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let req = args.Request()?;
                let mut uri_ptr = PWSTR::null();
                req.Uri(&mut uri_ptr)?;
                let uri = take_pwstr(uri_ptr);
                let is_bridge_page = uri == AM_PLAYER_URL
                    || uri.starts_with("https://music.apple.com/__encore_player?")
                    || uri.starts_with("https://music.apple.com/__encore_player#");
                if is_bridge_page {
                    let stream = SHCreateMemStream(Some(PLAYER_HTML.as_bytes()));
                    let status_text = HSTRING::from("OK");
                    let headers = HSTRING::from(
                        "Content-Type: text/html; charset=utf-8\r\nCache-Control: no-store",
                    );
                    let resp = env.CreateWebResourceResponse(
                        stream.as_ref(),
                        200,
                        &status_text,
                        &headers,
                    )?;
                    args.SetResponse(&resp)?;
                }
                Ok(())
            })),
            &mut req_token,
        )
        .map_err(|e| format!("注册 WebResourceRequested 失败: {e}"))?;

    let mut msg_token = 0i64;
    webview
        .add_WebMessageReceived(
            &WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut src_ptr = PWSTR::null();
                args.Source(&mut src_ptr)?;
                let src = take_pwstr(src_ptr);
                if !src.starts_with("https://music.apple.com/") {
                    return Ok(());
                }
                let mut msg_ptr = PWSTR::null();
                args.TryGetWebMessageAsString(&mut msg_ptr)?;
                let msg = take_pwstr(msg_ptr);
                if let Some(state) = app.try_state::<AppState>() {
                    state.am_player.handle_incoming(&app, &msg);
                }
                Ok(())
            })),
            &mut msg_token,
        )
        .map_err(|e| format!("注册 WebMessageReceived 失败: {e}"))?;

    Ok(())
}

// ==================== Tauri Commands ====================

#[tauri::command]
pub async fn am_player_probe_drm(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AmDrmStatus, String> {
    state.am_player.probe_drm(&app, &state).await
}

#[tauri::command]
pub async fn am_player_init(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AmDrmStatus, String> {
    state.am_player.init(&app, &state).await
}

#[tauri::command]
pub async fn am_player_load(
    app: AppHandle,
    state: State<'_, AppState>,
    track_nonce: u64,
    song_id: String,
    catalog_id: Option<String>,
    start_sec: f64,
    auto_play: bool,
) -> Result<(), String> {
    state
        .am_player
        .load(&app, &state, track_nonce, song_id, catalog_id, start_sec, auto_play)
        .await
}

#[tauri::command]
pub async fn am_player_play(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.am_player.play(&app).await
}

#[tauri::command]
pub async fn am_player_pause(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.am_player.pause(&app).await
}

#[tauri::command]
pub async fn am_player_seek(
    app: AppHandle,
    state: State<'_, AppState>,
    position_sec: f64,
) -> Result<(), String> {
    state.am_player.seek(&app, position_sec).await
}

#[tauri::command]
pub async fn am_player_set_volume(
    app: AppHandle,
    state: State<'_, AppState>,
    volume: f64,
    muted: bool,
) -> Result<(), String> {
    state.am_player.set_volume(&app, volume, muted).await
}

#[tauri::command]
pub async fn am_player_stop(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.am_player.stop(&app).await
}

#[tauri::command]
pub async fn am_player_destroy(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.am_player.destroy(&app).await;
    Ok(())
}

#[cfg(windows)]
const PLAYER_HTML: &str = r#"<!doctype html>
<html>
<head>
<meta charset="utf-8">
<link rel="icon" href="data:,">
<title>Encore AM Bridge</title>
</head>
<body>
<script>
(() => {
  "use strict";

  // Keep Encore's native WinRT SMTC authoritative; prevent duplicate media cards.
  try {
    if ("mediaSession" in navigator && navigator.mediaSession) {
      const ms = navigator.mediaSession;
      ms.metadata = null;
      if (typeof ms.setActionHandler === "function") {
        ms.setActionHandler = () => {};
      }
      try {
        Object.defineProperty(ms, "metadata", { get: () => null, set: () => {}, configurable: true });
        Object.defineProperty(ms, "playbackState", { get: () => "none", set: () => {}, configurable: true });
      } catch {}
    }
  } catch {}

  const post = (payload) => {
    try {
      window.chrome.webview.postMessage(JSON.stringify(payload));
    } catch {}
  };

  let musicKitPromise = null;
  let music = null;
  let boundListeners = false;
  let configuredKey = "";
  let currentNonce = 0;
  let endedNonce = 0;
  let loadGen = 0;
  let isLoading = false;
  let isStopping = false;
  let lastClockMs = 0;
  let lastVolume = 0.8;
  let lastMuted = false;
  let lastStorefront = "us";
  let lastUserToken = "";

  function effectiveVolume() {
    return lastMuted ? 0 : Math.max(0, Math.min(1, lastVolume));
  }

  function applyVolume() {
    if (!music) return;
    try {
      music.volume = effectiveVolume();
    } catch {}
  }

  function currentPlayer() {
    try {
      return music && music._mediaItemPlayback
        ? music._mediaItemPlayback._currentPlayer
        : null;
    } catch {
      return null;
    }
  }

  function readTime() {
    if (!music) return { pos: 0, dur: 0, playing: false };
    const player = currentPlayer();
    // MusicKit's public `currentPlaybackTime` is rounded to whole seconds; use
    // the internal media element clock (same value the suite itself displays
    // continuously) so word-by-word lyric highlighting stays smooth.
    let pos = NaN;
    try {
      const t = Number(player && player._currentTime);
      if (Number.isFinite(t) && t >= 0) pos = t;
    } catch {}
    if (!Number.isFinite(pos)) {
      try {
        const t = Number(player && player._targetElement && player._targetElement.currentTime);
        if (Number.isFinite(t) && t >= 0) pos = t;
      } catch {}
    }
    if (!Number.isFinite(pos)) {
      try {
        const el = document.querySelector("audio, video");
        const t = el ? Number(el.currentTime) : NaN;
        if (Number.isFinite(t) && t >= 0) pos = t;
      } catch {}
    }
    if (!Number.isFinite(pos)) pos = Number(music.currentPlaybackTime);
    let dur = NaN;
    try {
      const d = Number(player && player._currentDuration);
      if (Number.isFinite(d) && d > 0) dur = d;
    } catch {}
    if (!Number.isFinite(dur) || dur <= 0) {
      try {
        const d = Number(player && player._targetElement && player._targetElement.duration);
        if (Number.isFinite(d) && d > 0) dur = d;
      } catch {}
    }
    if (!Number.isFinite(dur) || dur <= 0) {
      try {
        const el = document.querySelector("audio, video");
        const d = el ? Number(el.duration) : NaN;
        if (Number.isFinite(d) && d > 0) dur = d;
      } catch {}
    }
    if (!Number.isFinite(dur) || dur <= 0) dur = Number(music.currentPlaybackDuration);
    const playing = Boolean(music.isPlaying);
    return {
      pos: Number.isFinite(pos) && pos >= 0 ? pos : 0,
      dur: Number.isFinite(dur) && dur > 0 ? dur : 0,
      playing,
    };
  }

  function emitClock(force) {
    if (currentNonce <= 0 || isLoading || isStopping) return;
    const now = performance.now();
    if (!force && now - lastClockMs < 220) return;
    lastClockMs = now;
    const { pos, dur, playing } = readTime();
    post({
      type: "clock",
      trackNonce: currentNonce,
      positionSec: pos,
      durationSec: dur,
      isPlaying: playing,
    });
  }

  async function tryKeySystem(name, configs) {
    if (!navigator.requestMediaKeySystemAccess) return false;
    try {
      await navigator.requestMediaKeySystemAccess(name, configs);
      return true;
    } catch {
      return false;
    }
  }

  async function probeDrm(storefront) {
    if (!navigator.requestMediaKeySystemAccess) {
      return {
        supported: false,
        keySystem: "",
        widevine: false,
        playready: false,
        authorized: false,
        storefront: storefront || lastStorefront || "us",
        error: "EME requestMediaKeySystemAccess 不可用",
      };
    }

    const audioConfigs = [
      {
        initDataTypes: ["cenc"],
        audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"' }],
      },
      {
        initDataTypes: ["cenc"],
        audioCapabilities: [{ contentType: 'audio/mp4; codecs="mp4a.40.2"', robustness: "SW_SECURE_CRYPTO" }],
      },
    ];

    const widevine = await tryKeySystem("com.widevine.alpha", audioConfigs);
    const playready =
      (await tryKeySystem("com.microsoft.playready.recommendation", audioConfigs)) ||
      (await tryKeySystem("com.microsoft.playready", audioConfigs));

    const keySystem = widevine
      ? "com.widevine.alpha"
      : playready
        ? "com.microsoft.playready.recommendation"
        : "";

    const supported = widevine || playready;
    return {
      supported,
      keySystem,
      widevine,
      playready,
      authorized: Boolean(lastUserToken || (music && (music.isAuthorized || music.musicUserToken))),
      storefront: storefront || lastStorefront || "us",
      error: supported ? null : "未检测到 Widevine 或 PlayReady DRM 支持",
    };
  }

  function loadMusicKitScript() {
    if (window.MusicKit) return Promise.resolve(window.MusicKit);
    if (musicKitPromise) return musicKitPromise;

    musicKitPromise = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        musicKitPromise = null;
        reject(new Error("加载 MusicKit JS v3 超时"));
      }, 15000);

      const finish = () => {
        if (window.MusicKit) {
          clearTimeout(timeout);
          resolve(window.MusicKit);
        }
      };

      document.addEventListener("musickitloaded", finish, { once: true });

      const script = document.createElement("script");
      script.src = "https://js-cdn.music.apple.com/musickit/v3/musickit.js";
      script.async = true;
      script.crossOrigin = "anonymous";
      script.onload = () => setTimeout(finish, 0);
      script.onerror = () => {
        clearTimeout(timeout);
        musicKitPromise = null;
        reject(new Error("加载 MusicKit JS v3 脚本失败"));
      };
      document.head.appendChild(script);
    });

    return musicKitPromise;
  }

  function applyUserToken(instance, token) {
    lastUserToken = token || "";
    if (!instance || !lastUserToken) return;
    try {
      instance.musicUserToken = lastUserToken;
    } catch {}
    try {
      if (instance.storekit) instance.storekit.userToken = lastUserToken;
    } catch {}
    try {
      if (instance._storekit) instance._storekit.userToken = lastUserToken;
    } catch {}
    try {
      if (instance.api) instance.api.musicUserToken = lastUserToken;
    } catch {}
  }

  function formatError(err) {
    if (!err) return "Apple Music 播放失败";
    if (typeof err === "string") return err;
    if (err.errorCode || err.description) {
      return [err.errorCode, err.description].filter(Boolean).join(": ");
    }
    return err.message || String(err);
  }

  function bindMusicEvents(instance) {
    if (boundListeners || !instance || !window.MusicKit) return;
    boundListeners = true;
    const states = window.MusicKit.PlaybackStates || {};

    instance.addEventListener("playbackTimeDidChange", () => {
      emitClock(false);
    });

    instance.addEventListener("playbackStateDidChange", (event) => {
      const state = event && typeof event.state === "number" ? event.state : instance.playbackState;
      const buffering =
        state === states.loading ||
        state === states.waiting ||
        state === states.stalled;

      if (currentNonce > 0 && !isStopping) {
        post({ type: "state", trackNonce: currentNonce, buffering });
      }

      if (
        (state === states.ended || state === states.completed) &&
        currentNonce > 0 &&
        !isLoading &&
        !isStopping &&
        endedNonce !== currentNonce
      ) {
        endedNonce = currentNonce;
        const { dur } = readTime();
        post({ type: "ended", trackNonce: currentNonce, durationSec: dur });
        return;
      }

      if (state === states.playing || state === states.paused || state === states.seeking) {
        emitClock(true);
      }
    });

    instance.addEventListener("mediaPlaybackError", (event) => {
      if (currentNonce <= 0 || isStopping) return;
      post({
        type: "state",
        trackNonce: currentNonce,
        buffering: false,
        error: formatError(event),
      });
    });
  }

  async function handleInit(cmd) {
    lastStorefront = cmd.storefront || "us";
    if (typeof cmd.volume === "number") lastVolume = cmd.volume;
    if (typeof cmd.muted === "boolean") lastMuted = cmd.muted;
    lastUserToken = cmd.mediaUserToken || "";

    const drm = await probeDrm(lastStorefront);
    if (!drm.supported) {
      post({ type: "ready", ...drm });
      return;
    }

    try {
      const MK = await loadMusicKitScript();
      const nextKey = `${cmd.developerToken || ""}:${lastStorefront}`;
      let instance = null;
      if (music && configuredKey === nextKey) {
        instance = music;
      } else {
        instance = await MK.configure({
          developerToken: cmd.developerToken,
          storefrontId: lastStorefront,
          app: { name: "Encore", build: "1.0" },
        });
        if (!instance) {
          instance = MK.getInstance();
        }
        if (instance !== music) {
          boundListeners = false;
        }
        configuredKey = nextKey;
      }
      music = instance;

      // MusicKit JS v3 restores its user token from the shared WebView2 profile's
      // localStorage (left behind by the music.apple.com login window). When that
      // token is present, authorize() short-circuits and never refreshes the
      // account's storefront country code, so the instance stays on the default
      // storefront (us) while the account is in another region and setQueue fails
      // with CONTENT_EQUIVALENT. Clearing the in-memory token first forces the
      // full authorize() flow (our requestUserToken + /v1/me/storefront).
      try {
        music.musicUserToken = "";
      } catch {}

      if (lastUserToken) {
        try {
          music.requestUserToken = () => lastUserToken;
        } catch {}
        await music.authorize();
      }
      applyUserToken(music, lastUserToken);
      const resolvedStorefront =
        music && music.storefrontCountryCode
          ? String(music.storefrontCountryCode)
          : lastStorefront;
      if (resolvedStorefront) lastStorefront = resolvedStorefront;
      applyVolume();
      bindMusicEvents(music);

      const authorized = Boolean(
        (music && (music.isAuthorized || music.musicUserToken)) || lastUserToken
      );
      post({
        type: "ready",
        ...drm,
        authorized,
        storefront: lastStorefront,
        error: null,
      });
    } catch (err) {
      post({
        type: "ready",
        ...drm,
        authorized: Boolean(lastUserToken),
        storefront: lastStorefront,
        error: formatError(err),
      });
    }
  }

  async function setSongQueue(id, startSec, autoPlay) {
    const needSeek = Number.isFinite(startSec) && startSec > 0.25;
    await music.setQueue({ song: id, startPlaying: needSeek ? false : Boolean(autoPlay) });
    applyVolume();
    if (needSeek) {
      try {
        await music.seekToTime(startSec);
      } catch {}
      if (autoPlay) {
        await music.play();
      }
    }
  }

  async function handleLoad(cmd) {
    if (!music) {
      post({
        type: "state",
        trackNonce: cmd.trackNonce || 0,
        buffering: false,
        error: "MusicKit 尚未初始化",
      });
      return;
    }

    const myGen = ++loadGen;
    const myNonce = Number(cmd.trackNonce) || 0;
    const startSec = Number(cmd.startSec) || 0;
    const autoPlay = Boolean(cmd.autoPlay);
    if (typeof cmd.volume === "number") lastVolume = cmd.volume;
    if (typeof cmd.muted === "boolean") lastMuted = cmd.muted;

    currentNonce = myNonce;
    endedNonce = 0;
    isLoading = true;
    isStopping = false;
    lastClockMs = 0;

    post({ type: "state", trackNonce: myNonce, buffering: true });

    const candidates = [];
    if (cmd.catalogId) candidates.push(String(cmd.catalogId));
    if (cmd.songId && String(cmd.songId) !== String(cmd.catalogId || "")) {
      candidates.push(String(cmd.songId));
    }

    let lastErr = null;
    let ok = false;
    for (const id of candidates) {
      if (myGen !== loadGen) return;
      try {
        await setSongQueue(id, startSec, autoPlay);
        ok = true;
        break;
      } catch (err) {
        lastErr = err;
      }
    }

    if (myGen !== loadGen) return;
    isLoading = false;

    if (!ok) {
      post({
        type: "state",
        trackNonce: myNonce,
        buffering: false,
        error: formatError(lastErr),
      });
      return;
    }

    applyVolume();
    post({ type: "state", trackNonce: myNonce, buffering: false });
    emitClock(true);
  }

  window.__encoreAmCmd = (raw) => {
    let cmd = raw;
    if (typeof raw === "string") {
      try {
        cmd = JSON.parse(raw);
      } catch {
        return;
      }
    }
    if (!cmd || !cmd.type) return;

    switch (cmd.type) {
      case "probe":
        void probeDrm(cmd.storefront).then((res) => post({ type: "probe", ...res }));
        break;
      case "init":
        void handleInit(cmd);
        break;
      case "load":
        void handleLoad(cmd);
        break;
      case "play":
        if (!music) return;
        isStopping = false;
        applyVolume();
        void music.play().then(
          () => emitClock(true),
          (err) => {
            if (currentNonce > 0) {
              post({
                type: "state",
                trackNonce: currentNonce,
                buffering: false,
                error: formatError(err),
              });
            }
          }
        );
        break;
      case "pause":
        if (!music) return;
        void Promise.resolve(music.pause()).finally(() => emitClock(true));
        break;
      case "seek":
        if (!music) return;
        endedNonce = 0;
        void Promise.resolve(music.seekToTime(Math.max(0, Number(cmd.positionSec) || 0))).finally(() => {
          emitClock(true);
        });
        break;
      case "volume":
        if (typeof cmd.volume === "number") lastVolume = cmd.volume;
        if (typeof cmd.muted === "boolean") lastMuted = cmd.muted;
        applyVolume();
        break;
      case "stop":
        loadGen += 1;
        isLoading = false;
        isStopping = true;
        currentNonce = 0;
        endedNonce = 0;
        if (music) {
          try {
            void Promise.resolve(music.stop()).catch(() => {});
          } catch {}
        }
        break;
    }
  };

  post({ type: "boot" });
})();
</script>
</body>
</html>
"#;
