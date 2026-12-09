use std::collections::HashMap;
use tauri::{AppHandle, Manager, State};

use crate::app::error::{AppError, AppResult};
use crate::app::state::AppState;
use crate::library::model::{FacetKind, FacetValue, LibraryQuery, Page, TagWriteResult, Track, TrackTagEdit};
use crate::library::{query, tags, thumbnails};

#[tauri::command]
pub fn library_query(state: State<AppState>, q: LibraryQuery) -> AppResult<Page<Track>> {
    let conn = state.db.get()?;
    query::query_tracks(&conn, &q)
}

#[tauri::command]
pub fn library_ordered_ids(state: State<AppState>, q: LibraryQuery) -> AppResult<Vec<i64>> {
    let conn = state.db.get()?;
    query::ordered_ids(&conn, &q)
}

/// Track ids under one watched-folder path (prefix match, see
/// `query::track_ids_under_path`) — what the frontend's per-folder
/// "clear cache" action uses to scope which cached cover-art entries to
/// drop, without needing to know the app's own art-cache internals.
#[tauri::command]
pub fn library_track_ids_under(state: State<AppState>, path: String) -> AppResult<Vec<i64>> {
    let conn = state.db.get()?;
    query::track_ids_under_path(&conn, std::path::Path::new(&path))
}

/// One track by id — for the preview panel, whose now-playing track can
/// fall outside whatever filters/search the library view currently has
/// active (the user narrowed the view *after* starting playback).
#[tauri::command]
pub fn library_track(state: State<AppState>, track_id: i64) -> AppResult<Option<Track>> {
    let conn = state.db.get()?;
    query::track_by_id(&conn, track_id)
}

#[tauri::command]
pub fn library_tracks_by_ids(state: State<AppState>, ids: Vec<i64>) -> AppResult<Vec<Track>> {
    let conn = state.db.get()?;
    query::tracks_by_ids(&conn, &ids)
}

/// Backs one faceted-browser pane: distinct values of `kind` (with counts)
/// among tracks matching every other currently active filter. `q.filters`
/// is expected to include every pane's active selection except this one's
/// own — the frontend is responsible for that, `facet_values` also
/// defensively excludes `kind` itself either way (see query.rs).
#[tauri::command]
pub fn library_facet_values(state: State<AppState>, kind: FacetKind, q: LibraryQuery) -> AppResult<Vec<FacetValue>> {
    let conn = state.db.get()?;
    query::facet_values(&conn, kind, &q)
}

/// Async + `spawn_blocking`, not a plain sync fn — this project's own
/// tauri-blocking-commands lesson (see Notes) is that a synchronous
/// `#[tauri::command]` doing file I/O is NOT reliably offloaded off the
/// window's message-loop thread on Windows; don't take "commands auto-
/// offload" on faith. This one matters especially: it's called once per
/// grid tile as it scrolls into view (see LazyArt.tsx), so a handful of
/// tiles landing in view together previously meant a handful of full
/// lofty tag-container parses (or folder-image disk reads) serialized
/// onto that same thread — a very plausible source of "the whole app
/// stutters while scrolling a large grid."
/// Writes a data-URL-decoded cover image to an arbitrary user-chosen path —
/// the "Save..." action in the picture-viewer double-click on the cover art.
/// The frontend already has the art as a data URL in memory (from `library_track_art`/artCache),
/// so this only decodes + writes; no re-fetch from the DB or disk needed.
#[tauri::command]
pub async fn library_save_art(dest_path: String, data_base64: String) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || -> AppResult<()> {
        let path = std::path::Path::new(&dest_path);
        let ext = path.extension().and_then(|s| s.to_str()).map(|s| s.to_lowercase()).unwrap_or_default();
        let allowed_exts = ["jpg", "jpeg", "png", "webp", "gif", "bmp"];
        if !allowed_exts.contains(&ext.as_str()) {
            return Err(AppError::new("invalid_extension", "Only image files (.jpg, .jpeg, .png, .webp, .gif, .bmp) are permitted"));
        }

        use base64::Engine;
        let bytes = base64::engine::general_purpose::STANDARD
            .decode(data_base64.as_bytes())
            .map_err(|e| AppError::new("invalid_art_data", e.to_string()))?;

        if bytes.len() < 4 {
            return Err(AppError::new("invalid_image", "Image data is too small"));
        }

        let is_valid_image = bytes.starts_with(&[0xFF, 0xD8, 0xFF])
            || bytes.starts_with(&[0x89, b'P', b'N', b'G'])
            || bytes.starts_with(b"GIF")
            || bytes.starts_with(b"BM")
            || (bytes.starts_with(b"RIFF") && bytes.len() >= 12 && &bytes[8..12] == b"WEBP");

        if !is_valid_image {
            return Err(AppError::new("invalid_image_format", "Payload does not match recognized image format"));
        }

        std::fs::write(&dest_path, bytes).map_err(|e| AppError::io(format!("{}: {e}", dest_path)))?;
        Ok(())
    })
    .await
    .map_err(|e| AppError::io(e.to_string()))?
}

#[tauri::command]
pub async fn library_track_art(state: State<'_, AppState>, track_id: i64) -> AppResult<Option<String>> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || library_track_art_blocking(&pool, track_id))
        .await
        .map_err(|e| AppError::io(e.to_string()))?
}

