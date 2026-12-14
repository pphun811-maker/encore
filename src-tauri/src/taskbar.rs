use std::cell::RefCell;
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Duration;

use tauri::{App, AppHandle, Emitter, Manager};
use windows::core::{GUID, PCWSTR};
use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED,
};
use windows::Win32::UI::Shell::{
    DefSubclassProc, ITaskbarList3, SetWindowSubclass, THBF_ENABLED, THBN_CLICKED, THB_FLAGS,
    THB_ICON, THB_TOOLTIP, THUMBBUTTON,
};
use windows::Win32::UI::WindowsAndMessaging::{
    LoadImageW, HICON, IMAGE_ICON, LR_LOADFROMFILE, WM_COMMAND,
};

const BUTTON_PREV: u32 = 1;
const BUTTON_PLAY_PAUSE: u32 = 2;
const BUTTON_NEXT: u32 = 3;
const SUBCLASS_ID: usize = 0x4D4C5442;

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

pub fn setup_taskbar(app: &App) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let Ok(hwnd) = window.hwnd() else {
        return;
    };
    let _ = APP_HANDLE.set(app.app_handle().clone());

    unsafe {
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
        let _ = SetWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID, 0);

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

        start_sync_timer(app.app_handle().clone());
    }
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

fn start_sync_timer(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_secs(2));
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

unsafe extern "system" fn subclass_proc(
    hwnd: HWND,
    msg: u32,
    wparam: WPARAM,
    lparam: LPARAM,
    _id: usize,
    _refdata: usize,
) -> LRESULT {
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
