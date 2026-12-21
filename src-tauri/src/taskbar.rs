use std::cell::RefCell;
use std::ffi::c_void;
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use tauri::{App, AppHandle, Emitter, Manager};
use windows::core::{GUID, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
use windows::Win32::Graphics::Dwm::{
    DwmInvalidateIconicBitmaps, DwmSetIconicLivePreviewBitmap, DwmSetIconicThumbnail,
    DwmSetWindowAttribute, DWMWA_FORCE_ICONIC_REPRESENTATION, DWMWA_HAS_ICONIC_BITMAP,
};
use windows::Win32::Graphics::Gdi::{
    CreateDIBSection, DeleteObject, BITMAPINFO, BITMAPINFOHEADER, DIB_RGB_COLORS, HBITMAP,
    HGDIOBJ,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{
    EnableWindow, IsWindowEnabled, ReleaseCapture, SetCapture,
};
use windows::Win32::UI::Shell::{
    DefSubclassProc, ITaskbarList3, RemoveWindowSubclass, SetWindowSubclass, THBF_ENABLED,
    THBN_CLICKED, THB_FLAGS, THB_ICON, THB_TOOLTIP, THUMBBUTTON,
};
use windows::Win32::UI::WindowsAndMessaging::{
    DestroyIcon, GetClassNameW, GetClientRect, GetForegroundWindow, GetWindow, IsWindow,
    LoadImageW, PostMessageW, RegisterWindowMessageW, HICON, IMAGE_ICON, LR_LOADFROMFILE,
    GW_CHILD, GW_HWNDNEXT, WM_COMMAND,
};

const BUTTON_PREV: u32 = 1;
const BUTTON_PLAY_PAUSE: u32 = 2;
const BUTTON_NEXT: u32 = 3;
const SUBCLASS_ID: usize = 0x4D4C5442;
const WM_DWMSENDICONICTHUMBNAIL: u32 = 0x0323;
const WM_DWMSENDICONICLIVEPREVIEWBITMAP: u32 = 0x0324;
const WM_MOUSEACTIVATE: u32 = 0x0021;
const WM_ACTIVATE: u32 = 0x0006;
const WM_CAPTURECHANGED: u32 = 0x0215;
const WM_APP_FOCUS_WEBVIEW: u32 = 0x8000 + 0x45;
const WA_INACTIVE: u32 = 0;
const WA_CLICKACTIVE: u32 = 2;
const HTCLIENT: u32 = 1;
const HTLEFT: u32 = 10;
const HTRIGHT: u32 = 11;
const HTTOP: u32 = 12;
const HTTOPLEFT: u32 = 13;
const HTTOPRIGHT: u32 = 14;
const WM_NCHITTEST: u32 = 0x0084;
const WM_NCDESTROY: u32 = 0x0082;
/// Activate the window but discard the mouse press that caused the activation.
const MA_ACTIVATEANDEAT: isize = 2;

const WM_LBUTTONDOWN: u32 = 0x0201;
const WM_LBUTTONUP: u32 = 0x0202;
const WM_LBUTTONDBLCLK: u32 = 0x0203;
const WM_RBUTTONDOWN: u32 = 0x0204;
const WM_RBUTTONUP: u32 = 0x0205;
const WM_RBUTTONDBLCLK: u32 = 0x0206;
const WM_MBUTTONDOWN: u32 = 0x0207;
const WM_MBUTTONUP: u32 = 0x0208;
const WM_MBUTTONDBLCLK: u32 = 0x0209;
const WM_XBUTTONDOWN: u32 = 0x020B;
const WM_XBUTTONUP: u32 = 0x020C;
const WM_XBUTTONDBLCLK: u32 = 0x020D;

/// Whether the main window currently has foreground focus.
static ACTIVE: AtomicBool = AtomicBool::new(true);
/// Mouse-up message belonging to an activation press eaten by WM_MOUSEACTIVATE.
static ATE_PAGE_UP: AtomicU32 = AtomicU32::new(0);
/// Cached HWND of WebView2's Chrome_WidgetWin_0 child.
static WEBVIEW_CHILD: AtomicUsize = AtomicUsize::new(0);

struct CoverImage {
    width: u32,
    height: u32,
    /// Straight RGBA, top-down rows.
    rgba: Vec<u8>,
}

fn cover_slot() -> &'static Mutex<Option<CoverImage>> {
    static COVER: OnceLock<Mutex<Option<CoverImage>>> = OnceLock::new();
    COVER.get_or_init(|| Mutex::new(None))
}

struct TaskbarState {
    taskbar: ITaskbarList3,
    hwnd: HWND,
    play_icon: HICON,
    pause_icon: HICON,
    prev_icon: HICON,
    next_icon: HICON,
    playing: bool,
}

thread_local! {
    static TASKBAR: RefCell<Option<TaskbarState>> = const { RefCell::new(None) };
}

static APP_HANDLE: OnceLock<AppHandle> = OnceLock::new();
static DESIRED_PLAYING: AtomicBool = AtomicBool::new(false);
static IS_ENGLISH: AtomicBool = AtomicBool::new(false);
static WM_TASKBAR_BUTTON_CREATED: AtomicU32 = AtomicU32::new(0);

pub fn setup_taskbar(app: &App) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let _ = APP_HANDLE.set(app.app_handle().clone());

    unsafe {
        let msg_name: Vec<u16> = OsStr::new("TaskbarButtonCreated")
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        WM_TASKBAR_BUTTON_CREATED.store(
            RegisterWindowMessageW(PCWSTR(msg_name.as_ptr())),
            Ordering::Relaxed,
        );

        // Install the input consumer before touching the taskbar so the first
        // click on an inactive window only activates it even if taskbar setup
        // is unavailable.
        let _ = SetWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID, 0);
        ACTIVE.store(GetForegroundWindow() == hwnd, Ordering::Relaxed);
        sync_webview_enabled(hwnd);

        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let clsid = GUID::from_u128(0x56fdf344_fd6d_11d0_958a_006097c9a090);
        let taskbar: ITaskbarList3 = match CoCreateInstance(&clsid, None, CLSCTX_INPROC_SERVER) {
            Ok(taskbar) => taskbar,
            Err(error) => {
                eprintln!("taskbar: CoCreateInstance failed: {error}");
                return;
            }
        };
        if let Err(error) = taskbar.HrInit() {
            eprintln!("taskbar: HrInit failed: {error}");
            return;
        }

        let prev_icon = load_icon(include_bytes!("../icons/taskbar/prev.ico"), "prev");
        let play_icon = load_icon(include_bytes!("../icons/taskbar/play.ico"), "play");
        let pause_icon = load_icon(include_bytes!("../icons/taskbar/pause.ico"), "pause");
        let next_icon = load_icon(include_bytes!("../icons/taskbar/next.ico"), "next");

        let initial_playing = DESIRED_PLAYING.load(Ordering::Relaxed);
        let is_en = IS_ENGLISH.load(Ordering::Relaxed);
        let buttons = [
            make_button(BUTTON_PREV, prev_icon, if is_en { "Previous" } else { "上一首" }),
            make_button(
                BUTTON_PLAY_PAUSE,
                if initial_playing {
                    pause_icon
                } else {
                    play_icon
                },
                if initial_playing {
                    if is_en { "Pause" } else { "暂停" }
                } else if is_en {
                    "Play"
                } else {
                    "播放"
                },
            ),
            make_button(BUTTON_NEXT, next_icon, if is_en { "Next" } else { "下一首" }),
        ];
        if let Err(error) = taskbar.ThumbBarAddButtons(hwnd, &buttons) {
            eprintln!("taskbar: ThumbBarAddButtons failed: {error}");
            return;
        }

        TASKBAR.with(|cell| {
            *cell.borrow_mut() = Some(TaskbarState {
                taskbar,
                hwnd,
                play_icon,
                pause_icon,
                prev_icon,
                next_icon,
                playing: initial_playing,
            });
        });

        start_startup_sync(app.app_handle().clone());
    }
}