fn library_track_art_blocking(pool: &crate::library::db::Pool, track_id: i64) -> AppResult<Option<String>> {
    let conn = pool.get()?;
    // 1. Fast path: check if cached art exists for this track
    let cached: Option<(String, String)> = conn
        .query_row(
            "SELECT a.mime, a.data_base64 FROM tracks t
             JOIN art_cache a ON t.art_hash = a.art_hash
             WHERE t.id = ?",
            [track_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();

    if let Some((mime, b64)) = cached {
        return Ok(Some(format!("data:{mime};base64,{b64}")));
    }

    // 2. Query path and art_hash
    let track_opt: Option<(String, Option<String>)> = conn
        .query_row(
            "SELECT path, art_hash FROM tracks WHERE id = ?",
            [track_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();

    let (path, art_hash) = match track_opt {
        Some(t) => t,
        None => return Err(AppError::not_found("track not found")),
    };

    // If art_hash is an empty string "", it was already scanned and confirmed to have NO art
    if let Some(ref h) = art_hash {
        if h.is_empty() {
            return Ok(None);
        }
    }

    // 3. Fallback: priority between the track's own embedded picture and a
    // folder image (folder.jpg etc.) is a user preference now (SettingsModal
    // "Источник обложки") rather than hardcoded — see tags::resolve_art.
    // Embedded-wins is still the default: a folder image is often
    // auto-downloaded by some other tool and can be stale/mismatched in a
    // way an embedded tag rarely is (a hidden, wrong Folder.jpg has silently
    // overridden correct embedded covers for two tracks in the wild — see
    // git history). Folder art is broadcast to every other track in the
    // folder still missing art only when folder art is what actually ended
    // up applied to THIS track (whichever priority mode picked it).
    let track_path = std::path::Path::new(&path);
    let parent_dir = track_path.parent();
    let prefer_embedded = tags::art_prefers_embedded(&conn);

    let embedded_art = tags::extract_art_from_audio(track_path);
    let folder_art = parent_dir.and_then(tags::find_folder_art).and_then(|p| tags::read_art_from_image_file(&p));

    let (art_opt, from_folder) = if prefer_embedded {
        match embedded_art {
            Some(art) => (Some(art), false),
            None => (folder_art, true),
        }
    } else {
        match folder_art {
            Some(art) => (Some(art), true),
            None => (embedded_art, false),
        }
    };

    if from_folder {
        if let (Some(art), Some(parent)) = (&art_opt, parent_dir) {
            let folder_str = parent.to_string_lossy().to_string();
            let _ = conn.execute(
                "INSERT OR IGNORE INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES (?, ?, ?, ?)",
                rusqlite::params![art.hash, art.mime, art.data_base64, art.data_bytes],
            );
            let _ = conn.execute(
                "UPDATE tracks SET has_art = 1, art_hash = ? WHERE folder = ? AND (art_hash IS NULL OR art_hash = '')",
                rusqlite::params![art.hash, folder_str],
            );
        }
    }

    if let Some(art) = art_opt {
        let _ = conn.execute(
            "INSERT OR IGNORE INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES (?, ?, ?, ?)",
            rusqlite::params![art.hash, art.mime, art.data_base64, art.data_bytes],
        );
        let _ = conn.execute(
            "UPDATE tracks SET has_art = 1, art_hash = ? WHERE id = ?",
            rusqlite::params![art.hash, track_id],
        );
        Ok(Some(format!("data:{};base64,{}", art.mime, art.data_base64)))
    } else {
        let _ = conn.execute(
            "UPDATE tracks SET has_art = 0, art_hash = '' WHERE id = ?",
            [track_id],
        );
        Ok(None)
    }
}

#[tauri::command]
pub async fn library_track_arts_batch(
    state: State<'_, AppState>,
    track_ids: Vec<i64>,
) -> AppResult<HashMap<i64, Option<String>>> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || library_track_arts_batch_blocking(&pool, track_ids))
        .await
        .map_err(|e| AppError::io(e.to_string()))?
}

fn library_track_arts_batch_blocking(
    pool: &crate::library::db::Pool,
    track_ids: Vec<i64>,
) -> AppResult<HashMap<i64, Option<String>>> {
    if track_ids.is_empty() {
        return Ok(HashMap::new());
    }

    let conn = pool.get()?;
    let mut results: HashMap<i64, Option<String>> = HashMap::with_capacity(track_ids.len());

    // Process in chunks of 200 to stay safely within SQLite parameter limits
    for chunk in track_ids.chunks(200) {
        let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT t.id, a.mime, a.data_base64
             FROM tracks t
             JOIN art_cache a ON t.art_hash = a.art_hash
             WHERE t.id IN ({placeholders})"
        );

        let mut stmt = conn.prepare(&sql)?;
        let mut rows = stmt.query(rusqlite::params_from_iter(chunk.iter()))?;

        while let Some(row) = rows.next()? {
            let id: i64 = row.get(0)?;
            let mime: String = row.get(1)?;
            let b64: String = row.get(2)?;
            results.insert(id, Some(format!("data:{mime};base64,{b64}")));
        }
    }

    // For any tracks that had no cached art or no art at all, fill with None
    for &id in &track_ids {
        results.entry(id).or_insert(None);
    }

    Ok(results)
}

/// Every distinct cover's tiny (~24px) blurred-placeholder derivative, all
/// at once, as `art_hash -> data:` URI. Meant to be called exactly once, at
/// startup: measured on this app's real 847-cover library, the whole
/// response is well under 1MB (mean micro JPEG ~0.7KB, base64-inflated).
/// The frontend keeps it in memory as a plain object and looks up a hash
/// synchronously when a grid tile mounts — showing the actual cover's
/// blurred colors immediately, instead of a generic icon, for however long
/// the real `art://.../?s=thumb` image takes to arrive. That's the only
/// thing that can hide pop-in on a scrollbar-drag jump of hundreds of rows;
/// no prefetch distance covers a jump like that.
#[tauri::command]
pub async fn library_art_micro_map(state: State<'_, AppState>) -> AppResult<HashMap<String, String>> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || library_art_micro_map_blocking(&pool))
        .await
        .map_err(|e| AppError::io(e.to_string()))?
}

fn library_art_micro_map_blocking(pool: &crate::library::db::Pool) -> AppResult<HashMap<String, String>> {
    let conn = pool.get()?;
    let mut stmt = conn.prepare(
        "SELECT art_hash, micro_blob FROM art_cache WHERE micro_blob IS NOT NULL AND length(micro_blob) > 0",
    )?;
    let mut rows = stmt.query([])?;
    let mut results = HashMap::new();
    use base64::Engine;
    while let Some(row) = rows.next()? {
        let hash: String = row.get(0)?;
        let micro: Vec<u8> = row.get(1)?;
        let b64 = base64::engine::general_purpose::STANDARD.encode(&micro);
        results.insert(hash, format!("data:{};base64,{b64}", thumbnails::MICRO_MIME));
    }
    Ok(results)
}

struct ArtRamEntry {
    mime: String,
    data: std::sync::Arc<Vec<u8>>,
    last_accessed: u64,
}

/// Byte-budgeted, not entry-count-budgeted: this cache holds both full-res
/// originals (measured on this app's real library: mean 165KB, p99 1.2MB,
/// max 3.1MB encoded) and, once populated, ~10-15KB thumbnails. A
/// count-based cap sized for the small common case had no ceiling on actual
/// memory — 512 entries at the measured worst case is ~1.6GB resident.
const ART_RAM_CACHE_MAX_BYTES: usize = 64 * 1024 * 1024;

struct ArtRamCache {
    max_bytes: usize,
    total_bytes: usize,
    access_counter: u64,
    entries: std::collections::HashMap<String, ArtRamEntry>,
}

impl ArtRamCache {
    fn new(max_bytes: usize) -> Self {
        Self {
            max_bytes,
            total_bytes: 0,
            access_counter: 0,
            entries: std::collections::HashMap::new(),
        }
    }

    fn get(&mut self, key: &str) -> Option<(String, std::sync::Arc<Vec<u8>>)> {
        if let Some(entry) = self.entries.get_mut(key) {
            self.access_counter = self.access_counter.wrapping_add(1);
            entry.last_accessed = self.access_counter;
            Some((entry.mime.clone(), entry.data.clone()))
        } else {
            None
        }
    }

    fn put(&mut self, key: String, mime: String, data: std::sync::Arc<Vec<u8>>) {
        let new_size = data.len();
        self.access_counter = self.access_counter.wrapping_add(1);
        if let Some(entry) = self.entries.get_mut(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(entry.data.len());
            entry.mime = mime;
            entry.data = data;
            entry.last_accessed = self.access_counter;
            self.total_bytes += new_size;
            return;
        }

        while self.total_bytes + new_size > self.max_bytes && !self.entries.is_empty() {
            let Some(oldest_key) = self
                .entries
                .iter()
                .min_by_key(|(_, v)| v.last_accessed)
                .map(|(k, _)| k.clone())
            else {
                break;
            };
            if let Some(removed) = self.entries.remove(&oldest_key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.data.len());
            }
        }

        self.total_bytes += new_size;
        self.entries.insert(
            key,
            ArtRamEntry {
                mime,
                data,
                last_accessed: self.access_counter,
            },
        );
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.access_counter = 0;
        self.total_bytes = 0;
    }
}

static ART_RAM_CACHE: std::sync::OnceLock<std::sync::Mutex<ArtRamCache>> = std::sync::OnceLock::new();

fn get_art_ram_cache() -> &'static std::sync::Mutex<ArtRamCache> {
    ART_RAM_CACHE.get_or_init(|| std::sync::Mutex::new(ArtRamCache::new(ART_RAM_CACHE_MAX_BYTES)))
}

pub fn clear_art_ram_cache() {
    if let Ok(mut cache) = get_art_ram_cache().lock() {
        cache.clear();
    }
}

/// `?s=thumb` selects the ~256px re-encoded JPEG (`library::thumbnails`)
/// over the full-resolution original — anything else (including the query
/// string being absent) means full-resolution, so existing callers that
/// predate thumbnails keep working unchanged.
fn art_size_param(uri_path: &str) -> &'static str {
    let has_thumb = uri_path
        .split('?')
        .nth(1)
        .into_iter()
        .flat_map(|q| q.split('&'))
        .any(|kv| kv == "s=thumb");
    if has_thumb { "thumb" } else { "full" }
}

pub fn try_art_ram_cache(uri_path: &str) -> Option<tauri::http::Response<Vec<u8>>> {
    use tauri::http::{header, Response, StatusCode};

    let size = art_size_param(uri_path);
    let trimmed = uri_path.trim_start_matches('/');
    let path_clean = trimmed.split('?').next().unwrap_or(trimmed);
    let mut segments = path_clean.split('/');
    let entity_type = segments.next().unwrap_or("");
    let param = segments.next().unwrap_or("");

    let key = match entity_type {
        "hash" if !param.is_empty() => format!("{size}:hash:{param}"),
        "track" if !param.is_empty() => format!("{size}:track:{param}"),
        _ => return None,
    };

    let mut cache = get_art_ram_cache().lock().ok()?;
    let (mime, data) = cache.get(&key)?;

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body((*data).clone())
        .ok()
}

