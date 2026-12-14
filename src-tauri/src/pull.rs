//! The link pool's audio puller.
//!
//! For each link: if it points straight at an audio file, download it. If it is a web page
//! (or a podcast feed), look for audio files the page serves directly (`<audio>`/`<source>`
//! tags, links to .mp3/.wav/..., `og:audio`, feed enclosures) and download those.
//!
//! It deliberately does not rip streams: streaming platforms (YouTube, SoundCloud, Spotify, ...)
//! are refused, HLS/DASH playlists are refused, and nothing tries to get past a sign-in.
//! No cookies or credentials are sent.

use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use regex::Regex;
use reqwest::header::{HeaderMap, CONTENT_DISPOSITION, CONTENT_TYPE};
use reqwest::Url;

use crate::files;

/// Audio file extensions the puller will download.
pub const AUDIO_EXTS: &[&str] = &["mp3", "wav", "wave", "ogg", "oga", "opus", "flac", "m4a", "aac", "aif", "aiff"];
/// Streaming playlists: a stream, not a file.
const PLAYLIST_EXTS: &[&str] = &["m3u8", "mpd", "m3u", "pls", "f4m", "ism"];

/// Largest single file the puller will save.
pub const MAX_AUDIO_BYTES: u64 = 400 * 1024 * 1024;
/// Largest page it will read when looking for audio.
const MAX_PAGE_BYTES: u64 = 8 * 1024 * 1024;
/// Most files taken from one page.
pub const MAX_FILES_PER_PAGE: usize = 40;

/// Sites whose audio is only streamed and whose terms don't allow downloading it.
const PLATFORMS: &[(&str, &str)] = &[
    ("youtube.com", "YouTube"),
    ("youtu.be", "YouTube"),
    ("youtube-nocookie.com", "YouTube"),
    ("googlevideo.com", "YouTube"),
    ("soundcloud.com", "SoundCloud"),
    ("snd.sc", "SoundCloud"),
    ("sndcdn.com", "SoundCloud"),
    ("spotify.com", "Spotify"),
    ("spotify.link", "Spotify"),
    ("scdn.co", "Spotify"),
    ("music.apple.com", "Apple Music"),
    ("music.amazon.com", "Amazon Music"),
    ("deezer.com", "Deezer"),
    ("deezer.page.link", "Deezer"),
    ("tidal.com", "Tidal"),
    ("qobuz.com", "Qobuz"),
    ("pandora.com", "Pandora"),
    ("napster.com", "Napster"),
    ("mixcloud.com", "Mixcloud"),
    ("bandcamp.com", "Bandcamp"),
    ("bcbits.com", "Bandcamp"),
    ("audiomack.com", "Audiomack"),
    ("anghami.com", "Anghami"),
    ("boomplay.com", "Boomplay"),
    ("jiosaavn.com", "JioSaavn"),
    ("gaana.com", "Gaana"),
    ("music.163.com", "NetEase Cloud Music"),
    ("y.qq.com", "QQ Music"),
    ("iheart.com", "iHeart"),
    ("tunein.com", "TuneIn"),
    ("twitch.tv", "Twitch"),
    ("kick.com", "Kick"),
    ("tiktok.com", "TikTok"),
    ("instagram.com", "Instagram"),
    ("facebook.com", "Facebook"),
    ("fb.watch", "Facebook"),
    ("twitter.com", "X"),
    ("x.com", "X"),
    ("vimeo.com", "Vimeo"),
    ("dailymotion.com", "Dailymotion"),
    ("bilibili.com", "Bilibili"),
    ("nicovideo.jp", "Niconico"),
    ("rumble.com", "Rumble"),
];

/// The platform's name when a URL belongs to a streaming platform the puller refuses.
pub fn blocked_platform(url: &Url) -> Option<&'static str> {
    let host = url.host_str()?.trim_end_matches('.').to_ascii_lowercase();
    PLATFORMS
        .iter()
        .find(|(domain, _)| host == *domain || host.ends_with(&format!(".{domain}")))
        .map(|(_, name)| *name)
}

