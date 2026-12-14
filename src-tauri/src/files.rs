//! File name and path helpers for writing exported clips.

use std::path::{Path, PathBuf};

const RESERVED: &[&str] = &[
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1",
    "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

/// Make a name safe to use as a single file name on Windows, macOS and Linux.
/// Path separators and reserved characters become `-`, so a name can never leave its folder.
pub fn sanitize_file_name(name: &str) -> String {
    let mut out: String = name
        .chars()
        .map(|c| match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => '-',
            c if c.is_control() => '-',
            c => c,
        })
        .collect();
    out = out.trim().trim_matches('.').trim().to_string();
    if out.is_empty() {
        out = "untitled".to_string();
    }
    let stem = out.split('.').next().unwrap_or("").to_ascii_uppercase();
    if RESERVED.contains(&stem.as_str()) {
        out = format!("_{out}");
    }
    if out.chars().count() > 150 {
        out = out.chars().take(150).collect();
    }
    out
}

/// Ensure the name ends with `ext` (without dot), case insensitive.
pub fn with_extension(name: &str, ext: &str) -> String {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(&format!(".{}", ext.to_ascii_lowercase())) {
        name.to_string()
    } else {
        format!("{name}.{ext}")
    }
}

/// The path a clip will be written to. When `overwrite` is false and the file exists,
/// `-2`, `-3`, ... is added before the extension.
pub fn target_path(dir: &Path, name: &str, overwrite: bool) -> PathBuf {
    unique_path(dir, &with_extension(&sanitize_file_name(name), "wav"), overwrite)
}

/// `dir/name`, or `dir/name-2.ext`, `-3`, ... when that file exists and `overwrite` is false.
/// `name` is sanitized again here, so it can never point outside `dir`.
pub fn unique_path(dir: &Path, name: &str, overwrite: bool) -> PathBuf {
    let safe = sanitize_file_name(name);
    let first = dir.join(&safe);
    if overwrite || !first.exists() {
        return first;
    }
    let (stem, ext) = match safe.rfind('.') {
        Some(i) => (&safe[..i], &safe[i..]),
        None => (safe.as_str(), ""),
    };
    (2..)
        .map(|i| dir.join(format!("{stem}-{i}{ext}")))
        .find(|p| !p.exists())
        .expect("an unused name exists")
}

/// Decode `%XX` escapes (as produced by JavaScript's `encodeURIComponent`).
pub fn percent_decode(s: &str) -> Result<String, String> {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = s.get(i + 1..i + 3).ok_or("bad percent escape")?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "bad percent escape")?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "header is not UTF-8".to_string())
}

/// Keep arguments that name existing files (skips flags such as `--debug`).
pub fn existing_files(args: impl Iterator<Item = String>) -> Vec<String> {
    args.filter(|a| !a.starts_with('-') && Path::new(a).is_file()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_separators_and_reserved_names() {
        assert_eq!(sanitize_file_name("../../etc/passwd"), "-..-etc-passwd");
        assert_eq!(sanitize_file_name("a\\b:c*d?e\"f<g>h|i"), "a-b-c-d-e-f-g-h-i");
        assert_eq!(sanitize_file_name("  "), "untitled");
        assert_eq!(sanitize_file_name("con.wav"), "_con.wav");
        assert_eq!(sanitize_file_name("impact_dark_01"), "impact_dark_01");
        assert!(!sanitize_file_name("x/y").contains('/'));
    }

    #[test]
    fn adds_extension_once() {
        assert_eq!(with_extension("hit", "wav"), "hit.wav");
        assert_eq!(with_extension("hit.WAV", "wav"), "hit.WAV");
    }

    #[test]
    fn target_path_never_overwrites_by_default() {
        let dir = std::env::temp_dir().join(format!("sound-cutter-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let p1 = target_path(&dir, "boom", false);
        assert_eq!(p1, dir.join("boom.wav"));
        std::fs::write(&p1, b"x").unwrap();
        let p2 = target_path(&dir, "boom", false);
        assert_eq!(p2, dir.join("boom-2.wav"));
        assert_eq!(target_path(&dir, "boom", true), p1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn keeps_only_existing_file_arguments() {
        let f = std::env::temp_dir().join(format!("sound-cutter-arg-{}.wav", std::process::id()));
        std::fs::write(&f, b"x").unwrap();
        let p = f.to_string_lossy().into_owned();
        let got = existing_files(vec!["--flag".to_string(), p.clone(), "/no/such/file.wav".to_string()].into_iter());
        assert_eq!(got, vec![p]);
        std::fs::remove_file(f).unwrap();
    }

    #[test]
    fn decodes_percent_escapes() {
        assert_eq!(percent_decode("C%3A%5CSounds%20%C3%A9").unwrap(), "C:\\Sounds é");
        assert!(percent_decode("%zz").is_err());
    }
}