pub fn put_art_ram_cache(key: String, mime: String, data: std::sync::Arc<Vec<u8>>) {
    if let Ok(mut cache) = get_art_ram_cache().lock() {
        cache.put(key, mime, data);
    }
}

pub fn handle_art_protocol_request(
    app_handle: &tauri::AppHandle,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let uri = request.uri();
    let uri_path = uri.path_and_query().map(|pq| pq.as_str()).unwrap_or_else(|| uri.path());
    if let Some(resp) = try_art_ram_cache(uri_path) {
        return resp;
    }

    let not_found = || {
        tauri::http::Response::builder()
            .status(tauri::http::StatusCode::NOT_FOUND)
            .header(tauri::http::header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(tauri::http::header::CACHE_CONTROL, "no-cache")
            .body(Vec::new())
            .unwrap_or_default()
    };

    let state = match app_handle.try_state::<AppState>() {
        Some(s) => s,
        None => return not_found(),
    };

    let conn = match state.db.get() {
        Ok(c) => c,
        Err(e) => {
            log::warn!("art protocol: failed to get db connection from pool: {e}");
            return not_found();
        }
    };

    handle_art_protocol_request_with_conn(&conn, uri_path)
}

pub fn handle_art_protocol_request_with_conn(
    conn: &rusqlite::Connection,
    uri_path: &str,
) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{header, Response, StatusCode};

    if let Some(resp) = try_art_ram_cache(uri_path) {
        return resp;
    }

    let not_found = || {
        Response::builder()
            .status(StatusCode::NOT_FOUND)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-cache")
            .body(Vec::new())
            .unwrap_or_default()
    };

    let size = art_size_param(uri_path);
    let trimmed = uri_path.trim_start_matches('/');
    let path_clean = trimmed.split('?').next().unwrap_or(trimmed);
    let mut segments = path_clean.split('/');
    let entity_type = segments.next().unwrap_or("");
    let param = segments.next().unwrap_or("");

    match entity_type {
        "track" => {
            let track_id: i64 = match param.parse() {
                Ok(id) => id,
                Err(_) => return not_found(),
            };

            // 1. Fast path: check if cached art exists for this track
            let cached: Option<(String, Option<Vec<u8>>, Option<Vec<u8>>, Option<String>)> = conn
                .query_row(
                    "SELECT a.mime, a.thumb_blob, a.data_blob, a.data_base64
                     FROM tracks t
                     JOIN art_cache a ON t.art_hash = a.art_hash
                     WHERE t.id = ?",
                    [track_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .ok();

            if let Some((mime, thumb_opt, blob_opt, b64_opt)) = cached {
                if size == "thumb" {
                    if let Some(thumb) = thumb_opt {
                        if !thumb.is_empty() {
                            let data_arc = std::sync::Arc::new(thumb.clone());
                            put_art_ram_cache(format!("thumb:track:{track_id}"), thumbnails::THUMB_MIME.to_string(), data_arc);
                            return Response::builder()
                                .status(StatusCode::OK)
                                .header(header::CONTENT_TYPE, thumbnails::THUMB_MIME)
                                .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
                                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                                .body(thumb)
                                .unwrap_or_default();
                        }
                    }
                    // Not generated yet (or generation failed) — fall through
                    // and serve the full-resolution original below instead
                    // of 404ing a cover that genuinely exists.
                }
                // A request for `?s=thumb` that falls through to here is
                // getting the full-res image as a STAND-IN for a thumbnail
                // that doesn't exist yet — `immutable, max-age=1yr` on a
                // `?s=thumb` URL would make the browser cache this heavy
                // fallback under that URL forever, so the real thumbnail
                // (once the backfill generates it) would never actually get
                // fetched. Short-lived instead, so the browser naturally
                // re-checks within the minute and picks up the real one.
                let cache_control = if size == "thumb" { "public, max-age=30" } else { "public, max-age=31536000, immutable" };
                if let Some(blob) = blob_opt {
                    if !blob.is_empty() {
                        let data_arc = std::sync::Arc::new(blob.clone());
                        put_art_ram_cache(format!("full:track:{track_id}"), mime.clone(), data_arc);
                        return Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, mime)
                            .header(header::CACHE_CONTROL, cache_control)
                            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                            .body(blob)
                            .unwrap_or_default();
                    }
                }
                if let Some(b64) = b64_opt {
                    use base64::Engine;
                    if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&b64) {
                        let _ = conn.execute(
                            "UPDATE art_cache SET data_blob = ? WHERE art_hash = (SELECT art_hash FROM tracks WHERE id = ?)",
                            rusqlite::params![bytes, track_id],
                        );
                        let data_arc = std::sync::Arc::new(bytes.clone());
                        put_art_ram_cache(format!("full:track:{track_id}"), mime.clone(), data_arc);
                        return Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, mime)
                            .header(header::CACHE_CONTROL, cache_control)
                            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                            .body(bytes)
                            .unwrap_or_default();
                    }
                }
            }

            // 2. Query path and art_hash
            let track_opt: Option<(String, Option<String>)> = conn
                .query_row(
                    "SELECT path, art_hash FROM tracks WHERE id = ?",
                    [track_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .ok();

            let (file_path, art_hash) = match track_opt {
                Some(t) => t,
                None => return not_found(),
            };

            // If art_hash is an empty string "", it was already scanned and confirmed to have NO art
            if let Some(ref h) = art_hash {
                if h.is_empty() {
                    return not_found();
                }
            }

            // 3. Fallback: on-demand extraction
            let track_path = std::path::Path::new(&file_path);
            let parent_dir = track_path.parent();
            let prefer_embedded = tags::art_prefers_embedded(conn);

            let embedded_art = tags::extract_art_from_audio(track_path);
            let folder_art = parent_dir.and_then(tags::find_folder_art).and_then(|p| tags::read_art_from_image_file(&p));

            let (art_opt, from_folder) = if prefer_embedded {
                match embedded_art {
                    Some(art) => (Some(art), false),
                    None => (folder_art, true),
                }
            } else {
                match folder_art {
                    Some(art) => (Some(art), true),
                    None => (embedded_art, false),
                }
            };

            if from_folder {
                if let (Some(art), Some(parent)) = (&art_opt, parent_dir) {
                    let folder_str = parent.to_string_lossy().to_string();
                    let _ = conn.execute(
                        "INSERT OR IGNORE INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES (?, ?, ?, ?)",
                        rusqlite::params![art.hash, art.mime, art.data_base64, art.data_bytes],
                    );
                    let _ = conn.execute(
                        "UPDATE tracks SET has_art = 1, art_hash = ? WHERE folder = ? AND (art_hash IS NULL OR art_hash = '')",
                        rusqlite::params![art.hash, folder_str],
                    );
                }
            }

            if let Some(art) = art_opt {
                let _ = conn.execute(
                    "INSERT OR IGNORE INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES (?, ?, ?, ?)",
                    rusqlite::params![art.hash, art.mime, art.data_base64, art.data_bytes],
                );
                let _ = conn.execute(
                    "UPDATE tracks SET has_art = 1, art_hash = ? WHERE id = ?",
                    rusqlite::params![art.hash, track_id],
                );
                let data_arc = std::sync::Arc::new(art.data_bytes.clone());
                put_art_ram_cache(format!("full:track:{track_id}"), art.mime.clone(), data_arc.clone());
                put_art_ram_cache(format!("full:hash:{}", art.hash), art.mime.clone(), data_arc);
                Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, art.mime)
                    .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
                    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .body(art.data_bytes)
                    .unwrap_or_default()
            } else {
                let _ = conn.execute(
                    "UPDATE tracks SET has_art = 0, art_hash = '' WHERE id = ?",
                    [track_id],
                );
                not_found()
            }
        }
        "hash" => {
            if param.is_empty() {
                return not_found();
            }
            let cached: Option<(String, Option<Vec<u8>>, Option<Vec<u8>>, Option<String>)> = conn
                .query_row(
                    "SELECT mime, thumb_blob, data_blob, data_base64 FROM art_cache WHERE art_hash = ?",
                    [param],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .ok();

            if let Some((mime, thumb_opt, blob_opt, b64_opt)) = cached {
                if size == "thumb" {
                    if let Some(thumb) = thumb_opt {
                        if !thumb.is_empty() {
                            let data_arc = std::sync::Arc::new(thumb.clone());
                            put_art_ram_cache(format!("thumb:hash:{param}"), thumbnails::THUMB_MIME.to_string(), data_arc);
                            return Response::builder()
                                .status(StatusCode::OK)
                                .header(header::CONTENT_TYPE, thumbnails::THUMB_MIME)
                                .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
                                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                                .body(thumb)
                                .unwrap_or_default();
                        }
                    }
                }
                // Same reasoning as the "track" arm above: a `?s=thumb`
                // request falling through to a full-res stand-in must not
                // be cached as if it were the final thumbnail.
                let cache_control = if size == "thumb" { "public, max-age=30" } else { "public, max-age=31536000, immutable" };
                if let Some(blob) = blob_opt {
                    if !blob.is_empty() {
                        let data_arc = std::sync::Arc::new(blob.clone());
                        put_art_ram_cache(format!("full:hash:{param}"), mime.clone(), data_arc);
                        return Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, mime)
                            .header(header::CACHE_CONTROL, cache_control)
                            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                            .body(blob)
                            .unwrap_or_default();
                    }
                }
                if let Some(b64) = b64_opt {
                    use base64::Engine;
                    if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(&b64) {
                        let _ = conn.execute(
                            "UPDATE art_cache SET data_blob = ? WHERE art_hash = ?",
                            rusqlite::params![bytes, param],
                        );
                        let data_arc = std::sync::Arc::new(bytes.clone());
                        put_art_ram_cache(format!("full:hash:{param}"), mime.clone(), data_arc);
                        return Response::builder()
                            .status(StatusCode::OK)
                            .header(header::CONTENT_TYPE, mime)
                            .header(header::CACHE_CONTROL, cache_control)
                            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                            .body(bytes)
                            .unwrap_or_default();
                    }
                }
            }
            not_found()
        }
        // Cinema's video-thumbnail grid, served through this same protocol
        // (and this same RAM LRU) so it never has to round-trip base64 JPEGs
        // over IPC the way the original Cinema implementation did — see
        // `video_thumbs` in migrations.rs (V14) and `commands::video`.
        "video" => {
            if param.is_empty() {
                return not_found();
            }
            let cached: Option<(String, Vec<u8>)> = conn
                .query_row(
                    "SELECT mime, blob FROM video_thumbs WHERE cache_key = ?",
                    [param],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .ok();
            let Some((mime, blob)) = cached else { return not_found() };
            if blob.is_empty() {
                return not_found();
            }
            let _ = conn.execute(
                "UPDATE video_thumbs SET last_used_ts = ?1 WHERE cache_key = ?2",
                rusqlite::params![crate::commands::video::unix_ts(), param],
            );
            let data_arc = std::sync::Arc::new(blob.clone());
            put_art_ram_cache(format!("video:{param}"), mime.clone(), data_arc);
            Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, mime)
                .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .body(blob)
                .unwrap_or_default()
        }
        _ => not_found(),
    }
}



