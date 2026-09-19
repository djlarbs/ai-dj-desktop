use std::process::Command;
use std::env;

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

#[tauri::command]
async fn get_rekordbox_tracks() -> Result<String, String> {
    let engine_path = get_python_script_path();
    let output = Command::new("python3").arg(&engine_path).output().map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

#[tauri::command]
async fn get_live_track() -> Result<String, String> {
    let engine_path = get_python_script_path();
    let output = Command::new("python3").arg(&engine_path).arg("--live").output().map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

#[tauri::command]
async fn export_playlist(tracks_json: String, file_path: String) -> Result<String, String> {
    let engine_path = get_python_script_path();
    let output = Command::new("python3").arg(&engine_path).arg("--export").arg(tracks_json).arg(file_path).output().map_err(|e| e.to_string())?;
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![get_rekordbox_tracks, get_live_track, export_playlist])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