/// Lower-case extension of the URL's path (query and fragment ignored).
pub fn url_extension(url: &Url) -> Option<String> {
    let last = url.path_segments()?.next_back()?;
    let (_, ext) = last.rsplit_once('.')?;
    Some(ext.to_ascii_lowercase())
}

pub fn has_audio_extension(url: &Url) -> bool {
    url_extension(url).is_some_and(|e| AUDIO_EXTS.contains(&e.as_str()))
}

pub fn is_playlist(url: &Url) -> bool {
    url_extension(url).is_some_and(|e| PLAYLIST_EXTS.contains(&e.as_str()))
}

fn is_playlist_type(content_type: &str) -> bool {
    let ct = content_type.to_ascii_lowercase();
    ct.contains("mpegurl") || ct.contains("dash+xml") || ct.contains("x-scpls")
}

/// Does the start of this file look like audio (WAV, AIFF, MP3, Ogg, FLAC, MP4/M4A, AAC)?
pub fn looks_like_audio(head: &[u8]) -> bool {
    let at = |i: usize, sig: &[u8]| head.len() >= i + sig.len() && &head[i..i + sig.len()] == sig;
    (at(0, b"RIFF") && (at(8, b"WAVE") || at(8, b"RF64")))
        || at(0, b"RF64")
        || (at(0, b"FORM") && (at(8, b"AIFF") || at(8, b"AIFC")))
        || at(0, b"ID3")
        || at(0, b"OggS")
        || at(0, b"fLaC")
        || at(4, b"ftyp")
        || (head.len() >= 2 && head[0] == 0xFF && (head[1] & 0xE0) == 0xE0)
}

/// File extension for an audio content type, used when the URL has none.
fn extension_for(content_type: &str, head: &[u8]) -> &'static str {
    let ct = content_type.to_ascii_lowercase();
    let by_type = [
        ("mpeg", "mp3"),
        ("mp3", "mp3"),
        ("wav", "wav"),
        ("wave", "wav"),
        ("flac", "flac"),
        ("ogg", "ogg"),
        ("opus", "opus"),
        ("aiff", "aiff"),
        ("mp4", "m4a"),
        ("m4a", "m4a"),
        ("aac", "aac"),
    ];
    if let Some((_, ext)) = by_type.iter().find(|(k, _)| ct.contains(k)) {
        return ext;
    }
    let at = |i: usize, sig: &[u8]| head.len() >= i + sig.len() && &head[i..i + sig.len()] == sig;
    if at(0, b"RIFF") || at(0, b"RF64") {
        "wav"
    } else if at(0, b"FORM") {
        "aiff"
    } else if at(0, b"OggS") {
        "ogg"
    } else if at(0, b"fLaC") {
        "flac"
    } else if at(4, b"ftyp") {
        "m4a"
    } else {
        "mp3"
    }
}