/// Forces the given tracks to forget their resolved art on next fetch —
/// `library_track_art` treats a non-NULL `art_hash` (including the empty
/// string, meaning "confirmed no art") as final and never re-checks disk,
/// so clearing the frontend's `artCache.ts` alone (see the "Кэш" menu)
/// doesn't fix a track stuck on stale/wrong art (e.g. a folder.jpg that
/// turns out to be the wrong image) — this clears the DB side so the next
/// `library_track_art` call redoes the folder-art-then-embedded-art lookup
/// from scratch. Deliberately does not touch `art_cache` rows themselves
/// (other tracks may still reference them by hash).
#[tauri::command]
pub fn library_reset_art(state: State<AppState>, track_ids: Vec<i64>) -> AppResult<()> {
    if track_ids.is_empty() {
        return Ok(());
    }
    clear_art_ram_cache();
    let conn = state.db.get()?;
    let placeholders = vec!["?"; track_ids.len()].join(",");
    let sql = format!("UPDATE tracks SET has_art = 0, art_hash = NULL WHERE id IN ({placeholders})");
    conn.execute(&sql, rusqlite::params_from_iter(track_ids.iter()))?;
    Ok(())
}

/// Drops the DB row outright (unlike the watcher's `mark_missing`, which
/// only greys a track out when its file vanishes from disk) — this is a
/// deliberate user action, not an auto-detected state. Known limitation,
/// stated plainly rather than hidden: the file itself isn't touched, so if
/// it's still sitting in a watched folder, a future rescan can re-import
/// it. A real "exclude this path" blocklist is a follow-up, not built yet.
#[tauri::command]
pub async fn library_remove_track(app: AppHandle, state: State<'_, AppState>, track_id: i64) -> AppResult<()> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = pool.get()?;
        conn.execute("DELETE FROM tracks WHERE id = ?", [track_id])?;
        let _ = conn.execute("DELETE FROM track_waveforms WHERE track_id = ?", [track_id]);
        crate::app::events::emit(
            &app,
            crate::app::events::LIBRARY_CHANGED,
            crate::app::events::LibraryChangedPayload { added: 0, updated: 0, removed: 1 },
        );
        Ok(())
    })
    .await
    .map_err(|e| AppError::io(e.to_string()))?
}

/// Read-only preview for `library_remove_unrooted_tracks`, so the Settings
/// UI can show the user how many tracks are affected before they confirm a
/// destructive bulk delete.
#[tauri::command]
pub async fn library_count_unrooted_tracks(state: State<'_, AppState>) -> AppResult<u32> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = pool.get()?;
        let count: u32 = conn
            .query_row("SELECT count(*) FROM tracks WHERE has_root = 0", [], |r| r.get(0))
            .unwrap_or(0);
        Ok(count)
    })
    .await
    .map_err(|e| AppError::io(e.to_string()))?
}

/// Returns all unrooted tracks (`has_root = 0`) for user inspection in Settings UI.
#[tauri::command]
pub async fn library_get_unrooted_tracks(state: State<'_, AppState>) -> AppResult<Vec<Track>> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = pool.get()?;
        query::unrooted_tracks(&conn)
    })
    .await
    .map_err(|e| AppError::io(e.to_string()))?
}

/// Bulk counterpart of `library_remove_track` for tracks with `has_root = 0`
/// — imported via drag-and-drop (or any one-off `library_import_paths` call)
/// from a folder that was never added as a watched root. Those tracks are
/// permanently invisible to every other cleanup path: `library_clean_orphans`
/// and both rescan commands only ever look at `has_root = 1` rows / watched-
/// root contents, and `cache_clear_*` never touches `tracks` at all — so a
/// dropped file the user later deletes from wherever they dropped it *from*
/// (a playlist, a scan) has no way to leave the library except this. Source
/// files on disk are untouched, same caveat as `library_remove_track`.
#[tauri::command]
pub async fn library_remove_unrooted_tracks(
    app: AppHandle,
    protect_ids: Option<Vec<i64>>,
) -> AppResult<u32> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app_clone.state::<AppState>();
        let mut conn = state.db.get()?;
        let protect_set: std::collections::HashSet<i64> = protect_ids.unwrap_or_default().into_iter().collect();
        let unrooted_ids: Vec<i64> = {
            let mut stmt = conn.prepare("SELECT id FROM tracks WHERE has_root = 0")?;
            let ids: Vec<i64> = stmt.query_map([], |r| r.get(0))?
                .filter_map(|r| r.ok())
                .collect();
            ids
        };
        let to_delete: Vec<i64> = unrooted_ids.into_iter().filter(|id| !protect_set.contains(id)).collect();
        let count = to_delete.len() as u32;
        if count > 0 {
            let tx = conn.transaction()?;
            for chunk in to_delete.chunks(500) {
                let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                let sql = format!("DELETE FROM tracks WHERE id IN ({placeholders})");
                let params: Vec<&dyn rusqlite::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::ToSql).collect();
                tx.execute(&sql, rusqlite::params_from_iter(params))?;
            }
            let _ = tx.execute("DELETE FROM track_waveforms WHERE track_id NOT IN (SELECT id FROM tracks)", []);
            tx.commit()?;

            let removed_set: std::collections::HashSet<i64> = to_delete.iter().copied().collect();
            let mut q = crate::app::state::lock(&state.queue);
            q.explicit_queue.retain(|id| !removed_set.contains(id));

            if let Some(playing_id) = q.current() {
                if removed_set.contains(&playing_id) {
                    state.player.stop();
                }
            }

            let new_items: Vec<i64> = q.items.iter().filter(|id| !removed_set.contains(id)).copied().collect();
            let cur = q.current();
            q.set_items(new_items, cur);

            crate::app::events::emit(
                &app_clone,
                crate::app::events::LIBRARY_CHANGED,
                crate::app::events::LibraryChangedPayload { added: 0, updated: 0, removed: count },
            );
        }
        Ok(count)
    })
    .await
    .map_err(|e| AppError::io(e.to_string()))?
}

