use std::path::Path;

use base64::Engine;
use lofty::config::WriteOptions;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::picture::Picture;
use lofty::probe::Probe;
use lofty::tag::{Accessor, ItemKey};

use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};

#[derive(Default, Clone, Debug)]
pub struct TagInfo {
    pub title: String,
    pub artist: String,
    pub album_artist: String,
    pub album: String,
    pub genre: String,
    pub year: Option<i64>,
    pub track_no: Option<i64>,
    pub duration_ms: i64,
    pub sample_rate: Option<i64>,
    pub channels: Option<i64>,
    pub codec: Option<String>,
    pub bitrate_kbps: Option<i64>,
}

pub struct ArtInfo {
    pub hash: String,
    pub mime: String,
    pub data_base64: String,
    pub data_bytes: Vec<u8>,
}

fn hash_bytes(bytes: &[u8]) -> String {
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    format!("{:016x}_{}", hasher.finish(), bytes.len())
}

/// Extracts a track number from filename when tags don't contain one.
/// Handles: "01 - Title", "01. Title", "01 Title", "01_Title", "1-02 Title", "Track 01"
pub fn extract_track_no_from_path(path: &Path) -> Option<i64> {
    let stem = path.file_stem()?.to_str()?.trim();
    if stem.is_empty() {
        return None;
    }

    // Strip optional "Track " / "track " prefix
    let s = if let Some(rest) = stem.strip_prefix("Track ").or_else(|| stem.strip_prefix("track ")) {
        rest.trim_start()
    } else {
        stem
    };

    // 1. Disc-track pattern: e.g. "1-02", "1.02", "CD1-02", "1_02"
    if let Some(idx) = s.find(|c| c == '-' || c == '.' || c == '_') {
        let first_part = &s[..idx];
        let disc_part = if let Some(rest) = first_part.strip_prefix("CD").or_else(|| first_part.strip_prefix("cd")) {
            rest
        } else {
            first_part
        };
        if disc_part.chars().all(|c| c.is_ascii_digit()) && !disc_part.is_empty() {
            let after = &s[idx + 1..];
            let digits_end = after.find(|c: char| !c.is_ascii_digit()).unwrap_or(after.len());
            let track_digits = &after[..digits_end];
            if !track_digits.is_empty() {
                if let Ok(num) = track_digits.parse::<i64>() {
                    if num > 0 && num < 1000 {
                        return Some(num);
                    }
                }
            }
        }
    }

    // 2. Leading digits: e.g. "01 - ...", "01. ...", "01 ...", "01_..."
    let digits_len = s.chars().take_while(|c| c.is_ascii_digit()).count();
    if digits_len > 0 && digits_len <= 4 {
        let digits = &s[..digits_len];
        let rest = &s[digits_len..];
        // Ensure followed by space, dot, dash, underscore, or end
        if rest.is_empty() || rest.starts_with(' ') || rest.starts_with('.') || rest.starts_with('-') || rest.starts_with('_') {
            if let Ok(num) = digits.parse::<i64>() {
                if digits_len == 4 && (num >= 1900 && num <= 2099) && !rest.starts_with(" - ") {
                    // skip year
                } else if num > 0 && num < 1000 {
                    return Some(num);
                }
            }
        }
    }

    // 3. Middle track number: "Artist - 01 - Title"
    if let Some(pos) = s.find(" - ") {
        let after = &s[pos + 3..];
        let digits_len = after.chars().take_while(|c| c.is_ascii_digit()).count();
        if digits_len > 0 && digits_len <= 3 {
            let digits = &after[..digits_len];
            let rest = &after[digits_len..];
            if rest.is_empty() || rest.starts_with(" - ") || rest.starts_with(' ') {
                if let Ok(num) = digits.parse::<i64>() {
                    if num > 0 && num < 1000 {
                        return Some(num);
                    }
                }
            }
        }
    }

    None
}

