use std::path::{Path, PathBuf};

/// Display path: canonicalized but without the `\\?\` UNC prefix Windows'
/// `std::fs::canonicalize` adds (which breaks string comparison/display).
pub fn display_path(p: &Path) -> PathBuf {
    let canon = dunce::canonicalize(p).unwrap_or_else(|_| p.to_path_buf());
    #[cfg(windows)]
    {
        let s = canon.to_string_lossy().replace('/', "\\");
        PathBuf::from(s)
    }
    #[cfg(not(windows))]
    {
        canon
    }
}

/// Comparison/uniqueness key: lowercased display path. NTFS is
/// case-insensitive, so two differently-cased paths must collide here or
/// the same file ends up as two "different" library rows.
pub fn path_key(p: &Path) -> String {
    let s = display_path(p).to_string_lossy().to_lowercase();
    #[cfg(windows)]
    {
        s.replace('/', "\\")
    }
    #[cfg(not(windows))]
    {
        s
    }
}

pub fn is_audio_file(p: &Path) -> bool {
    matches!(
        p.extension().and_then(|e| e.to_str()).map(|e| e.to_lowercase()).as_deref(),
        Some(
            // Pure audio formats
            "mp3" | "mp2" | "mp1" | "flac" | "wav" | "ogg" | "oga" | "opus" | "m4a" | "m4b"
            | "aac" | "alac" | "aif" | "aiff" | "aifc" | "wma" | "ape" | "wv" | "mpc" | "tta"
            | "ac3" | "eac3" | "dts" | "dtshd" | "amr" | "caf" | "mid" | "midi" | "mod" | "s3m"
            | "it" | "xm"
            // Media containers containing audio
            | "mp4" | "m4v" | "mkv" | "webm" | "avi" | "mov" | "wmv" | "flv" | "ts" | "3gp"
        )
    )
}

pub fn is_audio_file_with_exclusions(p: &Path, excluded: &std::collections::HashSet<String>) -> bool {
    if !excluded.is_empty() {
        if let Some(ext) = p.extension().and_then(|e| e.to_str()).map(|e| e.to_lowercase()) {
            if excluded.contains(&ext) || excluded.contains(&format!(".{ext}")) {
                return false;
            }
        }
    }
    is_audio_file(p)
}

/// Separator-normalized form of an already-lowercased comparison key.
/// Windows paths are stored with `\`, but keys can still reach us with `/`
/// (older rows, hand-written test fixtures, paths that came straight from a
/// drag-drop payload), so every prefix comparison has to agree on one.
fn norm_sep(s: &str) -> String {
    #[cfg(windows)]
    {
        s.replace('/', "\\")
    }
    #[cfg(not(windows))]
    {
        s.to_string()
    }
}

/// Comparison key for a *directory* used as a path prefix: `path_key` with
/// any trailing separator removed, so `C:\Music\` and `C:\Music` are one key.
pub fn root_key(p: &Path) -> String {
    path_key(p).trim_end_matches(['\\', '/']).to_string()
}

/// True when `track_key` is `root_key` itself or lives beneath it.
///
/// The separator check on the remainder is the whole point: a raw
/// `starts_with` on strings makes `c:\music` swallow `c:\musicarchive`, which
/// is how a purge pass ends up deleting rows it was never scoped to. Both
/// arguments are expected to be `path_key`-style (lowercased) values; they are
/// lowercased again defensively because callers sometimes pass a raw DB
/// column.
pub fn key_is_under(track_key: &str, root_key: &str) -> bool {
    let t = norm_sep(&track_key.to_lowercase());
    let r_owned = norm_sep(&root_key.to_lowercase());
    let r = r_owned.trim_end_matches(['\\', '/']);
    if r.is_empty() {
        return false;
    }
    if t == r {
        return true;
    }
    match t.strip_prefix(r) {
        Some(rest) => rest.starts_with('\\') || rest.starts_with('/'),
        None => false,
    }
}

/// Case-insensitive, separator-insensitive `Path::strip_prefix`.
///
/// The stored `path` column is canonicalized (`display_path`), while the paths
/// the watcher hands us come raw out of a notify event, so their casing can
/// differ; comparing component-by-component is the only version that survives
/// that without slicing byte offsets out of a string whose length can change
/// under `to_lowercase`.
pub fn strip_prefix_ci(p: &Path, prefix: &Path) -> Option<PathBuf> {
    let mut pc = p.components();
    for want in prefix.components() {
        let got = pc.next()?;
        let a = got.as_os_str().to_string_lossy().to_lowercase();
        let b = want.as_os_str().to_string_lossy().to_lowercase();
        if norm_sep(&a) != norm_sep(&b) {
            return None;
        }
    }
    Some(pc.as_path().to_path_buf())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn key_is_under_requires_separator_boundary() {
        assert!(key_is_under(r"c:\music\a.mp3", r"c:\music"));
        assert!(key_is_under(r"c:\music", r"c:\music"));
        assert!(key_is_under(r"c:\music\", r"c:\music"));
        assert!(!key_is_under(r"c:\musicarchive\a.mp3", r"c:\music"));
        assert!(!key_is_under(r"c:\other\a.mp3", r"c:\music"));
        assert!(!key_is_under(r"c:\music\a.mp3", ""));
    }

    #[test]
    fn strip_prefix_ci_ignores_case() {
        let got = strip_prefix_ci(Path::new(r"C:\Music\Sub\a.mp3"), Path::new(r"c:\MUSIC"));
        assert_eq!(got, Some(PathBuf::from(r"Sub\a.mp3")));
        assert!(strip_prefix_ci(Path::new(r"C:\MusicArchive\a.mp3"), Path::new(r"c:\Music")).is_none());
    }

    #[test]
    fn test_is_audio_file_with_exclusions() {
        use std::collections::HashSet;
        let mut excluded = HashSet::new();
        excluded.insert("mp4".to_string());
        excluded.insert("mkv".to_string());

        assert!(is_audio_file(Path::new("track.mp3")));
        assert!(is_audio_file(Path::new("video.mp4")));

        // Excluded formats must return false
        assert!(!is_audio_file_with_exclusions(Path::new("video.mp4"), &excluded));
        assert!(!is_audio_file_with_exclusions(Path::new("movie.MKV"), &excluded));

        // Non-excluded audio formats must return true
        assert!(is_audio_file_with_exclusions(Path::new("song.flac"), &excluded));
        assert!(is_audio_file_with_exclusions(Path::new("audio.mp3"), &excluded));

        // Non-audio files must return false
        assert!(!is_audio_file_with_exclusions(Path::new("doc.pdf"), &excluded));
    }
}