/// Returns the number of tracks currently in the library matching any of the excluded extensions.
#[tauri::command]
pub async fn library_count_excluded_tracks(
    state: State<'_, AppState>,
    extensions: Vec<String>,
) -> AppResult<u32> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = pool.get()?;
        let exts: Vec<String> = extensions
            .into_iter()
            .map(|s| s.trim().trim_start_matches('.').to_lowercase())
            .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_alphanumeric()))
            .collect();
        if exts.is_empty() {
            return Ok(0);
        }
        let mut count = 0u32;
        for ext in exts {
            let escaped = ext.replace('^', "^^").replace('%', "^%").replace('_', "^_");
            let pat = format!("%.{}", escaped);
            let c: u32 = conn
                .query_row("SELECT count(*) FROM tracks WHERE path_key LIKE ?1 ESCAPE '^'", [&pat], |r| r.get(0))
                .unwrap_or(0);
            count += c;
        }
        Ok(count)
    })
    .await
    .map_err(|e| AppError::io(e.to_string()))?
}

/// Bulk removes tracks matching any of the excluded extensions from the library.
/// Does not delete files from disk.
#[tauri::command]
pub async fn library_remove_excluded_tracks(
    app: AppHandle,
    state: State<'_, AppState>,
    extensions: Vec<String>,
) -> AppResult<u32> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = pool.get()?;
        let exts: Vec<String> = extensions
            .into_iter()
            .map(|s| s.trim().trim_start_matches('.').to_lowercase())
            .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_alphanumeric()))
            .collect();
        if exts.is_empty() {
            return Ok(0);
        }
        let mut to_delete: Vec<i64> = Vec::new();
        for ext in &exts {
            let escaped = ext.replace('^', "^^").replace('%', "^%").replace('_', "^_");
            let pat = format!("%.{}", escaped);
            let mut stmt = conn.prepare("SELECT id FROM tracks WHERE path_key LIKE ?1 ESCAPE '^'")?;
            let ids: Vec<i64> = stmt
                .query_map([&pat], |r| r.get(0))?
                .filter_map(|r| r.ok())
                .collect();
            to_delete.extend(ids);
        }
        to_delete.sort_unstable();
        to_delete.dedup();

        let count = to_delete.len() as u32;
        if count > 0 {
            let tx = conn.transaction()?;
            for chunk in to_delete.chunks(500) {
                let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                let sql = format!("DELETE FROM tracks WHERE id IN ({placeholders})");
                let params: Vec<&dyn rusqlite::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::ToSql).collect();
                tx.execute(&sql, rusqlite::params_from_iter(params))?;
            }
            let _ = tx.execute("DELETE FROM track_waveforms WHERE track_id NOT IN (SELECT id FROM tracks)", []);
            tx.commit()?;
            crate::app::events::emit(
                &app,
                crate::app::events::LIBRARY_CHANGED,
                crate::app::events::LibraryChangedPayload { added: 0, updated: 0, removed: count },
            );
        }
        Ok(count)
    })
    .await
    .map_err(|e| AppError::io(e.to_string()))?
}

/// Batch tag write: file first, DB second, per-file — one bad file (locked,
/// read-only, unsupported container) doesn't fail the whole batch. Also
/// arms the watcher's self-write suppression for each touched path so the
/// live watcher doesn't immediately re-import the write we just made.
///
/// Async + `spawn_blocking` — a per-file I/O loop (this project's own
/// tauri-blocking-commands lesson, see Notes) has no business running
/// directly on the window thread, especially for a multi-track batch edit.
#[tauri::command]
pub async fn tags_write(app: AppHandle, state: State<'_, AppState>, edits: Vec<TrackTagEdit>) -> AppResult<Vec<TagWriteResult>> {
    let pool = state.db.clone();
    let watcher = state.watcher.clone();
    tauri::async_runtime::spawn_blocking(move || tags_write_blocking(&app, &pool, &watcher, edits))
        .await
        .map_err(|e| AppError::io(e.to_string()))?
}

fn tags_write_blocking(
    app: &AppHandle,
    pool: &crate::library::db::Pool,
    watcher: &crate::watcher::Watcher,
    edits: Vec<TrackTagEdit>,
) -> AppResult<Vec<TagWriteResult>> {
    let mut conn = pool.get()?;
    let mut results = Vec::with_capacity(edits.len());
    let mut ok_count = 0u32;
    let mut cover_changed_ids: Vec<i64> = Vec::new();
    let mut loaded_covers: HashMap<String, lofty::picture::Picture> = HashMap::new();

    for edit in edits {
        let track = match query::track_by_id(&conn, edit.track_id) {
            Ok(Some(t)) => t,
            Ok(None) => {
                results.push(TagWriteResult { track_id: edit.track_id, ok: false, error: Some("track not found".into()) });
                continue;
            }
            Err(e) => {
                results.push(TagWriteResult { track_id: edit.track_id, ok: false, error: Some(e.to_string()) });
                continue;
            }
        };

        let mut cover_pic: Option<lofty::picture::Picture> = None;
        if let Some(ref cpath) = edit.cover_art_path {
            let trimmed = cpath.trim();
            if !trimmed.is_empty() {
                if let Some(cached) = loaded_covers.get(trimmed) {
                    cover_pic = Some(cached.clone());
                } else {
                    match tags::load_picture_from_path(std::path::Path::new(trimmed)) {
                        Ok(pic) => {
                            loaded_covers.insert(trimmed.to_string(), pic.clone());
                            cover_pic = Some(pic);
                        }
                        Err(e) => {
                            results.push(TagWriteResult { track_id: edit.track_id, ok: false, error: Some(e) });
                            continue;
                        }
                    }
                }
            }
        }

        let path = std::path::Path::new(&track.path);
        match tags::write_tags_ext(
            path,
            &edit.title,
            &edit.artist,
            edit.album_artist.as_deref(),
            &edit.album,
            &edit.genre,
            edit.year,
            edit.clear_year,
            edit.track_no,
            edit.clear_track_no,
            cover_pic.as_ref(),
        ) {
            Ok(()) => {
                watcher.suppress_self_write(path);
                let next_album_artist = edit.album_artist.clone().unwrap_or_else(|| track.album_artist.clone());
                let next_year = if edit.clear_year {
                    None
                } else {
                    edit.year.or(track.year)
                };
                let next_track_no = if edit.clear_track_no {
                    None
                } else {
                    edit.track_no.or(track.track_no)
                };
                let search_text = crate::library::import::build_search_text_ext(
                    &edit.title,
                    &edit.artist,
                    Some(next_album_artist.as_str()),
                    &edit.album,
                    &edit.genre,
                    Some(path),
                );
                let db_result = if let Ok(meta) = std::fs::metadata(path) {
                    let sz = meta.len() as i64;
                    let mt = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                        .map(|d| d.as_secs() as i64)
                        .unwrap_or(0);
                    conn.execute(
                        "UPDATE tracks SET title=?, artist=?, album_artist=?, album=?, genre=?, year=?, track_no=?, search_text=?, file_size=?, file_mtime=? WHERE id=?",
                        rusqlite::params![edit.title, edit.artist, next_album_artist, edit.album, edit.genre, next_year, next_track_no, search_text, sz, mt, edit.track_id],
                    )
                } else {
                    conn.execute(
                        "UPDATE tracks SET title=?, artist=?, album_artist=?, album=?, genre=?, year=?, track_no=?, search_text=? WHERE id=?",
                        rusqlite::params![edit.title, edit.artist, next_album_artist, edit.album, edit.genre, next_year, next_track_no, search_text, edit.track_id],
                    )
                };
                match db_result {
                    Ok(_) => {
                        if cover_pic.is_some() {
                            cover_changed_ids.push(edit.track_id);
                        }
                        ok_count += 1;
                        results.push(TagWriteResult { track_id: edit.track_id, ok: true, error: None });
                    }
                    Err(e) => results.push(TagWriteResult { track_id: edit.track_id, ok: false, error: Some(e.to_string()) }),
                }
            }
            Err(e) => results.push(TagWriteResult { track_id: edit.track_id, ok: false, error: Some(e) }),
        }
    }
    if !cover_changed_ids.is_empty() {
        clear_art_ram_cache();
        let placeholders = vec!["?"; cover_changed_ids.len()].join(",");
        let sql = format!("UPDATE tracks SET has_art = 0, art_hash = NULL WHERE id IN ({placeholders})");
        let _ = conn.execute(&sql, rusqlite::params_from_iter(cover_changed_ids.iter()));
        if let Err(e) = crate::library::import::backfill_art_for_ids(&mut conn, &cover_changed_ids) {
            log::warn!("[tags_write] art backfill error: {e}");
        }
    }
    if ok_count > 0 {
        crate::app::events::emit(
            app,
            crate::app::events::LIBRARY_CHANGED,
            crate::app::events::LibraryChangedPayload { added: 0, updated: ok_count, removed: 0 },
        );
    }
    Ok(results)
}

