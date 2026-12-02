use tauri::{WebviewUrl, WebviewWindowBuilder};

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![quit_app])
        .setup(|app| {
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            let mut builder = WebviewWindowBuilder::new(app, "friend-star", WebviewUrl::App("index.html?view=friend&id=star&init=1".into()))
                .title("별꼬리").inner_size(80.0, 80.0).transparent(true)
                .decorations(false).always_on_top(true).skip_taskbar(true).shadow(false);
            if let Some(monitor) = app.primary_monitor()? {
                let factor = monitor.scale_factor();
                let area = monitor.work_area();
                builder = builder.position((area.position.x as f64 + area.size.width as f64) / factor - 160.0, (area.position.y as f64 + area.size.height as f64) / factor - 180.0);
            }
            builder.build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run Comet v2 mock");
}
