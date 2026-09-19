use std::process::Command;
use std::env;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};

fn get_python_script_path() -> std::path::PathBuf {
    if let Ok(mut exe_path) = env::current_exe() {
        exe_path.pop();
        let prod_script = exe_path.join("bin").join("rekordbox_engine.py");
        if prod_script.exists() {
            return prod_script;
        }
        let bundle_script = exe_path.join("../Resources/bin/rekordbox_engine.py");
        if bundle_script.exists() {
            return bundle_script;
        }
    }

    let current_dir = env::current_dir().unwrap_or_default();
    if current_dir.ends_with("src-tauri") {
        current_dir.join("bin/rekordbox_engine.py")
    } else {
        current_dir.join("src-tauri/bin/rekordbox_engine.py")
    }
}

// std::process::Command::output() blocks the calling OS thread until the
// child exits. Calling it directly inside an `async fn` command (as all
// five below now correctly avoid) can stall the runtime thread driving the
// webview's IPC/event loop for however long the python subprocess takes -
// on a cache-cold call that's several seconds of a fully unresponsive
// window. spawn_blocking moves the blocking wait off that thread.
async fn run_python(args: Vec<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        Command::new("python3").args(&args).output().map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
    .map(|output| String::from_utf8_lossy(&output.stdout).to_string())
}

#[tauri::command]
async fn get_rekordbox_tracks() -> Result<String, String> {
    let engine_path = get_python_script_path();
    run_python(vec![engine_path.to_string_lossy().to_string()]).await
}

#[tauri::command]
async fn get_live_track() -> Result<String, String> {
    let engine_path = get_python_script_path();
    run_python(vec![engine_path.to_string_lossy().to_string(), "--live".into()]).await
}

#[tauri::command]
async fn export_playlist(tracks_json: String, file_path: String) -> Result<String, String> {
    let engine_path = get_python_script_path();
    run_python(vec![engine_path.to_string_lossy().to_string(), "--export".into(), tracks_json, file_path]).await
}

#[tauri::command]
async fn get_track_view(mode: String, crate_id: Option<String>, limit: Option<u32>, exclude: Option<Vec<String>>, crowd_mode: Option<String>, crate_filter: Option<String>) -> Result<String, String> {
    let engine_path = get_python_script_path();
    let args = vec![
        engine_path.to_string_lossy().to_string(),
        "--view".into(),
        mode,
        crate_id.unwrap_or_default(),
        limit.unwrap_or(20).to_string(),
        serde_json::to_string(&exclude.unwrap_or_default()).unwrap_or_else(|_| "[]".into()),
        crowd_mode.unwrap_or_default(),
        crate_filter.unwrap_or_default(),
    ];
    run_python(args).await
}

#[tauri::command]
async fn get_trending(tracks_json: String) -> Result<String, String> {
    let engine_path = get_python_script_path();
    run_python(vec![engine_path.to_string_lossy().to_string(), "--trending".into(), tracks_json]).await
}

// --- Floating widget window management (purely additive; does not touch
// the "main" window's existing behavior beyond hide()/show()/setFocus(),
// which don't affect anything already running inside it). ---

const WIDGET_COLLAPSED_SIZE: (f64, f64) = (72.0, 72.0);

#[tauri::command]
async fn collapse_to_widget(app: AppHandle) -> Result<(), String> {
    if app.get_webview_window("widget").is_none() {
        WebviewWindowBuilder::new(&app, "widget", WebviewUrl::App("index.html?window=widget".into()))
            .title("SmartSet Studio Widget")
            .inner_size(WIDGET_COLLAPSED_SIZE.0, WIDGET_COLLAPSED_SIZE.1)
            .resizable(false)
            .decorations(false)
            .transparent(true)
            .always_on_top(true)
            .skip_taskbar(true)
            .shadow(false)
            .build()
            .map_err(|e| e.to_string())?;
    } else if let Some(widget) = app.get_webview_window("widget") {
        widget.show().map_err(|e| e.to_string())?;
    }

    if let Some(main) = app.get_webview_window("main") {
        main.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn restore_main_window(app: AppHandle) -> Result<(), String> {
    if let Some(main) = app.get_webview_window("main") {
        main.show().map_err(|e| e.to_string())?;
        main.set_focus().map_err(|e| e.to_string())?;
    }
    if let Some(widget) = app.get_webview_window("widget") {
        widget.hide().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
async fn resize_widget_window(app: AppHandle, width: f64, height: f64) -> Result<(), String> {
    if let Some(widget) = app.get_webview_window("widget") {
        widget
            .set_size(tauri::LogicalSize::new(width, height))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_rekordbox_tracks, get_live_track, export_playlist, get_track_view, get_trending,
            collapse_to_widget, restore_main_window, resize_widget_window
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