#[tauri::command]
pub async fn library_import_paths(
    app: AppHandle,
    state: State<'_, AppState>,
    paths: Vec<String>,
) -> AppResult<Vec<i64>> {
    let pool = state.db.clone();
    let app2 = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        // Drag-and-drop and clipboard-paste import failures are otherwise
        // invisible in `Wavedrift.log` — the only diagnostic trail used to
        // be a frontend toast the user has to actually see and report
        // verbatim. Logging start/outcome here means a stuck/silent import
        // can be diagnosed from the log alone after the fact.
        log::info!("library_import_paths: {} path(s) requested: {:?}", paths.len(), paths);

        let mut conn = pool.get()?;
        let path_bufs: Vec<std::path::PathBuf> = paths.iter().map(std::path::PathBuf::from).collect();

        // Deliberately does NOT register dropped directories as watched
        // roots — importing a folder to grab a few tracks for a playlist is
        // a one-off pull, not a request to permanently watch/auto-import
        // that location (which may well be outside the user's actual
        // library, e.g. a random folder on another drive). Watching a
        // folder is an explicit, separate action (`watch_add` — the
        // "Папки" folder manager), never an automatic side effect of
        // drag-and-drop.

        let ids = match crate::library::import::import_paths(&mut conn, &path_bufs, |_done, _total| {}) {
            Ok(ids) => {
                log::info!("library_import_paths: {} track(s) resulted from {} dropped path(s)", ids.len(), path_bufs.len());
                ids
            }
            Err(e) => {
                log::error!("library_import_paths: import failed for {} path(s): {e}", path_bufs.len());
                return Err(e);
            }
        };

        if !ids.is_empty() {
            let watched_roots: Vec<String> = {
                if let Ok(mut stmt) = conn.prepare("SELECT path FROM watched_roots") {
                    stmt.query_map([], |r| r.get::<_, String>(0))
                        .ok()
                        .map(|iter| iter.filter_map(|r| r.ok()).collect())
                        .unwrap_or_default()
                } else {
                    Vec::new()
                }
            };

            // ── Opt: single batch transaction instead of one UPDATE per file ──
            // Previously: N selects + N individual updates → N separate fsync
            // fences on every disk-backed DB (WAL still does a sync per
            // statement when not inside an explicit transaction).
            // Now: compute has_root in RAM, write all in one commit.
            //
            // Pre-collect paths outside the transaction to avoid Rust's
            // rule that `conn` cannot be borrowed immutably while `tx`
            // (which borrows it mutably) is still live.
            let roots_norm: Vec<String> = watched_roots.iter()
                .map(|wr| wr.replace('/', "\\").trim_end_matches('\\').to_lowercase())
                .collect();

            let mut id_path_pairs: Vec<(i64, i64)> = Vec::with_capacity(ids.len());
            for chunk in ids.chunks(500) {
                let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                let sql = format!("SELECT id, path FROM tracks WHERE id IN ({placeholders})");
                let params: Vec<&dyn rusqlite::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::ToSql).collect();
                if let Ok(mut stmt) = conn.prepare(&sql) {
                    if let Ok(rows) = stmt.query_map(rusqlite::params_from_iter(params), |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))) {
                        for row in rows.flatten() {
                            let norm = row.1.replace('/', "\\").to_lowercase();
                            let is_under_root = roots_norm.iter().any(|wr_norm| {
                                norm == *wr_norm || norm.starts_with(&format!("{wr_norm}\\"))
                            });
                            id_path_pairs.push((row.0, if is_under_root { 1i64 } else { 0i64 }));
                        }
                    }
                }
            }

            if !id_path_pairs.is_empty() {
                if let Ok(tx) = conn.transaction() {
                    if let Ok(mut upd) = tx.prepare_cached(
                        "UPDATE tracks SET has_root = ?1 WHERE id = ?2"
                    ) {
                        for (id, has_root) in &id_path_pairs {
                            let _ = upd.execute(rusqlite::params![has_root, id]);
                        }
                    }
                    let _ = tx.commit();
                }
            }

            crate::app::events::emit(
                &app2,
                crate::app::events::LIBRARY_CHANGED,
                crate::app::events::LibraryChangedPayload {
                    added: ids.len() as u32,
                    updated: 0,
                    removed: 0,
                },
            );

            // Pre-cache embedded art asynchronously for ONLY the newly imported tracks (not the whole library!)
            drop(conn);
            let pool_art = pool.clone();
            let app_art = app2.clone();
            let imported_ids = ids.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Ok(mut art_conn) = pool_art.get() {
                    match crate::library::import::backfill_art_for_ids(&mut art_conn, &imported_ids) {
                        Ok(n) if n > 0 => {
                            log::info!("[art backfill] cached art for {n} imported tracks");
                            crate::app::events::emit(&app_art, crate::app::events::LIBRARY_CHANGED,
                                crate::app::events::LibraryChangedPayload { added: 0, updated: n as u32, removed: 0 });
                        }
                        Ok(_) => {}
                        Err(e) => log::warn!("[art backfill] import_paths: {e}"),
                    }
                }
            });
        }

        Ok(ids)
    })
    .await
    .map_err(|e| AppError::new("internal", e.to_string()))?
}

/// Reads copied files/folders from Windows Clipboard (CF_HDROP = 15).
/// Bypasses UIPI completely when the app is run with elevated/admin privileges.
#[tauri::command]
pub fn get_clipboard_files() -> AppResult<Vec<String>> {
    #[cfg(target_os = "windows")]
    unsafe {
        use windows_sys::Win32::System::DataExchange::{OpenClipboard, CloseClipboard, GetClipboardData};
        use windows_sys::Win32::UI::Shell::DragQueryFileW;
        use std::ffi::OsString;
        use std::os::windows::ffi::OsStringExt;

        let mut opened = false;
        for _ in 0..5 {
            if OpenClipboard(std::ptr::null_mut()) != 0 {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        if !opened {
            log::warn!("get_clipboard_files: OpenClipboard failed after 5 retries (held by another process?)");
            return Ok(Vec::new());
        }

        let handle = GetClipboardData(15); // CF_HDROP = 15
        if handle.is_null() {
            CloseClipboard();
            // Not an error — most Ctrl+V presses outside a text field have
            // nothing to do with files (plain text copy, or nothing copied
            // at all). Only worth a log line at debug, not info/warn.
            log::debug!("get_clipboard_files: clipboard has no CF_HDROP file data");
            return Ok(Vec::new());
        }

        let hdrop = handle as windows_sys::Win32::UI::Shell::HDROP;
        let count = DragQueryFileW(hdrop, 0xFFFFFFFF, std::ptr::null_mut(), 0);
        let mut paths = Vec::new();

        for i in 0..count {
            let len = DragQueryFileW(hdrop, i, std::ptr::null_mut(), 0);
            if len > 0 {
                let mut buffer = vec![0u16; (len + 1) as usize];
                let read_len = DragQueryFileW(hdrop, i, buffer.as_mut_ptr(), len + 1);
                if read_len > 0 {
                    let os_str = OsString::from_wide(&buffer[..read_len as usize]);
                    if let Ok(s) = os_str.into_string() {
                        paths.push(s);
                    }
                }
            }
        }

        CloseClipboard();
        log::debug!("get_clipboard_files: {} file(s) read from clipboard CF_HDROP", paths.len());
        Ok(paths)
    }
    #[cfg(not(target_os = "windows"))]
    Ok(Vec::new())
}

#[derive(serde::Deserialize, Debug, Clone)]
pub struct TrackResolveQuery {
    pub path: String,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<i64>,
}

#[derive(serde::Serialize, Debug, Clone)]
pub struct TrackResolveResult {
    pub input_path: String,
    pub track_id: Option<i64>,
    pub resolved_path: Option<String>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub duration_ms: Option<i64>,
    pub matched: bool,
}

#[tauri::command]
pub async fn library_resolve_playlist_tracks(
    state: State<'_, AppState>,
    items: Vec<TrackResolveQuery>,
) -> AppResult<Vec<TrackResolveResult>> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        resolve_playlist_tracks_blocking(&pool, items)
    })
    .await
    .map_err(|e| AppError::io(e.to_string()))?
}