/// Supply the current track's cover art (square RGBA, base64) for the Windows
/// taskbar hover thumbnail. Passing width 0 / no payload restores the live window
/// thumbnail.
pub fn set_cover(app: &AppHandle, width: u32, height: u32, rgba_base64: Option<&str>) {
    let parsed = match (width, height, rgba_base64) {
        (w, h, Some(encoded)) if w > 0 && h > 0 => {
            use base64::Engine as _;
            let decoded = base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .ok();
            decoded.and_then(|bytes| {
                if bytes.len() == (w as usize) * (h as usize) * 4 {
                    Some(CoverImage {
                        width: w,
                        height: h,
                        rgba: bytes,
                    })
                } else {
                    None
                }
            })
        }
        _ => None,
    };
    let has_cover = parsed.is_some();
    if let Ok(mut slot) = cover_slot().lock() {
        *slot = parsed;
    }
    let app = app.clone();
    let _ = app.run_on_main_thread(move || {
        TASKBAR.with(|cell| {
            let guard = cell.borrow();
            let Some(state) = guard.as_ref() else {
                return;
            };
            unsafe { set_iconic_enabled(state.hwnd, has_cover) };
        });
    });
}

/// Switch the window between DWM's live mirror and the app-provided iconic
/// bitmap (cover art) for taskbar thumbnails / Peek previews.
unsafe fn set_iconic_enabled(hwnd: HWND, enabled: bool) {
    let flag: windows::core::BOOL = enabled.into();
    let ptr = &flag as *const _ as *const c_void;
    let size = std::mem::size_of_val(&flag) as u32;
    let _ = DwmSetWindowAttribute(hwnd, DWMWA_FORCE_ICONIC_REPRESENTATION, ptr, size);
    let _ = DwmSetWindowAttribute(hwnd, DWMWA_HAS_ICONIC_BITMAP, ptr, size);
    let _ = DwmInvalidateIconicBitmaps(hwnd);
}

