#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::WebviewWindow;

#[tauri::command]
fn set_desktop_pet_mode(window: WebviewWindow, enabled: bool) -> Result<(), String> {
    window.set_decorations(!enabled).map_err(|e| e.to_string())?;
    window.set_always_on_top(enabled).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn set_click_through(window: WebviewWindow, ignore: bool) -> Result<(), String> {
    window
        .set_ignore_cursor_events(ignore)
        .map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            set_desktop_pet_mode,
            set_click_through
        ])
        .run(tauri::generate_context!())
        .expect("error while running Lumia Live2D Studio desktop app");
}
