//! Client for the local AI sound server (ai-server/server.py). The server runs a text-to-audio model
//! from Hugging Face on the user's own GPU (or a GPU box they point the app at) and returns WAV bytes.

use std::path::{Path, PathBuf};
use std::time::Duration;

use reqwest::Url;
use serde::{Deserialize, Serialize};

use crate::{files, pull};

/// Separate client: generation can take minutes, and the server is the user's own, so no redirects.
pub struct AiClient(pub reqwest::Client);

pub fn client() -> Result<AiClient, String> {
    reqwest::Client::builder()
        .user_agent(concat!("SoundCutter/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(20 * 60))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map(AiClient)
        .map_err(|e| e.to_string())
}

/// Largest generated file we accept (30 s of 48 kHz stereo float is ~11 MB).
const MAX_BYTES: usize = 64 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GenerateRequest {
    pub prompt: String,
    #[serde(default)]
    pub negative_prompt: String,
    pub seconds: f32,
    pub steps: u32,
    pub cfg: f32,
    pub seed: Option<u64>,
}

fn base_url(server: &str) -> Result<Url, String> {
    let s = server.trim();
    let s = if s.contains("://") { s.to_string() } else { format!("http://{s}") };
    let url = Url::parse(&s).map_err(|_| format!("“{server}” isn't a valid server address"))?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return Err("The AI server address must start with http:// or https://".into());
    }
    Ok(url)
}

fn endpoint(server: &str, path: &str) -> Result<Url, String> {
    let mut base = base_url(server)?;
    if !base.path().ends_with('/') {
        let p = format!("{}/", base.path());
        base.set_path(&p);
    }
    base.join(path).map_err(|e| e.to_string())
}

fn describe(err: &reqwest::Error, server: &str) -> String {
    if err.is_connect() {
        format!("Can't reach the AI server at {server}. Start it with ai-server/start (see ai-server/README.md), then try again.")
    } else if err.is_timeout() {
        "The AI server took too long to answer.".into()
    } else {
        err.to_string()
    }
}

async fn error_text(resp: reqwest::Response) -> String {
    let code = resp.status();
    let body = resp.text().await.unwrap_or_default();
    let msg = serde_json::from_str::<serde_json::Value>(&body)
        .ok()
        .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(str::to_string))
        .unwrap_or_else(|| body.chars().take(300).collect());
    match code.as_u16() {
        401 | 403 => "The AI server refused the token. Check the token in Settings.".into(),
        _ if msg.is_empty() => format!("The AI server answered {code}"),
        _ => msg,
    }
}

fn authed(req: reqwest::RequestBuilder, token: &str) -> reqwest::RequestBuilder {
    if token.trim().is_empty() {
        req
    } else {
        req.bearer_auth(token.trim())
    }
}

/// GET /health. Returns the server's JSON (model, sample rate, device, licence...).
pub async fn health(client: &AiClient, server: &str, token: &str) -> Result<serde_json::Value, String> {
    let url = endpoint(server, "health")?;
    let resp = authed(client.0.get(url).timeout(Duration::from_secs(10)), token).send().await.map_err(|e| describe(&e, server))?;
    if !resp.status().is_success() {
        return Err(error_text(resp).await);
    }
    let text = resp.text().await.map_err(|e| describe(&e, server))?;
    serde_json::from_str(&text).map_err(|e| format!("The AI server sent something unexpected: {e}"))
}

/// A short, file-safe name from the prompt.
pub fn slug(prompt: &str) -> String {
    let words: Vec<String> = prompt
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .take(6)
        .map(|w| w.to_lowercase())
        .collect();
    let s = words.join("_");
    if s.is_empty() { "generated".into() } else { s.chars().take(48).collect() }
}

/// POST /generate, then save the returned audio into `dir`. Returns the saved path.
pub async fn generate(client: &AiClient, server: &str, token: &str, req: &GenerateRequest, dir: &Path) -> Result<PathBuf, String> {
    if req.prompt.trim().is_empty() {
        return Err("Describe the sound first.".into());
    }
    let url = endpoint(server, "generate")?;
    let body = serde_json::to_vec(req).map_err(|e| e.to_string())?;
    let resp = authed(client.0.post(url), token).header(reqwest::header::CONTENT_TYPE, "application/json").body(body).send().await.map_err(|e| describe(&e, server))?;
    if !resp.status().is_success() {
        return Err(error_text(resp).await);
    }
    if resp.content_length().is_some_and(|n| n as usize > MAX_BYTES) {
        return Err("The AI server sent a file that is too large.".into());
    }
    let bytes = resp.bytes().await.map_err(|e| describe(&e, server))?;
    if bytes.len() > MAX_BYTES {
        return Err("The AI server sent a file that is too large.".into());
    }
    if !pull::looks_like_audio(&bytes) {
        return Err("The AI server didn't send audio back.".into());
    }
    std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    let name = files::with_extension(&files::sanitize_file_name(&slug(&req.prompt)), "wav");
    let path = files::unique_path(dir, &name, false);
    std::fs::write(&path, &bytes).map_err(|e| format!("{}: {e}", path.display()))?;
    Ok(path)
}