fn fallback_probe_ffprobe(path: &Path, fallback_title: &str) -> TagInfo {
    if let Ok(info) = crate::audio::ffmpeg::probe_audio_info(path) {
        let title = info.title.filter(|s| !s.is_empty()).unwrap_or_else(|| fallback_title.to_string());
        let artist = info.artist.unwrap_or_default();
        let album_artist = if !artist.is_empty() { artist.clone() } else { String::new() };
        TagInfo {
            title,
            artist,
            album_artist,
            album: info.album.unwrap_or_default(),
            genre: info.genre.unwrap_or_default(),
            year: info.year,
            track_no: extract_track_no_from_path(path),
            duration_ms: info.duration_ms as i64,
            sample_rate: Some(info.sample_rate as i64),
            channels: Some(info.channels as i64),
            codec: info.codec.or(Some("Media".to_string())),
            bitrate_kbps: info.bitrate_kbps,
        }
    } else {
        TagInfo {
            title: fallback_title.to_string(),
            artist: String::new(),
            album_artist: String::new(),
            album: String::new(),
            genre: String::new(),
            year: None,
            track_no: extract_track_no_from_path(path),
            duration_ms: 0,
            sample_rate: None,
            channels: None,
            codec: None,
            bitrate_kbps: None,
        }
    }
}

/// Reads embedded tags + audio properties AND cover art in a single file pass
/// so that scanning reads cover art up front and saves it to the cache before
/// tracks ever appear in the UI list.
#[cfg(test)]
pub fn read_tags_and_art(path: &Path) -> (TagInfo, Option<ArtInfo>) {
    let fallback_title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Unknown")
        .to_string();

    let tagged = match Probe::open(path).and_then(|p| p.read()) {
        Ok(t) => t,
        Err(e) => {
            log::debug!("tag read failed for {}: {e}; using ffprobe fallback", path.display());
            return (fallback_probe_ffprobe(path, &fallback_title), None);
        }
    };

    let properties = tagged.properties();
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());

    let mut title = tag
        .and_then(|t| t.title())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_title.clone());
    let mut artist = tag.and_then(|t| t.artist()).map(|s| s.to_string()).unwrap_or_default();
    let mut album_artist = tag
        .and_then(|t| t.get_string(&ItemKey::AlbumArtist))
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| artist.clone());
    let mut album = tag.and_then(|t| t.album()).map(|s| s.to_string()).unwrap_or_default();
    let mut genre = tag.and_then(|t| t.genre()).map(|s| s.to_string()).unwrap_or_default();
    let mut year = tag.and_then(|t| t.year()).map(|y| y as i64);
    let track_no = tag
        .and_then(|t| t.track())
        .map(|n| n as i64)
        .filter(|&n| n > 0)
        .or_else(|| extract_track_no_from_path(path));

    let mut duration_ms = properties.duration().as_millis() as i64;
    let mut sample_rate = properties.sample_rate().map(|v| v as i64);
    let mut channels = properties.channels().map(|v| v as i64);
    let mut codec = Some(format!("{:?}", tagged.file_type()));
    let mut bitrate_kbps = properties.audio_bitrate().map(|v| v as i64);

    if duration_ms == 0 {
        log::debug!("duration_ms=0 for {}, falling back to ffprobe", path.display());
        if let Ok(info) = crate::audio::ffmpeg::probe_audio_info(path) {
            if info.duration_ms > 0 {
                duration_ms = info.duration_ms as i64;
            }
            if sample_rate.is_none() && info.sample_rate > 0 {
                sample_rate = Some(info.sample_rate as i64);
            }
            if channels.is_none() && info.channels > 0 {
                channels = Some(info.channels as i64);
            }
            if codec.as_deref() == Some("Unknown") || codec.is_none() {
                codec = info.codec;
            }
            if bitrate_kbps.is_none() {
                bitrate_kbps = info.bitrate_kbps;
            }
            if title == fallback_title {
                if let Some(t) = info.title.filter(|s| !s.is_empty()) {
                    title = t;
                }
            }
            if artist.is_empty() {
                if let Some(a) = info.artist.filter(|s| !s.is_empty()) {
                    artist = a.clone();
                    if album_artist.is_empty() {
                        album_artist = a;
                    }
                }
            }
            if album.is_empty() {
                if let Some(al) = info.album.filter(|s| !s.is_empty()) {
                    album = al;
                }
            }
            if genre.is_empty() {
                if let Some(g) = info.genre.filter(|s| !s.is_empty()) {
                    genre = g;
                }
            }
            if year.is_none() {
                year = info.year;
            }
        }
    }

    let art = tag.and_then(|t| t.pictures().first()).map(|pic| {
        let mime = pic.mime_type().map(|m| m.as_str()).unwrap_or("image/jpeg").to_string();
        let hash = hash_bytes(pic.data());
        let data_base64 = base64::engine::general_purpose::STANDARD.encode(pic.data());
        let data_bytes = pic.data().to_vec();
        ArtInfo { hash, mime, data_base64, data_bytes }
    });

    (
        TagInfo {
            title,
            artist,
            album_artist,
            album,
            genre,
            year,
            track_no,
            duration_ms,
            sample_rate,
            channels,
            codec,
            bitrate_kbps,
        },
        art,
    )
}

