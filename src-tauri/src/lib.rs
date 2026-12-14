mod ai;
mod files;
mod links;
mod pull;

use std::path::{Path, PathBuf};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager};

pub use links::Link;

/// Read a whole file and hand the raw bytes to the web view (no JSON encoding).
#[tauri::command]
fn read_file(path: String) -> Result<Response, String> {
    std::fs::read(&path).map(Response::new).map_err(|e| format!("{path}: {e}"))
}

fn header(request: &Request<'_>, key: &str) -> Result<String, String> {
    let raw = request
        .headers()
        .get(key)
        .ok_or_else(|| format!("missing {key} header"))?
        .to_str()
        .map_err(|e| e.to_string())?;
    files::percent_decode(raw)
}

/// Write an exported clip. Body: raw WAV bytes. Headers: x-dir, x-name (percent-encoded), x-overwrite.
/// Returns the path that was written.
#[tauri::command]
fn write_audio_file(request: Request<'_>) -> Result<String, String> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected raw bytes".into());
    };
    let dir = PathBuf::from(header(&request, "x-dir")?);
    let name = header(&request, "x-name")?;
    let overwrite = header(&request, "x-overwrite").map(|v| v == "1").unwrap_or(false);
    std::fs::create_dir_all(&dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let path = files::target_path(&dir, &name, overwrite);
    std::fs::write(&path, bytes).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(path.to_string_lossy().into_owned())
}

fn links_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("links.json"))
}

#[tauri::command]
fn load_links(app: AppHandle) -> Result<Vec<Link>, String> {
    links::load(&links_path(&app)?)
}

#[tauri::command]
fn save_links(app: AppHandle, links: Vec<Link>) -> Result<(), String> {
    links::save(&links_path(&app)?, &links)
}

/// Where links are kept, shown in the UI so the user can back the file up.
#[tauri::command]
fn links_file(app: AppHandle) -> Result<String, String> {
    Ok(links_path(&app)?.to_string_lossy().into_owned())
}

fn pulled_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(pull::default_dir(&app.path().app_data_dir().map_err(|e| e.to_string())?))
}

/// Pull the audio behind one link (a direct audio file, or audio files a page serves directly)
/// into `dir`, or the app's "pulled" folder when `dir` is empty. Streaming platforms are refused.
#[tauri::command]
async fn pull_link(app: AppHandle, client: tauri::State<'_, reqwest::Client>, url: String, dir: Option<String>) -> Result<pull::PullResult, String> {
    let dir = match dir {
        Some(d) if !d.trim().is_empty() => PathBuf::from(d),
        _ => pulled_dir(&app)?,
    };
    Ok(pull::pull(&client, &url, &dir).await)
}

#[tauri::command]
fn pulled_folder(app: AppHandle) -> Result<String, String> {
    Ok(pulled_dir(&app)?.to_string_lossy().into_owned())
}

fn generated_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(ai::default_dir(&app.path().app_data_dir().map_err(|e| e.to_string())?))
}

/// Ask the AI sound server what it is running.
#[tauri::command]
async fn ai_health(client: tauri::State<'_, ai::AiClient>, server: String, token: String) -> Result<serde_json::Value, String> {
    ai::health(&client, &server, &token).await
}

/// Generate a sound with the AI server and save it in the app's "generated" folder. Returns its path.
#[tauri::command]
async fn ai_generate(app: AppHandle, client: tauri::State<'_, ai::AiClient>, server: String, token: String, request: ai::GenerateRequest) -> Result<String, String> {
    let dir = generated_dir(&app)?;
    ai::generate(&client, &server, &token, &request, &dir).await.map(|p| p.to_string_lossy().into_owned())
}

#[tauri::command]
fn generated_folder(app: AppHandle) -> Result<String, String> {
    Ok(generated_dir(&app)?.to_string_lossy().into_owned())
}

#[tauri::command]
fn path_exists(path: String) -> bool {
    Path::new(&path).exists()
}

/// Audio files passed on the command line ("Open with" / `sound-cutter a.wav b.wav`).
#[tauri::command]
fn startup_files() -> Vec<String> {
    files::existing_files(std::env::args().skip(1))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let client = pull::client().expect("HTTP client");
    tauri::Builder::default()
        .manage(client)
        .manage(ai::client().expect("AI HTTP client"))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(tauri::generate_handler![read_file, write_audio_file, load_links, save_links, links_file, path_exists, startup_files, pull_link, pulled_folder, ai_health, ai_generate, generated_folder])
        .run(tauri::generate_context!())
        .expect("error while running Sound Cutter");
}