fn regex(cell: &'static OnceLock<Regex>, pattern: &str) -> &'static Regex {
    cell.get_or_init(|| Regex::new(pattern).expect("valid regex"))
}

fn decode_entities(s: &str) -> String {
    s.replace("&amp;", "&")
        .replace("&#38;", "&")
        .replace("&#x26;", "&")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
}

/// Every attribute of one tag, names lower-cased.
fn attributes(tag: &str) -> Vec<(String, String)> {
    static ATTR: OnceLock<Regex> = OnceLock::new();
    regex(&ATTR, r#"([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))"#)
        .captures_iter(tag)
        .map(|c| {
            let value = c.get(2).or(c.get(3)).or(c.get(4)).map_or("", |m| m.as_str());
            (c[1].to_ascii_lowercase(), decode_entities(value.trim()))
        })
        .collect()
}

/// Find the audio files a page (HTML, RSS or Atom) serves directly, resolved against `base`.
/// Order follows the page; duplicates and streaming playlists are dropped.
pub fn find_audio_urls(page: &str, base: &Url) -> Vec<Url> {
    static TAG: OnceLock<Regex> = OnceLock::new();
    static RAW: OnceLock<Regex> = OnceLock::new();
    let tags = regex(&TAG, r"(?is)<(audio|source|a|link|meta|enclosure|embed|media:content|base)\b[^>]*>");
    let raw = regex(
        &RAW,
        r#"(?i)(?:https?:)?//[^\s"'<>()\\{}|^`]+?\.(?:mp3|wav|wave|ogg|oga|opus|flac|m4a|aac|aiff?)(?:\?[^\s"'<>()\\{}|^`]*)?(?:["'<\s)\\]|$)"#,
    );

    let mut base = base.clone();
    let mut found: Vec<Url> = Vec::new();
    let push = |base: &Url, candidate: &str, trust_type: bool, found: &mut Vec<Url>| {
        let candidate = candidate.trim();
        if candidate.is_empty() || candidate.starts_with("data:") || candidate.starts_with("blob:") || candidate.starts_with("javascript:") {
            return;
        }
        let Ok(url) = base.join(candidate) else { return };
        if !matches!(url.scheme(), "http" | "https") || is_playlist(&url) {
            return;
        }
        if !(trust_type || has_audio_extension(&url)) {
            return;
        }
        let mut key = url.clone();
        key.set_fragment(None);
        if !found.contains(&key) {
            found.push(key);
        }
    };

    for cap in tags.captures_iter(page) {
        let name = cap[1].to_ascii_lowercase();
        let attrs = attributes(&cap[0]);
        let get = |k: &str| attrs.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
        let audio_type = get("type").is_some_and(|t| t.to_ascii_lowercase().starts_with("audio/"));
        match name.as_str() {
            "base" => {
                if let Some(href) = get("href") {
                    if let Ok(b) = base.join(href) {
                        base = b;
                    }
                }
            }
            // An <audio src> is audio by definition.
            "audio" => {
                if let Some(src) = get("src") {
                    push(&base, src, true, &mut found);
                }
            }
            // <source> also appears in <video> and <picture>, so it needs an audio type or extension.
            "source" | "embed" => {
                if let Some(src) = get("src") {
                    push(&base, src, audio_type, &mut found);
                }
            }
            "a" => {
                if let Some(href) = get("href") {
                    push(&base, href, audio_type, &mut found);
                }
            }
            "link" => {
                if let Some(href) = get("href") {
                    push(&base, href, audio_type, &mut found);
                }
            }
            "meta" => {
                let key = get("property").or(get("name")).unwrap_or("").to_ascii_lowercase();
                if matches!(key.as_str(), "og:audio" | "og:audio:url" | "og:audio:secure_url") {
                    if let Some(content) = get("content") {
                        push(&base, content, true, &mut found);
                    }
                }
            }
            // Podcast feeds: <enclosure url="..." type="audio/mpeg"/> and <media:content url=...>.
            "enclosure" | "media:content" => {
                let medium_audio = get("medium").is_some_and(|m| m.eq_ignore_ascii_case("audio"));
                if let Some(url) = get("url") {
                    push(&base, url, audio_type || medium_audio, &mut found);
                }
            }
            _ => {}
        }
    }

    // Plain URLs anywhere else in the page, e.g. in a player's JSON config.
    let unescaped = decode_entities(&page.replace("\\/", "/"));
    for m in raw.find_iter(&unescaped) {
        let s = m.as_str().trim_end_matches(['"', '\'', '<', ')', '\\']).trim_end();
        push(&base, s, false, &mut found);
    }
    found
}

/// A filename for a downloaded file: from Content-Disposition, else the URL, with an audio extension.
pub fn file_name_for(url: &Url, headers: &HeaderMap, head: &[u8]) -> String {
    static QUOTED: OnceLock<Regex> = OnceLock::new();
    let content_type = headers.get(CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("");
    let from_header = headers
        .get(CONTENT_DISPOSITION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| {
            let re = regex(&QUOTED, r#"(?i)filename\*?=(?:UTF-8'')?"?([^";]+)"?"#);
            re.captures(v).map(|c| c[1].to_string())
        })
        .and_then(|n| files::percent_decode(&n).ok())
        .map(|n| n.rsplit(['/', '\\']).next().unwrap_or("").to_string());
    let from_url = url
        .path_segments()
        .and_then(|mut s| s.next_back())
        .and_then(|n| files::percent_decode(n).ok());
    let name = from_header
        .filter(|n| !n.trim().is_empty())
        .or(from_url.filter(|n| !n.trim().is_empty()))
        .unwrap_or_else(|| url.host_str().unwrap_or("audio").to_string());
    let lower = name.to_ascii_lowercase();
    if AUDIO_EXTS.iter().any(|e| lower.ends_with(&format!(".{e}"))) {
        name
    } else {
        format!("{name}.{}", extension_for(content_type, head))
    }
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    /// At least one audio file was saved.
    Ok,
    /// A streaming platform or a stream playlist; refused on purpose.
    Blocked,
    /// The site asked for a sign-in or refused access.
    Login,
    /// The page had no audio files it serves directly.
    NoAudio,
    Error,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pulled {
    pub source: String,
    pub path: String,
    pub name: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PullResult {
    pub url: String,
    pub status: Status,
    pub message: String,
    pub files: Vec<Pulled>,
    /// Audio files found on a page that couldn't be saved, with the reason.
    pub skipped: Vec<String>,
}

impl PullResult {
    fn new(url: &str, status: Status, message: impl Into<String>) -> Self {
        Self { url: url.to_string(), status, message: message.into(), files: vec![], skipped: vec![] }
    }
}

const BLOCKED_REDIRECT: &str = "redirected to a streaming platform";

pub fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("SoundCutter/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(60))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            if attempt.previous().len() >= 10 {
                attempt.error("too many redirects")
            } else if blocked_platform(attempt.url()).is_some() || is_playlist(attempt.url()) {
                attempt.error(BLOCKED_REDIRECT)
            } else {
                attempt.follow()
            }
        }))
        .build()
        .map_err(|e| e.to_string())
}

fn describe(err: &reqwest::Error) -> String {
    let mut msg = err.to_string();
    let mut source = std::error::Error::source(err);
    while let Some(s) = source {
        msg = format!("{msg}: {s}");
        source = s.source();
    }
    if err.is_timeout() {
        "The site took too long to answer.".into()
    } else if err.is_connect() {
        "Couldn't connect to the site.".into()
    } else {
        msg
    }
}

enum Fetched {
    Audio(Pulled),
    Page(String, Url),
    Fail(Status, String),
}

fn status_problem(code: reqwest::StatusCode) -> Option<(Status, String)> {
    if code.is_success() {
        return None;
    }
    Some(match code.as_u16() {
        401 | 403 | 407 | 451 => (Status::Login, "The site wants a sign-in or doesn't allow this download, so it was skipped.".into()),
        404 | 410 => (Status::Error, "The site says this link doesn't exist.".into()),
        429 => (Status::Error, "The site is limiting requests. Try again later.".into()),
        c => (Status::Error, format!("The site answered with an error ({c}).")),
    })
}

async fn read_capped(resp: &mut reqwest::Response, cap: u64) -> Result<Vec<u8>, String> {
    if resp.content_length().is_some_and(|n| n > cap) {
        return Err(format!("The file is larger than {} MB.", cap / 1024 / 1024));
    }
    let mut body = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| describe(&e))? {
        body.extend_from_slice(&chunk);
        if body.len() as u64 > cap {
            return Err(format!("The file is larger than {} MB.", cap / 1024 / 1024));
        }
    }
    Ok(body)
}

/// GET one URL. An audio response is saved into `dir`; a page is returned for scanning.
async fn fetch(client: &reqwest::Client, url: &Url, dir: &Path, allow_page: bool) -> Fetched {
    if let Some(name) = blocked_platform(url) {
        return Fetched::Fail(Status::Blocked, format!("{name} doesn't allow downloading its audio, so Sound Cutter won't pull from it."));
    }
    if is_playlist(url) {
        return Fetched::Fail(Status::Blocked, "This is a streaming playlist, not an audio file, so it was skipped.".into());
    }
    let mut resp = match client.get(url.clone()).send().await {
        Ok(r) => r,
        Err(e) if e.is_redirect() && describe(&e).contains(BLOCKED_REDIRECT) => {
            return Fetched::Fail(Status::Blocked, "This link sends you to a streaming platform that doesn't allow downloads, so it was skipped.".into())
        }
        Err(e) => return Fetched::Fail(Status::Error, describe(&e)),
    };
    if let Some((status, msg)) = status_problem(resp.status()) {
        return Fetched::Fail(status, msg);
    }
    let final_url = resp.url().clone();
    let content_type = resp.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_ascii_lowercase();
    if is_playlist_type(&content_type) {
        return Fetched::Fail(Status::Blocked, "This is a streaming playlist, not an audio file, so it was skipped.".into());
    }
    let is_page = content_type.contains("html") || content_type.contains("xml") || content_type.contains("rss") || content_type.contains("atom");
    let claims_audio = content_type.starts_with("audio/")
        || (has_audio_extension(&final_url) && !is_page)
        || content_type.starts_with("application/ogg")
        || content_type.starts_with("application/octet-stream")
        || content_type.starts_with("binary/");

    if claims_audio && !is_page {
        let headers = resp.headers().clone();
        let body = match read_capped(&mut resp, MAX_AUDIO_BYTES).await {
            Ok(b) => b,
            Err(e) => return Fetched::Fail(Status::Error, e),
        };
        if !looks_like_audio(&body[..body.len().min(64)]) {
            return Fetched::Fail(Status::Error, "The download wasn't an audio file Sound Cutter can open.".into());
        }
        let name = file_name_for(&final_url, &headers, &body[..body.len().min(64)]);
        if let Err(e) = std::fs::create_dir_all(dir) {
            return Fetched::Fail(Status::Error, format!("Couldn't make {}: {e}", dir.display()));
        }
        let path = files::unique_path(dir, &name, false);
        if let Err(e) = std::fs::write(&path, &body) {
            return Fetched::Fail(Status::Error, format!("Couldn't save {}: {e}", path.display()));
        }
        let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(name);
        return Fetched::Audio(Pulled { source: final_url.to_string(), path: path.to_string_lossy().into_owned(), name, bytes: body.len() as u64 });
    }

    if allow_page && (is_page || content_type.is_empty() || content_type.starts_with("text/")) {
        let body = match read_capped(&mut resp, MAX_PAGE_BYTES).await {
            Ok(b) => b,
            Err(_) => return Fetched::Fail(Status::Error, "The page is too large to scan.".into()),
        };
        return Fetched::Page(String::from_utf8_lossy(&body).into_owned(), final_url);
    }
    Fetched::Fail(Status::Error, "This link isn't an audio file or a web page.".into())
}

/// Pull the audio behind one link into `dir`.
pub async fn pull(client: &reqwest::Client, link: &str, dir: &Path) -> PullResult {
    let url = match Url::parse(link.trim()) {
        Ok(u) if matches!(u.scheme(), "http" | "https") => u,
        _ => return PullResult::new(link, Status::Error, "Only http and https links can be pulled."),
    };
    match fetch(client, &url, dir, true).await {
        Fetched::Audio(file) => {
            let mut r = PullResult::new(link, Status::Ok, format!("Saved {}.", file.name));
            r.files.push(file);
            r
        }
        Fetched::Fail(status, msg) => PullResult::new(link, status, msg),
        Fetched::Page(html, page_url) => {
            let candidates = find_audio_urls(&html, &page_url);
            if candidates.is_empty() {
                return PullResult::new(
                    link,
                    Status::NoAudio,
                    "No audio files on this page. Some sites only play audio through a streaming player, which Sound Cutter doesn't pull from.",
                );
            }
            let mut r = PullResult::new(link, Status::Ok, "");
            let mut blocked = 0;
            for candidate in candidates.iter().take(MAX_FILES_PER_PAGE) {
                match fetch(client, candidate, dir, false).await {
                    Fetched::Audio(file) => r.files.push(file),
                    Fetched::Fail(Status::Blocked, _) => blocked += 1,
                    Fetched::Fail(_, msg) => r.skipped.push(format!("{candidate}: {msg}")),
                    Fetched::Page(..) => r.skipped.push(format!("{candidate}: not an audio file")),
                }
            }
            let extra = candidates.len().saturating_sub(MAX_FILES_PER_PAGE);
            let n = r.files.len();
            let mut msg = match n {
                0 => String::new(),
                1 => "Saved 1 audio file from the page.".to_string(),
                _ => format!("Saved {n} audio files from the page."),
            };
            if blocked > 0 {
                msg.push_str(&format!(" Skipped {blocked} from streaming platforms."));
            }
            if !r.skipped.is_empty() {
                msg.push_str(&format!(" {} couldn't be downloaded.", r.skipped.len()));
            }
            if extra > 0 {
                msg.push_str(&format!(" The page lists {extra} more; only the first {MAX_FILES_PER_PAGE} were taken."));
            }
            if n == 0 {
                r.status = if r.skipped.iter().any(|s| s.contains("sign-in")) { Status::Login } else if blocked > 0 && r.skipped.is_empty() { Status::Blocked } else { Status::Error };
                if msg.trim().is_empty() {
                    msg = "None of the audio on this page could be downloaded.".into();
                } else {
                    msg = format!("No audio saved.{msg}");
                }
            }
            r.message = msg.trim().to_string();
            r
        }
    }
}

/// Where pulled audio is saved by default.
pub fn default_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("pulled")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }

    #[test]
    fn refuses_streaming_platforms() {
        assert_eq!(blocked_platform(&u("https://www.youtube.com/watch?v=x")), Some("YouTube"));
        assert_eq!(blocked_platform(&u("https://youtu.be/x")), Some("YouTube"));
        assert_eq!(blocked_platform(&u("https://m.soundcloud.com/a/b")), Some("SoundCloud"));
        assert_eq!(blocked_platform(&u("https://open.spotify.com/track/1")), Some("Spotify"));
        assert_eq!(blocked_platform(&u("https://artist.bandcamp.com/track/a")), Some("Bandcamp"));
        assert_eq!(blocked_platform(&u("https://example.com/youtube.com.mp3")), None);
        assert_eq!(blocked_platform(&u("https://notyoutube.com/a.mp3")), None);
        assert_eq!(blocked_platform(&u("https://freesound.org/s/1/")), None);
    }

    #[test]
    fn recognises_extensions_and_playlists() {
        assert!(has_audio_extension(&u("https://a.com/x/Boom%20Hit.WAV?dl=1")));
        assert!(!has_audio_extension(&u("https://a.com/x/page.html")));
        assert!(is_playlist(&u("https://cdn.com/live/index.m3u8?token=1")));
        assert!(!is_playlist(&u("https://cdn.com/a.mp3")));
    }

    #[test]
    fn sniffs_audio() {
        assert!(looks_like_audio(b"RIFF\x24\0\0\0WAVEfmt "));
        assert!(looks_like_audio(b"ID3\x04\0\0\0\0\0\0"));
        assert!(looks_like_audio(&[0xFF, 0xFB, 0x90, 0x64]));
        assert!(looks_like_audio(b"OggS\0\x02"));
        assert!(looks_like_audio(b"fLaC\0\0\0\x22"));
        assert!(looks_like_audio(b"\0\0\0\x20ftypM4A "));
        assert!(!looks_like_audio(b"<!doctype html><html>"));
        assert!(!looks_like_audio(b"{\"error\":1}"));
    }

    #[test]
    fn finds_audio_on_a_page() {
        let html = r#"
          <html><head>
            <meta property="og:audio" content="https://cdn.example.com/og.mp3">
            <link rel="stylesheet" href="/style.css">
          </head><body>
            <audio controls src="/sounds/hit one.wav"></audio>
            <audio controls><source src="kick.ogg" type="audio/ogg"><source src="kick.mp3"></audio>
            <video><source src="clip.mp4" type="video/mp4"></video>
            <a href="/download?id=7" type="audio/mpeg">download</a>
            <a href="pack/Riser.FLAC">riser</a>
            <a href="/about">about</a>
            <a href="https://www.youtube.com/watch?v=x">video</a>
            <source src="/live/stream.m3u8" type="audio/mpegurl">
            <a href='/sounds/hit one.wav'>dupe</a>
            <script>var cfg = {"file":"https:\/\/media.example.com\/a\/whoosh.mp3?x=1&amp;y=2"};</script>
          </body></html>"#;
        let found: Vec<String> = find_audio_urls(html, &u("https://site.test/sfx/page.html")).iter().map(|u| u.to_string()).collect();
        assert_eq!(
            found,
            vec![
                "https://cdn.example.com/og.mp3",
                "https://site.test/sounds/hit%20one.wav",
                "https://site.test/sfx/kick.ogg",
                "https://site.test/sfx/kick.mp3",
                "https://site.test/download?id=7",
                "https://site.test/sfx/pack/Riser.FLAC",
                "https://media.example.com/a/whoosh.mp3?x=1&y=2",
            ]
        );
    }

    #[test]
    fn finds_podcast_enclosures_and_honours_base() {
        let rss = r#"<rss><channel><item><enclosure url="https://pod.example.com/ep1.mp3?src=rss" length="1" type="audio/mpeg"/></item>
            <item><media:content url="https://pod.example.com/ep2" medium="audio"/></item></channel></rss>"#;
        let found = find_audio_urls(rss, &u("https://pod.example.com/feed"));
        assert_eq!(found.len(), 2);
        let html = r#"<base href="https://files.example.com/lib/"><a href="a.wav">a</a>"#;
        assert_eq!(find_audio_urls(html, &u("https://site.test/")), vec![u("https://files.example.com/lib/a.wav")]);
    }

    #[test]
    fn names_downloads() {
        let mut h = HeaderMap::new();
        assert_eq!(file_name_for(&u("https://a.com/x/Boom%20Hit.wav"), &h, b"RIFF"), "Boom Hit.wav");
        h.insert(CONTENT_TYPE, "audio/mpeg".parse().unwrap());
        assert_eq!(file_name_for(&u("https://a.com/download"), &h, b"ID3"), "download.mp3");
        h.insert(CONTENT_DISPOSITION, "attachment; filename=\"Big Impact.wav\"".parse().unwrap());
        assert_eq!(file_name_for(&u("https://a.com/download"), &h, b"RIFF"), "Big Impact.wav");
        h.insert(CONTENT_DISPOSITION, "attachment; filename=\"../../evil.wav\"".parse().unwrap());
        assert_eq!(file_name_for(&u("https://a.com/download"), &h, b"RIFF"), "evil.wav");
    }

    /// A tiny HTTP server that answers each request from a fixed table, for `pull` tests.
    fn serve(routes: Vec<(&'static str, u16, &'static str, Vec<u8>)>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let path = req.split_whitespace().nth(1).unwrap_or("/").to_string();
                let (code, ctype, body) = routes
                    .iter()
                    .find(|(p, ..)| *p == path)
                    .map(|(_, c, t, b)| (*c, *t, b.clone()))
                    .unwrap_or((404, "text/plain", b"nope".to_vec()));
                let extra = if code == 302 { format!("Location: {}\r\n", String::from_utf8_lossy(&body)) } else { String::new() };
                let head = format!("HTTP/1.1 {code} X\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\n{extra}Connection: close\r\n\r\n", body.len());
                let _ = stream.write_all(head.as_bytes());
                let _ = stream.write_all(&body);
            }
        });
        format!("http://{addr}")
    }

    fn wav_bytes() -> Vec<u8> {
        let data = vec![0u8; 400];
        let mut v = Vec::new();
        v.extend_from_slice(b"RIFF");
        v.extend_from_slice(&(36 + data.len() as u32).to_le_bytes());
        v.extend_from_slice(b"WAVEfmt ");
        v.extend_from_slice(&16u32.to_le_bytes());
        v.extend_from_slice(&1u16.to_le_bytes());
        v.extend_from_slice(&1u16.to_le_bytes());
        v.extend_from_slice(&44100u32.to_le_bytes());
        v.extend_from_slice(&88200u32.to_le_bytes());
        v.extend_from_slice(&2u16.to_le_bytes());
        v.extend_from_slice(&16u16.to_le_bytes());
        v.extend_from_slice(b"data");
        v.extend_from_slice(&(data.len() as u32).to_le_bytes());
        v.extend_from_slice(&data);
        v
    }

    fn test_client() -> reqwest::Client {
        // Local test server: skip any proxy the environment sets.
        reqwest::Client::builder().no_proxy().redirect(reqwest::redirect::Policy::custom(|a| {
            if blocked_platform(a.url()).is_some() { a.error(BLOCKED_REDIRECT) } else { a.follow() }
        })).build().unwrap()
    }

    #[tokio::test]
    async fn pulls_direct_files_and_pages() {
        let page = br#"<audio src="/a.wav"></audio><a href="/b.wav">b</a><a href="/missing.wav">m</a><a href="https://soundcloud.com/x/y.mp3">sc</a>"#.to_vec();
        let base = serve(vec![
            ("/a.wav", 200, "audio/wav", wav_bytes()),
            ("/b.wav", 200, "application/octet-stream", wav_bytes()),
            ("/page", 200, "text/html; charset=utf-8", page),
            ("/empty", 200, "text/html", b"<p>nothing here</p>".to_vec()),
            ("/private.wav", 403, "text/plain", b"no".to_vec()),
            ("/fake.wav", 200, "audio/wav", b"<html>not audio</html>".to_vec()),
            ("/to-yt", 302, "text/plain", b"https://www.youtube.com/watch?v=1".to_vec()),
        ]);
        let dir = std::env::temp_dir().join(format!("sc-pull-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let c = test_client();

        let r = pull(&c, &format!("{base}/a.wav"), &dir).await;
        assert_eq!(r.status, Status::Ok, "{}", r.message);
        assert_eq!(r.files[0].name, "a.wav");
        assert_eq!(std::fs::read(&r.files[0].path).unwrap(), wav_bytes());

        let r = pull(&c, &format!("{base}/page"), &dir).await;
        assert_eq!(r.status, Status::Ok, "{}", r.message);
        let names: Vec<_> = r.files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, vec!["a-2.wav", "b.wav"]);
        assert_eq!(r.skipped.len(), 1, "{:?}", r.skipped);
        assert!(r.message.contains("Skipped 1 from streaming platforms"), "{}", r.message);

        assert_eq!(pull(&c, &format!("{base}/empty"), &dir).await.status, Status::NoAudio);
        assert_eq!(pull(&c, &format!("{base}/private.wav"), &dir).await.status, Status::Login);
        assert_eq!(pull(&c, &format!("{base}/fake.wav"), &dir).await.status, Status::Error);
        assert_eq!(pull(&c, &format!("{base}/to-yt"), &dir).await.status, Status::Blocked);
        assert_eq!(pull(&c, "https://www.youtube.com/watch?v=1", &dir).await.status, Status::Blocked);
        assert_eq!(pull(&c, "https://cdn.example.com/live.m3u8", &dir).await.status, Status::Blocked);
        assert_eq!(pull(&c, "ftp://example.com/a.wav", &dir).await.status, Status::Error);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
