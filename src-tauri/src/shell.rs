use tauri::AppHandle;
#[cfg(desktop)]
use tauri::Manager;

#[cfg(desktop)]
use tauri::{
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    Emitter, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
#[cfg(desktop)]
use tauri_plugin_autostart::ManagerExt;

#[cfg(desktop)]
fn restore(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
        let _ = window.emit("shell-restored", ());
    }
}

#[cfg(desktop)]
fn tray(app: &tauri::App) -> tauri::Result<()> {
    let panel = WebviewWindowBuilder::new(app, "tray-panel", WebviewUrl::App("tray.html".into()))
        .title("WavePilot")
        .inner_size(330., 356.)
        .decorations(false)
        .resizable(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
        .focused(false)
        .build()?;
    let popup = panel.clone();
    panel.on_window_event(move |event| match event {
        WindowEvent::Focused(false) => {
            let _ = popup.hide();
        }
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            let _ = popup.hide();
        }
        _ => {}
    });
    let mut builder = TrayIconBuilder::with_id("wavepilot")
        .tooltip("频航 WavePilot")
        .show_menu_on_left_click(false)
        .show_menu_on_right_click(cfg!(target_os = "linux"))
        .on_tray_icon_event(move |icon, event| {
            if let TrayIconEvent::Click {
                button,
                button_state: MouseButtonState::Up,
                position,
                ..
            } = event
            {
                let app = icon.app_handle();
                if button == MouseButton::Left {
                    let _ = panel.hide();
                    restore(app);
                    return;
                }
                if button != MouseButton::Right {
                    return;
                }
                if let Ok(Some(m)) = app.monitor_from_point(position.x, position.y) {
                    let r = m.work_area();
                    let scale = m.scale_factor();
                    let xy = |p: f64, start: i32, len: u32, dim: f64| {
                        let end = start + len as i32 - (dim * scale).ceil() as i32 - 6;
                        (p as i32 + 4).clamp(start + 4, end.max(start + 4))
                    };
                    let _ = panel.set_position(tauri::PhysicalPosition::new(
                        xy(position.x, r.position.x, r.size.width, 330.),
                        xy(position.y, r.position.y, r.size.height, 356.),
                    ));
                }
                let _ = panel.show();
                let _ = panel.set_focus();
                let _ = app.emit_to("main", "tray-refresh", ());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    #[cfg(target_os = "linux")]
    {
        use tauri::menu::{Menu, MenuItem};
        let open = MenuItem::with_id(app, "wp-open", "打开主界面", true, None::<&str>)?;
        let menu = MenuItem::with_id(app, "wp-panel", "快捷操作", true, None::<&str>)?;
        let quit = MenuItem::with_id(app, "wp-quit", "退出软件", true, None::<&str>)?;
        builder = builder
            .menu(&Menu::with_items(app, &[&open, &menu, &quit])?)
            .on_menu_event(|app, e| match e.id().as_ref() {
                "wp-open" => restore(app),
                "wp-quit" => {
                    let _ = app.emit_to("main", "shell-quit", ());
                }
                "wp-panel" => {
                    if let Some(p) = app.get_webview_window("tray-panel") {
                        let _ = p.center();
                        let _ = p.show();
                        let _ = p.set_focus();
                        let _ = app.emit_to("main", "tray-refresh", ());
                    }
                }
                _ => {}
            });
    }
    let icon = builder.build(app)?;
    app.manage(icon);
    let _ = app.emit_to("main", "tray-refresh", ());
    Ok(())
}

#[cfg(desktop)]
pub fn install(builder: tauri::Builder<tauri::Wry>) -> tauri::Builder<tauri::Wry> {
    builder
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            // A second launch must not reopen a window deliberately hidden to the tray.
            if let Some(window) = app.get_webview_window("main") {
                if window.is_visible().unwrap_or(false) {
                    restore(app);
                }
            }
        }))
        .plugin(
            tauri_plugin_autostart::Builder::new()
                .args(["--autostart"])
                .build(),
        )
        .setup(|app| {
            if let Err(e) = tray(app) {
                eprintln!("无法创建托盘图标: {e}");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" {
                if let WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.emit("shell-close", ());
                }
            }
        })
}