/// Sample the stored RGBA cover with bilinear filtering (u/v in 0..1).
fn sample_cover(cover: &CoverImage, u: f32, v: f32) -> (u8, u8, u8) {
    let sw = cover.width as i32;
    let sh = cover.height as i32;
    let fx = (u * sw as f32 - 0.5).clamp(0.0, (sw - 1) as f32);
    let fy = (v * sh as f32 - 0.5).clamp(0.0, (sh - 1) as f32);
    let x0 = fx.floor() as i32;
    let y0 = fy.floor() as i32;
    let x1 = (x0 + 1).min(sw - 1);
    let y1 = (y0 + 1).min(sh - 1);
    let tx = fx - x0 as f32;
    let ty = fy - y0 as f32;
    let at = |x: i32, y: i32, c: usize| -> f32 {
        cover.rgba[((y * sw + x) * 4) as usize + c] as f32
    };
    let channel = |c: usize| -> u8 {
        let top = at(x0, y0, c) * (1.0 - tx) + at(x1, y0, c) * tx;
        let bottom = at(x0, y1, c) * (1.0 - tx) + at(x1, y1, c) * tx;
        (top * (1.0 - ty) + bottom * ty)
            .round()
            .clamp(0.0, 255.0) as u8
    };
    (channel(0), channel(1), channel(2))
}

fn create_dib(w: u32, h: u32, bgra: &[u8]) -> Option<HBITMAP> {
    let mut bmi = BITMAPINFO::default();
    bmi.bmiHeader = BITMAPINFOHEADER {
        biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
        biWidth: w as i32,
        biHeight: -(h as i32),
        biPlanes: 1,
        biBitCount: 32,
        biCompression: 0,
        biSizeImage: 0,
        biXPelsPerMeter: 0,
        biYPelsPerMeter: 0,
        biClrUsed: 0,
        biClrImportant: 0,
    };
    let mut bits: *mut c_void = std::ptr::null_mut();
    let hbm =
        unsafe { CreateDIBSection(None, &bmi, DIB_RGB_COLORS, &mut bits, None, 0).ok()? };
    if bits.is_null() {
        unsafe {
            let _ = DeleteObject(HGDIOBJ(hbm.0));
        }
        return None;
    }
    unsafe {
        std::ptr::copy_nonoverlapping(bgra.as_ptr(), bits as *mut u8, bgra.len());
    }
    Some(hbm)
}