type TrackRowTuple = (i64, String, Option<String>, Option<String>, Option<String>, Option<i64>);

fn map_track_row(r: &rusqlite::Row) -> rusqlite::Result<TrackRowTuple> {
    Ok((
        r.get::<_, i64>(0)?,
        r.get::<_, String>(1)?,
        r.get::<_, Option<String>>(2)?,
        r.get::<_, Option<String>>(3)?,
        r.get::<_, Option<String>>(4)?,
        r.get::<_, Option<i64>>(5)?,
    ))
}

fn resolve_playlist_tracks_blocking(
    pool: &crate::library::db::Pool,
    items: Vec<TrackResolveQuery>,
) -> AppResult<Vec<TrackResolveResult>> {
    use rusqlite::OptionalExtension;
    let mut conn = pool.get()?;
    let mut results: Vec<TrackResolveResult> = Vec::with_capacity(items.len());
    let mut files_to_import: Vec<(usize, std::path::PathBuf)> = Vec::new();

    for (idx, item) in items.iter().enumerate() {
        let key = crate::app::paths::path_key(std::path::Path::new(&item.path));
        let found: Option<TrackRowTuple> = conn
            .query_row(
                "SELECT id, path, title, artist, album, duration_ms FROM tracks WHERE path_key = ?1 OR path = ?2 LIMIT 1",
                rusqlite::params![&key, &item.path],
                map_track_row,
            )
            .optional()?;

        if let Some((id, path, title, artist, album, duration_ms)) = found {
            results.push(TrackResolveResult {
                input_path: item.path.clone(),
                track_id: Some(id),
                resolved_path: Some(path),
                title,
                artist,
                album,
                duration_ms,
                matched: true,
            });
        } else {
            let p = std::path::Path::new(&item.path);
            if p.is_file() {
                files_to_import.push((idx, p.to_path_buf()));
                results.push(TrackResolveResult {
                    input_path: item.path.clone(),
                    track_id: None,
                    resolved_path: None,
                    title: item.title.clone(),
                    artist: item.artist.clone(),
                    album: item.album.clone(),
                    duration_ms: item.duration_ms,
                    matched: false,
                });
            } else {
                let mut fallback_found: Option<TrackRowTuple> = None;
                if let Some(file_name) = p.file_name().and_then(|s| s.to_str()) {
                    let pat = format!("%{}", file_name);
                    let row = conn
                        .query_row(
                            "SELECT id, path, title, artist, album, duration_ms FROM tracks WHERE path LIKE ?1 OR path_key LIKE ?1 LIMIT 1",
                            [&pat],
                            map_track_row,
                        )
                        .optional()?;
                    if let Some(r) = row {
                        fallback_found = Some(r);
                    }
                }

                if fallback_found.is_none() {
                    if let (Some(t), Some(a)) = (&item.title, &item.artist) {
                        let t_clean = t.trim();
                        let a_clean = a.trim();
                        if !t_clean.is_empty() && !a_clean.is_empty() {
                            let mut stmt = conn.prepare(
                                "SELECT id, path, title, artist, album, duration_ms FROM tracks WHERE title = ?1 COLLATE NOCASE AND artist = ?2 COLLATE NOCASE",
                            )?;
                            let rows = stmt.query_map(rusqlite::params![t_clean, a_clean], map_track_row)?;
                            let mut candidate: Option<TrackRowTuple> = None;
                            let mut best_diff = i64::MAX;
                            for row in rows.filter_map(|r| r.ok()) {
                                if let (Some(target_dur), Some(row_dur)) = (item.duration_ms, row.5) {
                                    let diff = (target_dur - row_dur).abs();
                                    if diff < best_diff {
                                        best_diff = diff;
                                        candidate = Some(row);
                                    }
                                } else if candidate.is_none() {
                                    candidate = Some(row);
                                }
                            }
                            if let Some(c) = candidate {
                                fallback_found = Some(c);
                            }
                        }
                    }
                }

                if let Some((id, path, title, artist, album, duration_ms)) = fallback_found {
                    results.push(TrackResolveResult {
                        input_path: item.path.clone(),
                        track_id: Some(id),
                        resolved_path: Some(path),
                        title,
                        artist,
                        album,
                        duration_ms,
                        matched: true,
                    });
                } else {
                    results.push(TrackResolveResult {
                        input_path: item.path.clone(),
                        track_id: None,
                        resolved_path: None,
                        title: item.title.clone(),
                        artist: item.artist.clone(),
                        album: item.album.clone(),
                        duration_ms: item.duration_ms,
                        matched: false,
                    });
                }
            }
        }
    }

    if !files_to_import.is_empty() {
        let paths: Vec<std::path::PathBuf> = files_to_import.iter().map(|(_, p)| p.clone()).collect();
        match crate::library::import::import_paths(&mut conn, &paths, |_d, _t| {}) {
            Ok(imported_ids) if !imported_ids.is_empty() => {
                let mut by_key: HashMap<String, TrackRowTuple> = HashMap::with_capacity(imported_ids.len());
                for chunk in imported_ids.chunks(200) {
                    let placeholders = vec!["?"; chunk.len()].join(",");
                    let sql = format!(
                        "SELECT id, path, title, artist, album, duration_ms FROM tracks WHERE id IN ({placeholders})"
                    );
                    if let Ok(mut stmt) = conn.prepare(&sql) {
                        if let Ok(rows) = stmt.query_map(rusqlite::params_from_iter(chunk.iter()), map_track_row) {
                            for row in rows.filter_map(|r| r.ok()) {
                                let pk = crate::app::paths::path_key(std::path::Path::new(&row.1));
                                by_key.insert(pk, row);
                            }
                        }
                    }
                }
                for (res_idx, p) in &files_to_import {
                    let pk = crate::app::paths::path_key(p);
                    if let Some((id, path, title, artist, album, duration_ms)) = by_key.get(&pk).cloned() {
                        results[*res_idx] = TrackResolveResult {
                            input_path: p.to_string_lossy().to_string(),
                            track_id: Some(id),
                            resolved_path: Some(path),
                            title,
                            artist,
                            album,
                            duration_ms,
                            matched: true,
                        };
                    }
                }
            }
            Ok(_) => {}
            Err(e) => {
                log::warn!("[resolve_playlist_tracks] import_paths failed: {e}");
            }
        }
    }

    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_track_arts_batch_blocking() {
        let manager = r2d2_sqlite::SqliteConnectionManager::memory();
        let pool = r2d2::Pool::builder().max_size(4).build(manager).unwrap();
        {
            let mut conn = pool.get().unwrap();
            crate::library::migrations::run(&mut conn).unwrap();

            // Insert dummy tracks and art_cache
            conn.execute(
                "INSERT INTO art_cache (art_hash, mime, data_base64) VALUES ('hash1', 'image/jpeg', 'b64_dummy1')",
                [],
            ).unwrap();
            conn.execute(
                "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, duration_ms, title, artist, album_artist, album, genre, year, track_no, added_at, art_hash)
                 VALUES (101, 'C:\\test\\1.mp3', 'C:\\test\\1.mp3', 'test', 1000, 1000, 1000, 'T1', 'A1', 'A1', 'Alb1', 'G', 2026, 1, 0, 'hash1')",
                [],
            ).unwrap();
            conn.execute(
                "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, duration_ms, title, artist, album_artist, album, genre, year, track_no, added_at, art_hash)
                 VALUES (102, 'C:\\test\\2.mp3', 'C:\\test\\2.mp3', 'test', 1000, 1000, 2000, 'T2', 'A2', 'A2', 'Alb2', 'G', 2026, 2, 0, '')",
                [],
            ).unwrap();
        }

        // 1. Empty request
        let empty_res = library_track_arts_batch_blocking(&pool, vec![]).unwrap();
        assert!(empty_res.is_empty());

        // 2. Batch request for tracks with art, without art, and non-existent
        let batch_res = library_track_arts_batch_blocking(&pool, vec![101, 102, 999]).unwrap();
        assert_eq!(batch_res.len(), 3);
        assert_eq!(batch_res.get(&101).unwrap(), &Some("data:image/jpeg;base64,b64_dummy1".to_string()));
        assert_eq!(batch_res.get(&102).unwrap(), &None);
        assert_eq!(batch_res.get(&999).unwrap(), &None);
    }

    #[test]
    fn test_handle_art_protocol_request() {
        clear_art_ram_cache();
        let manager = r2d2_sqlite::SqliteConnectionManager::memory();
        let pool = r2d2::Pool::builder().max_size(4).build(manager).unwrap();
        let conn = pool.get().unwrap();
        crate::library::migrations::run(&mut *pool.get().unwrap()).unwrap();

        // 1. Insert track with binary blob
        let blob_bytes = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x01, 0x02];
        conn.execute(
            "INSERT INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES ('hash_blob', 'image/jpeg', 'dummy', ?)",
            rusqlite::params![blob_bytes],
        ).unwrap();
        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, duration_ms, title, artist, album_artist, album, genre, year, track_no, added_at, art_hash)
             VALUES (201, 'C:\\test\\blob.mp3', 'C:\\test\\blob.mp3', 'test', 1000, 1000, 1000, 'T_blob', 'A', 'A', 'Alb', 'G', 2026, 1, 0, 'hash_blob')",
            [],
        ).unwrap();

        // 2. Insert track with only base64 (to test auto-backfill on read)
        use base64::Engine;
        let b64_bytes = vec![0x89, 0x50, 0x4E, 0x47]; // PNG magic
        let b64_str = base64::engine::general_purpose::STANDARD.encode(&b64_bytes);
        conn.execute(
            "INSERT INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES ('hash_b64', 'image/png', ?, NULL)",
            [&b64_str],
        ).unwrap();
        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, duration_ms, title, artist, album_artist, album, genre, year, track_no, added_at, art_hash)
             VALUES (202, 'C:\\test\\b64.mp3', 'C:\\test\\b64.mp3', 'test', 1000, 1000, 1000, 'T_b64', 'A', 'A', 'Alb', 'G', 2026, 1, 0, 'hash_b64')",
            [],
        ).unwrap();

        // 3. Track with confirmed no art
        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, duration_ms, title, artist, album_artist, album, genre, year, track_no, added_at, art_hash)
             VALUES (203, 'C:\\test\\noart.mp3', 'C:\\test\\noart.mp3', 'test', 1000, 1000, 1000, 'T_noart', 'A', 'A', 'Alb', 'G', 2026, 1, 0, '')",
            [],
        ).unwrap();

        // Test request /track/201 (blob)
        let resp = handle_art_protocol_request_with_conn(&conn, "/track/201");
        assert_eq!(resp.status(), tauri::http::StatusCode::OK);
        assert_eq!(resp.headers().get("content-type").unwrap(), "image/jpeg");
        assert_eq!(resp.headers().get("cache-control").unwrap(), "public, max-age=31536000, immutable");
        assert_eq!(resp.body(), &blob_bytes);

        // Test request /track/202 (base64 fallback + backfill)
        let resp_b64 = handle_art_protocol_request_with_conn(&conn, "/track/202");
        assert_eq!(resp_b64.status(), tauri::http::StatusCode::OK);
        assert_eq!(resp_b64.headers().get("content-type").unwrap(), "image/png");
        assert_eq!(resp_b64.body(), &b64_bytes);

        // Verify backfill occurred
        let backfilled_blob: Option<Vec<u8>> = conn.query_row(
            "SELECT data_blob FROM art_cache WHERE art_hash = 'hash_b64'",
            [],
            |r| r.get(0),
        ).unwrap();
        assert_eq!(backfilled_blob, Some(b64_bytes));

        // Test request /track/203 (confirmed no art -> 404)
        let resp_noart = handle_art_protocol_request_with_conn(&conn, "/track/203");
        assert_eq!(resp_noart.status(), tauri::http::StatusCode::NOT_FOUND);

        // Test request /track/999 (nonexistent -> 404)
        let resp_404 = handle_art_protocol_request_with_conn(&conn, "/track/999");
        assert_eq!(resp_404.status(), tauri::http::StatusCode::NOT_FOUND);

        // Test request /hash/hash_blob
        let resp_hash = handle_art_protocol_request_with_conn(&conn, "/hash/hash_blob");
        assert_eq!(resp_hash.status(), tauri::http::StatusCode::OK);
        assert_eq!(resp_hash.body(), &blob_bytes);

        // Test request /hash/unknown -> 404
        let resp_hash_404 = handle_art_protocol_request_with_conn(&conn, "/hash/unknown");
        assert_eq!(resp_hash_404.status(), tauri::http::StatusCode::NOT_FOUND);

        // 4. Test RAM cache: delete row from DB, but request should STILL return 200 OK from RAM!
        conn.execute("DELETE FROM art_cache WHERE art_hash = 'hash_blob'", []).unwrap();
        let resp_from_ram = handle_art_protocol_request_with_conn(&conn, "/hash/hash_blob");
        assert_eq!(resp_from_ram.status(), tauri::http::StatusCode::OK);
        assert_eq!(resp_from_ram.body(), &blob_bytes);

        // 5. Purge RAM cache: now it must be 404 because DB row is gone!
        clear_art_ram_cache();
        let resp_after_purge = handle_art_protocol_request_with_conn(&conn, "/hash/hash_blob");
        assert_eq!(resp_after_purge.status(), tauri::http::StatusCode::NOT_FOUND);
    }

    #[test]
    fn test_concurrent_art_requests() {
        let manager = r2d2_sqlite::SqliteConnectionManager::memory();
        let pool = r2d2::Pool::builder().max_size(32).build(manager).unwrap();
        let conn = pool.get().unwrap();
        crate::library::migrations::run(&mut *pool.get().unwrap()).unwrap();

        for i in 1..=50 {
            let hash = format!("hash_{i}");
            let blob = vec![0xFF, 0xD8, 0xFF, (i % 255) as u8];
            conn.execute(
                "INSERT INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES (?, 'image/jpeg', 'dummy', ?)",
                rusqlite::params![hash, blob],
            ).unwrap();
            let path = format!("C:\\test\\dummy_{i}.mp3");
            conn.execute(
                "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, duration_ms, title, artist, album_artist, album, genre, year, track_no, added_at, art_hash)
                 VALUES (?, ?, ?, 'dummy', 100, 100, 100, 'T', 'A', 'A', 'Alb', 'G', 2026, 1, 0, ?)",
                rusqlite::params![i, path, path, hash],
            ).unwrap();
        }
        drop(conn);

        let mut handles = Vec::new();
        let failures = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let successes = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));

        for i in 0..500 {
            let pool = pool.clone();
            let failures = failures.clone();
            let successes = successes.clone();
            handles.push(std::thread::spawn(move || {
                let track_id = (i % 50) + 1;
                let uri_path = format!("/track/{track_id}");
                match pool.get() {
                    Ok(conn) => {
                        let resp = handle_art_protocol_request_with_conn(&conn, &uri_path);
                        if resp.status() == tauri::http::StatusCode::OK {
                            successes.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        } else {
                            failures.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                        }
                    }
                    Err(_) => {
                        failures.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    }
                }
            }));
        }

        for h in handles {
            h.join().unwrap();
        }

        assert_eq!(failures.load(std::sync::atomic::Ordering::Relaxed), 0);
        assert_eq!(successes.load(std::sync::atomic::Ordering::Relaxed), 500);
    }
}


