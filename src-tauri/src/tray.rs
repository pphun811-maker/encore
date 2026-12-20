use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, Emitter, Manager};

fn build_tray_menu<R: tauri::Runtime, M: Manager<R>>(
    manager: &M,
    is_en: bool,
) -> tauri::Result<tauri::menu::Menu<R>> {
    let play_pause = MenuItemBuilder::with_id(
        "play_pause",
        if is_en { "Play / Pause" } else { "播放 / 暂停" },
    )
    .build(manager)?;
    let prev = MenuItemBuilder::with_id("prev", if is_en { "Previous" } else { "上一首" })
        .build(manager)?;
    let next = MenuItemBuilder::with_id("next", if is_en { "Next" } else { "下一首" })
        .build(manager)?;
    let sep = PredefinedMenuItem::separator(manager)?;
    let show = MenuItemBuilder::with_id(
        "show",
        if is_en { "Show Encore" } else { "显示 Encore" },
    )
    .build(manager)?;
    let quit = MenuItemBuilder::with_id("quit", if is_en { "Quit" } else { "退出" })
        .build(manager)?;

    MenuBuilder::new(manager)
        .items(&[&play_pause, &prev, &next, &sep, &show, &quit])
        .build()
}

pub fn setup_tray(app: &App) -> tauri::Result<()> {
    let menu = build_tray_menu(app, false)?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("Encore")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "play_pause" => {
                let _ = app.emit("tray:play-pause", ());
            }
            "prev" => {
                let _ = app.emit("tray:prev", ());
            }
            "next" => {
                let _ = app.emit("tray:next", ());
            }
            "show" => {
                show_main_window(app);
            }
            "quit" => {
                crate::request_graceful_quit(app);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    builder.build(app)?;
    Ok(())
}

pub fn set_locale(app: &tauri::AppHandle, locale: &str) {
    let is_en = locale.eq_ignore_ascii_case("en")
        || locale.to_ascii_lowercase().starts_with("en-");
    if let Some(tray) = app.tray_by_id("main-tray") {
        if let Ok(menu) = build_tray_menu(app, is_en) {
            let _ = tray.set_menu(Some(menu));
        }
    }
}

pub fn show_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.emit("window:visibility", true);
    }
}