/// Render the current cover as a 32bpp DIB sized to the requested slot: square art
/// contained in the middle over an ambient fill sampled from the cover itself.
fn build_cover_bitmap(out_w: u32, out_h: u32) -> Option<HBITMAP> {
    let out_w = out_w.clamp(1, 1024);
    let out_h = out_h.clamp(1, 1024);
    let mut bgra = vec![0u8; (out_w as usize) * (out_h as usize) * 4];
    {
        let guard = cover_slot().lock().ok()?;
        let cover = guard.as_ref()?;
        let sw = cover.width as usize;
        let sh = cover.height as usize;
        if sw == 0 || sh == 0 || cover.rgba.len() < sw * sh * 4 {
            return None;
        }
        let total = sw * sh;
        let step = (total / 2048).max(1);
        let mut ar = 0u64;
        let mut ag = 0u64;
        let mut ab = 0u64;
        let mut sampled = 0u64;
        let mut i = 0usize;
        while i < total {
            ar += cover.rgba[i * 4] as u64;
            ag += cover.rgba[i * 4 + 1] as u64;
            ab += cover.rgba[i * 4 + 2] as u64;
            sampled += 1;
            i += step;
        }
        let sampled = sampled.max(1);
        let bg = ((ar / sampled) as u8, (ag / sampled) as u8, (ab / sampled) as u8);

        let side = out_w.min(out_h) as f32;
        let off_x = (out_w as f32 - side) * 0.5;
        let off_y = (out_h as f32 - side) * 0.5;
        for y in 0..out_h {
            for x in 0..out_w {
                let fx = x as f32 + 0.5 - off_x;
                let fy = y as f32 + 0.5 - off_y;
                let (r, g, b) = if fx >= 0.0 && fx < side && fy >= 0.0 && fy < side {
                    sample_cover(cover, fx / side, fy / side)
                } else {
                    bg
                };
                let o = ((y as usize * out_w as usize) + x as usize) * 4;
                bgra[o] = b;
                bgra[o + 1] = g;
                bgra[o + 2] = r;
                bgra[o + 3] = 255;
            }
        }
    }
    create_dib(out_w, out_h, &bgra)
}

pub fn set_playing(app: &AppHandle, playing: bool) {
    DESIRED_PLAYING.store(playing, Ordering::Relaxed);
    let app = app.clone();
    let _ = app.run_on_main_thread(move || {
        TASKBAR.with(|cell| {
            let mut guard = cell.borrow_mut();
            let Some(state) = guard.as_mut() else {
                return;
            };
            state.playing = playing;
            update_play_button(state, playing);
        });
    });
}

/// Finite cold-start sync (replaces the old infinite 2s polling loop that prevented 0% idle
/// wakeups). Explorer restarts are handled reactively via `TaskbarButtonCreated` in `subclass_proc`.
fn start_startup_sync(app: AppHandle) {
    std::thread::spawn(move || {
        for delay_ms in [500u64, 1500, 3000] {
            std::thread::sleep(Duration::from_millis(delay_ms));
            let app = app.clone();
            let _ = app.run_on_main_thread(|| {
                let playing = DESIRED_PLAYING.load(Ordering::Relaxed);
                TASKBAR.with(|cell| {
                    if let Some(state) = cell.borrow_mut().as_mut() {
                        state.playing = playing;
                        update_play_button(state, playing);
                    }
                });
            });
        }
    });
}

pub fn set_locale(app: &AppHandle, locale: &str) {
    let is_en = locale.eq_ignore_ascii_case("en")
        || locale.to_ascii_lowercase().starts_with("en-");
    IS_ENGLISH.store(is_en, Ordering::Relaxed);
    let app = app.clone();
    let _ = app.run_on_main_thread(move || {
        let playing = DESIRED_PLAYING.load(Ordering::Relaxed);
        TASKBAR.with(|cell| {
            let mut guard = cell.borrow_mut();
            let Some(state) = guard.as_mut() else {
                return;
            };
            state.playing = playing;
            update_all_buttons(state, playing);
        });
    });
}