/// Fast tag reader: only parses metadata & audio properties without picture bytes
pub fn read_tags_fast(path: &Path) -> TagInfo {
    let fallback_title = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Unknown")
        .to_string();

    let tagged = match Probe::open(path)
        .and_then(|p| p.options(lofty::config::ParseOptions::new().read_cover_art(false)).read())
    {
        Ok(t) => t,
        Err(e) => {
            log::debug!("fast tag read failed for {}: {e}; trying ffprobe", path.display());
            return fallback_probe_ffprobe(path, &fallback_title);
        }
    };

    let properties = tagged.properties();
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());

    let mut title = tag
        .and_then(|t| t.title())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback_title.clone());
    let mut artist = tag.and_then(|t| t.artist()).map(|s| s.to_string()).unwrap_or_default();
    let mut album_artist = tag
        .and_then(|t| t.get_string(&ItemKey::AlbumArtist))
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| artist.clone());
    let mut album = tag.and_then(|t| t.album()).map(|s| s.to_string()).unwrap_or_default();
    let mut genre = tag.and_then(|t| t.genre()).map(|s| s.to_string()).unwrap_or_default();
    let mut year = tag.and_then(|t| t.year()).map(|y| y as i64);
    let track_no = tag
        .and_then(|t| t.track())
        .map(|n| n as i64)
        .filter(|&n| n > 0)
        .or_else(|| extract_track_no_from_path(path));

    let mut duration_ms = properties.duration().as_millis() as i64;
    let mut sample_rate = properties.sample_rate().map(|v| v as i64);
    let mut channels = properties.channels().map(|v| v as i64);
    let mut codec = Some(format!("{:?}", tagged.file_type()));
    let mut bitrate_kbps = properties.audio_bitrate().map(|v| v as i64);

    if duration_ms == 0 {
        log::debug!("duration_ms=0 for {}, falling back to ffprobe", path.display());
        if let Ok(info) = crate::audio::ffmpeg::probe_audio_info(path) {
            if info.duration_ms > 0 {
                duration_ms = info.duration_ms as i64;
            }
            if sample_rate.is_none() && info.sample_rate > 0 {
                sample_rate = Some(info.sample_rate as i64);
            }
            if channels.is_none() && info.channels > 0 {
                channels = Some(info.channels as i64);
            }
            if codec.as_deref() == Some("Unknown") || codec.is_none() {
                codec = info.codec;
            }
            if bitrate_kbps.is_none() {
                bitrate_kbps = info.bitrate_kbps;
            }
            if title == fallback_title {
                if let Some(t) = info.title.filter(|s| !s.is_empty()) {
                    title = t;
                }
            }
            if artist.is_empty() {
                if let Some(a) = info.artist.filter(|s| !s.is_empty()) {
                    artist = a.clone();
                    if album_artist.is_empty() {
                        album_artist = a;
                    }
                }
            }
            if album.is_empty() {
                if let Some(al) = info.album.filter(|s| !s.is_empty()) {
                    album = al;
                }
            }
            if genre.is_empty() {
                if let Some(g) = info.genre.filter(|s| !s.is_empty()) {
                    genre = g;
                }
            }
            if year.is_none() {
                year = info.year;
            }
        }
    }

    TagInfo {
        title,
        artist,
        album_artist,
        album,
        genre,
        year,
        track_no,
        duration_ms,
        sample_rate,
        channels,
        codec,
        bitrate_kbps,
    }
}

