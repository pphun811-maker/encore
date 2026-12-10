use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, Emitter, Manager};

pub fn setup_tray(app: &App) -> tauri::Result<()> {
    let play_pause = MenuItemBuilder::with_id("play_pause", "播放 / 暂停").build(app)?;
    let prev = MenuItemBuilder::with_id("prev", "上一首").build(app)?;
    let next = MenuItemBuilder::with_id("next", "下一首").build(app)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let show = MenuItemBuilder::with_id("show", "显示 Encore").build(app)?;
    let quit = MenuItemBuilder::with_id("quit", "退出").build(app)?;

    let menu = MenuBuilder::new(app)
        .items(&[&play_pause, &prev, &next, &sep, &show, &quit])
        .build()?;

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
                app.exit(0);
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

pub fn show_main_window(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.emit("window:visibility", true);
    }
}