fn update_all_buttons(state: &TaskbarState, playing: bool) {
    let is_en = IS_ENGLISH.load(Ordering::Relaxed);
    let buttons = [
        make_button(
            BUTTON_PREV,
            state.prev_icon,
            if is_en { "Previous" } else { "上一首" },
        ),
        make_button(
            BUTTON_PLAY_PAUSE,
            if playing {
                state.pause_icon
            } else {
                state.play_icon
            },
            if playing {
                if is_en { "Pause" } else { "暂停" }
            } else if is_en {
                "Play"
            } else {
                "播放"
            },
        ),
        make_button(
            BUTTON_NEXT,
            state.next_icon,
            if is_en { "Next" } else { "下一首" },
        ),
    ];
    let _ = unsafe { state.taskbar.ThumbBarUpdateButtons(state.hwnd, &buttons) };
}

fn update_play_button(state: &TaskbarState, playing: bool) {
    let is_en = IS_ENGLISH.load(Ordering::Relaxed);
    let button = make_button(
        BUTTON_PLAY_PAUSE,
        if playing {
            state.pause_icon
        } else {
            state.play_icon
        },
        if playing {
            if is_en { "Pause" } else { "暂停" }
        } else if is_en {
            "Play"
        } else {
            "播放"
        },
    );
    let _ = unsafe { state.taskbar.ThumbBarUpdateButtons(state.hwnd, &[button]) };
}

fn release_message(down: u32) -> u32 {
    match down {
        WM_LBUTTONDOWN | WM_LBUTTONDBLCLK => WM_LBUTTONUP,
        WM_RBUTTONDOWN | WM_RBUTTONDBLCLK => WM_RBUTTONUP,
        WM_MBUTTONDOWN | WM_MBUTTONDBLCLK => WM_MBUTTONUP,
        WM_XBUTTONDOWN | WM_XBUTTONDBLCLK => WM_XBUTTONUP,
        _ => 0,
    }
}

fn is_button_down_message(msg: u32) -> bool {
    matches!(
        msg,
        WM_LBUTTONDOWN
            | WM_LBUTTONDBLCLK
            | WM_RBUTTONDOWN
            | WM_RBUTTONDBLCLK
            | WM_MBUTTONDOWN
            | WM_MBUTTONDBLCLK
            | WM_XBUTTONDOWN
            | WM_XBUTTONDBLCLK
    )
}

fn find_named_child(hwnd: HWND, class_name: &str) -> Option<HWND> {
    unsafe {
        let mut cur = GetWindow(hwnd, GW_CHILD).ok()?;
        loop {
            let mut buf = [0u16; 64];
            let len = GetClassNameW(cur, &mut buf);
            if len > 0 && String::from_utf16_lossy(&buf[..len as usize]) == class_name {
                return Some(cur);
            }
            if let Some(found) = find_named_child(cur, class_name) {
                return Some(found);
            }
            cur = match GetWindow(cur, GW_HWNDNEXT) {
                Ok(next) => next,
                Err(_) => break,
            };
        }
        None
    }
}

fn webview_child(hwnd: HWND) -> Option<HWND> {
    let cached = WEBVIEW_CHILD.load(Ordering::Relaxed);
    if cached != 0 {
        let h = HWND(cached as *mut c_void);
        if unsafe { IsWindow(Some(h)) }.0 != 0 {
            return Some(h);
        }
        WEBVIEW_CHILD.store(0, Ordering::Relaxed);
    }
    let found = find_named_child(hwnd, "Chrome_WidgetWin_0")?;
    WEBVIEW_CHILD.store(found.0 as usize, Ordering::Relaxed);
    Some(found)
}

/// WebView2 handles WM_MOUSEACTIVATE in its own process window, so while the
/// window is inactive its host child must be disabled for the activation press
/// to reach Encore's main window (where it is eaten). It stays disabled across
/// WA_CLICKACTIVE until the matching button-up arrives, so the page never sees
/// half a click.
fn sync_webview_enabled(hwnd: HWND) {
    let Some(child) = webview_child(hwnd) else {
        return;
    };
    let enable = ACTIVE.load(Ordering::Relaxed) && ATE_PAGE_UP.load(Ordering::Relaxed) == 0;
    unsafe {
        let currently = IsWindowEnabled(child).0 != 0;
        if currently != enable {
            let _ = EnableWindow(child, enable);
        }
    }
}

fn focus_webview() {
    if let Some(app) = APP_HANDLE.get() {
        if let Some(window) = app.get_webview_window("main") {
            let webview: &tauri::Webview<tauri::Wry> = window.as_ref();
            let _ = webview.set_focus();
        }
    }
}