/// Checks whether an album cover image file exists in the specified directory.
pub fn find_folder_art(dir: &Path) -> Option<std::path::PathBuf> {
    const CANDIDATES: &[&str] = &[
        "cover.jpg", "folder.jpg", "front.jpg", "albumart.jpg", "album.jpg", "artwork.jpg",
        "cover.png", "folder.png", "front.png", "albumart.png", "album.png", "artwork.png",
        "cover.jpeg", "folder.jpeg", "front.jpeg",
        "cover.webp", "folder.webp", "front.webp",
    ];
    for name in CANDIDATES {
        let p = dir.join(name);
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

/// Reads image bytes from a standalone image file (e.g. folder.jpg), hashes and base64 encodes it.
pub fn read_art_from_image_file(path: &Path) -> Option<ArtInfo> {
    let bytes = std::fs::read(path).ok()?;
    let mime = if path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("png")).unwrap_or(false) {
        "image/png".to_string()
    } else if path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("webp")).unwrap_or(false) {
        "image/webp".to_string()
    } else {
        "image/jpeg".to_string()
    };
    let hash = hash_bytes(&bytes);
    let data_base64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Some(ArtInfo { hash, mime, data_base64, data_bytes: bytes })
}

/// Extracts embedded cover art from an audio file's tag container on demand.
pub fn extract_art_from_audio(path: &Path) -> Option<ArtInfo> {
    let tagged = Probe::open(path).and_then(|p| p.read()).ok()?;
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
    let pic = tag.pictures().first()?;
    let mime = pic.mime_type().map(|m| m.as_str()).unwrap_or("image/jpeg").to_string();
    let hash = hash_bytes(pic.data());
    let data_base64 = base64::engine::general_purpose::STANDARD.encode(pic.data());
    let data_bytes = pic.data().to_vec();
    Some(ArtInfo { hash, mime, data_base64, data_bytes })
}

/// The one place that decides embedded-vs-folder priority — every call site
/// that used to hardcode "embedded wins" (the `move_track`/`import_one`/
/// `backfill_art_cache` comments about the "Vicious Delicious" incident)
/// should go through this instead, now that it's a user preference
/// (`SettingsModal`'s "Источник обложки") rather than a fixed rule. Folder
/// lookup is resolved from `path`'s own parent directory, matching every
/// caller's previous `find_folder_art(parent_dir)` usage.
pub fn resolve_art(path: &Path, prefer_embedded: bool) -> Option<ArtInfo> {
    let embedded = || extract_art_from_audio(path);
    let folder = || path.parent().and_then(find_folder_art).and_then(|p| read_art_from_image_file(&p));
    if prefer_embedded {
        embedded().or_else(folder)
    } else {
        folder().or_else(embedded)
    }
}

/// Reads the current embedded-vs-folder preference — defaults to embedded
/// (the previously hardcoded behavior) when unset, same "missing row ==
/// default" shape as `minimize_to_tray`/`high_priority_audio`.
pub fn art_prefers_embedded(conn: &rusqlite::Connection) -> bool {
    conn.query_row("SELECT value FROM ui_state WHERE key = 'art_prefer_embedded'", [], |r| r.get::<_, String>(0))
        .map(|v| v == "1")
        .unwrap_or(true)
}

/// Reads embedded tags + audio properties.
#[allow(dead_code)]
pub fn read_tags(path: &Path) -> TagInfo {
    read_tags_fast(path)
}

#[allow(dead_code)]
pub fn read_cover_art(path: &Path) -> Option<String> {
    extract_art_from_audio(path).map(|a| format!("data:{};base64,{}", a.mime, a.data_base64))
}

/// Writes title/artist/album/genre back to the file's own tags — the file
/// is the source of truth (see the project's tag-editing notes: DB-only
/// edits vanish the moment the user moves the file or opens another
/// player), the caller updates the DB row only after this succeeds.
pub fn load_picture_from_path(cover_path: &Path) -> Result<Picture, String> {
    let mut file = std::fs::File::open(cover_path).map_err(|e| format!("Failed to open cover image: {e}"))?;
    Picture::from_reader(&mut file).map_err(|e| format!("Invalid cover image: {e}"))
}