pub fn default_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("generated")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::{Arc, Mutex};

    fn wav() -> Vec<u8> {
        let data = vec![0u8; 400];
        let mut v = Vec::new();
        v.extend_from_slice(b"RIFF");
        v.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        v.extend_from_slice(b"WAVEfmt ");
        v.extend_from_slice(&16u32.to_le_bytes());
        v.extend_from_slice(&1u16.to_le_bytes());
        v.extend_from_slice(&1u16.to_le_bytes());
        v.extend_from_slice(&48000u32.to_le_bytes());
        v.extend_from_slice(&96000u32.to_le_bytes());
        v.extend_from_slice(&2u16.to_le_bytes());
        v.extend_from_slice(&16u16.to_le_bytes());
        v.extend_from_slice(b"data");
        v.extend_from_slice(&(data.len() as u32).to_le_bytes());
        v.extend_from_slice(&data);
        v
    }

    /// Tiny mock of the AI server. Records the last request it saw.
    fn server(token: &'static str) -> (String, Arc<Mutex<String>>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(String::new()));
        let seen2 = seen.clone();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut buf = vec![0u8; 65536];
                let mut n = 0;
                // Read headers and the body (Content-Length) fully.
                loop {
                    let k = stream.read(&mut buf[n..]).unwrap_or(0);
                    n += k;
                    let text = String::from_utf8_lossy(&buf[..n]).to_string();
                    if let Some(h) = text.find("\r\n\r\n") {
                        let len = text
                            .lines()
                            .find_map(|l| l.to_ascii_lowercase().strip_prefix("content-length:").map(|v| v.trim().parse::<usize>().unwrap_or(0)))
                            .unwrap_or(0);
                        if n >= h + 4 + len || k == 0 {
                            break;
                        }
                    } else if k == 0 {
                        break;
                    }
                }
                let req = String::from_utf8_lossy(&buf[..n]).to_string();
                *seen2.lock().unwrap() = req.clone();
                let path = req.split_whitespace().nth(1).unwrap_or("/").to_string();
                let authed = req.to_ascii_lowercase().contains(&format!("authorization: bearer {token}"));
                let (code, ctype, body): (u16, &str, Vec<u8>) = if !authed {
                    (401, "application/json", br#"{"error":"bad token"}"#.to_vec())
                } else if path == "/health" {
                    (200, "application/json", br#"{"ok":true,"model":"test"}"#.to_vec())
                } else if path == "/generate" && req.contains("\"prompt\":\"html please\"") {
                    (200, "text/html", b"<html></html>".to_vec())
                } else if path == "/generate" && req.contains("\"prompt\":\"fail\"") {
                    (500, "application/json", br#"{"error":"CUDA out of memory"}"#.to_vec())
                } else if path == "/generate" {
                    (200, "audio/wav", wav())
                } else {
                    (404, "text/plain", b"nope".to_vec())
                };
                let head = format!("HTTP/1.1 {code} X\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len());
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
            }
        });
        (format!("http://{addr}"), seen)
    }

    fn req(prompt: &str) -> GenerateRequest {
        GenerateRequest { prompt: prompt.into(), negative_prompt: String::new(), seconds: 3.0, steps: 50, cfg: 4.0, seed: Some(7) }
    }

    #[test]
    fn slugs_and_urls() {
        assert_eq!(slug("Heavy tank engine idle, low rumble, loop!"), "heavy_tank_engine_idle_low_rumble");
        assert_eq!(slug("!!!"), "generated");
        assert_eq!(endpoint("127.0.0.1:7865", "generate").unwrap().as_str(), "http://127.0.0.1:7865/generate");
        assert_eq!(endpoint("https://gpu.example.com/sfx", "health").unwrap().as_str(), "https://gpu.example.com/sfx/health");
        assert!(endpoint("file:///etc/passwd", "x").is_err());
    }

    #[tokio::test(flavor = "multi_thread")]
    async fn talks_to_the_server() {
        let (url, seen) = server("s3cret");
        let c = client().unwrap();
        let dir = std::env::temp_dir().join(format!("sc-ai-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);

        assert_eq!(health(&c, &url, "s3cret").await.unwrap()["model"], "test");
        assert!(health(&c, &url, "wrong").await.unwrap_err().contains("token"));

        let p = generate(&c, &url, "s3cret", &req("Tank cannon shot"), &dir).await.unwrap();
        assert_eq!(p.file_name().unwrap(), "tank_cannon_shot.wav");
        assert!(pull::looks_like_audio(&std::fs::read(&p).unwrap()));
        let body = seen.lock().unwrap().clone();
        assert!(body.contains("\"seconds\":3.0") && body.contains("\"seed\":7") && body.contains("\"negativePrompt\""));

        // Same prompt again gets a new file instead of overwriting.
        let p2 = generate(&c, &url, "s3cret", &req("Tank cannon shot"), &dir).await.unwrap();
        assert_ne!(p, p2);

        assert_eq!(generate(&c, &url, "s3cret", &req("fail"), &dir).await.unwrap_err(), "CUDA out of memory");
        assert!(generate(&c, &url, "s3cret", &req("html please"), &dir).await.unwrap_err().contains("didn't send audio"));
        assert!(generate(&c, &url, "s3cret", &req("  "), &dir).await.is_err());

        let dead = generate(&c, "http://127.0.0.1:9", "", &req("x"), &dir).await.unwrap_err();
        assert!(dead.contains("Can't reach"), "{dead}");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