// Both paths come from the native app. The frontend cannot supply a filesystem path.
#[tauri::command]
pub fn shell_state(app: AppHandle) -> serde_json::Value {
    #[cfg(desktop)]
    return serde_json::json!({
        "desktop": true,
        "tray": app.try_state::<tauri::tray::TrayIcon>().is_some(),
        "autostart": app.autolaunch().is_enabled().ok(),
        "login": std::env::args_os().any(|a| a == "--autostart"),
        "pinned": app.get_webview_window("main").and_then(|w|w.is_always_on_top().ok()),
        "maximized": app.get_webview_window("main").and_then(|w|w.is_maximized().ok()).unwrap_or(false)
    });
    #[cfg(mobile)]
    {
        let _ = app;
        serde_json::json!({"desktop":false,"tray":false})
    }
}

#[tauri::command]
pub async fn set_window_pinned(app: AppHandle, enabled: bool) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        let window = app.get_webview_window("main").ok_or("主窗口不存在")?;
        window
            .set_always_on_top(enabled)
            .map_err(|e| e.to_string())?;
        // Window managers can apply the request on a later event-loop iteration.
        // Keep the UI thread free while waiting for the native state to settle.
        tauri::async_runtime::spawn_blocking(move || {
            for _ in 0..12 {
                let current = window.is_always_on_top().map_err(|e| e.to_string())?;
                if current == enabled {
                    return Ok(current);
                }
                std::thread::sleep(std::time::Duration::from_millis(25));
            }
            window.is_always_on_top().map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(mobile)]
    {
        let _ = (app, enabled);
        Err("窗口置顶仅适用于桌面端".into())
    }
}

#[tauri::command]
pub fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    #[cfg(desktop)]
    {
        let service = app.autolaunch();
        if enabled {
            service.enable()
        } else {
            service.disable()
        }
        .map_err(|e| e.to_string())?;
        service.is_enabled().map_err(|e| e.to_string())
    }
    #[cfg(mobile)]
    {
        let _ = (app, enabled);
        Err("此平台不提供桌面开机自启".into())
    }
}

#[tauri::command]
pub async fn shell_action(app: AppHandle, action: String) -> Result<bool, String> {
    if action == "quit" {
        app.exit(0);
        return Ok(false);
    }
    #[cfg(desktop)]
    {
        let w = app.get_webview_window("main").ok_or("主窗口不存在")?;
        if let Some(target) = action.strip_prefix("tray-") {
            if let Some(panel) = app.get_webview_window("tray-panel") {
                let _ = panel.hide();
            }
            match target {
                "dismiss" => {}
                "quit" => {
                    let _ = w.emit("shell-quit", ());
                }
                "home" => restore(&app),
                "radio" | "servers" | "logs" | "qso" | "status" | "permissions" | "pin"
                | "link" => {
                    if !matches!(target, "pin" | "link") {
                        restore(&app);
                    }
                    w.emit("tray-command", target).map_err(|e| e.to_string())?;
                }
                _ => return Err("未知托盘操作".into()),
            }
            return Ok(true);
        }
        match action.as_str() {
            "minimize" => w.minimize(),
            "toggle" if w.is_maximized().unwrap_or(false) => w.unmaximize(),
            "toggle" => w.maximize(),
            "drag" => w.start_dragging(),
            "hide" if app.try_state::<tauri::tray::TrayIcon>().is_some() => w.hide(),
            "hide" => return Err("系统托盘不可用，窗口已保留。".into()),
            "maximized" => return w.is_maximized().map_err(|e| e.to_string()),
            _ => return Err("未知窗口操作".into()),
        }
        .map_err(|e| e.to_string())?;
        Ok(w.is_maximized().unwrap_or(false))
    }
    #[cfg(mobile)]
    Err("移动端使用应用内窗口控制".into())
}

#[tauri::command]
pub fn tray_status(
    window: tauri::WebviewWindow,
    status: Option<serde_json::Value>,
) -> Option<serde_json::Value> {
    static STATUS: std::sync::Mutex<Option<serde_json::Value>> = std::sync::Mutex::new(None);
    let mut state = STATUS.lock().ok()?;
    if window.label() == "main" && status.is_some() {
        *state = status;
        return None;
    }
    if window.label() == "tray-panel" {
        state.clone()
    } else {
        None
    }
}