pub fn write_tags_ext(
    path: &Path,
    title: &str,
    artist: &str,
    album_artist: Option<&str>,
    album: &str,
    genre: &str,
    year: Option<i64>,
    clear_year: bool,
    track_no: Option<i64>,
    clear_track_no: bool,
    cover_picture: Option<&Picture>,
) -> Result<(), String> {
    let mut tagged = Probe::open(path).map_err(|e| e.to_string())?.read().map_err(|e| e.to_string())?;
    if tagged.primary_tag().is_none() {
        let tag_type = tagged.primary_tag_type();
        let mut new_tag = lofty::tag::Tag::new(tag_type);
        if let Some(existing) = tagged.first_tag() {
            for item in existing.items() {
                new_tag.insert(item.clone());
            }
            for pic in existing.pictures() {
                new_tag.push_picture(pic.clone());
            }
        }
        tagged.insert_tag(new_tag);
    }
    let tag = tagged.primary_tag_mut().ok_or("no writable tag slot for this file type")?;
    tag.set_title(title.to_string());
    tag.set_artist(artist.to_string());
    tag.set_album(album.to_string());
    tag.set_genre(genre.to_string());
    if let Some(aa) = album_artist {
        if aa.trim().is_empty() {
            tag.remove_key(&ItemKey::AlbumArtist);
        } else {
            tag.insert_text(ItemKey::AlbumArtist, aa.to_string());
        }
    }
    if clear_year {
        tag.remove_year();
        tag.remove_key(&ItemKey::RecordingDate);
    } else if let Some(y) = year {
        if let Ok(y_u32) = u32::try_from(y.max(0)) {
            tag.set_year(y_u32);
        }
    }
    if clear_track_no {
        tag.remove_track();
    } else if let Some(tn) = track_no {
        if let Ok(tn_u32) = u32::try_from(tn.max(0)) {
            tag.set_track(tn_u32);
        }
    }
    if let Some(pic) = cover_picture {
        if tag.pictures().is_empty() {
            tag.push_picture(pic.clone());
        } else {
            tag.set_picture(0, pic.clone());
        }
    }
    tagged.save_to_path(path, WriteOptions::default()).map_err(|e| e.to_string())
}

#[allow(dead_code)]
pub fn write_tags(path: &Path, title: &str, artist: &str, album: &str, genre: &str) -> Result<(), String> {
    write_tags_ext(path, title, artist, None, album, genre, None, false, None, false, None)
}

/// Checks whether an audio file contains embedded cover art.
pub fn file_has_art(path: &Path) -> bool {
    let Ok(probe) = Probe::open(path) else { return false; };
    let Ok(tagged) = probe.read() else { return false; };
    let tag = tagged.primary_tag().or_else(|| tagged.first_tag());
    tag.map(|t| !t.pictures().is_empty()).unwrap_or(false)
}