unsafe extern "system" fn subclass_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _refdata: usize,
) -> LRESULT {
    // Clicking Encore while another app is in front must only bring Encore back
    // to the foreground. Eat the activating press so it never reaches the UI
    // (e.g. a click on the empty area behind a settings dialog would otherwise
    // close that page in the same click).
    if msg == WM_MOUSEACTIVATE {
        let hit = (lparam.0 as usize & 0xFFFF) as u32;
        if hit == HTCLIENT && !ACTIVE.load(Ordering::Relaxed) {
            let down = ((lparam.0 as usize >> 16) & 0xFFFF) as u32;
            ATE_PAGE_UP.store(release_message(down), Ordering::Relaxed);
            return LRESULT(MA_ACTIVATEANDEAT);
        }
    }

    // Keep the window's top edge fixed while resizing: only left/right/bottom
    // (and bottom corners) may change the frame. Dragging the top edge is
    // treated as client input; top corners resize horizontally only.
    if msg == WM_NCHITTEST {
        let result = unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) };
        let hit = result.0 as u32;
        let mapped = match hit {
            HTTOP => HTCLIENT,
            HTTOPLEFT => HTLEFT,
            HTTOPRIGHT => HTRIGHT,
            _ => hit,
        };
        return LRESULT(if mapped == hit { result.0 } else { mapped as isize });
    }

    if msg == WM_ACTIVATE {
        let activation = (wparam.0 & 0xFFFF) as u32;
        let active = activation != WA_INACTIVE;
        ACTIVE.store(active, Ordering::Relaxed);
        if activation != WA_CLICKACTIVE {
            ATE_PAGE_UP.store(0, Ordering::Relaxed);
        }
        sync_webview_enabled(hwnd);
        if activation == WA_CLICKACTIVE && ATE_PAGE_UP.load(Ordering::Relaxed) != 0 {
            SetCapture(hwnd);
        }
        // Fall through so tao still runs its normal activation handling.
    }

    if msg == WM_APP_FOCUS_WEBVIEW {
        if ACTIVE.load(Ordering::Relaxed) {
            focus_webview();
        }
        return LRESULT(0);
    }

    let ate = ATE_PAGE_UP.load(Ordering::Relaxed);
    if ate != 0 && msg == ate {
        ATE_PAGE_UP.store(0, Ordering::Relaxed);
        let _ = ReleaseCapture();
        sync_webview_enabled(hwnd);
        if ACTIVE.load(Ordering::Relaxed) {
            let _ = PostMessageW(Some(hwnd), WM_APP_FOCUS_WEBVIEW, WPARAM(0), LPARAM(0));
        }
        return LRESULT(0);
    }

    if msg == WM_CAPTURECHANGED
        && ATE_PAGE_UP.load(Ordering::Relaxed) != 0
        && (lparam.0 as usize) != (hwnd.0 as usize)
    {
        ATE_PAGE_UP.store(0, Ordering::Relaxed);
        sync_webview_enabled(hwnd);
    }

    if ATE_PAGE_UP.load(Ordering::Relaxed) != 0 && is_button_down_message(msg) {
        ATE_PAGE_UP.store(0, Ordering::Relaxed);
        let _ = ReleaseCapture();
        sync_webview_enabled(hwnd);
    }

    // Taskbar hover tile: DWM requests a static thumbnail bitmap of at most
    // (HIWORD(lParam), LOWORD(lParam)) pixels. Emit a square bitmap matching
    // the cover's aspect ratio instead of letterboxing it in the tile.
    if msg == WM_DWMSENDICONICTHUMBNAIL {
        let max_x = ((lparam.0 as usize >> 16) & 0xFFFF) as u32;
        let max_y = (lparam.0 as usize & 0xFFFF) as u32;
        let side = max_x.min(max_y);
        if side > 0 {
            if let Some(hbm) = build_cover_bitmap(side, side) {
                unsafe {
                    let _ = DwmSetIconicThumbnail(hwnd, hbm, 0);
                    let _ = DeleteObject(HGDIOBJ(hbm.0));
                }
            }
        }
        return LRESULT(0);
    }

    // Peek / hover-over-thumbnail full preview: keep the same cover material.
    if msg == WM_DWMSENDICONICLIVEPREVIEWBITMAP {
        let mut rect = RECT::default();
        if unsafe { GetClientRect(hwnd, &mut rect) }.is_ok() {
            let w = (rect.right - rect.left).max(1) as u32;
            let h = (rect.bottom - rect.top).max(1) as u32;
            let divisor = (w.max(h) + 511) / 512;
            if let Some(hbm) =
                build_cover_bitmap((w / divisor).max(1), (h / divisor).max(1))
            {
                unsafe {
                    let _ = DwmSetIconicLivePreviewBitmap(hwnd, hbm, None, 0);
                    let _ = DeleteObject(HGDIOBJ(hbm.0));
                }
            }
        }
        return LRESULT(0);
    }

    if msg == WM_COMMAND {
        let button_id = (wparam.0 & 0xFFFF) as u32;
        let notification = ((wparam.0 >> 16) & 0xFFFF) as u32;
        if notification == THBN_CLICKED {
            if let Some(app) = APP_HANDLE.get() {
                let event = match button_id {
                    BUTTON_PREV => Some("tray:prev"),
                    BUTTON_PLAY_PAUSE => Some("tray:play-pause"),
                    BUTTON_NEXT => Some("tray:next"),
                    _ => None,
                };
                if let Some(event) = event {
                    let _ = app.emit(event, ());
                }
            }
            return LRESULT(0);
        }
    }

    let tb_created = WM_TASKBAR_BUTTON_CREATED.load(Ordering::Relaxed);
    if tb_created != 0 && msg == tb_created {
        let playing = DESIRED_PLAYING.load(Ordering::Relaxed);
        TASKBAR.with(|cell| {
            if let Some(state) = cell.borrow_mut().as_mut() {
                let _ = state.taskbar.HrInit();
                let is_en = IS_ENGLISH.load(Ordering::Relaxed);
                let buttons = [
                    make_button(BUTTON_PREV, state.prev_icon, if is_en { "Previous" } else { "上一首" }),
                    make_button(
                        BUTTON_PLAY_PAUSE,
                        if playing { state.pause_icon } else { state.play_icon },
                        if playing {
                            if is_en { "Pause" } else { "暂停" }
                        } else if is_en {
                            "Play"
                        } else {
                            "播放"
                        },
                    ),
                    make_button(BUTTON_NEXT, state.next_icon, if is_en { "Next" } else { "下一首" }),
                ];
                let _ = state.taskbar.ThumbBarAddButtons(state.hwnd, &buttons);
                state.playing = playing;
                update_all_buttons(state, playing);
            }
        });
    }

    if msg == WM_NCDESTROY {
        TASKBAR.with(|cell| {
            if let Some(state) = cell.borrow_mut().take() {
                let _ = DestroyIcon(state.prev_icon);
                let _ = DestroyIcon(state.play_icon);
                let _ = DestroyIcon(state.pause_icon);
                let _ = DestroyIcon(state.next_icon);
            }
        });
        let _ = RemoveWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID);
    }

    unsafe { DefSubclassProc(hwnd, msg, wparam, lparam) }
}

fn make_button(id: u32, icon: HICON, tip: &str) -> THUMBBUTTON {
    let mut button = THUMBBUTTON {
        dwMask: THB_ICON | THB_TOOLTIP | THB_FLAGS,
        iId: id,
        iBitmap: 0,
        hIcon: icon,
        szTip: [0; 260],
        dwFlags: THBF_ENABLED,
    };
    let wide: Vec<u16> = tip.encode_utf16().take(259).collect();
    button.szTip[..wide.len()].copy_from_slice(&wide);
    button
}

fn load_icon(bytes: &'static [u8], name: &str) -> HICON {
    let path = std::env::temp_dir().join(format!("encore-taskbar-{name}.ico"));
    let _ = std::fs::write(&path, bytes);
    let wide: Vec<u16> = OsStr::new(&path)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        LoadImageW(
            None,
            PCWSTR(wide.as_ptr()),
            IMAGE_ICON,
            32,
            32,
            LR_LOADFROMFILE,
        )
        .map(|handle| HICON(handle.0))
        .unwrap_or_default()
    }
}
