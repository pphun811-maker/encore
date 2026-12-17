//! Keeps the frameless window's rounded corners actually transparent on Windows.
//!
//! `tao` implements `transparent: true` with `DwmEnableBlurBehindWindow` and an
//! **empty** blur region (the "sheet of glass" trick, `tao`'s `on_create`): the
//! window keeps its redirection surface, but DWM composites the desktop through
//! it, so anything the webview leaves unpainted shows the wallpaper instead of
//! the window brush. That state is installed exactly once, at creation.
//!
//! Every later frame change goes through `SetWindowLongW(GWL_STYLE/GWL_EXSTYLE)`
//! plus `SetWindowPos(..., SWP_FRAMECHANGED)` (`tao`'s `set_window_flags_in_place`),
//! which rebuilds the non-client frame — and rebuilding the frame drops the DWM
//! blur-behind state. The window then falls back to its background brush, which
//! is black. Because the app paints a 28px-rounded panel inside a square window,
//! the four corners become black right angles.
//!
//! Entering and leaving fullscreen (F11, or the immersive lyrics takeover) and
//! maximize → restore all take that path, which is why the corners go bad right
//! after an F11 round trip and stay bad until something else re-applies the
//! state (the window being re-created, i.e. a restart).
//!
//! So: re-assert both transparency layers after those transitions. Both calls
//! are cheap property sets, and they are debounced so a drag-resize does not
//! hammer them on every `WM_SIZE`.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Duration;

use tauri::window::Color;
use tauri::{App, AppHandle, Manager, WebviewWindow};
use windows::Win32::Graphics::Dwm::{
    DwmEnableBlurBehindWindow, DWM_BLURBEHIND, DWM_BB_BLURREGION, DWM_BB_ENABLE,
};
use windows::Win32::Graphics::Gdi::{CreateRectRgn, DeleteObject};

/// The frame change finishes *after* `WM_SIZE` is dispatched, so the re-apply
/// waits for the window manager to settle instead of racing it.
const SETTLE_MS: u64 = 80;

/// Generation counter for true trailing debounce: every new trigger extends the
/// settle window and at most one worker thread runs at a time.
static GENERATION: AtomicU64 = AtomicU64::new(0);
static WORKER_RUNNING: AtomicBool = AtomicBool::new(false);

fn apply(window: &WebviewWindow) {
    // Layer 1: the WebView2 controller's default background. `transparent: true`
    // installs this at startup; re-asserting it costs one property set and covers
    // the case where the controller's surface is what got repainted opaque.
    let _ = window.set_background_color(Some(Color(0, 0, 0, 0)));

    // Layer 2: the window's own DWM state, exactly as `tao` sets it on creation.
    // An empty region is what makes the window fully transparent: DWM blurs
    // nothing and composites the desktop straight through the client area.
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    unsafe {
        let region = CreateRectRgn(0, 0, -1, -1);
        let behind = DWM_BLURBEHIND {
            dwFlags: DWM_BB_ENABLE | DWM_BB_BLURREGION,
            fEnable: true.into(),
            hRgnBlur: region,
            fTransitionOnMaximized: false.into(),
        };
        let _ = DwmEnableBlurBehindWindow(hwnd, &behind);
        // DWM copies the region, so it is ours to free right away.
        let _ = DeleteObject(region.into());
    }
}

/// Apply once at startup so a lost first paint can never leave us opaque.
pub fn setup(app: &App) {
    if let Some(window) = app.get_webview_window("main") {
        apply(&window);
    }
}

/// Trailing-debounced re-apply, safe to call on frame/state transitions.
pub fn schedule(app: AppHandle) {
    GENERATION.fetch_add(1, Ordering::SeqCst);
    if WORKER_RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || loop {
        let observed = GENERATION.load(Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(SETTLE_MS));
        if GENERATION.load(Ordering::SeqCst) != observed {
            continue;
        }
        WORKER_RUNNING.store(false, Ordering::SeqCst);
        // Handle a race where another trigger arrived right before clearing WORKER_RUNNING.
        if GENERATION.load(Ordering::SeqCst) != observed {
            if !WORKER_RUNNING.swap(true, Ordering::SeqCst) {
                continue;
            }
            return;
        }
        let handle = app.clone();
        let _ = app.run_on_main_thread(move || {
            if let Some(window) = handle.get_webview_window("main") {
                apply(&window);
            }
        });
        return;
    });
}