/// Transfers cover art from `src_path` to `dst_path` using Lofty.
///
/// 1. Checks if `dst_path` already contains embedded cover art (e.g. copied by FFmpeg).
///    If so, returns `Ok(false)` without modifying tags.
/// 2. Extracts cover art from `src_path` (embedded first).
/// 3. If `src_path` has no embedded art, falls back to external folder art
///    in `src_path`'s parent directory (e.g. `cover.jpg`, `folder.png`).
/// 4. If art is found, embeds it into `dst_path`'s primary tag container
///    (e.g. `METADATA_BLOCK_PICTURE` for Opus/Vorbis, `covr` for MP4/M4A, ID3 APIC for MP3, etc.).
///
/// Returns `Ok(true)` if art was embedded, `Ok(false)` if no art was found or `dst_path` already had art.
pub fn transfer_art_between_files(src_path: &Path, dst_path: &Path) -> Result<bool, String> {
    if !dst_path.exists() {
        return Err(format!("Destination file does not exist: {}", dst_path.display()));
    }

    if file_has_art(dst_path) {
        log::debug!("Destination {} already has cover art", dst_path.display());
        return Ok(false);
    }

    // 1. Try embedded picture from source
    let source_pic = Probe::open(src_path)
        .ok()
        .and_then(|p| p.read().ok())
        .and_then(|tagged| {
            let tag = tagged.primary_tag().or_else(|| tagged.first_tag())?;
            tag.pictures().first().cloned()
        });

    // 2. Try folder art fallback if no embedded picture
    let pic = match source_pic {
        Some(p) => Some(p),
        None => {
            src_path.parent().and_then(find_folder_art).and_then(|art_path| {
                let mut file = std::fs::File::open(&art_path).ok()?;
                Picture::from_reader(&mut file).ok()
            })
        }
    };

    let Some(picture) = pic else {
        log::debug!("No cover art found in source {} or its parent directory", src_path.display());
        return Ok(false);
    };

    // 3. Embed into destination
    let mut dst_tagged = Probe::open(dst_path)
        .map_err(|e| format!("Failed to probe destination {}: {e}", dst_path.display()))?
        .read()
        .map_err(|e| format!("Failed to read destination {}: {e}", dst_path.display()))?;

    if dst_tagged.primary_tag().is_none() {
        let tag_type = dst_tagged.primary_tag_type();
        let mut new_tag = lofty::tag::Tag::new(tag_type);
        if let Some(existing) = dst_tagged.first_tag() {
            for item in existing.items() {
                new_tag.insert(item.clone());
            }
            for p in existing.pictures() {
                new_tag.push_picture(p.clone());
            }
        }
        dst_tagged.insert_tag(new_tag);
    }

    let tag = if dst_tagged.primary_tag_mut().is_some() {
        dst_tagged.primary_tag_mut().unwrap()
    } else {
        dst_tagged.first_tag_mut().ok_or_else(|| format!("No writable tag slot found in destination file {}", dst_path.display()))?
    };

    if tag.pictures().is_empty() {
        tag.push_picture(picture);
    } else {
        tag.set_picture(0, picture);
    }

    dst_tagged
        .save_to_path(dst_path, WriteOptions::default())
        .map_err(|e| format!("Failed to save cover art to {}: {e}", dst_path.display()))?;

    log::info!("Successfully embedded cover art into {}", dst_path.display());
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_read_art_on_real_files() {
        let p = Path::new(r"E:\Users\Ampere\Music\8Er$\Singles\8Er$ - Selectah.mp3");
        if p.exists() {
            let (tags, _art) = read_tags_and_art(p);
            assert_eq!(tags.title, "8Er$ - Selectah");
        }
    }

    #[test]
    fn test_transfer_art_between_files() {
        let src_path = Path::new(r"C:\Users\Ampere\.gemini\antigravity\brain\da5f9d6a-f159-4ae1-9fe5-3d72739bba48\scratch\test_with_art.mp3");
        let dst_opus = Path::new(r"C:\Users\Ampere\.gemini\antigravity\brain\da5f9d6a-f159-4ae1-9fe5-3d72739bba48\scratch\test_out1.opus");

        if src_path.exists() && dst_opus.exists() {
            assert!(file_has_art(src_path));
            let res = transfer_art_between_files(src_path, dst_opus);
            assert!(res.is_ok());
            assert!(file_has_art(dst_opus));
        }
    }

    #[test]
    fn test_read_tags_on_ape_and_mp4() {
        let ape = Path::new(r"E:\Users\Ampere\Music\Globus\Singles\Globus - EPICON.ape");
        if ape.exists() {
            let tags = read_tags_fast(ape);
            assert!(tags.duration_ms > 0, "APE duration should be > 0 ms, got {}", tags.duration_ms);
            assert_eq!(tags.channels, Some(2));
        }

        let mp4 = Path::new(r"E:\Users\Ampere\Music\GLWZBLL\Severe Consequences\M.O.O.N - Dust.mp4");
        if mp4.exists() {
            let tags = read_tags_fast(mp4);
            assert!(tags.duration_ms > 0, "MP4 duration should be > 0 ms, got {}", tags.duration_ms);
        }
    }

    #[test]
    fn test_extract_track_no_from_path() {
        assert_eq!(extract_track_no_from_path(Path::new("01 - BFG Division.opus")), Some(1));
        assert_eq!(extract_track_no_from_path(Path::new("02. Gladiator.flac")), Some(2));
        assert_eq!(extract_track_no_from_path(Path::new("03 Hell on Earth.mp3")), Some(3));
        assert_eq!(extract_track_no_from_path(Path::new("04_Metal Hell.wav")), Some(4));
        assert_eq!(extract_track_no_from_path(Path::new("1-05 Super Gore Nest.flac")), Some(5));
        assert_eq!(extract_track_no_from_path(Path::new("CD1-06 Blood Harvesting.opus")), Some(6));
        assert_eq!(extract_track_no_from_path(Path::new("Track 07.mp3")), Some(7));
        assert_eq!(extract_track_no_from_path(Path::new("Mick Gordon - 08 - Urdak.opus")), Some(8));
        assert_eq!(extract_track_no_from_path(Path::new("2020 Remaster.opus")), None);
        assert_eq!(extract_track_no_from_path(Path::new("No Number Here.mp3")), None);
    }
}
