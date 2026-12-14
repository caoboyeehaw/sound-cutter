//! A small JSON store for reference links the user saves (videos, packs, articles).
//! Links are only stored and opened in the browser; nothing is downloaded from them.

use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub id: String,
    pub url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub added_at: i64,
}

pub fn load(path: &Path) -> Result<Vec<Link>, String> {
    match std::fs::read_to_string(path) {
        Ok(s) if s.trim().is_empty() => Ok(vec![]),
        Ok(s) => serde_json::from_str(&s).map_err(|e| format!("links file is damaged: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(e.to_string()),
    }
}

/// Write atomically: to a temp file next to the target, then rename over it.
pub fn save(path: &Path, links: &[Link]) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(links).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> std::path::PathBuf {
        std::env::temp_dir().join(format!("sound-cutter-links-{}-{name}", std::process::id())).join("links.json")
    }

    #[test]
    fn missing_file_is_empty() {
        assert_eq!(load(&temp("missing")).unwrap(), vec![]);
    }

    #[test]
    fn round_trips() {
        let p = temp("roundtrip");
        let links = vec![Link {
            id: "1".into(),
            url: "https://example.com/watch?v=abc".into(),
            title: "Door slams".into(),
            note: "good wood impacts at 1:20".into(),
            tags: vec!["impact".into()],
            added_at: 1_700_000_000_000,
        }];
        save(&p, &links).unwrap();
        assert_eq!(load(&p).unwrap(), links);
        std::fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }

    #[test]
    fn accepts_minimal_entries() {
        let p = temp("minimal");
        std::fs::create_dir_all(p.parent().unwrap()).unwrap();
        std::fs::write(&p, r#"[{"id":"a","url":"https://x.test"}]"#).unwrap();
        let l = load(&p).unwrap();
        assert_eq!(l[0].title, "");
        assert!(l[0].tags.is_empty());
        std::fs::remove_dir_all(p.parent().unwrap()).unwrap();
    }
}
