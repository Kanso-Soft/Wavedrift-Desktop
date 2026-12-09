use std::path::Path;
use lofty::file::TaggedFileExt;
use lofty::probe::Probe;
use lofty::tag::ItemKey;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackLyricsPayload {
    pub source: String, // "embedded" | "sidecar_lrc" | "sidecar_txt"
    pub raw_text: String,
    pub is_lrc: bool,
}

#[tauri::command]
pub fn get_local_lyrics(path: String) -> Result<Option<TrackLyricsPayload>, String> {
    let path_obj = Path::new(&path);
    if !path_obj.exists() {
        return Ok(None);
    }

    // 1. Check sidecar .lrc file (e.g. /path/to/song.lrc)
    let lrc_path = path_obj.with_extension("lrc");
    if lrc_path.is_file() {
        if let Ok(content) = std::fs::read_to_string(&lrc_path) {
            let trimmed = content.trim();
            if !trimmed.is_empty() {
                let is_lrc = trimmed.contains('[') && trimmed.contains(']');
                return Ok(Some(TrackLyricsPayload {
                    source: "sidecar_lrc".to_string(),
                    raw_text: content,
                    is_lrc,
                }));
            }
        }
    }

    // 2. Check sidecar .txt file (e.g. /path/to/song.txt)
    let txt_path = path_obj.with_extension("txt");
    if txt_path.is_file() {
        if let Ok(content) = std::fs::read_to_string(&txt_path) {
            let trimmed = content.trim();
            if !trimmed.is_empty() {
                let is_lrc = trimmed.contains('[') && trimmed.contains(']');
                return Ok(Some(TrackLyricsPayload {
                    source: "sidecar_txt".to_string(),
                    raw_text: content,
                    is_lrc,
                }));
            }
        }
    }

    // 3. Try reading embedded tags with lofty
    if let Ok(tagged) = Probe::open(path_obj)
        .and_then(|p| p.options(lofty::config::ParseOptions::new().read_cover_art(false)).read())
    {
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(lyrics_str) = tag.get_string(&ItemKey::Lyrics) {
                let trimmed = lyrics_str.trim();
                if !trimmed.is_empty() {
                    let is_lrc = trimmed.contains('[') && trimmed.contains(']');
                    return Ok(Some(TrackLyricsPayload {
                        source: "embedded".to_string(),
                        raw_text: lyrics_str.to_string(),
                        is_lrc,
                    }));
                }
            }

            // Also check ItemKey::Comment if it looks like lyrics (> 80 chars and multiline)
            if let Some(comment_str) = tag.get_string(&ItemKey::Comment) {
                let trimmed = comment_str.trim();
                if trimmed.contains('\n') && trimmed.len() > 80 {
                    let is_lrc = trimmed.contains('[') && trimmed.contains(']');
                    return Ok(Some(TrackLyricsPayload {
                        source: "embedded".to_string(),
                        raw_text: comment_str.to_string(),
                        is_lrc,
                    }));
                }
            }
        }
    }

    Ok(None)
}
