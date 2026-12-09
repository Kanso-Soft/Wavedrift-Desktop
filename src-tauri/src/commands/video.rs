use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::app::state::AppState;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;
#[cfg(windows)]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x00004000;

/// Bump this whenever the ffmpeg args for remux/transcode/head jobs change —
/// every existing `video_cache` row stops matching on next lookup (the row
/// itself is left for the LRU sweep to reclaim later), so stale output from
/// an old encoder setting is never served after an update.
const PARAMS_VERSION: u32 = 2;

/// Floor for the user-configurable cache budget (`video_cache_budget_gb` in
/// `ui_state`) — allows setting from 1 GiB upwards.
const VIDEO_CACHE_BUDGET_MIN_GB: u32 = 1;
/// Default budget for a fresh install / before the user ever touches the setting.
const VIDEO_CACHE_BUDGET_DEFAULT_GB: u32 = 4;
/// Fixed hysteresis headroom ABOVE the configured budget before a sweep
/// evicts anything — not a percentage of the budget, always +2 GiB flat
/// regardless of what the user picks. This is the buffer new transcode
/// output writes into without contending with eviction: as long as the
/// total stays under budget+2, sweep does nothing at all, so a write never
/// races a delete for the same disk bandwidth. Without this headroom,
/// hovering right at the budget line means every single "housekeeping"
/// pass (every Cinema window open) trims something, which is exactly when
/// a just-resumed/just-queued video's cache row is at the highest risk of
/// being the LRU-oldest entry (see `spawn_open_housekeeping` — it hasn't
/// been `cache_touch`ed yet at that point, since that only happens once
/// the frontend actually requests it). Only tripping the sweep once well
/// past budget makes eviction a rare, deliberate event instead of a
/// routine one — cheap insurance on top of the explicit path protection in
/// `sweep_video_cache`, not a substitute for it.
const VIDEO_CACHE_HEADROOM_BYTES: u64 = 2 * 1024 * 1024 * 1024; // +2 GiB

/// Reads the user-configured cache budget from `ui_state` (`video_cache_budget_gb`,
/// written by the `video_set_cache_budget_gb` command), clamped to the
/// floor, falling back to the default when unset/unparsable. Returns
/// `(target_bytes, high_watermark_bytes)`.
fn video_cache_budget_bytes(conn: &rusqlite::Connection) -> (u64, u64) {
    let gb = video_cache_budget_gb(conn);
    let target = gb as u64 * 1024 * 1024 * 1024;
    (target, target + VIDEO_CACHE_HEADROOM_BYTES)
}

fn video_cache_budget_gb(conn: &rusqlite::Connection) -> u32 {
    conn.query_row("SELECT value FROM ui_state WHERE key = 'video_cache_budget_gb'", [], |r| r.get::<_, String>(0))
        .ok()
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(VIDEO_CACHE_BUDGET_DEFAULT_GB)
        .max(VIDEO_CACHE_BUDGET_MIN_GB)
}

/// Reads the effective cache budget in GiB (already clamped to the floor)
/// for the settings UI to display.
#[tauri::command]
pub fn video_get_cache_budget_gb(state: tauri::State<AppState>) -> Result<u32, String> {
    let conn = state.db.get().map_err(|e| e.to_string())?;
    Ok(video_cache_budget_gb(&conn))
}

/// Sets the persistent transcode/remux cache budget (in GiB, floored at
/// `VIDEO_CACHE_BUDGET_MIN_GB`). The sweep's actual eviction trigger stays
/// this value plus the fixed `VIDEO_CACHE_HEADROOM_BYTES` buffer — see
/// `video_cache_budget_bytes`.
#[tauri::command]
pub fn video_set_cache_budget_gb(state: tauri::State<AppState>, gb: u32) -> Result<(), String> {
    let gb = gb.max(VIDEO_CACHE_BUDGET_MIN_GB);
    let conn = state.db.get().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('video_cache_budget_gb', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [gb.to_string()],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Video thumbnail (showcase previews) — separate budget from transcode cache
// ---------------------------------------------------------------------------

/// Minimum thumbnail cache budget in MiB — thumbnails are SQLite blobs so
/// eviction is cheap (just DELETE rows); 100 MiB is still ~2 000 320-px frames.
const VIDEO_THUMBS_BUDGET_MIN_MB: u32 = 100;
/// Default thumbnail budget. 800 MiB ≈ ~17 000 320-px frames — more than
/// enough for a library of a few thousand videos but trivial on any disk that
/// can hold videos in the first place.
const VIDEO_THUMBS_BUDGET_DEFAULT_MB: u32 = 800;

fn video_thumbs_budget_mb(conn: &rusqlite::Connection) -> u32 {
    conn.query_row("SELECT value FROM ui_state WHERE key = 'video_thumbs_budget_mb'", [], |r| r.get::<_, String>(0))
        .ok()
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(VIDEO_THUMBS_BUDGET_DEFAULT_MB)
        .max(VIDEO_THUMBS_BUDGET_MIN_MB)
}

#[tauri::command]
pub fn video_get_thumbs_budget_mb(state: tauri::State<AppState>) -> Result<u32, String> {
    let conn = state.db.get().map_err(|e| e.to_string())?;
    Ok(video_thumbs_budget_mb(&conn))
}

#[tauri::command]
pub fn video_set_thumbs_budget_mb(state: tauri::State<AppState>, mb: u32) -> Result<(), String> {
    let mb = mb.max(VIDEO_THUMBS_BUDGET_MIN_MB);
    let conn = state.db.get().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('video_thumbs_budget_mb', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [mb.to_string()],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

// ---------------------------------------------------------------------------
// In-Memory Streaming & RAM Prefetch Buffer (Option 1 & 2: 0 SSD Wear)
// ---------------------------------------------------------------------------

pub const VIDEO_CACHE_MODE_DEFAULT: &str = "ram";
pub const VIDEO_RAM_BUFFER_DEFAULT_SECS: u32 = 30;

#[allow(dead_code)]
pub struct RamVideoEntry {
    pub data: Vec<u8>,
    pub mime_type: String,
    pub created_at: std::time::Instant,
    pub duration_secs: u32,
    pub size_bytes: usize,
}

pub static RAM_VIDEO_CACHE: std::sync::LazyLock<Mutex<HashMap<String, Arc<RamVideoEntry>>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

/// Cap on total RAM held across all in-memory video stream buffers (512 MiB,
/// matching Studio's `PROGRESSIVE_BUDGET_CAP`).
pub const RAM_VIDEO_BUDGET_CAP: usize = 512 * 1024 * 1024;

pub fn video_cache_mode(conn: &rusqlite::Connection) -> String {
    conn.query_row("SELECT value FROM ui_state WHERE key = 'video_cache_mode'", [], |r| r.get::<_, String>(0))
        .unwrap_or_else(|_| VIDEO_CACHE_MODE_DEFAULT.to_string())
}

#[tauri::command]
pub fn video_get_cache_mode(state: tauri::State<AppState>) -> Result<String, String> {
    let conn = state.db.get().map_err(|e| e.to_string())?;
    Ok(video_cache_mode(&conn))
}

#[tauri::command]
pub fn video_set_cache_mode(state: tauri::State<AppState>, mode: String) -> Result<(), String> {
    let mode = if mode == "disk" { "disk" } else { "ram" };
    let conn = state.db.get().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('video_cache_mode', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [mode],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn video_ram_buffer_secs(conn: &rusqlite::Connection) -> u32 {
    conn.query_row("SELECT value FROM ui_state WHERE key = 'video_ram_buffer_secs'", [], |r| r.get::<_, String>(0))
        .ok()
        .and_then(|v| v.parse::<u32>().ok())
        .unwrap_or(VIDEO_RAM_BUFFER_DEFAULT_SECS)
        .clamp(5, 120)
}

#[tauri::command]
pub fn video_get_ram_buffer_secs(state: tauri::State<AppState>) -> Result<u32, String> {
    let conn = state.db.get().map_err(|e| e.to_string())?;
    Ok(video_ram_buffer_secs(&conn))
}

#[tauri::command]
pub fn video_set_ram_buffer_secs(state: tauri::State<AppState>, secs: u32) -> Result<(), String> {
    let secs = secs.clamp(5, 120);
    let conn = state.db.get().map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('video_ram_buffer_secs', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [secs.to_string()],
    ).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn video_clear_ram_cache() -> Result<usize, String> {
    let mut cache = RAM_VIDEO_CACHE.lock().unwrap_or_else(|p| p.into_inner());
    let freed_bytes: usize = cache.values().map(|e| e.size_bytes).sum();
    cache.clear();
    let freed_mse = super::video_ram::clear_idle_ram_mse_sessions();
    let total_freed = freed_bytes + freed_mse;
    log::info!("Cinema RAM video cache cleared, freed {total_freed} bytes");
    Ok(total_freed)
}

/// LRU sweep for the `video_thumbs` SQLite table. Deletes the
/// least-recently-used rows until total blob size is within the configured
/// budget. Called after each batch thumbnail generation pass.
pub fn sweep_video_thumbs(conn: &rusqlite::Connection) {
    let budget_bytes = (video_thumbs_budget_mb(conn) as u64) * 1024 * 1024;
    let total: i64 = conn
        .query_row("SELECT COALESCE(SUM(length(blob)), 0) FROM video_thumbs", [], |r| r.get(0))
        .unwrap_or(0);
    let mut total = total.max(0) as u64;
    // 10% headroom so we don't thrash on every single thumbnail write.
    if total <= budget_bytes + budget_bytes / 10 {
        return;
    }
    let mut stmt = match conn.prepare(
        "SELECT cache_key, length(blob) FROM video_thumbs ORDER BY last_used_ts ASC",
    ) {
        Ok(s) => s,
        Err(_) => return,
    };
    let rows: Vec<(String, u64)> = stmt
        .query_map([], |r| {
            let key: String = r.get(0)?;
            let sz: i64 = r.get(1).unwrap_or(0);
            Ok((key, sz.max(0) as u64))
        })
        .map(|it| it.flatten().collect())
        .unwrap_or_default();
    drop(stmt);
    for (key, blob_bytes) in rows {
        if total <= budget_bytes {
            break;
        }
        let _ = conn.execute("DELETE FROM video_thumbs WHERE cache_key = ?", [&key]);
        total = total.saturating_sub(blob_bytes);
        log::debug!("Cinema thumbs evicted {key} ({blob_bytes}B) to stay under budget");
    }
}

// ---------------------------------------------------------------------------
// Scan cancellation token + progress event
// ---------------------------------------------------------------------------

/// Set to `true` by `video_cancel_scan` to interrupt an in-flight folder
/// scan or thumbnail generation pass. Always reset to `false` at the
/// beginning of each new scan to avoid stale cancellations from a previous
/// call.
static VIDEO_SCAN_CANCELLED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct VideoScanProgressPayload {
    /// `"scan"` = directory walk, `"art"` = thumbnail generation,
    /// `"done"` = finished, `"cancelled"` = user cancelled.
    pub phase: String,
    pub done: usize,
    pub total: usize,
}

/// Cancels any in-flight `video_scan_watched_folders` or
/// `video_generate_missing_thumbnails` call. Idempotent.
#[tauri::command]
pub fn video_cancel_scan(app: tauri::AppHandle) {
    VIDEO_SCAN_CANCELLED.store(true, std::sync::atomic::Ordering::SeqCst);
    let _ = app.emit("video:scan_cancelled", ());
}

/// How much of a still-transcoding file to produce up front as a complete,
/// immediately-playable clip while the full-length transcode continues in
/// the background (see `handle_video_stream_request`'s "Tier 2" comment).
const HEAD_CLIP_SECONDS: u32 = 90;

pub fn unix_ts() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn file_mtime_secs(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// FNV-1a 64-bit — deliberately not `DefaultHasher` (its output isn't
/// guaranteed stable across Rust/std versions, and this hash IS persisted to
/// disk as a cache key across app updates, unlike a purely in-process hash).
fn fnv1a_hex(parts: &[&str]) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for part in parts {
        for b in part.as_bytes() {
            hash ^= *b as u64;
            hash = hash.wrapping_mul(0x100000001b3);
        }
        hash ^= 0xff; // separator so ("ab","c") != ("a","bc")
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

pub const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "mkv", "webm", "avi", "mov", "flv", "ts", "m4v", "wmv", "3gp", "ogv",
    "vob", "mpg", "mpeg", "m2ts", "mts", "divx", "rm", "rmvb", "asf",
];

fn is_video_extension(ext: &str) -> bool {
    VIDEO_EXTENSIONS.contains(&ext)
}

const SUBTITLE_EXTENSIONS: &[&str] = &["srt", "vtt", "ass", "ssa", "sub"];

/// Opens `path` for reading without holding an exclusive lock on Windows,
/// allowing other apps / Explorer to move/rename the file while playing.
fn open_file_shared(path: &Path) -> std::io::Result<std::fs::File> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 0x00000001;
        const FILE_SHARE_WRITE: u32 = 0x00000002;
        const FILE_SHARE_DELETE: u32 = 0x00000004;

        let mut last_err = None;
        for attempt in 0..20 {
            match std::fs::OpenOptions::new()
                .read(true)
                .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
                .open(path)
            {
                Ok(f) => {
                    if attempt > 0 {
                        log::info!("Cinema open_file_shared succeeded on attempt {} for {}", attempt + 1, path.display());
                    }
                    return Ok(f);
                }
                Err(e) => {
                    let code = e.raw_os_error().unwrap_or(0);
                    // 32 = ERROR_SHARING_VIOLATION, 5 = ERROR_ACCESS_DENIED
                    if code == 32 || code == 5 {
                        last_err = Some(e);
                        std::thread::sleep(std::time::Duration::from_millis(15));
                        continue;
                    }
                    return Err(e);
                }
            }
        }
        if let Some(e) = last_err {
            log::warn!("Cinema open_file_shared exhausted retries for {}: {e}", path.display());
            return Err(e);
        }
        std::fs::File::open(path)
    }
    #[cfg(not(windows))]
    {
        std::fs::File::open(path)
    }
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct SubtitleTrackInfo {
    pub id: String,
    pub title: String,
    pub language: String,
    pub file_path: String,
    pub format: String, // "srt" | "vtt" | "ass"
    pub content: String,
}

/// MIME type lookup by video file extension. Only meaningful for **native**
/// (no remux/transcode) passthrough now — every remuxed/transcoded output is
/// unconditionally a real `.mp4`, so it's always served as `video/mp4`
/// regardless of the source container.
fn mime_type_for_path(path: &Path) -> &'static str {
    match path.extension().and_then(|s| s.to_str()).map(|s| s.to_lowercase()).as_deref() {
        Some("mp4") | Some("m4v") | Some("mov") => "video/mp4",
        Some("webm") => "video/webm",
        Some("mkv") => "video/x-matroska",
        Some("ts") | Some("m2ts") | Some("mts") => "video/mp2t",
        Some("ogv") | Some("ogg") => "video/ogg",
        Some("flv") => "video/x-flv",
        Some("wmv") | Some("asf") => "video/x-ms-wmv",
        Some("3gp") | Some("3g2") => "video/3gpp",
        Some("avi") => "video/x-msvideo",
        Some("vob") | Some("mpg") | Some("mpeg") => "video/mpeg",
        Some("vtt") => "text/vtt",
        Some("srt") | Some("ass") | Some("ssa") | Some("sub") => "text/plain",
        _ => "application/octet-stream",
    }
}

/// Single-pass UTF-8 percent-decoding. Decoding more than once corrupts any
/// filename that legitimately contains a literal `%` (e.g. "50% off.mp4"):
/// the frontend (`toVideoUrl`) encodes exactly once, so this must too.
fn decode_uri_path(raw_path: &str) -> String {
    let mut bytes = Vec::with_capacity(raw_path.len());
    let raw_bytes = raw_path.as_bytes();
    let mut i = 0;
    while i < raw_bytes.len() {
        if raw_bytes[i] == b'%' && i + 2 < raw_bytes.len() {
            if let Ok(byte_val) = u8::from_str_radix(&raw_path[i + 1..i + 3], 16) {
                bytes.push(byte_val);
                i += 3;
                continue;
            }
        }
        bytes.push(raw_bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

/// Parse RFC 7233 HTTP Range header: e.g. "bytes=0-1048575" or "bytes=1048576-"
fn parse_range(range_header: &str, file_len: u64) -> Option<(u64, u64)> {
    let s = range_header.strip_prefix("bytes=")?.trim();
    let parts: Vec<&str> = s.split('-').collect();
    if parts.len() != 2 {
        return None;
    }

    if parts[0].is_empty() {
        let suffix: u64 = parts[1].parse().ok()?;
        let start = file_len.saturating_sub(suffix);
        Some((start, file_len.saturating_sub(1)))
    } else if parts[1].is_empty() {
        let start: u64 = parts[0].parse().ok()?;
        if file_len > 0 && start >= file_len {
            return None;
        }
        const MAX_CHUNK_BYTES: u64 = 8 * 1024 * 1024;
        let end = if file_len > 0 {
            (start + MAX_CHUNK_BYTES).min(file_len - 1)
        } else {
            start + MAX_CHUNK_BYTES - 1
        };
        Some((start, end))
    } else {
        let start: u64 = parts[0].parse().ok()?;
        let end: u64 = parts[1].parse().ok()?;
        if start > end || (file_len > 0 && start >= file_len) {
            return None;
        }
        let end = if file_len > 0 { end.min(file_len - 1) } else { end };
        Some((start, end))
    }
}

/// Extract and percent-decode clean filesystem PathBuf from request URI
pub fn extract_path_from_uri(uri: &tauri::http::Uri) -> PathBuf {
    let raw_path = uri.path();
    let decoded = decode_uri_path(raw_path);

    let mut s = decoded.as_str();
    #[cfg(windows)]
    {
        while s.starts_with('/') || s.starts_with('\\') {
            if s.len() >= 3 && s.as_bytes()[1].is_ascii_alphabetic() && s.as_bytes()[2] == b':' {
                s = &s[1..];
                break;
            } else if s.len() >= 4 && (s.as_bytes()[1] == b'/' || s.as_bytes()[1] == b'\\') {
                break; // UNC path "//server/share"
            } else {
                s = &s[1..];
            }
        }
    }

    PathBuf::from(s)
}

// ---------------------------------------------------------------------------
// Job control: at most one FULL background transcode running at a time.
// Starting a new one for a different video kills the previous ffmpeg child
// outright (never left to burn a GPU encoder session / CPU core forever for
// a video nobody is watching anymore). Remux and head-clip jobs are bounded
// (run to completion synchronously inside the request, capped duration) so
// they aren't tracked here — only deduped per cache key.
// ---------------------------------------------------------------------------

struct ActiveJob {
    cache_key: String,
    pid: u32,
}

static ACTIVE_FULL_JOB: std::sync::LazyLock<Mutex<Option<ActiveJob>>> =
    std::sync::LazyLock::new(|| Mutex::new(None));
static RUNNING_JOBS: std::sync::LazyLock<Mutex<std::collections::HashSet<String>>> =
    std::sync::LazyLock::new(|| Mutex::new(std::collections::HashSet::new()));
static PROGRESS_MAP: std::sync::LazyLock<Mutex<HashMap<String, f32>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

#[cfg(windows)]
fn kill_pid(pid: u32) {
    let mut cmd = std::process::Command::new("taskkill");
    cmd.arg("/F").arg("/T").arg("/PID").arg(pid.to_string());
    cmd.creation_flags(CREATE_NO_WINDOW);
    let _ = cmd.output();
}
#[cfg(not(windows))]
fn kill_pid(_pid: u32) {}

fn preempt_full_job_for(new_key: &str) {
    let mut guard = ACTIVE_FULL_JOB.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(job) = guard.as_ref() {
        if job.cache_key != new_key {
            log::info!("Preempting in-flight Cinema transcode ({}) for a newly requested video", job.cache_key);
            kill_pid(job.pid);
            *guard = None;
        }
    }
}

fn is_nvenc_supported() -> bool {
    static NVENC_SUPPORTED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *NVENC_SUPPORTED.get_or_init(|| {
        if let Some(ffmpeg_bin) = crate::audio::ffmpeg::resolve_ffmpeg() {
            let mut cmd = std::process::Command::new(ffmpeg_bin);
            cmd.arg("-f").arg("lavfi")
                .arg("-i").arg("color=s=256x256:d=0.1")
                .arg("-c:v").arg("h264_nvenc")
                .arg("-f").arg("null")
                .arg("-");
            #[cfg(windows)]
            cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
            if let Ok(status) = cmd.status() {
                return status.success();
            }
        }
        false
    })
}

/// Primed once in the background at Cinema window open (see `open_video_window`)
/// so the ~300-800ms one-time NVENC self-test doesn't land inside the very
/// first stream request a user makes.
pub fn prime_nvenc_probe_in_background() {
    std::thread::spawn(|| {
        is_nvenc_supported();
    });
}

pub(crate) fn get_video_remux_dir() -> PathBuf {
    crate::audio::ffmpeg::get_appdata_bin_dir()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(|| {
            std::env::var_os("APPDATA")
                .map(PathBuf::from)
                .map(|p| p.join("wavedrift"))
                .unwrap_or_else(|| PathBuf::from("."))
        })
        .join("video_remux")
}

/// Callers reach this with the SAME logical path in two different literal
/// spellings: the streaming protocol handler decodes it from a URI (which
/// the frontend built after replacing `\` with `/`, so it arrives with
/// forward slashes), while `video_transcode_status` receives the raw path
/// string straight from the frontend's own state (backslashes, as Windows
/// paths normally are). Hashing the literal string without normalizing
/// this away meant the exact same file produced two DIFFERENT cache keys
/// depending on which of those two ever called this — so the status poll
/// could never find the row the streaming handler's background job had
/// actually marked "ready" under, and the "Подготовка видео..." progress
/// overlay stayed stuck at 0% forever even after the transcode had long
/// since finished successfully.
fn compute_cache_key(source_path: &Path, mtime: i64, size: u64, audio_track_idx: u32, mode: &str) -> String {
    let normalized = source_path.to_string_lossy().replace('\\', "/");
    fnv1a_hex(&[
        &normalized,
        &mtime.to_string(),
        &size.to_string(),
        &audio_track_idx.to_string(),
        mode,
        &PARAMS_VERSION.to_string(),
    ])
}

// ---------------------------------------------------------------------------
// SQLite-backed persistent video cache (`video_cache` table, migration V14).
// Replaces the old process-RAM `VIDEO_RAM_CACHE`: video streaming is plain
// byte-range file serving (the OS page cache already handles hot-range
// reuse), so a second application-level RAM cache only added synchronous
// 200MB reads/clones on the request thread and 512MB of standing working
// set for no real benefit. What's actually worth caching — an expensively
// re-encoded/remuxed output — now persists to disk across restarts instead.
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Default)]
struct VideoCacheRow {
    out_path: String,
    #[allow(dead_code)]
    out_bytes: u64,
    status: String, // "running" | "ready"
}

fn cache_lookup(conn: &rusqlite::Connection, key: &str) -> Option<VideoCacheRow> {
    conn.query_row(
        "SELECT out_path, out_bytes, status FROM video_cache WHERE cache_key = ?",
        [key],
        |r| Ok(VideoCacheRow { out_path: r.get(0)?, out_bytes: r.get(1)?, status: r.get(2)? }),
    )
    .ok()
}

fn cache_upsert_running(conn: &rusqlite::Connection, key: &str, source_path: &Path, mtime: i64, size: u64, audio_track: u32, mode: &str, out_path: &Path) {
    let now = unix_ts();
    let _ = conn.execute(
        "INSERT INTO video_cache (cache_key, source_path, source_mtime, source_size, audio_track, mode, params_version, out_path, out_bytes, status, created_ts, last_used_ts)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, 'running', ?9, ?9)
         ON CONFLICT(cache_key) DO UPDATE SET status = 'running', last_used_ts = ?9",
        rusqlite::params![key, source_path.to_string_lossy(), mtime, size as i64, audio_track, mode, PARAMS_VERSION, out_path.to_string_lossy(), now],
    );
}

fn cache_mark_ready(conn: &rusqlite::Connection, key: &str, out_bytes: u64) {
    let _ = conn.execute(
        "UPDATE video_cache SET status = 'ready', out_bytes = ?1, last_used_ts = ?2 WHERE cache_key = ?3",
        rusqlite::params![out_bytes as i64, unix_ts(), key],
    );
}

fn cache_touch(conn: &rusqlite::Connection, key: &str) {
    let _ = conn.execute("UPDATE video_cache SET last_used_ts = ?1 WHERE cache_key = ?2", rusqlite::params![unix_ts(), key]);
}

fn cache_forget(conn: &rusqlite::Connection, key: &str) {
    let _ = conn.execute("DELETE FROM video_cache WHERE cache_key = ?", [key]);
}

/// LRU-evicts persisted transcode/remux outputs until under budget, and
/// removes DB rows whose backing file has vanished. Run at Cinema window
/// open — cheap (one query + maybe a handful of deletes), never on the hot
/// streaming path.
///
/// `protect_source_paths` are source video paths that must never be evicted
/// in this pass, regardless of how stale their `last_used_ts` looks — e.g.
/// a cold-start/second-instance file about to be handed to the frontend, or
/// (from the caller's delay) whatever's about to be resumed. Comparison is
/// case-insensitive since Windows paths are.
pub fn sweep_video_cache(conn: &rusqlite::Connection, protect_source_paths: &[String]) {
    {
        let mut stmt = match conn.prepare("SELECT cache_key, out_path FROM video_cache") {
            Ok(s) => s,
            Err(_) => return,
        };
        let rows: Vec<(String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map(|it| it.flatten().collect())
            .unwrap_or_default();
        for (key, out_path) in rows {
            if !Path::new(&out_path).exists() {
                cache_forget(conn, &key);
            }
        }
    }

    let (budget, high_watermark) = video_cache_budget_bytes(conn);

    let total: i64 = conn.query_row("SELECT COALESCE(SUM(out_bytes), 0) FROM video_cache WHERE status = 'ready'", [], |r| r.get(0)).unwrap_or(0);
    let mut total = total.max(0) as u64;
    // Hysteresis: only start evicting once meaningfully over budget, so a
    // cache that's merely hovering near the line doesn't get trimmed on
    // every single window-open — see the constants' doc comments for why
    // that matters for the resume/pending-open race.
    if total <= high_watermark {
        return;
    }

    let protect_lower: Vec<String> = protect_source_paths.iter().map(|p| p.to_lowercase()).collect();

    let mut stmt = match conn.prepare("SELECT cache_key, out_path, out_bytes, source_path FROM video_cache WHERE status = 'ready' ORDER BY last_used_ts ASC") {
        Ok(s) => s,
        Err(_) => return,
    };
    let rows: Vec<(String, String, i64, String)> = stmt
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
        .map(|it| it.flatten().collect())
        .unwrap_or_default();
    drop(stmt);

    for (key, out_path, out_bytes, source_path) in rows {
        if total <= budget {
            break;
        }
        if protect_lower.contains(&source_path.to_lowercase()) {
            continue;
        }
        let _ = std::fs::remove_file(&out_path);
        cache_forget(conn, &key);
        total = total.saturating_sub(out_bytes.max(0) as u64);
        log::info!("Cinema cache evicted {out_path} ({} MB) to stay under budget", out_bytes / (1024 * 1024));
    }

    // Also remove any leftover `.part`/orphan files under the remux dir that
    // no DB row references (e.g. the app was killed mid-job).
    if let Ok(entries) = std::fs::read_dir(get_video_remux_dir()) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("");
                if ext == "part" {
                    let age_ok = entry.metadata().ok().and_then(|m| m.modified().ok())
                        .and_then(|t| t.elapsed().ok())
                        .map(|e| e.as_secs() > 3600)
                        .unwrap_or(true);
                    if age_ok {
                        let _ = std::fs::remove_file(&p);
                    }
                }
            }
        }
    }
}

/// Runs `sweep_video_cache` on a detached background thread at
/// `apply_background_io_priority` so its deletes never contend with an
/// actively streaming read. Called right after a job completes
/// (`cache_mark_ready`) — NOT just at Cinema window open — because
/// `sweep_video_cache` only ever runs when something calls it: without this,
/// a long-running Cinema session that transcodes several large (e.g. 4K)
/// files back to back would grow the on-disk cache completely unbounded
/// until the window is closed and reopened, since the budget+headroom check
/// only fires at that one event otherwise. `protect_source_paths` carries
/// the just-finished file itself — it already has the freshest
/// `last_used_ts` of anything in the cache (see `cache_mark_ready`), so this
/// is defense in depth rather than the primary guard.
fn spawn_cache_sweep(pool: crate::library::db::Pool, protect_source_paths: Vec<String>) {
    std::thread::spawn(move || {
        apply_background_io_priority();
        if let Ok(conn) = pool.get() {
            sweep_video_cache(&conn, &protect_source_paths);
        }
    });
}

// ---------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------

struct SourceColorInfo {
    range: String,
    space: String,
    primaries: String,
    trc: String,
    /// True for a 10-bit (or higher) source pix_fmt (`yuv420p10le`,
    /// `p010le`, `yuv420p12le`, etc. — anything ending in a bit-depth
    /// suffix above 8). Drives whether the transcode preserves 10-bit
    /// output instead of unconditionally downconverting to 8-bit.
    is_10bit: bool,
    /// True when the source signals a genuine HDR transfer function (PQ /
    /// SMPTE ST 2084, or HLG). Drives switching the OUTPUT codec to HEVC
    /// Main10 — H.264 has no standard HDR signaling convention the way
    /// HEVC/AV1 do, so an H.264 HDR "transcode" would just silently
    /// discard the HDR characteristics regardless of the color tags.
    is_hdr: bool,
}

/// Reads the source video stream's own signaled color range/space/primaries/
/// transfer/pix_fmt via ffprobe, falling back to the standard bt709 +
/// limited("tv") + 8-bit assumption (correct for the large majority of
/// camera/broadcast-origin HD content) for whatever ffprobe can't
/// determine. Deliberately does NOT default full-range content to "tv" —
/// screen/game-capture sources (OBS etc.) commonly ARE full-range at the
/// source (straight RGB off the GPU framebuffer, not through a broadcast-
/// range camera sensor), and forcing "tv" on those mismatches the tag
/// against the real pixel values, reading as subtly washed-out/crushed
/// contrast in the browser.
fn probe_source_color_info(source: &Path) -> SourceColorInfo {
    let mut info = SourceColorInfo {
        range: "tv".to_string(),
        space: "bt709".to_string(),
        primaries: "bt709".to_string(),
        trc: "bt709".to_string(),
        is_10bit: false,
        is_hdr: false,
    };

    let Some(probe_bin) = crate::audio::ffmpeg::resolve_ffprobe() else {
        return info;
    };
    let mut cmd = std::process::Command::new(probe_bin);
    cmd.arg("-v").arg("error")
        .arg("-select_streams").arg("v:0")
        .arg("-show_entries").arg("stream=pix_fmt,color_range,color_space,color_primaries,color_transfer")
        .arg("-of").arg("json")
        .arg(source);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);

    let Ok(output) = cmd.output() else {
        return info;
    };
    let Ok(json) = serde_json::from_slice::<serde_json::Value>(&output.stdout) else {
        return info;
    };
    let Some(st) = json.get("streams").and_then(|s| s.as_array()).and_then(|a| a.first()) else {
        return info;
    };

    // ffprobe reports "unknown" for a stream that genuinely doesn't signal
    // a given tag — keep the bt709/tv default rather than propagating the
    // literal string "unknown" into the output (which ffmpeg would reject
    // or reinterpret as its own "unspecified", not what we want here).
    if let Some(v) = st.get("color_range").and_then(|v| v.as_str()) {
        if v == "tv" || v == "pc" { info.range = v.to_string(); }
    }
    if let Some(v) = st.get("color_space").and_then(|v| v.as_str()) {
        if v != "unknown" && !v.is_empty() { info.space = v.to_string(); }
    }
    if let Some(v) = st.get("color_primaries").and_then(|v| v.as_str()) {
        if v != "unknown" && !v.is_empty() { info.primaries = v.to_string(); }
    }
    if let Some(v) = st.get("color_transfer").and_then(|v| v.as_str()) {
        if v != "unknown" && !v.is_empty() { info.trc = v.to_string(); }
    }
    info.is_hdr = matches!(info.trc.as_str(), "smpte2084" | "arib-std-b67");
    if let Some(pf) = st.get("pix_fmt").and_then(|v| v.as_str()) {
        let pf = pf.to_lowercase();
        info.is_10bit = pf.contains("p10") || pf.contains("10le") || pf.contains("10be") || pf.starts_with("p010") || pf.starts_with("p012") || pf.starts_with("p016");
    }

    info
}

fn spawn_video_ffmpeg(source: &Path, out_part: &Path, audio_track_idx: u32, _audio_codec_hint: &str, is_transcode: bool, allow_hw: bool, duration_cap_secs: Option<u32>, progress: bool) -> std::io::Result<std::process::Child> {
    let ffmpeg_bin = crate::audio::ffmpeg::resolve_ffmpeg().ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "ffmpeg not found"))?;
    let mut cmd = std::process::Command::new(&ffmpeg_bin);
    cmd.arg("-y").arg("-hide_banner").arg("-loglevel").arg("error");
    if progress {
        cmd.arg("-progress").arg("pipe:1").arg("-nostats");
    }

    let use_nvenc = is_transcode && allow_hw && is_nvenc_supported();
    // `-hwaccel cuda` (GPU-accelerated DECODE) was tried twice now and
    // reverted twice. First removal: suspected of causing color-darkening
    // via CUDA-decoded frames mishandled as full-range — measurement showed
    // that fix held regardless of hwaccel, so no benefit there. Second try
    // (re-added hoping NVDEC would sidestep a suspected software-decoder
    // freeze bug): the freeze turned out to be an unrelated head-clip/full-
    // transcode SWAP bug in the frontend (fixed separately, see
    // HEAD_CLIP_SECONDS handling in VideoPlayerApp.tsx), not a decode issue
    // — so no benefit there either. Actual cost measured: with `-hwaccel
    // cuda`, decode and NVENC encode both run on the same GPU and compete
    // for it, instead of decode (CPU) and encode (GPU) running in parallel
    // on separate hardware — on a real ~90s screen-recorded head clip this
    // pushed encode time past the 15s head-clip timeout budget (confirmed
    // via `wavedrift.log`: "Cinema job ..._head exceeded 15s timeout,
    // killed"), which fails the request outright (503) rather than being a
    // quality tradeoff. Plain software decode reliably meets the ~8x+
    // realtime margin this budget assumes. NVENC ENCODE alone (no
    // `-hwaccel`) is still fully GPU-accelerated.
    cmd.arg("-i").arg(source);
    if let Some(secs) = duration_cap_secs {
        cmd.arg("-t").arg(secs.to_string());
    }
    cmd.arg("-map").arg("0:v:0").arg("-map").arg(format!("0:a:{audio_track_idx}?"));

    // Probed once, reused for both encoder selection (10-bit/HDR source ->
    // matching output) and the color tags applied further below.
    let src_color = if is_transcode { Some(probe_source_color_info(source)) } else { None };
    let src_is_10bit = src_color.as_ref().map(|c| c.is_10bit).unwrap_or(false);
    let src_is_hdr = src_color.as_ref().map(|c| c.is_hdr).unwrap_or(false);

    if is_transcode {
        if src_is_hdr {
            // HDR needs HEVC (or AV1) — H.264 has no standard way to
            // signal PQ/HLG transfer + wide gamut, so an H.264 "HDR
            // transcode" would just silently become SDR-interpreted
            // despite carrying the same sample values, crushing/blowing
            // out highlights on an HDR display. `hevc_nvenc`'s 10-bit
            // support is reliable (unlike h264_nvenc's), so GPU accel is
            // fine to keep here, only h264->hevc has the software-only
            // rule. NOT verified against real HDR content/hardware by
            // this codebase alone — mastering-display/MaxCLL metadata is
            // also not carried through yet (a real, known gap: the PQ/
            // HLG transfer + bt2020 primaries signal alone is usually
            // enough for a reasonable render, but isn't the full spec).
            let is_head_clip = duration_cap_secs.is_some();
            if use_nvenc {
                cmd.arg("-c:v").arg("hevc_nvenc")
                    .arg("-preset").arg(if is_head_clip { "p4" } else { "p6" })
                    .arg("-profile:v").arg("main10")
                    .arg("-tag:v").arg("hvc1")
                    .arg("-rc").arg("vbr")
                    .arg("-cq").arg(if is_head_clip { "23" } else { "18" })
                    .arg("-spatial-aq").arg("1")
                    .arg("-temporal-aq").arg("1")
                    .arg("-b:v").arg("0")
                    .arg("-g").arg("60")
                    .arg("-pix_fmt").arg("p010le");
            } else {
                let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).saturating_sub(2).max(1);
                cmd.arg("-c:v").arg("libx265")
                    .arg("-preset").arg(if is_head_clip { "veryfast" } else { "fast" })
                    .arg("-profile:v").arg("main10")
                    .arg("-tag:v").arg("hvc1")
                    .arg("-threads").arg(threads.to_string())
                    .arg("-g").arg("60")
                    .arg("-pix_fmt").arg("yuv420p10le")
                    .arg("-crf").arg(if is_head_clip { "20" } else { "18" });
            }
        } else if src_is_10bit {
            // NVENC's H.264 10-bit encode support is inconsistent across
            // GPU generations (some simply don't support it) — libx264
            // (software) has reliable, years-proven 10-bit/High10 support
            // regardless of hardware, so a genuinely 10-bit source always
            // goes through it rather than NVENC, trading GPU accel for
            // actually preserving the source's extra precision (avoiding
            // the banding an 8-bit downconvert would otherwise reintroduce
            // on a 10-bit-capable display). High10 profile H.264 decode in
            // Chromium falls back to software if hardware doesn't support
            // it — slower for that one file, but it still plays.
            let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).saturating_sub(2).max(1);
            let is_head_clip = duration_cap_secs.is_some();
            cmd.arg("-c:v").arg("libx264")
                .arg("-preset").arg(if is_head_clip { "veryfast" } else { "fast" })
                .arg("-profile:v").arg("high10")
                .arg("-threads").arg(threads.to_string())
                .arg("-g").arg("60")
                .arg("-pix_fmt").arg("yuv420p10le")
                .arg("-crf").arg(if is_head_clip { "20" } else { "18" });
        } else if use_nvenc {
            // The head clip (bounded duration, must land inside a tight
            // ~15s timeout so playback can start quickly) keeps the fast
            // preset; the full-length background transcode has no such
            // deadline and gets a real quality bump — p4/cq23 was
            // noticeably soft ("мыльное") for no benefit, since even at p4
            // a real HEVC video transcoded at ~8x realtime on this
            // hardware, leaving plenty of headroom to spend on quality
            // instead of speed for the version that isn't racing a clock.
            let is_head_clip = duration_cap_secs.is_some();
            cmd.arg("-c:v").arg("h264_nvenc")
                .arg("-preset").arg(if is_head_clip { "p4" } else { "p6" })
                .arg("-profile:v").arg("high")
                .arg("-rc").arg("vbr")
                .arg("-cq").arg(if is_head_clip { "23" } else { "18" })
                // Spatial/temporal adaptive quantization: lets the encoder
                // spend extra bits on high-contrast/high-detail regions
                // (thin text edges, UI glyphs) instead of distributing bit
                // budget uniformly — negligible speed cost on NVENC, real
                // sharpness gain for exactly the "text looks soft" case.
                .arg("-spatial-aq").arg("1")
                .arg("-temporal-aq").arg("1")
                .arg("-b:v").arg("0")
                .arg("-g").arg("60")
                .arg("-pix_fmt").arg("yuv420p");
        } else {
            let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).saturating_sub(2).max(1);
            // Same reasoning as the NVENC p4/p6 split above: the head clip
            // races a 15s timeout and needs `veryfast`+`crf 20`, but the
            // full background transcode has no deadline — quality was
            // being left on the table (visibly softer fine text/UI edges
            // than a re-encode needs to be) for no benefit.
            let is_head_clip = duration_cap_secs.is_some();
            cmd.arg("-c:v").arg("libx264")
                .arg("-preset").arg(if is_head_clip { "veryfast" } else { "fast" })
                .arg("-profile:v").arg("high")
                .arg("-threads").arg(threads.to_string())
                .arg("-g").arg("60")
                .arg("-pix_fmt").arg("yuv420p")
                .arg("-crf").arg(if is_head_clip { "20" } else { "18" });
        }
    } else {
        cmd.arg("-c:v").arg("copy");
    }

    if is_transcode {
        // Neither NVENC nor libx264 automatically copies the source's
        // color metadata into the output bitstream — omitting these tags
        // leaves the encoded stream's color interpretation unspecified,
        // and Chromium's decoder then has to guess.
        //
        // This USED to hardcode `tv` (limited) range unconditionally,
        // which is right for camera/broadcast-origin footage but WRONG
        // for screen/game-capture content (OBS etc.) — that originates as
        // full-range RGB straight from the GPU framebuffer, not through a
        // broadcast-range camera sensor, and is commonly stored full-range
        // at the source. Forcing `tv` on a genuinely full-range source
        // doesn't touch pixel values, only the tag — but browsers trust
        // the tag, so a mismatched one reads as subtly washed-out/crushed
        // contrast. Read the SOURCE's own signaled range/primaries and
        // preserve it instead of assuming either one; only fall back to
        // the tv/bt709 default (still the correct assumption for the
        // majority of camera-origin content) when the source doesn't say.
        if let Some(c) = &src_color {
            cmd.arg("-color_range").arg(&c.range)
                .arg("-colorspace").arg(&c.space)
                .arg("-color_primaries").arg(&c.primaries)
                .arg("-color_trc").arg(&c.trc);
        }
    }

    // Always encode audio to clean, standard AAC in MP4 container.
    // Copying raw AAC from MKV/other containers into MP4 often creates ADTS framing
    // without valid AudioSpecificConfig (ASC), breaking Chromium/WebView2 audio demuxing.
    cmd.arg("-c:a").arg("aac").arg("-b:a").arg("256k");

    cmd.arg("-sn")
        .arg("-f").arg("mp4")
        .arg("-movflags").arg("+faststart")
        .arg(out_part);

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);

    cmd.stdout(if progress { std::process::Stdio::piped() } else { std::process::Stdio::null() });
    cmd.stderr(std::process::Stdio::null());

    crate::audio::ffmpeg::spawn_guarded(&mut cmd)
}

pub(crate) fn spawn_video_ffmpeg_pipe(
    source: &Path,
    audio_track_idx: u32,
    _audio_codec_hint: &str,
    is_transcode: bool,
    allow_hw: bool,
    duration_cap_secs: Option<u32>,
    start_secs: Option<f64>,
    frag_duration_us: Option<u32>,
) -> std::io::Result<std::process::Child> {
    let ffmpeg_bin = crate::audio::ffmpeg::resolve_ffmpeg()
        .ok_or_else(|| std::io::Error::new(std::io::ErrorKind::NotFound, "ffmpeg not found"))?;
    let mut cmd = std::process::Command::new(&ffmpeg_bin);
    cmd.arg("-y").arg("-hide_banner").arg("-loglevel").arg("error");

    let use_nvenc = is_transcode && allow_hw && is_nvenc_supported();
    if let Some(ss) = start_secs.filter(|&s| s > 0.05) {
        cmd.arg("-ss").arg(format!("{ss:.3}"));
    }
    if let Some(dur) = duration_cap_secs {
        cmd.arg("-t").arg(dur.to_string());
    }

    cmd.arg("-i").arg(source);

    cmd.arg("-map").arg("0:v:0");
    cmd.arg("-map").arg(format!("0:a:{audio_track_idx}?"));

    let src_color = if is_transcode { Some(probe_source_color_info(source)) } else { None };
    let is_hdr = src_color.as_ref().map(|c| c.is_hdr).unwrap_or(false);
    let src_is_10bit = src_color.as_ref().map(|c| c.is_10bit).unwrap_or(false);

    if is_transcode {
        let is_head_clip = duration_cap_secs.is_some();
        if is_hdr {
            if use_nvenc {
                cmd.arg("-c:v").arg("hevc_nvenc")
                    .arg("-preset").arg(if is_head_clip { "p4" } else { "p6" })
                    .arg("-profile:v").arg("main10")
                    .arg("-tag:v").arg("hvc1")
                    .arg("-rc").arg("vbr")
                    .arg("-cq").arg(if is_head_clip { "23" } else { "18" })
                    .arg("-spatial-aq").arg("1")
                    .arg("-temporal-aq").arg("1")
                    .arg("-b:v").arg("0")
                    .arg("-g").arg("60")
                    .arg("-pix_fmt").arg("p010le");
            } else {
                let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).saturating_sub(2).max(1);
                cmd.arg("-c:v").arg("libx265")
                    .arg("-preset").arg(if is_head_clip { "veryfast" } else { "fast" })
                    .arg("-profile:v").arg("main10")
                    .arg("-tag:v").arg("hvc1")
                    .arg("-threads").arg(threads.to_string())
                    .arg("-g").arg("60")
                    .arg("-pix_fmt").arg("yuv420p10le")
                    .arg("-crf").arg(if is_head_clip { "20" } else { "18" });
            }
        } else if src_is_10bit {
            let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).saturating_sub(2).max(1);
            cmd.arg("-c:v").arg("libx264")
                .arg("-preset").arg(if is_head_clip { "veryfast" } else { "fast" })
                .arg("-profile:v").arg("high10")
                .arg("-threads").arg(threads.to_string())
                .arg("-g").arg("60")
                .arg("-pix_fmt").arg("yuv420p10le")
                .arg("-crf").arg(if is_head_clip { "20" } else { "18" });
        } else if use_nvenc {
            cmd.arg("-c:v").arg("h264_nvenc")
                .arg("-preset").arg(if is_head_clip { "p4" } else { "p6" })
                .arg("-profile:v").arg("high")
                .arg("-rc").arg("vbr")
                .arg("-cq").arg(if is_head_clip { "23" } else { "18" })
                .arg("-spatial-aq").arg("1")
                .arg("-temporal-aq").arg("1")
                .arg("-b:v").arg("0")
                .arg("-g").arg("60")
                .arg("-pix_fmt").arg("yuv420p");
        } else {
            let threads = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).saturating_sub(2).max(1);
            cmd.arg("-c:v").arg("libx264")
                .arg("-preset").arg(if is_head_clip { "veryfast" } else { "fast" })
                .arg("-profile:v").arg("high")
                .arg("-threads").arg(threads.to_string())
                .arg("-g").arg("60")
                .arg("-pix_fmt").arg("yuv420p")
                .arg("-crf").arg(if is_head_clip { "20" } else { "18" });
        }

        if let Some(c) = &src_color {
            cmd.arg("-color_range").arg(&c.range)
                .arg("-colorspace").arg(&c.space)
                .arg("-color_primaries").arg(&c.primaries)
                .arg("-color_trc").arg(&c.trc);
        }
    } else {
        cmd.arg("-c:v").arg("copy");
    }

    cmd.arg("-c:a").arg("aac").arg("-b:a").arg("256k");
    if let Some(frag_us) = frag_duration_us {
        cmd.arg("-avoid_negative_ts").arg("make_zero")
            .arg("-frag_duration").arg(frag_us.to_string());
    }
    cmd.arg("-sn")
        .arg("-f").arg("mp4")
        .arg("-movflags").arg("frag_keyframe+empty_moov+default_base_moof")
        .arg("pipe:1");

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);

    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::null());

    crate::audio::ffmpeg::spawn_guarded(&mut cmd)
}

fn run_ram_job(
    key: &str,
    source: &Path,
    audio_track_idx: u32,
    audio_codec_hint: &str,
    is_transcode: bool,
    allow_hw: bool,
    duration_secs: u32,
    timeout: std::time::Duration,
) -> Option<Arc<RamVideoEntry>> {
    {
        let cache = RAM_VIDEO_CACHE.lock().unwrap_or_else(|p| p.into_inner());
        if let Some(entry) = cache.get(key) {
            return Some(entry.clone());
        }
    }

    let mut child = spawn_video_ffmpeg_pipe(source, audio_track_idx, audio_codec_hint, is_transcode, allow_hw, Some(duration_secs), None, None).ok()?;
    let mut stdout = child.stdout.take()?;

    let mut data = Vec::new();
    let mut buf = [0u8; 64 * 1024];
    let start = std::time::Instant::now();

    let mut hit_cap = false;
    loop {
        if start.elapsed() > timeout {
            drop(stdout);
            let _ = child.kill();
            let _ = child.wait();
            log::warn!("Cinema RAM job {key} timed out after {timeout:?}");
            return None;
        }
        match stdout.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                if data.len() + n > RAM_VIDEO_BUDGET_CAP {
                    log::warn!("Cinema RAM buffer hit budget cap ({RAM_VIDEO_BUDGET_CAP} bytes), stopping read");
                    hit_cap = true;
                    break;
                }
                data.extend_from_slice(&buf[..n]);
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }

    drop(stdout);
    if hit_cap {
        let _ = child.kill();
    }
    let _ = child.wait();
    if data.is_empty() {
        return None;
    }

    let size_bytes = data.len();
    let entry = Arc::new(RamVideoEntry {
        data,
        mime_type: "video/mp4".to_string(),
        created_at: std::time::Instant::now(),
        duration_secs,
        size_bytes,
    });

    let mut cache = RAM_VIDEO_CACHE.lock().unwrap_or_else(|p| p.into_inner());
    let current_total: usize = cache.values().map(|e| e.size_bytes).sum();
    if current_total + size_bytes > RAM_VIDEO_BUDGET_CAP {
        cache.clear();
    }
    cache.insert(key.to_string(), entry.clone());
    log::info!("Cinema RAM stream ready for key={key}: {size_bytes} bytes in memory, 0 bytes on SSD");
    Some(entry)
}

/// Serves an IN-MEMORY fragmented MP4 clip with HTTP 206 Partial Content / byte-range support.
/// Zero disk I/O, zero SSD wear.
fn serve_memory_slice(
    data: &[u8],
    mime_type: &str,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let file_len = data.len() as u64;

    if let Some(range_val) = request.headers().get("range").and_then(|v| v.to_str().ok()) {
        if let Some((start, end)) = parse_range(range_val, file_len) {
            let start = start as usize;
            let end = (end as usize).min(data.len().saturating_sub(1));
            if start <= end && start < data.len() {
                let slice = &data[start..=end];
                let bytes_read = slice.len();
                let actual_end = start + bytes_read - 1;
                log::debug!("Cinema RAM serve range [{start}-{actual_end}/{file_len}] ({bytes_read} bytes)");
                return tauri::http::Response::builder()
                    .status(tauri::http::StatusCode::PARTIAL_CONTENT)
                    .header("Accept-Ranges", "bytes")
                    .header("Content-Range", format!("bytes {start}-{actual_end}/{file_len}"))
                    .header("Content-Length", format!("{bytes_read}"))
                    .header("Content-Type", mime_type)
                    .header("Access-Control-Allow-Origin", "*")
                    .header("Access-Control-Expose-Headers", "Accept-Ranges, Content-Range, Content-Length")
                    .header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
                    .header("Pragma", "no-cache")
                    .body(slice.to_vec())
                    .unwrap();
            } else {
                return tauri::http::Response::builder()
                    .status(tauri::http::StatusCode::RANGE_NOT_SATISFIABLE)
                    .header("Content-Range", format!("bytes */{file_len}"))
                    .header("Access-Control-Allow-Origin", "*")
                    .body(Vec::new())
                    .unwrap();
            }
        }
    }

    const INITIAL_CHUNK: usize = 8 * 1024 * 1024;
    let read_size = data.len().min(INITIAL_CHUNK);
    let slice = &data[..read_size];
    let is_complete = read_size == data.len();
    let actual_end = read_size.saturating_sub(1);
    log::debug!("Cinema RAM serve initial [0-{actual_end}/{file_len}] ({read_size} bytes, complete={is_complete})");

    tauri::http::Response::builder()
        .status(if is_complete { tauri::http::StatusCode::OK } else { tauri::http::StatusCode::PARTIAL_CONTENT })
        .header("Accept-Ranges", "bytes")
        .header("Content-Range", format!("bytes 0-{actual_end}/{file_len}"))
        .header("Content-Length", format!("{read_size}"))
        .header("Content-Type", mime_type)
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Expose-Headers", "Accept-Ranges, Content-Range, Content-Length")
        .header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        .header("Pragma", "no-cache")
        .body(slice.to_vec())
        .unwrap()
}

/// Runs a job to completion synchronously (bounded — remux and head-clip
/// jobs are both fast: container copy or a <=90s clip), then atomically
/// renames the finished `.part` into place and marks the DB row ready.
fn run_job_to_completion(conn: &rusqlite::Connection, key: &str, source: &Path, out_final: &Path, out_part: &Path, audio_track_idx: u32, audio_codec_hint: &str, is_transcode: bool, allow_hw: bool, duration_cap_secs: Option<u32>, timeout: std::time::Duration) -> bool {
    {
        let mut running = RUNNING_JOBS.lock().unwrap_or_else(|p| p.into_inner());
        if running.contains(key) {
            drop(running);
            let start = std::time::Instant::now();
            while start.elapsed() < timeout {
                if out_final.exists() {
                    return true;
                }
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            return out_final.exists();
        }
        running.insert(key.to_string());
    }

    let _ = std::fs::remove_file(out_part);
    let result = (|| -> bool {
        let mut child = match spawn_video_ffmpeg(source, out_part, audio_track_idx, audio_codec_hint, is_transcode, allow_hw, duration_cap_secs, false) {
            Ok(c) => c,
            Err(e) => {
                log::error!("Failed to spawn FFmpeg for Cinema job {key}: {e}");
                return false;
            }
        };
        let start = std::time::Instant::now();
        loop {
            match child.try_wait() {
                Ok(Some(status)) => return status.success() && out_part.exists(),
                Ok(None) => {
                    if start.elapsed() > timeout {
                        let _ = child.kill();
                        log::warn!("Cinema job {key} exceeded {timeout:?} timeout, killed");
                        return false;
                    }
                    std::thread::sleep(std::time::Duration::from_millis(30));
                }
                Err(_) => return false,
            }
        }
    })();

    if result {
        if std::fs::rename(out_part, out_final).is_ok() {
            let out_bytes = std::fs::metadata(out_final).map(|m| m.len()).unwrap_or(0);
            cache_mark_ready(conn, key, out_bytes);
        } else {
            cache_forget(conn, key);
        }
    } else {
        let _ = std::fs::remove_file(out_part);
        cache_forget(conn, key);
    }

    RUNNING_JOBS.lock().unwrap_or_else(|p| p.into_inner()).remove(key);
    result && out_final.exists()
}

#[cfg(windows)]
fn query_free_disk_space(dir: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    let mut wide: Vec<u16> = dir.as_os_str().encode_wide().collect();
    wide.push(0);

    type GetDiskFreeSpaceExWFn = unsafe extern "system" fn(
        *const u16,
        *mut u64,
        *mut u64,
        *mut u64,
    ) -> i32;

    unsafe {
        let kernel32 = windows_sys::Win32::System::LibraryLoader::GetModuleHandleA(b"kernel32.dll\0".as_ptr());
        if kernel32.is_null() {
            return None;
        }
        let proc = windows_sys::Win32::System::LibraryLoader::GetProcAddress(kernel32, b"GetDiskFreeSpaceExW\0".as_ptr());
        if let Some(func) = proc {
            let func: GetDiskFreeSpaceExWFn = std::mem::transmute(func);
            let mut free_bytes_available: u64 = 0;
            let mut total_bytes: u64 = 0;
            let mut total_free_bytes: u64 = 0;
            if func(wide.as_ptr(), &mut free_bytes_available, &mut total_bytes, &mut total_free_bytes) != 0 {
                return Some(free_bytes_available);
            }
        }
    }
    None
}
#[cfg(not(windows))]
fn query_free_disk_space(_dir: &Path) -> Option<u64> {
    None
}

/// Kicks off the full-length conversion (transcode or remux) in a detached thread. Progress is
/// parsed from ffmpeg's `-progress pipe:1` stream and published to
/// `PROGRESS_MAP`, polled by the frontend via `video_transcode_status`.
fn spawn_full_job_background(pool: crate::library::db::Pool, key: String, source: PathBuf, out_final: PathBuf, out_part: PathBuf, audio_track_idx: u32, audio_codec_hint: String, is_transcode: bool, allow_hw: bool, duration_secs: f64) {
    {
        let mut running = RUNNING_JOBS.lock().unwrap_or_else(|p| p.into_inner());
        if running.contains(&key) {
            return;
        }
        running.insert(key.clone());
    }
    preempt_full_job_for(&key);
    let _ = std::fs::remove_file(&out_part);

    // Disk space pre-flight guard: ensure destination drive won't fill up and crash
    let remux_dir = get_video_remux_dir();
    let src_size = std::fs::metadata(&source).map(|m| m.len()).unwrap_or(0);
    let min_required = src_size.saturating_add(500 * 1024 * 1024); // source size + 500MB safety margin

    if let Some(free_bytes) = query_free_disk_space(&remux_dir) {
        if free_bytes < min_required {
            log::warn!("Cinema: Low disk space on cache drive (free: {free_bytes} bytes, required: {min_required} bytes). Triggering eager cache sweep...");
            if let Ok(conn) = pool.get() {
                sweep_video_cache(&conn, &[source.to_string_lossy().to_string()]);
            }
            if let Some(post_sweep_free) = query_free_disk_space(&remux_dir) {
                if post_sweep_free < min_required {
                    log::error!("Cinema: Critical disk space shortage for remux/transcode. Free: {post_sweep_free} bytes, needed: {min_required} bytes. Aborting full job.");
                    RUNNING_JOBS.lock().unwrap_or_else(|p| p.into_inner()).remove(&key);
                    return;
                }
            }
        }
    }

    std::thread::spawn(move || {
        let mut child = match spawn_video_ffmpeg(&source, &out_part, audio_track_idx, &audio_codec_hint, is_transcode, allow_hw, None, true) {
            Ok(c) => c,
            Err(e) => {
                log::error!("Failed to spawn background Cinema job (transcode={is_transcode}): {e}");
                RUNNING_JOBS.lock().unwrap_or_else(|p| p.into_inner()).remove(&key);
                return;
            }
        };
        {
            let mut active = ACTIVE_FULL_JOB.lock().unwrap_or_else(|p| p.into_inner());
            *active = Some(ActiveJob { cache_key: key.clone(), pid: child.id() });
        }

        if let Some(stdout) = child.stdout.take() {
            let key_clone = key.clone();
            let dur_us = (duration_secs.max(0.1) * 1_000_000.0) as u64;
            std::thread::spawn(move || {
                use std::io::BufRead;
                let reader = std::io::BufReader::new(stdout);
                for line in reader.lines().map_while(Result::ok) {
                    if let Some(val) = line.strip_prefix("out_time_us=") {
                        if let Ok(us) = val.trim().parse::<u64>() {
                            let pct = ((us as f64 / dur_us as f64) * 100.0).clamp(0.0, 99.0) as f32;
                            PROGRESS_MAP.lock().unwrap_or_else(|p| p.into_inner()).insert(key_clone.clone(), pct);
                        }
                    }
                }
            });
        }

        let status = child.wait();
        {
            let mut active = ACTIVE_FULL_JOB.lock().unwrap_or_else(|p| p.into_inner());
            if active.as_ref().map(|a| a.cache_key == key).unwrap_or(false) {
                *active = None;
            }
        }
        RUNNING_JOBS.lock().unwrap_or_else(|p| p.into_inner()).remove(&key);

        let ok = status.as_ref().map(|s| s.success()).unwrap_or(false) && out_part.exists();
        if ok {
            if std::fs::rename(&out_part, &out_final).is_ok() {
                // Verify readable and warm up OS page cache before announcing ready
                for _ in 0..20 {
                    if let Ok(mut f) = open_file_shared(&out_final) {
                        use std::io::Read;
                        let mut hdr = [0u8; 4096];
                        if f.read(&mut hdr).is_ok() {
                            break;
                        }
                    }
                    std::thread::sleep(std::time::Duration::from_millis(15));
                }
                let out_bytes = std::fs::metadata(&out_final).map(|m| m.len()).unwrap_or(0);
                if let Ok(conn) = pool.get() {
                    cache_mark_ready(&conn, &key, out_bytes);
                }
                spawn_cache_sweep(pool.clone(), vec![source.to_string_lossy().to_string()]);
                PROGRESS_MAP.lock().unwrap_or_else(|p| p.into_inner()).insert(key.clone(), 100.0);
                log::info!("Cinema background {} completed and verified: {}", if is_transcode { "transcode" } else { "remux" }, out_final.display());
                return;
            } else {
                log::error!("Cinema background {} {key}: ffmpeg succeeded but renaming {} -> {} failed", if is_transcode { "transcode" } else { "remux" }, out_part.display(), out_final.display());
            }
        } else {
            // Previously silent: the frontend's progress poll would just
            // sit at whatever % it last saw (often 0, if this fails fast)
            // forever, with zero trace of why anywhere — this is the ONLY
            // place a background transcode failure was ever going to be
            // observable, so it needs to say what actually happened.
            log::error!(
                "Cinema background {} {key} failed: ffmpeg exit status = {:?}, part file exists = {}",
                if is_transcode { "transcode" } else { "remux" },
                status.as_ref().map(|s| s.code()),
                out_part.exists()
            );
        }
        let _ = std::fs::remove_file(&out_part);
        if let Ok(conn) = pool.get() {
            cache_forget(&conn, &key);
        }
        PROGRESS_MAP.lock().unwrap_or_else(|p| p.into_inner()).remove(&key);
    });
}

// ---------------------------------------------------------------------------
// Streaming protocol handler
// ---------------------------------------------------------------------------

/// Custom video streaming protocol handler, served at `http://video.localhost/<path>`
/// (Tauri's actual URL shape for a registered scheme on Windows/WebView2 —
/// **not** `video://localhost/...`, which is an unregistered scheme the
/// webview silently rejects before the request ever reaches this function;
/// that mismatch was the actual cause of every video failing to load at all).
///
/// Design: every byte ever handed to the `<video>` element belongs to a
/// COMPLETE file with a real, final `Content-Length` — never a growing
/// fragment with an indeterminate `Content-Range: .../*`. Chromium's media
/// pipeline treats a live-growing resource as unreliable for a raw
/// `<video src>` (no MediaSource Extensions involved here) and tends to
/// fail source detection outright rather than gracefully buffer it, which
/// is what "Формат или кодек видео не поддерживается системой" actually was
/// for previously. Three tiers:
///   - **native**: no query params — original file served directly.
///   - **remux** (`remux=1`): container/audio-only fix, `-c:v copy`, runs to
///     completion before the first byte is served (fast — no re-encode).
///   - **transcode** (`transcode=1`): video re-encode needed. A short
///     `HEAD_CLIP_SECONDS` clip is produced and served immediately so
///     playback starts in a few seconds; the full-length transcode runs in
///     the background and the frontend polls `video_transcode_status` /
///     swaps to the complete file once it's ready (see `VideoPlayerApp.tsx`).
pub fn handle_video_stream_request(
    app: &AppHandle,
    request: &tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    // `<video crossOrigin="anonymous">` (needed so Web Audio's
    // `createMediaElementSource` and canvas frame-capture aren't silently
    // tainted — a no-CORS cross-origin media element produces silent Web
    // Audio output with no error at all, which is exactly what was
    // happening here) makes the browser CORS-preflight non-"simple"
    // requests, and a byte-`Range` header on a GET is non-simple. Answer
    // preflight explicitly — without `Access-Control-Allow-Headers`
    // covering `Range`, the browser would block the real request outright.
    if request.method() == tauri::http::Method::OPTIONS {
        return tauri::http::Response::builder()
            .status(tauri::http::StatusCode::NO_CONTENT)
            .header("Access-Control-Allow-Origin", "*")
            .header("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
            .header("Access-Control-Allow-Headers", "Range, Content-Type")
            .header("Access-Control-Allow-Max-Age", "86400")
            .body(Vec::new())
            .unwrap();
    }

    if request.uri().path() == "/__ram_mse" {
        return super::video_ram::handle_ram_mse_request(request);
    }

    let not_found = || {
        tauri::http::Response::builder()
            .status(tauri::http::StatusCode::NOT_FOUND)
            .header("Access-Control-Allow-Origin", "*")
            .body(Vec::new())
            .unwrap()
    };
    let forbidden = || {
        tauri::http::Response::builder()
            .status(tauri::http::StatusCode::FORBIDDEN)
            .header("Access-Control-Allow-Origin", "*")
            .body(Vec::new())
            .unwrap()
    };

    let raw_path = extract_path_from_uri(request.uri());

    let ext = raw_path.extension().and_then(|s| s.to_str()).map(|s| s.to_lowercase()).unwrap_or_default();
    // The frontend also fetches subtitle files through this same protocol
    // (dropped/opened .srt/.vtt/.ass alongside a video) — allow those
    // through as plain passthrough (never remuxed/transcoded — the query
    // params that would trigger that are never set for a subtitle fetch).
    if !is_video_extension(&ext) && !SUBTITLE_EXTENSIONS.contains(&ext.as_str()) {
        log::warn!("Video stream request rejected — not a recognized video/subtitle extension: {}", raw_path.display());
        return forbidden();
    }

    if !raw_path.exists() || !raw_path.is_file() {
        log::warn!("Video stream request file not found: {}", raw_path.display());
        return not_found();
    }

    let query = request.uri().query().unwrap_or("");
    let mut audio_track_idx = 0u32;
    let mut force_remux = false;
    let mut force_transcode = false;
    let mut audio_codec_hint = String::new();
    let mut allow_hw = true;
    let mut is_full = false;
    let mut cache_storage = String::new();
    let mut buffer_secs_param: Option<u32> = None;
    for param in query.split('&') {
        if let Some(val) = param.strip_prefix("at=") {
            audio_track_idx = val.parse().unwrap_or(0);
        } else if param == "remux=1" || param == "force=1" {
            force_remux = true;
        } else if param == "transcode=1" || param == "tc=1" {
            force_transcode = true;
        } else if let Some(val) = param.strip_prefix("acodec=") {
            audio_codec_hint = decode_uri_path(val);
        } else if param == "hw=0" {
            allow_hw = false;
        } else if param == "full=1" {
            is_full = true;
        } else if let Some(val) = param.strip_prefix("storage=") {
            cache_storage = val.to_string();
        } else if let Some(val) = param.strip_prefix("buf=") {
            buffer_secs_param = val.parse::<u32>().ok();
        }
    }

    let container_requires_transcode = matches!(ext.as_str(), "avi" | "wmv" | "asf" | "vob" | "mpg" | "mpeg");
    let is_non_native_container = matches!(
        ext.as_str(),
        "mkv" | "avi" | "ts" | "m2ts" | "mts" | "vob" | "mpg" | "mpeg" | "wmv" | "asf" | "flv" | "ogv" | "3gp" | "3g2"
    );
    let is_transcode = force_transcode || container_requires_transcode;
    let needs_remux = is_transcode || is_non_native_container || force_remux || audio_track_idx > 0;

    if !needs_remux && !is_full {
        return serve_complete_file(&raw_path, mime_type_for_path(&raw_path), request);
    }

    let meta = match std::fs::metadata(&raw_path) {
        Ok(m) => m,
        Err(_) => return not_found(),
    };
    let mtime = file_mtime_secs(&meta);
    let size = meta.len();
    // The hw/sw choice is baked into the cache key only for transcode (the
    // only mode where it changes anything) — toggling "software encode"
    // mid-session must not keep serving a previously-cached NVENC output.
    let mode: String = if is_transcode {
        format!("transcode_{}", if allow_hw { "hw" } else { "sw" })
    } else {
        "remux".to_string()
    };
    let mode = mode.as_str();
    let key = compute_cache_key(&raw_path, mtime, size, audio_track_idx, mode);

    let state = match app.try_state::<AppState>() {
        Some(s) => s,
        None => return not_found(),
    };
    let conn = match state.db.get() {
        Ok(c) => c,
        Err(_) => return not_found(),
    };

    if cache_storage.is_empty() {
        cache_storage = video_cache_mode(&conn);
    }
    let effective_buf_secs = buffer_secs_param.unwrap_or_else(|| video_ram_buffer_secs(&conn)).clamp(5, 120);

    // Option 2 & 1 (In-Memory Streaming & RAM Prefetch Buffer): 0 SSD writes!
    if cache_storage == "ram" && !is_full {
        let ram_key = format!("{key}_ram_{effective_buf_secs}");
        {
            let cache = RAM_VIDEO_CACHE.lock().unwrap_or_else(|p| p.into_inner());
            if let Some(entry) = cache.get(&ram_key) {
                return serve_memory_slice(&entry.data, &entry.mime_type, request);
            }
        }
        if let Some(entry) = run_ram_job(
            &ram_key,
            &raw_path,
            audio_track_idx,
            &audio_codec_hint,
            is_transcode,
            allow_hw,
            effective_buf_secs,
            std::time::Duration::from_secs(20),
        ) {
            return serve_memory_slice(&entry.data, &entry.mime_type, request);
        }
    }

    if let Some(row) = cache_lookup(&conn, &key) {
        if row.status == "ready" && Path::new(&row.out_path).exists() {
            cache_touch(&conn, &key);
            return serve_complete_file(Path::new(&row.out_path), "video/mp4", request);
        }
    }

    if is_full {
        log::warn!("Cinema: full transcode requested with &full=1 but not ready yet for key={key}");
        return tauri::http::Response::builder()
            .status(tauri::http::StatusCode::SERVICE_UNAVAILABLE)
            .header("Access-Control-Allow-Origin", "*")
            .header("Retry-After", "1")
            .body(Vec::new())
            .unwrap();
    }

    let remux_dir = get_video_remux_dir();
    let _ = std::fs::create_dir_all(&remux_dir);
    let out_final = remux_dir.join(format!("{key}.mp4"));
    let out_part = remux_dir.join(format!("{key}.part"));

    let duration_secs = probe_duration_secs(&raw_path).unwrap_or(0.0);

    // Fast-path: small files or short videos in remux mode can complete synchronously in < 2 seconds.
    if !is_transcode && (size <= 100_000_000 || (duration_secs > 0.0 && duration_secs <= HEAD_CLIP_SECONDS as f64)) {
        cache_upsert_running(&conn, &key, &raw_path, mtime, size, audio_track_idx, mode, &out_final);
        let ok = run_job_to_completion(&conn, &key, &raw_path, &out_final, &out_part, audio_track_idx, &audio_codec_hint, false, allow_hw, None, std::time::Duration::from_secs(15));
        if ok {
            spawn_cache_sweep(state.db.clone(), vec![raw_path.to_string_lossy().to_string()]);
            return serve_complete_file(&out_final, "video/mp4", request);
        }
    }

    // Two-tier conversion: produce+serve a short head clip immediately (3-5s),
    // and kick off the full-length job in the background with progress reporting.
    // Unified for both transcode (video re-encode) and remux (video stream-copy + audio transcode).
    let head_key = format!("{key}_head");
    let out_head_final = remux_dir.join(format!("{head_key}.mp4"));
    let out_head_part = remux_dir.join(format!("{head_key}.part"));

    // Check if a full job is actually alive in-process.
    // A DB row with status="running" but no entry in RUNNING_JOBS means the
    // previous background thread crashed (ffmpeg error, OOM, etc.) — the DB
    // was never updated back to "ready" or deleted. In that case we must
    // respawn instead of silently doing nothing and leaving progress at 0%.
    let job_actually_running = RUNNING_JOBS.lock().unwrap_or_else(|p| p.into_inner()).contains(&key);
    let needs_spawn = if let Some(row) = cache_lookup(&conn, &key) {
        if row.status == "running" && !job_actually_running {
            // Stale "running" row — previous job died. Reset and respawn.
            log::warn!("Cinema: stale 'running' cache row for key={key}, previous job likely crashed — respawning");
            cache_forget(&conn, &key);
            true
        } else {
            // Either genuinely running in-process or already "ready" (handled above).
            false
        }
    } else {
        true // No row at all — first time this video is requested.
    };

    if needs_spawn {
        cache_upsert_running(&conn, &key, &raw_path, mtime, size, audio_track_idx, mode, &out_final);
        spawn_full_job_background(state.db.clone(), key.clone(), raw_path.clone(), out_final.clone(), out_part, audio_track_idx, audio_codec_hint.clone(), is_transcode, allow_hw, duration_secs);
    }

    // If the full job has since finished (fast source, or user re-requested
    // after waiting), serve it directly instead of the bounded head clip.
    if let Some(row) = cache_lookup(&conn, &key) {
        if row.status == "ready" && Path::new(&row.out_path).exists() {
            cache_touch(&conn, &key);
            return serve_complete_file(Path::new(&row.out_path), "video/mp4", request);
        }
    }

    // If head clip is already ready, serve it directly
    if let Some(row) = cache_lookup(&conn, &head_key) {
        if row.status == "ready" && Path::new(&row.out_path).exists() {
            cache_touch(&conn, &head_key);
            return serve_complete_file(Path::new(&row.out_path), "video/mp4", request);
        }
    }

    let head_mode = if is_transcode { "transcode_head" } else { "remux_head" };
    cache_upsert_running(&conn, &head_key, &raw_path, mtime, size, audio_track_idx, head_mode, &out_head_final);
    let ok = run_job_to_completion(&conn, &head_key, &raw_path, &out_head_final, &out_head_part, audio_track_idx, &audio_codec_hint, is_transcode, allow_hw, Some(HEAD_CLIP_SECONDS), std::time::Duration::from_secs(15));
    if ok {
        spawn_cache_sweep(state.db.clone(), vec![raw_path.to_string_lossy().to_string()]);
        return serve_complete_file(&out_head_final, "video/mp4", request);
    }

    log::warn!("Cinema {} head clip did not complete in time for {}", if is_transcode { "transcode" } else { "remux" }, raw_path.display());
    tauri::http::Response::builder()
        .status(tauri::http::StatusCode::SERVICE_UNAVAILABLE)
        .header("Access-Control-Allow-Origin", "*")
        .header("Retry-After", "1")
        .body(Vec::new())
        .unwrap()
}

pub(crate) fn probe_duration_secs(path: &Path) -> Option<f64> {
    let probe_bin = crate::audio::ffmpeg::resolve_ffprobe()?;
    let mut cmd = std::process::Command::new(probe_bin);
    cmd.arg("-v").arg("error").arg("-show_entries").arg("format=duration").arg("-of").arg("csv=p=0").arg(path);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);
    let out = cmd.output().ok()?;
    String::from_utf8_lossy(&out.stdout).trim().parse::<f64>().ok()
}

/// Serves a COMPLETE, non-growing file with a real `Content-Length`/`Content-Range`.
fn serve_complete_file(path: &Path, mime_type: &str, request: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let file_len = match std::fs::metadata(path) {
        Ok(m) => m.len(),
        Err(_) => {
            return tauri::http::Response::builder()
                .status(tauri::http::StatusCode::NOT_FOUND)
                .header("Access-Control-Allow-Origin", "*")
                .body(Vec::new())
                .unwrap();
        }
    };

    let mut file = match open_file_shared(path) {
        Ok(f) => f,
        Err(e) => {
            log::error!("Cinema serve_complete_file failed to open {}: {e}", path.display());
            return tauri::http::Response::builder()
                .status(tauri::http::StatusCode::INTERNAL_SERVER_ERROR)
                .header("Access-Control-Allow-Origin", "*")
                .body(Vec::new())
                .unwrap();
        }
    };

    if let Some(range_val) = request.headers().get("range").and_then(|v| v.to_str().ok()) {
        if let Some((start, end)) = parse_range(range_val, file_len) {
            let chunk_len = (end - start + 1) as usize;
            let mut buf = vec![0u8; chunk_len];
            if file.seek(SeekFrom::Start(start)).is_ok() {
                let mut bytes_read = 0;
                while bytes_read < chunk_len {
                    match file.read(&mut buf[bytes_read..]) {
                        Ok(0) => break,
                        Ok(n) => bytes_read += n,
                        Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(e) => {
                            log::warn!("Cinema serve_complete_file read error on {}: {e}", path.display());
                            break;
                        }
                    }
                }
                if bytes_read == 0 && chunk_len > 0 {
                    return tauri::http::Response::builder()
                        .status(tauri::http::StatusCode::RANGE_NOT_SATISFIABLE)
                        .header("Content-Range", format!("bytes */{file_len}"))
                        .header("Access-Control-Allow-Origin", "*")
                        .body(Vec::new())
                        .unwrap();
                }
                buf.truncate(bytes_read);
                let actual_end = start + bytes_read.saturating_sub(1) as u64;
                log::debug!("Cinema serve range: {} [{start}-{actual_end}/{file_len}] ({bytes_read} bytes)", path.display());
                return tauri::http::Response::builder()
                    .status(tauri::http::StatusCode::PARTIAL_CONTENT)
                    .header("Accept-Ranges", "bytes")
                    .header("Content-Range", format!("bytes {start}-{actual_end}/{file_len}"))
                    .header("Content-Length", format!("{bytes_read}"))
                    .header("Content-Type", mime_type)
                    .header("Access-Control-Allow-Origin", "*")
                    .header("Access-Control-Expose-Headers", "Accept-Ranges, Content-Range, Content-Length")
                    .header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
                    .header("Pragma", "no-cache")
                    .body(buf)
                    .unwrap();
            }
        }
    }

    const INITIAL_CHUNK: usize = 8 * 1024 * 1024;
    let read_size = (file_len as usize).min(INITIAL_CHUNK);
    let mut buf = vec![0u8; read_size];
    let mut bytes_read = 0;
    while bytes_read < read_size {
        match file.read(&mut buf[bytes_read..]) {
            Ok(0) => break,
            Ok(n) => bytes_read += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => {
                log::warn!("Cinema serve_complete_file initial chunk read error on {}: {e}", path.display());
                break;
            }
        }
    }
    buf.truncate(bytes_read);
    let is_complete = bytes_read as u64 == file_len;
    let actual_end = bytes_read.saturating_sub(1) as u64;
    log::debug!("Cinema serve initial chunk: {} [0-{actual_end}/{file_len}] ({bytes_read} bytes, complete={is_complete})", path.display());

    tauri::http::Response::builder()
        .status(if is_complete { tauri::http::StatusCode::OK } else { tauri::http::StatusCode::PARTIAL_CONTENT })
        .header("Accept-Ranges", "bytes")
        .header("Content-Range", format!("bytes 0-{actual_end}/{file_len}"))
        .header("Content-Length", format!("{bytes_read}"))
        .header("Content-Type", mime_type)
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Expose-Headers", "Accept-Ranges, Content-Range, Content-Length")
        .header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        .header("Pragma", "no-cache")
        .body(buf)
        .unwrap()
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct TranscodeStatus {
    pub mode: String, // "native" | "remux" | "transcode"
    pub ready: bool,
    pub progress_pct: f32,
    pub has_head: bool,
}

#[tauri::command]
pub fn video_transcode_status(state: tauri::State<AppState>, video_path: String, audio_track_idx: u32, force_remux: bool, force_transcode: bool, allow_hw: bool) -> Result<TranscodeStatus, String> {
    let path = PathBuf::from(&video_path);
    let ext = path.extension().and_then(|s| s.to_str()).map(|s| s.to_lowercase()).unwrap_or_default();
    let container_requires_transcode = matches!(ext.as_str(), "avi" | "wmv" | "asf" | "vob" | "mpg" | "mpeg");
    let is_transcode = force_transcode || container_requires_transcode;
    if !is_transcode && !force_remux {
        return Ok(TranscodeStatus { mode: "native".into(), ready: true, progress_pct: 100.0, has_head: false });
    }

    let meta = std::fs::metadata(&path).map_err(|e| e.to_string())?;
    let mtime = file_mtime_secs(&meta);
    let size = meta.len();
    let mode = if is_transcode {
        format!("transcode_{}", if allow_hw { "hw" } else { "sw" })
    } else {
        "remux".to_string()
    };
    let key = compute_cache_key(&path, mtime, size, audio_track_idx, &mode);
    let head_key = format!("{key}_head");

    let conn = state.db.get().map_err(|e| e.to_string())?;

    // In RAM streaming mode or if RAM cache entry exists, playback is immediately ready with 0 disk writes
    let in_ram_mode = video_cache_mode(&conn) == "ram";
    let has_ram = {
        let cache = RAM_VIDEO_CACHE.lock().unwrap_or_else(|p| p.into_inner());
        cache.keys().any(|k| k.starts_with(&format!("{key}_ram")))
    };
    if in_ram_mode || has_ram {
        return Ok(TranscodeStatus {
            mode: if is_transcode { "transcode".into() } else { "remux".into() },
            ready: true,
            progress_pct: 100.0,
            has_head: true,
        });
    }

    let ready = cache_lookup(&conn, &key).map(|r| r.status == "ready").unwrap_or(false);
    let has_head = cache_lookup(&conn, &head_key).map(|r| r.status == "ready").unwrap_or(false);
    let progress_pct = if ready { 100.0 } else { PROGRESS_MAP.lock().unwrap_or_else(|p| p.into_inner()).get(&key).copied().unwrap_or(0.0) };

    Ok(TranscodeStatus { mode: if is_transcode { "transcode".into() } else { "remux".into() }, ready, progress_pct, has_head })
}

// ---------------------------------------------------------------------------
// Window lifecycle
// ---------------------------------------------------------------------------

static PENDING_OPEN_PATHS: std::sync::LazyLock<Mutex<Vec<String>>> = std::sync::LazyLock::new(|| Mutex::new(Vec::new()));
static CINEMA_PRIMARY_MOUNTED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn reset_cinema_mounted() {
    CINEMA_PRIMARY_MOUNTED.store(false, std::sync::atomic::Ordering::SeqCst);
}

/// Guards against building the Cinema window twice from overlapping calls
/// (a fast double-click, or the tray/file-association path racing a button
/// click) while the first build is still in flight on its own thread — see
/// the long comment on `open_video_window` for why that gap exists at all.
fn get_cinema_url(app: &AppHandle) -> WebviewUrl {
    #[cfg(any(dev, debug_assertions))]
    if let Some(ref dev_url) = app.config().build.dev_url {
        let mut u = dev_url.clone();
        u.set_query(Some("window=video"));
        return tauri::WebviewUrl::External(u);
    }
    tauri::WebviewUrl::default()
}

/// Guards ONLY the primary `"video"`-labeled window build (see its branch
/// below) against a genuine duplicate-build race — that window's label is
/// fixed and reused, so two near-simultaneous callers really can race to
/// build it before either sees it in `get_webview_window`. Drop-on-conflict
/// (not queued) is fine here since the primary is effectively always
/// already pre-created at startup — see the comment on its branch below.
static PRIMARY_WINDOW_BUILDING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// Monotonic counter for multi-window labels — guarantees uniqueness even
/// when builds queue up back-to-back (see `WEBVIEW_BUILD_LOCK` below); a
/// `SystemTime`-based label could otherwise collide if two requests landed
/// in the same millisecond.
static MULTI_WINDOW_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// Serializes the actual `WebviewWindowBuilder::build()` call across EVERY
/// Cinema window (primary and every multi-window instance alike) — a real
/// mutex that QUEUES waiters rather than dropping them, unlike the
/// label-identity guards above.
///
/// HISTORY (kept because the wrong-theory trail is worth not re-treading):
/// this app's Ctrl+N/multi-window Cinema was broken by a completely
/// different bug — `cache_set_limit` (commands/cache.rs) was overwriting
/// `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` at runtime, after the WebView2
/// environment was already created with a different value, which made
/// EVERY later `builder.build()` fail with HRESULT 0x8007139F
/// (`ERROR_INVALID_STATE`) — 100% reproducible, unrelated to timing or
/// concurrency (confirmed via 41 identical log occurrences at every
/// spacing tried). That bug is fixed (see `cache.rs`). This lock is kept
/// anyway as real, if modest, insurance: it still prevents two truly
/// concurrent builds from racing Tauri's window-label bookkeeping, and
/// costs at most one window's build time per queued waiter since it's held
/// only around the `build()` call itself.
static WEBVIEW_BUILD_LOCK: Mutex<()> = Mutex::new(());

/// `builder.build()` returning `Ok` only means Tauri's window-label
/// bookkeeping succeeded — `tauri-runtime-wry` can still log an async
/// creation failure and drop the underlying `tao` window AFTER handing
/// back that `Ok`, leaving a `WebviewWindow` handle that doesn't correspond
/// to any real HWND (this is exactly what happened during the
/// `WEBVIEW_BUILD_LOCK` investigation above — build() lied `Ok` while the
/// window silently never existed). `hwnd()` round-trips Tauri's runtime
/// event loop and returns `Err` if the window isn't in the runtime's
/// window map, which is the only reliable way to tell from here.
pub(crate) fn window_is_real(w: &tauri::WebviewWindow) -> bool {
    w.hwnd().is_ok()
}

#[tauri::command]
pub fn open_video_window(app: AppHandle, paths: Option<Vec<String>>, allow_multi: Option<bool>) -> Result<bool, String> {
    // The multi-window toggle is enforced HERE, not just in the frontend's
    // own settings check — `allow_multi: Some(true)` from an IPC caller is
    // only ever a REQUEST for multi-window behavior, never a bypass of the
    // user's actual setting. (Direct Rust callers — tray, single-instance,
    // cold-start — go through `open_video_window_impl` directly and are
    // trusted to have already read `AppState` themselves at the call site.)
    let setting_allows = app.try_state::<AppState>()
        .map(|s| s.cinema_allow_multi_windows.load(std::sync::atomic::Ordering::Relaxed))
        .unwrap_or(false);
    let multi = match allow_multi {
        Some(explicit) => explicit && setting_allows,
        None => setting_allows,
    };

    open_video_window_impl(app, paths, multi)
}

/// Internal implementation — also called directly from non-IPC Rust code
/// (single-instance handler, cold-start, tray) which supplies `allow_multi`
/// explicitly from `AppState` at the call site.
pub fn open_video_window_impl(app: AppHandle, paths: Option<Vec<String>>, allow_multi: bool) -> Result<bool, String> {
    log::info!("🎬 [open_video_window] called, paths={:?}, allow_multi={}", paths, allow_multi);

    // Check if any Cinema window is already open and visible on screen.
    // `window_is_real` filters out a ghost — a label `build()` claimed to
    // have created but never actually did (see `window_is_real`'s doc
    // comment) — which would otherwise count as "open" forever and could
    // permanently wedge this check.
    let any_cinema_open = app.webview_windows().into_iter().any(|(k, w)| {
        (k == crate::app::events::VIDEO_WINDOW || k.starts_with("video-"))
            && window_is_real(&w)
            && w.is_visible().unwrap_or(false)
    });

    if allow_multi && any_cinema_open {
        // Stash the files in the shared pending queue (if any) so the new window's
        // `video_ready` handshake can drain them normally — we use a
        // unique label so there's no collision with the primary "video" window.
        if let Some(p) = &paths {
            PENDING_OPEN_PATHS.lock().unwrap_or_else(|p| p.into_inner()).extend(p.iter().cloned());
        }

        let seq = MULTI_WINDOW_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let label = format!("video-{seq}");
        log::info!("🎬 [open_video_window] multi-window mode — spawning new window with label={label}");

        let app_for_build = app.clone();
        let paths_for_cleanup = paths.clone();
        std::thread::spawn(move || {
            // Up to 2 attempts: `build()` can lie `Ok` while the real window
            // never came into existence (see `window_is_real`'s doc comment).
            // A retry needs a FRESH label — Tauri only drops a window from
            // its manager on `WindowEvent::Destroyed`, which never fires for
            // a window that was never real, so reusing the same label would
            // just collide with that ghost forever.
            let mut attempt_label = label;
            let mut built: Option<tauri::WebviewWindow> = None;
            for attempt in 0..2 {
                let cinema_url = get_cinema_url(&app_for_build);
                let builder = WebviewWindowBuilder::new(&app_for_build, &attempt_label, cinema_url)
                    .title("Wavedrift Cinema")
                    .inner_size(1080.0, 640.0)
                    .min_inner_size(480.0, 270.0)
                    .center()
                    .resizable(true)
                    .visible(false)
                    .decorations(false);

                let build_result = {
                    let _build_lock = WEBVIEW_BUILD_LOCK.lock().unwrap_or_else(|p| p.into_inner());
                    builder.build()
                };

                match build_result {
                    Ok(w) if window_is_real(&w) => {
                        log::info!("🎬 [open_video_window] multi-window built successfully: {attempt_label}");
                        built = Some(w);
                        break;
                    }
                    Ok(_) => {
                        log::error!("🎬 [open_video_window] build() returned Ok for {attempt_label} but the window never actually materialized (attempt {}/2)", attempt + 1);
                    }
                    Err(e) => {
                        log::error!("🎬 [open_video_window] Failed to build multi Cinema window {attempt_label} (attempt {}/2): {e}", attempt + 1);
                    }
                }
                attempt_label = format!("video-{}", MULTI_WINDOW_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
            }

            match built {
                Some(w) => {
                    crate::app::webview_harden::harden(&w);
                    crate::app::taskbar::configure_cinema_window(&w);
                    let _ = w.unminimize();
                    let _ = w.show();
                    let _ = w.set_focus();
                    spawn_open_housekeeping(&app_for_build);
                }
                None => {
                    log::error!("🎬 [open_video_window] Giving up on multi-window build after 2 attempts");
                    // The paths stashed above were meant for THIS window's
                    // `video_ready` handshake — it's never mounting now, so
                    // leaving them in the shared queue would silently hand
                    // them to whatever unrelated window happens to mount
                    // next instead of just being dropped with the failed
                    // window.
                    if let Some(p) = &paths_for_cleanup {
                        let mut pending = PENDING_OPEN_PATHS.lock().unwrap_or_else(|p| p.into_inner());
                        for path in p {
                            if let Some(idx) = pending.iter().position(|q| q == path) {
                                pending.remove(idx);
                            }
                        }
                    }
                }
            }
        });

        return Ok(true);
    }

    // ---- Single-window (or first Cinema window) mode ----
    // `filter(window_is_real)` on the primary lookup matters here too: if
    // the primary window is a ghost, treating it as "found" would mean
    // every future Cinema open just tries to show/focus a dead handle
    // forever instead of ever falling through to a real window.
    let target_win = app.get_webview_window(crate::app::events::VIDEO_WINDOW)
        .filter(window_is_real)
        .or_else(|| app.webview_windows().into_iter().find(|(k, w)| k.starts_with("video") && window_is_real(w)).map(|(_, w)| w));

    if let Some(p) = &paths {
        if let Some(w) = &target_win {
            if CINEMA_PRIMARY_MOUNTED.load(std::sync::atomic::Ordering::SeqCst) {
                // The primary Cinema React app has already mounted and performed
                // its video_ready handshake — safe to push straight to its listener.
                let _ = w.emit_to(w.label(), "video:open-files", p.clone());
            } else {
                // Window handle exists (e.g. pre-created hidden at startup in tauri.conf.json),
                // but the React frontend has not yet mounted and called video_ready!
                // Queue the paths into PENDING_OPEN_PATHS so video_ready can drain them.
                PENDING_OPEN_PATHS.lock().unwrap_or_else(|pending| pending.into_inner()).extend(p.iter().cloned());
            }
        } else {
            PENDING_OPEN_PATHS.lock().unwrap_or_else(|pending| pending.into_inner()).extend(p.iter().cloned());
        }
    }

    if let Some(w) = target_win {
        log::info!("🎬 [open_video_window] reusing existing window handle");
        crate::app::taskbar::configure_cinema_window(&w);
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        log::info!("🎬 [open_video_window] show/focus issued");
        spawn_open_housekeeping(&app);
        return Ok(!any_cinema_open);
    }

    if PRIMARY_WINDOW_BUILDING.compare_exchange(false, true, std::sync::atomic::Ordering::SeqCst, std::sync::atomic::Ordering::SeqCst).is_err() {
        log::info!("🎬 [open_video_window] build already in flight, ignoring duplicate request");
        return Ok(false);
    }

    log::info!("🎬 [open_video_window] spawning background thread to build the window");
    let app_for_build = app.clone();
    std::thread::spawn(move || {
        struct BuildGuard;
        impl Drop for BuildGuard {
            fn drop(&mut self) {
                PRIMARY_WINDOW_BUILDING.store(false, std::sync::atomic::Ordering::SeqCst);
            }
        }
        let _guard = BuildGuard;

        let cinema_url = get_cinema_url(&app_for_build);
        let builder = WebviewWindowBuilder::new(&app_for_build, crate::app::events::VIDEO_WINDOW, cinema_url)
            .title("Wavedrift Cinema")
            .inner_size(1080.0, 640.0)
            .min_inner_size(480.0, 270.0)
            .center()
            .resizable(true)
            .visible(false)
            .decorations(false);

        let build_result = {
            let _build_lock = WEBVIEW_BUILD_LOCK.lock().unwrap_or_else(|p| p.into_inner());
            builder.build()
        };
        // Not retried here (unlike the multi-window path): the primary
        // window's label is fixed ("video"), so if `build()` lied `Ok` and
        // left a ghost, Tauri's window manager may keep treating that label
        // as occupied (it's only released on `WindowEvent::Destroyed`,
        // which a window that never really existed can't fire) — an
        // immediate same-label retry could just collide with the ghost
        // instead of succeeding. This path is rarely hit anyway (the
        // primary window is normally pre-created hidden at startup; this
        // only runs after an explicit destroy), so failing loudly here is
        // more useful than guessing at a recovery.
        let build_result = build_result.and_then(|w| {
            if window_is_real(&w) {
                Ok(w)
            } else {
                Err(tauri::Error::WebviewNotFound)
            }
        });

        match build_result {
            Ok(w) => {
                log::info!("🎬 [open_video_window] window built successfully");
                crate::app::webview_harden::harden(&w);
                crate::app::taskbar::configure_cinema_window(&w);
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
                log::info!("🎬 [open_video_window] show/focus issued");
                spawn_open_housekeeping(&app_for_build);
            }
            Err(e) => {
                log::error!("🎬 [open_video_window] Failed to build Cinema window: {e}");
            }
        }
    });

    Ok(true)
}

/// Drops this thread to Windows' "background" mode: lowest CPU AND I/O
/// priority (`IoPriorityVeryLow`) for its remaining lifetime. Cache eviction
/// is pure housekeeping — its deletes must never win a disk-contention race
/// against an actively streaming video's own reads on the same physical
/// disk, which is exactly the "freeze during cleanup" this exists to avoid.
/// (Contrast `replaygain::apply_background_priority`, which deliberately
/// avoids this same flag because IT wants full HDD read throughput for
/// itself — the two use cases want opposite tradeoffs from the same knob.)
#[cfg(windows)]
fn apply_background_io_priority() {
    use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_MODE_BACKGROUND_BEGIN};
    unsafe {
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_MODE_BACKGROUND_BEGIN);
    }
}
#[cfg(not(windows))]
fn apply_background_io_priority() {}

fn spawn_open_housekeeping(app: &AppHandle) {
    let app_bg = app.clone();
    std::thread::spawn(move || {
        apply_background_io_priority();
        prime_nvenc_probe_in_background();
        // Whatever's queued for this window open (cold-start CLI/file-assoc
        // open, or a second-instance handoff) must survive this sweep even
        // though its cache row hasn't been `cache_touch`ed yet — the
        // frontend only does that once it actually requests the stream,
        // which happens after it mounts and drains this same queue via
        // `video_ready`. Snapshot rather than drain: draining here would
        // make `video_ready` see an empty queue.
        let protect: Vec<String> = PENDING_OPEN_PATHS.lock().unwrap_or_else(|p| p.into_inner()).clone();
        // A short delay before sweeping gives the frontend time to mount
        // and fire its first stream request (including a `resumePlayback`
        // continuation, which the Rust side has no visibility into — it's
        // a localStorage-only setting) — that request's `cache_touch` is
        // what actually keeps a just-resumed video off the LRU chopping
        // block. Combined with the hysteresis headroom in
        // `sweep_video_cache`, this makes hitting the exact race window
        // (evicting the one file about to be resumed) very unlikely
        // without needing to plumb the resume path through IPC.
        std::thread::sleep(std::time::Duration::from_secs(5));
        if let Some(state) = app_bg.try_state::<AppState>() {
            if let Ok(conn) = state.db.get() {
                sweep_video_cache(&conn, &protect);
            }
        }
    });
}

/// Called once by the Cinema React app right after it mounts — replaces the
/// old "sleep 300ms and hope the webview finished mounting" race with an
/// explicit handshake: whatever paths were queued (from a cold-start file
/// open or a second-instance handoff) are drained and returned right now,
/// however long mounting actually took.
#[tauri::command]
pub fn video_ready() -> Vec<String> {
    CINEMA_PRIMARY_MOUNTED.store(true, std::sync::atomic::Ordering::SeqCst);
    let mut pending = PENDING_OPEN_PATHS.lock().unwrap_or_else(|p| p.into_inner());
    std::mem::take(&mut *pending)
}

#[tauri::command]
pub async fn video_set_always_on_top(window: tauri::Window, always_on_top: bool) -> Result<(), String> {
    // Acts on whichever Cinema window actually invoked this command — used
    // to hardcode the primary "video" window regardless of caller, so
    // toggling always-on-top from a secondary (multi-window) instance
    // silently retargeted the PRIMARY window instead of itself.
    window.set_always_on_top(always_on_top).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn video_get_enabled(state: tauri::State<AppState>) -> bool {
    state.cinema_enabled.load(std::sync::atomic::Ordering::Relaxed)
}

#[tauri::command]
pub fn video_set_enabled(state: tauri::State<AppState>, enabled: bool) -> Result<(), String> {
    state.cinema_enabled.store(enabled, std::sync::atomic::Ordering::Relaxed);
    if let Ok(conn) = state.db.get() {
        let _ = conn.execute(
            "INSERT INTO ui_state (key, value) VALUES ('cinema_enabled', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            rusqlite::params![if enabled { "1" } else { "0" }],
        );
    }
    Ok(())
}

#[tauri::command]
pub fn video_get_allow_multi_windows(state: tauri::State<AppState>) -> bool {
    state.cinema_allow_multi_windows.load(std::sync::atomic::Ordering::Relaxed)
}

#[tauri::command]
pub fn video_set_allow_multi_windows(state: tauri::State<AppState>, enabled: bool) -> Result<(), String> {
    state.cinema_allow_multi_windows.store(enabled, std::sync::atomic::Ordering::Relaxed);
    if let Ok(conn) = state.db.get() {
        let _ = conn.execute(
            "INSERT INTO ui_state (key, value) VALUES ('cinema_allow_multi_windows', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            rusqlite::params![if enabled { "1" } else { "0" }],
        );
    }
    Ok(())
}

#[tauri::command]
pub fn video_get_trim_ram_in_tray(state: tauri::State<AppState>) -> bool {
    state.cinema_trim_ram_in_tray.load(std::sync::atomic::Ordering::Relaxed)
}

#[tauri::command]
pub fn video_set_trim_ram_in_tray(state: tauri::State<AppState>, enabled: bool) -> Result<(), String> {
    state.cinema_trim_ram_in_tray.store(enabled, std::sync::atomic::Ordering::Relaxed);
    if let Ok(conn) = state.db.get() {
        let _ = conn.execute(
            "INSERT INTO ui_state (key, value) VALUES ('cinema_trim_ram_in_tray', ?1)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            rusqlite::params![if enabled { "1" } else { "0" }],
        );
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Subtitles
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn get_video_subtitles(video_path: String) -> Result<Vec<SubtitleTrackInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || get_video_subtitles_blocking(&video_path))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

fn get_video_subtitles_blocking(video_path: &str) -> Result<Vec<SubtitleTrackInfo>, String> {
    let vpath = PathBuf::from(video_path);
    let parent = match vpath.parent() {
        Some(p) => p,
        None => return Ok(Vec::new()),
    };
    let stem = match vpath.file_stem().and_then(|s| s.to_str()) {
        Some(s) => s.to_lowercase(),
        None => return Ok(Vec::new()),
    };

    let mut tracks = Vec::new();
    if let Ok(entries) = std::fs::read_dir(parent) {
        for entry in entries.filter_map(|e| e.ok()) {
            let p = entry.path();
            if !p.is_file() {
                continue;
            }
            let ext = match p.extension().and_then(|s| s.to_str()).map(|s| s.to_lowercase()) {
                Some(e) if SUBTITLE_EXTENSIONS.contains(&e.as_str()) => e,
                _ => continue,
            };
            let file_stem = match p.file_stem().and_then(|s| s.to_str()) {
                Some(s) => s.to_lowercase(),
                None => continue,
            };
            // Exact match, or "<video-stem>.<lang/extra>" — NOT a loose
            // prefix match (which used to attach e.g. "Movie 2.srt" to "Movie.mkv").
            let matches = file_stem == stem || file_stem.starts_with(&format!("{stem}."));
            if !matches {
                continue;
            }

            let raw_bytes = std::fs::read(&p).unwrap_or_default();
            if raw_bytes.len() > 8 * 1024 * 1024 {
                continue; // sanity cap — not a real subtitle file
            }
            let content = String::from_utf8(raw_bytes.clone()).unwrap_or_else(|_| String::from_utf8_lossy(&raw_bytes).to_string());
            let filename = p.file_name().and_then(|s| s.to_str()).unwrap_or("sub").to_string();
            let lower = filename.to_lowercase();
            let lang = if lower.contains(".uk.") || lower.contains(".ua.") || lower.contains("ukr") { "Українська" }
                else if lower.contains(".ru.") || lower.contains("rus") { "Русский" }
                else if lower.contains(".en.") || lower.contains("eng") { "English" }
                else if lower.contains(".ja.") || lower.contains("jpn") { "日本語" }
                else { "Default" };

            tracks.push(SubtitleTrackInfo {
                id: p.to_string_lossy().to_string(),
                title: filename,
                language: lang.to_string(),
                file_path: p.to_string_lossy().to_string(),
                format: ext,
                content,
            });
        }
    }

    // Embedded subtitle streams, extracted once and cached content-addressed
    // by (video path hash, stream index) — a filename-stem key collided
    // across e.g. "Episode 01.mkv" in different season folders before.
    if let Some(probe_bin) = crate::audio::ffmpeg::resolve_ffprobe() {
        use std::process::Command;
        let mut pcmd = Command::new(probe_bin);
        pcmd.arg("-v").arg("error")
            .arg("-show_entries").arg("stream=index,codec_name,tags,disposition")
            .arg("-select_streams").arg("s")
            .arg("-of").arg("json")
            .arg(&vpath);
        #[cfg(windows)]
        pcmd.creation_flags(CREATE_NO_WINDOW);

        if let Ok(pout) = pcmd.output() {
            if pout.status.success() {
                if let Ok(json) = serde_json::from_slice::<serde_json::Value>(&pout.stdout) {
                    if let Some(streams) = json.get("streams").and_then(|s| s.as_array()) {
                        if let Some(ffmpeg_bin) = crate::audio::ffmpeg::resolve_ffmpeg() {
                            let subs_cache_dir = get_video_remux_dir().join("extracted_subs");
                            let _ = std::fs::create_dir_all(&subs_cache_dir);
                            let video_key = fnv1a_hex(&[&vpath.to_string_lossy()]);

                            for (sub_seq, st) in streams.iter().enumerate() {
                                let stream_idx = st.get("index").and_then(|v| v.as_u64()).unwrap_or(0);
                                let tags = st.get("tags");
                                let lang = tags.and_then(|t| t.get("language")).and_then(|v| v.as_str()).unwrap_or("und");
                                let raw_title = tags.and_then(|t| t.get("title")).and_then(|v| v.as_str()).unwrap_or("");
                                let lang_display = match lang {
                                    "ukr" => "Українська",
                                    "rus" => "Русский",
                                    "eng" => "English",
                                    "jpn" => "日本語",
                                    _ => crate::i18n::tr3("Subtitles", "Субтитри", "Субтитры"),
                                };
                                let emb = crate::i18n::tr3("[Embedded]", "[Вбудовані]", "[Встроенные]");
                                let title = if !raw_title.is_empty() {
                                    format!("{emb} {raw_title} ({lang_display})")
                                } else {
                                    format!("{emb} {lang_display} #{}", sub_seq + 1)
                                };

                                let sub_file = subs_cache_dir.join(format!("{video_key}_s{stream_idx}.srt"));
                                if !sub_file.exists() {
                                    let mut xcmd = Command::new(&ffmpeg_bin);
                                    xcmd.arg("-y").arg("-hide_banner").arg("-loglevel").arg("error")
                                        .arg("-i").arg(&vpath)
                                        .arg("-map").arg(format!("0:{stream_idx}"))
                                        .arg("-c:s").arg("srt")
                                        .arg(&sub_file);
                                    #[cfg(windows)]
                                    xcmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
                                    let _ = xcmd.output();
                                }

                                if let Ok(bytes) = std::fs::read(&sub_file) {
                                    let content = String::from_utf8_lossy(&bytes).to_string();
                                    if !content.trim().is_empty() {
                                        tracks.push(SubtitleTrackInfo {
                                            id: format!("embedded_{stream_idx}"),
                                            title,
                                            language: lang_display.to_string(),
                                            file_path: sub_file.to_string_lossy().to_string(),
                                            format: "srt".to_string(),
                                            content,
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(tracks)
}

// ---------------------------------------------------------------------------
// Probing
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct VideoAudioTrackInfo {
    pub index: u32,
    pub stream_index: u32,
    pub codec: String,
    pub title: String,
    pub language: String,
    pub channels: u32,
    pub channel_layout: String,
    pub is_default: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
pub struct VideoMediaInfo {
    pub probe_ok: bool,
    pub video_codec: String,
    pub video_codec_long: String,
    pub video_profile: String,
    pub pix_fmt: String,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub video_bitrate_kbps: u32,
    pub audio_codec: String,
    pub audio_channels: u32,
    pub audio_channel_layout: String,
    pub audio_sample_rate: u32,
    pub audio_bitrate_kbps: u32,
    pub duration_secs: f64,
    pub needs_remux: bool,
    pub needs_transcode: bool,
    pub audio_tracks: Vec<VideoAudioTrackInfo>,
}

#[tauri::command]
pub fn get_default_screenshots_dir() -> Result<String, String> {
    let pictures_dir = std::env::var_os("USERPROFILE")
        .map(PathBuf::from)
        .map(|p| p.join("Pictures").join("Wavedrift"))
        .unwrap_or_else(|| PathBuf::from("screenshots"));
    let _ = std::fs::create_dir_all(&pictures_dir);
    Ok(pictures_dir.to_string_lossy().to_string())
}

#[tauri::command]
pub async fn probe_video_info(video_path: String) -> Result<VideoMediaInfo, String> {
    tauri::async_runtime::spawn_blocking(move || probe_video_info_blocking(&video_path))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

fn probe_video_info_blocking(video_path: &str) -> Result<VideoMediaInfo, String> {
    let path = PathBuf::from(video_path);
    if !path.exists() {
        return Err(format!("File not found: {video_path}"));
    }

    // No fabricated "looks fine" defaults: a probe failure means we genuinely
    // don't know, so default to requesting a (cheap) remux rather than
    // silently attempting native playback of something we couldn't inspect.
    let mut info = VideoMediaInfo {
        probe_ok: false,
        needs_remux: true,
        needs_transcode: false,
        ..Default::default()
    };

    let probe_bin = match crate::audio::ffmpeg::resolve_ffprobe() {
        Some(b) => b,
        None => return Ok(info),
    };

    use std::process::Command;
    let mut cmd = Command::new(probe_bin);
    cmd.arg("-v").arg("error")
        .arg("-show_entries")
        .arg("stream=index,codec_type,codec_name,codec_long_name,profile,pix_fmt,width,height,r_frame_rate,avg_frame_rate,bit_rate,channels,channel_layout,sample_rate,disposition:format=duration,bit_rate")
        .arg("-of").arg("json")
        .arg(&path);
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);

    let output = match cmd.output() {
        Ok(o) if o.status.success() => o,
        _ => return Ok(info),
    };
    let json: serde_json::Value = match serde_json::from_slice(&output.stdout) {
        Ok(j) => j,
        Err(_) => return Ok(info),
    };

    info.probe_ok = true;

    if let Some(format) = json.get("format") {
        if let Some(dur_str) = format.get("duration").and_then(|v| v.as_str()) {
            info.duration_secs = dur_str.parse().unwrap_or(0.0);
        }
    }

    if let Some(streams) = json.get("streams").and_then(|s| s.as_array()) {
        let mut audio_counter = 0u32;
        let mut found_video_stream = false;

        for st in streams {
            let codec_type = st.get("codec_type").and_then(|v| v.as_str()).unwrap_or("");
            let is_attached_pic = st.get("disposition").and_then(|d| d.get("attached_pic")).and_then(|v| v.as_i64()).map(|v| v == 1).unwrap_or(false);

            if codec_type == "video" && !found_video_stream && !is_attached_pic {
                found_video_stream = true;
                if let Some(c) = st.get("codec_name").and_then(|v| v.as_str()) { info.video_codec = c.to_string(); }
                if let Some(cl) = st.get("codec_long_name").and_then(|v| v.as_str()) { info.video_codec_long = cl.to_string(); }
                if let Some(p) = st.get("profile").and_then(|v| v.as_str()) { info.video_profile = p.to_string(); }
                if let Some(pf) = st.get("pix_fmt").and_then(|v| v.as_str()) { info.pix_fmt = pf.to_string(); }
                if let Some(w) = st.get("width").and_then(|v| v.as_u64()) { info.width = w as u32; }
                if let Some(h) = st.get("height").and_then(|v| v.as_u64()) { info.height = h as u32; }
                if let Some(br_str) = st.get("bit_rate").and_then(|v| v.as_str()) {
                    if let Ok(br) = br_str.parse::<u32>() { info.video_bitrate_kbps = br / 1000; }
                }
                if let Some(fps_str) = st.get("avg_frame_rate").and_then(|v| v.as_str()).or_else(|| st.get("r_frame_rate").and_then(|v| v.as_str())) {
                    let parts: Vec<&str> = fps_str.split('/').collect();
                    if parts.len() == 2 {
                        let num: f64 = parts[0].parse().unwrap_or(0.0);
                        let den: f64 = parts[1].parse().unwrap_or(1.0);
                        if den > 0.0 && num > 0.0 { info.fps = (num / den * 100.0).round() / 100.0; }
                    }
                }
            } else if codec_type == "audio" {
                let c_name = st.get("codec_name").and_then(|v| v.as_str()).unwrap_or("aac").to_string();
                let stream_idx = st.get("index").and_then(|v| v.as_u64()).unwrap_or(audio_counter as u64) as u32;
                let ch = st.get("channels").and_then(|v| v.as_u64()).unwrap_or(2) as u32;
                let mut layout = match ch { 1 => "1.0 Mono".to_string(), 2 => "2.0".to_string(), 6 => "5.1".to_string(), 8 => "7.1".to_string(), _ => format!("{ch}.0") };
                if let Some(cl) = st.get("channel_layout").and_then(|v| v.as_str()) {
                    if cl.contains("5.1") { layout = "5.1".to_string(); } else if cl.contains("7.1") { layout = "7.1".to_string(); } else if cl.contains("stereo") { layout = "2.0".to_string(); }
                }
                let tags = st.get("tags");
                let lang = tags.and_then(|t| t.get("language")).and_then(|v| v.as_str()).unwrap_or("und").to_string();
                let raw_title = tags.and_then(|t| t.get("title")).and_then(|v| v.as_str()).unwrap_or("").to_string();
                let title = if !raw_title.is_empty() {
                    raw_title
                } else {
                    let lang_display = match lang.as_str() {
                        "ukr" => "Українська", "rus" => "Русский", "eng" => "English", "jpn" => "日本語", "ger" | "deu" => "Deutsch", "fre" | "fra" => "Français", "spa" => "Español", "ita" => "Italiano", _ => crate::i18n::tr3("Track", "Доріжка", "Дорожка"),
                    };
                    format!("{lang_display} {} ({layout})", audio_counter + 1)
                };
                let is_def = st.get("disposition").and_then(|d| d.get("default")).and_then(|v| v.as_i64()).map(|v| v == 1).unwrap_or(audio_counter == 0);

                if audio_counter == 0 {
                    info.audio_codec = c_name.clone();
                    info.audio_channels = ch;
                    info.audio_channel_layout = layout.clone();
                    if let Some(sr_str) = st.get("sample_rate").and_then(|v| v.as_str()) { info.audio_sample_rate = sr_str.parse().unwrap_or(48000); }
                    if let Some(br_str) = st.get("bit_rate").and_then(|v| v.as_str()) {
                        if let Ok(br) = br_str.parse::<u32>() { info.audio_bitrate_kbps = br / 1000; }
                    }
                }

                info.audio_tracks.push(VideoAudioTrackInfo { index: audio_counter, stream_index: stream_idx, codec: c_name, title, language: lang, channels: ch, channel_layout: layout, is_default: is_def });
                audio_counter += 1;
            }
        }
    }

    let vc = info.video_codec.to_lowercase();
    let pf = info.pix_fmt.to_lowercase();
    let profile = info.video_profile.to_lowercase();
    let is_safe_video = match vc.as_str() {
        "h264" | "avc1" => {
            let safe_pix = pf.is_empty() || pf == "yuv420p" || pf == "yuvj420p";
            let safe_prof = !profile.contains("4:4:4") && !profile.contains("4:2:2") && !profile.contains("10");
            safe_pix && safe_prof
        }
        "vp8" | "vp9" => pf.is_empty() || pf == "yuv420p" || pf == "yuvj420p",
        "av1" => true,
        // Reverted the always-transcode rule: the apparent color shift
        // reported earlier against a native-player comparison (Light
        // Alloy) turned out to be the COMPARISON player crushing/clipping
        // range, not Chromium's native HEVC decode — confirmed directly
        // by the user after further checking, not by this codebase's own
        // signalstats measurement (which only ever validated the
        // transcode path in isolation, never actually proved the native
        // path was wrong). Native HEVC decode already has
        // `PlatformHEVCDecoderSupport` enabled (main.rs); treat it the
        // same as H.264 — safe for Main-profile 8-bit 4:2:0, transcode
        // only for anything fancier (10-bit, 4:2:2/4:4:4, other profiles).
        "hevc" | "h265" => {
            let safe_pix = pf.is_empty() || pf == "yuv420p" || pf == "yuvj420p";
            let safe_prof = profile.is_empty() || profile == "main";
            safe_pix && safe_prof
        }
        _ => false,
    };
    let ac = info.audio_codec.to_lowercase();
    let is_safe_audio = matches!(ac.as_str(), "aac" | "mp3" | "opus" | "vorbis" | "flac");
    let ext = path.extension().and_then(|s| s.to_str()).map(|s| s.to_lowercase()).unwrap_or_default();
    let is_safe_container = matches!(ext.as_str(), "mp4" | "m4v" | "webm");

    info.needs_transcode = !is_safe_video;
    info.needs_remux = info.needs_transcode || !is_safe_audio || !is_safe_container;

    Ok(info)
}

#[tauri::command]
pub async fn save_video_screenshot(image_base64: String, default_name: Option<String>, custom_dir: Option<String>) -> Result<String, String> {
    let clean_b64 = if let Some(idx) = image_base64.find(',') { &image_base64[idx + 1..] } else { &image_base64 };
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(clean_b64).map_err(|e| format!("Base64 decode error: {e}"))?;
    let filename = default_name.unwrap_or_else(|| {
        let ts = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default().as_secs();
        format!("screenshot_{ts}.png")
    });
    let target_dir = if let Some(dir) = custom_dir.filter(|d| !d.trim().is_empty()) {
        PathBuf::from(dir)
    } else {
        std::env::var_os("USERPROFILE").map(PathBuf::from).map(|p| p.join("Pictures").join("Wavedrift")).unwrap_or_else(|| PathBuf::from("screenshots"))
    };
    std::fs::create_dir_all(&target_dir).map_err(|e| e.to_string())?;
    let target = target_dir.join(filename);
    std::fs::write(&target, bytes).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().to_string())
}

// ---------------------------------------------------------------------------
// Thumbnails — persisted in `video_thumbs` (SQLite), served through the
// existing `art://` protocol under a `video/<key>` path instead of shipping
// base64 JPEGs over the IPC bridge for every grid tile (the original Cinema
// implementation's approach — expensive for a 50-tile showcase grid, and
// re-spawned ffmpeg on every single Cinema open since the old cache was
// `sessionStorage`-only).
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn get_video_thumbnail(state: tauri::State<'_, AppState>, video_path: String, seek_sec: Option<f64>) -> Result<String, String> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || get_video_thumbnail_blocking(&pool, &video_path, seek_sec))
        .await
        .map_err(|e| format!("Task join error: {e}"))?
}

fn get_video_thumbnail_blocking(pool: &crate::library::db::Pool, video_path: &str, seek_sec: Option<f64>) -> Result<String, String> {
    let path = PathBuf::from(video_path);
    let meta = std::fs::metadata(&path).map_err(|e| format!("Video file not found: {e}"))?;
    let mtime = file_mtime_secs(&meta);
    let size = meta.len();
    let seek = seek_sec.unwrap_or(2.0).max(0.1);
    let key = fnv1a_hex(&[&path.to_string_lossy(), &mtime.to_string(), &size.to_string(), &format!("{seek:.0}")]);

    let conn = pool.get().map_err(|e| e.to_string())?;
    let exists: bool = conn.query_row("SELECT 1 FROM video_thumbs WHERE cache_key = ?", [&key], |_| Ok(true)).unwrap_or(false);
    if exists {
        let _ = conn.execute("UPDATE video_thumbs SET last_used_ts = ?1 WHERE cache_key = ?2", rusqlite::params![unix_ts(), key]);
        return Ok(format!("http://art.localhost/video/{key}"));
    }

    let ffmpeg_bin = crate::audio::ffmpeg::resolve_ffmpeg().ok_or_else(|| "FFmpeg not available".to_string())?;
    let jpeg = capture_frame_jpeg(&ffmpeg_bin, &path, seek).or_else(|| capture_frame_jpeg(&ffmpeg_bin, &path, 0.0));
    let jpeg = jpeg.ok_or_else(|| "Failed to generate video thumbnail frame".to_string())?;

    let now = unix_ts();
    let _ = conn.execute(
        "INSERT OR REPLACE INTO video_thumbs (cache_key, source_path, source_mtime, source_size, mime, blob, created_ts, last_used_ts)
         VALUES (?1, ?2, ?3, ?4, 'image/jpeg', ?5, ?6, ?6)",
        rusqlite::params![key, path.to_string_lossy(), mtime, size as i64, jpeg, now],
    );

    Ok(format!("http://art.localhost/video/{key}"))
}

fn capture_frame_jpeg(ffmpeg_bin: &Path, path: &Path, seek: f64) -> Option<Vec<u8>> {
    let mut cmd = std::process::Command::new(ffmpeg_bin);
    if seek > 0.0 {
        cmd.arg("-ss").arg(format!("{seek:.2}"));
    }
    cmd.arg("-i").arg(path).arg("-frames:v").arg("1").arg("-vf").arg("scale=320:-1").arg("-f").arg("image2").arg("pipe:1");
    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
    let output = cmd.output().ok()?;
    if output.status.success() && !output.stdout.is_empty() {
        Some(output.stdout)
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// Watched folders
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct ScannedVideoItem {
    pub path: String,
    pub name: String,
    pub folder: String,
    pub size_bytes: u64,
    pub modified_ts: u64,
    pub ext: String,
}

static VIDEO_SCAN_IN_PROGRESS: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

static VIDEO_THUMBS_IN_PROGRESS: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

static LAST_SCANNED_VIDEOS: std::sync::Mutex<Vec<ScannedVideoItem>> =
    std::sync::Mutex::new(Vec::new());

pub struct VideoScanGuard;
impl Drop for VideoScanGuard {
    fn drop(&mut self) {
        VIDEO_SCAN_IN_PROGRESS.store(false, std::sync::atomic::Ordering::SeqCst);
        log::info!("🎬 [video_scan] scan lock released");
    }
}

pub struct VideoThumbsGuard;
impl Drop for VideoThumbsGuard {
    fn drop(&mut self) {
        VIDEO_THUMBS_IN_PROGRESS.store(false, std::sync::atomic::Ordering::SeqCst);
        log::info!("🎬 [video_thumbs] thumbs lock released");
    }
}

fn watched_folders_file(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app.path().app_data_dir().map_err(|e| format!("Failed to get app data dir: {e}"))?;
    let _ = std::fs::create_dir_all(&base);
    Ok(base.join("video_watched_folders.json"))
}

#[tauri::command]
pub fn video_get_watched_folders(app: AppHandle) -> Result<Vec<String>, String> {
    let file = watched_folders_file(&app)?;
    if !file.exists() {
        return Ok(Vec::new());
    }
    let data = std::fs::read(&file).map_err(|e| e.to_string())?;
    match serde_json::from_slice::<Vec<String>>(&data) {
        Ok(folders) => Ok(folders),
        Err(e) => {
            // A truncated/corrupt file must never pass silently as "no
            // watched folders" — the user's folder list is gone either way,
            // but the log is the only place the root cause stays visible.
            log::warn!("video_watched_folders.json is corrupt ({e}); falling back to an empty list");
            Ok(Vec::new())
        }
    }
}

#[tauri::command]
pub fn video_set_watched_folders(app: AppHandle, folders: Vec<String>) -> Result<(), String> {
    let file = watched_folders_file(&app)?;
    let json = serde_json::to_string_pretty(&folders).map_err(|e| e.to_string())?;
    // Atomic write-replace (same pattern as window_geom::save): a direct
    // `fs::write` here leaves a 0-byte/truncated file behind on a crash or
    // power loss mid-write, which `video_get_watched_folders` would then read
    // back as a silently empty watched-folder list. tmp lives in the same
    // directory, so the rename stays an atomic same-volume move.
    let tmp = file.with_extension("json.tmp");
    {
        use std::io::Write;
        let mut f = std::fs::File::create(&tmp).map_err(|e| format!("Failed to create {}: {e}", tmp.display()))?;
        f.write_all(json.as_bytes()).map_err(|e| format!("Failed to write {}: {e}", tmp.display()))?;
        f.sync_all().map_err(|e| format!("Failed to flush {}: {e}", tmp.display()))?;
    }
    std::fs::rename(&tmp, &file).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("Failed to replace {}: {e}", file.display())
    })?;
    Ok(())
}

fn scan_dir_recursive(
    dir: &Path,
    results: &mut Vec<ScannedVideoItem>,
    max_depth: usize,
    visited: &mut std::collections::HashSet<PathBuf>,
    file_cap: &mut usize,
    excluded: &std::collections::HashSet<String>,
) {
    if max_depth == 0 || *file_cap == 0 {
        return;
    }
    // Check cancellation on every directory descent.
    if VIDEO_SCAN_CANCELLED.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    let canonical = dunce::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
    if !visited.insert(canonical) {
        return; // symlink/junction loop guard
    }
    let entries = match std::fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return,
    };
    for entry in entries.flatten() {
        if *file_cap == 0 || VIDEO_SCAN_CANCELLED.load(std::sync::atomic::Ordering::Relaxed) {
            return;
        }
        let path = entry.path();
        if path.is_dir() {
            let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if !name.starts_with('.') && !name.starts_with('$') {
                scan_dir_recursive(&path, results, max_depth - 1, visited, file_cap, excluded);
            }
        } else if path.is_file() {
            let ext = path.extension().and_then(|s| s.to_str()).map(|s| s.to_lowercase()).unwrap_or_default();
            if is_video_extension(&ext) && !excluded.contains(&ext) {
                let size_bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
                let modified_ts = entry.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
                let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("video").to_string();
                let folder = dir.to_string_lossy().to_string();
                results.push(ScannedVideoItem { path: path.to_string_lossy().to_string(), name, folder, size_bytes, modified_ts, ext });
                *file_cap -= 1;
            }
        }
    }
}

#[tauri::command]
pub async fn video_scan_watched_folders(
    app: tauri::AppHandle,
    folders: Vec<String>,
    excluded_extensions: Option<Vec<String>>,
) -> Result<Vec<ScannedVideoItem>, String> {
    if VIDEO_SCAN_IN_PROGRESS.compare_exchange(
        false,
        true,
        std::sync::atomic::Ordering::SeqCst,
        std::sync::atomic::Ordering::SeqCst,
    ).is_err() {
        log::info!("🎬 [video_scan] Scan already in progress, returning cached results and notifying caller");
        let cached = LAST_SCANNED_VIDEOS.lock().map(|g| g.clone()).unwrap_or_default();
        let count = cached.len();
        let _ = app.emit("video:scan_progress", VideoScanProgressPayload {
            phase: "scan".into(),
            done: count,
            total: 0,
        });
        return Ok(cached);
    }

    VIDEO_SCAN_CANCELLED.store(false, std::sync::atomic::Ordering::SeqCst);
    // Emit "scanning…" immediately so the UI pill appears before any IO.
    let _ = app.emit("video:scan_progress", VideoScanProgressPayload { phase: "scan".into(), done: 0, total: 0 });

    let excluded_set: std::collections::HashSet<String> = excluded_extensions
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().trim_start_matches('.').to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = VideoScanGuard;
        let mut results = Vec::new();
        let mut visited = std::collections::HashSet::new();
        let mut file_cap = 20_000usize;
        let mut last_emit = std::time::Instant::now();

        for f in &folders {
            if VIDEO_SCAN_CANCELLED.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }
            let p = PathBuf::from(f);
            if p.is_dir() {
                let before = results.len();
                scan_dir_recursive(&p, &mut results, 8, &mut visited, &mut file_cap, &excluded_set);
                let after = results.len();
                // Throttled progress update per folder
                if after != before && last_emit.elapsed() >= std::time::Duration::from_millis(200) {
                    last_emit = std::time::Instant::now();
                    let _ = app2.emit("video:scan_progress", VideoScanProgressPayload {
                        phase: "scan".into(),
                        done: after,
                        total: 0, // total not known until all folders are walked
                    });
                }
            } else if p.is_file() {
                let ext = p.extension().and_then(|s| s.to_str()).map(|s| s.to_lowercase()).unwrap_or_default();
                if is_video_extension(&ext) && !excluded_set.contains(&ext) {
                    let size_bytes = p.metadata().map(|m| m.len()).unwrap_or(0);
                    let modified_ts = p.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map(|d| d.as_secs()).unwrap_or(0);
                    let name = p.file_name().and_then(|s| s.to_str()).unwrap_or("video").to_string();
                    let folder = p.parent().map(|d| d.to_string_lossy().to_string()).unwrap_or_default();
                    results.push(ScannedVideoItem { path: p.to_string_lossy().to_string(), name, folder, size_bytes, modified_ts, ext });
                }
            }
        }

        let cancelled = VIDEO_SCAN_CANCELLED.load(std::sync::atomic::Ordering::Relaxed);
        let total = results.len();
        let phase = if cancelled { "cancelled" } else { "done" };
        let _ = app2.emit("video:scan_progress", VideoScanProgressPayload { phase: phase.into(), done: total, total });

        results.sort_by(|a, b| b.modified_ts.cmp(&a.modified_ts));
        if !cancelled {
            if let Ok(mut cache) = LAST_SCANNED_VIDEOS.lock() {
                *cache = results.clone();
            }
        }
        Ok(results)
    })
    .await
    .map_err(|e| format!("Task join error: {e}"))?
}

/// Generates missing showcase thumbnails for the given video paths in a
/// background blocking thread. Emits `video:scan_progress` with
/// `phase = "art"` so the frontend can show a thumbnail-generation pill.
/// Respects `VIDEO_SCAN_CANCELLED` — if the user cancels, the loop exits
/// and a `"cancelled"` event is emitted. After completion, runs
/// `sweep_video_thumbs` to evict LRU rows if over the configured budget.
#[tauri::command]
pub async fn video_generate_missing_thumbnails(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    paths: Vec<String>,
) -> Result<(), String> {
    if VIDEO_THUMBS_IN_PROGRESS.compare_exchange(
        false,
        true,
        std::sync::atomic::Ordering::SeqCst,
        std::sync::atomic::Ordering::SeqCst,
    ).is_err() {
        log::info!("🎬 [video_thumbs] Thumbnail generation already running in background, skipping duplicate request");
        return Ok(());
    }

    // Do NOT reset VIDEO_SCAN_CANCELLED here — a cancel from the folder scan
    // should also stop thumbnail generation if both are running sequentially.
    let pool = state.db.clone();
    let app2 = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let _guard = VideoThumbsGuard;
        let conn = match pool.get() {
            Ok(c) => c,
            Err(e) => {
                log::warn!("video_generate_missing_thumbnails: db pool error: {e}");
                return;
            }
        };
        let ffmpeg_bin = match crate::audio::ffmpeg::resolve_ffmpeg() {
            Some(b) => b,
            None => return,
        };

        // Collect paths that have no cached thumbnail yet.
        let mut missing: Vec<String> = Vec::new();
        for path_str in &paths {
            if VIDEO_SCAN_CANCELLED.load(std::sync::atomic::Ordering::Relaxed) {
                break;
            }
            let path = PathBuf::from(path_str);
            let meta = match std::fs::metadata(&path) {
                Ok(m) => m,
                Err(_) => continue,
            };
            let mtime = file_mtime_secs(&meta);
            let size = meta.len();
            let seek = 2.0f64;
            let key = fnv1a_hex(&[&path.to_string_lossy(), &mtime.to_string(), &size.to_string(), &format!("{seek:.0}")]);
            let exists: bool = conn.query_row(
                "SELECT 1 FROM video_thumbs WHERE cache_key = ?",
                [&key],
                |_| Ok(true),
            ).unwrap_or(false);
            if !exists {
                missing.push(path_str.clone());
            }
        }

        let total = missing.len();
        if total == 0 {
            let _ = app2.emit("video:scan_progress", VideoScanProgressPayload { phase: "done".into(), done: 0, total: 0 });
            return;
        }

        // Emit initial "art" progress.
        let _ = app2.emit("video:scan_progress", VideoScanProgressPayload { phase: "art".into(), done: 0, total });
        let mut last_emit = std::time::Instant::now();

        for (i, path_str) in missing.iter().enumerate() {
            if VIDEO_SCAN_CANCELLED.load(std::sync::atomic::Ordering::Relaxed) {
                let _ = app2.emit("video:scan_progress", VideoScanProgressPayload { phase: "cancelled".into(), done: i, total });
                return;
            }

            // Run ffmpeg frame grab (same logic as get_video_thumbnail_blocking).
            let path = PathBuf::from(path_str);
            if let Ok(meta) = std::fs::metadata(&path) {
                let mtime = file_mtime_secs(&meta);
                let size = meta.len();
                let seek = 2.0f64;
                let key = fnv1a_hex(&[&path.to_string_lossy(), &mtime.to_string(), &size.to_string(), &format!("{seek:.0}")]);
                // Double-check — another window may have generated it concurrently.
                let exists: bool = conn.query_row(
                    "SELECT 1 FROM video_thumbs WHERE cache_key = ?",
                    [&key], |_| Ok(true),
                ).unwrap_or(false);
                if !exists {
                    let jpeg = capture_frame_jpeg(&ffmpeg_bin, &path, seek)
                        .or_else(|| capture_frame_jpeg(&ffmpeg_bin, &path, 0.0));
                    if let Some(jpeg) = jpeg {
                        let now = unix_ts();
                        let _ = conn.execute(
                            "INSERT OR REPLACE INTO video_thumbs \
                             (cache_key, source_path, source_mtime, source_size, mime, blob, created_ts, last_used_ts) \
                             VALUES (?1, ?2, ?3, ?4, 'image/jpeg', ?5, ?6, ?6)",
                            rusqlite::params![key, path.to_string_lossy(), mtime, size as i64, jpeg, now],
                        );
                    }
                }
            }

            // Throttled progress emit (every 150ms).
            if last_emit.elapsed() >= std::time::Duration::from_millis(150) {
                last_emit = std::time::Instant::now();
                let _ = app2.emit("video:scan_progress", VideoScanProgressPayload {
                    phase: "art".into(),
                    done: i + 1,
                    total,
                });
            }
        }

        let _ = app2.emit("video:scan_progress", VideoScanProgressPayload { phase: "done".into(), done: total, total });

        // LRU sweep to stay within the thumbnail budget.
        sweep_video_thumbs(&conn);
    })
    .await
    .map_err(|e| log::warn!("video_generate_missing_thumbnails join error: {e}"))
    .ok();

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_extract_path_from_uri() {
        let uri_str = "http://video.localhost/C%3A%2FUsers%2FAmpere%2FVideos%2Ftest%20video.mp4";
        let uri: tauri::http::Uri = uri_str.parse().unwrap();
        let path = extract_path_from_uri(&uri);
        assert_eq!(path.to_string_lossy().replace('\\', "/"), "C:/Users/Ampere/Videos/test video.mp4");
    }

    #[test]
    fn test_query_free_disk_space() {
        let temp = std::env::temp_dir();
        #[cfg(windows)]
        {
            let free = query_free_disk_space(&temp);
            assert!(free.is_some(), "free disk space must be queryable on Windows temp dir");
            assert!(free.unwrap() > 0, "free space must be > 0 bytes");
        }
    }

    #[test]
    fn test_decode_uri_path_cyrillic() {
        let raw = "/C%3A/Videos/%D0%A4%D0%B8%D0%BB%D1%8C%D0%BC%202026.mp4";
        let decoded = decode_uri_path(raw);
        assert_eq!(decoded, "/C:/Videos/Фильм 2026.mp4");
    }

    #[test]
    fn test_decode_uri_path_literal_percent_not_double_decoded() {
        // A filename containing a literal "%" must survive a single decode
        // pass unmangled — decoding twice used to corrupt this.
        let raw = "50%25%20off.mp4"; // "50% off.mp4" encoded once
        let decoded = decode_uri_path(raw);
        assert_eq!(decoded, "50% off.mp4");
    }

    #[test]
    fn test_compute_cache_key_distinct() {
        let p = Path::new("C:/Videos/test.mkv");
        let k1 = compute_cache_key(p, 1000, 500, 0, "remux");
        let k2 = compute_cache_key(p, 1000, 500, 0, "transcode");
        let k3 = compute_cache_key(p, 1001, 500, 0, "remux"); // mtime changed
        assert_ne!(k1, k2);
        assert_ne!(k1, k3);
    }

    #[test]
    fn test_compute_cache_key_same_regardless_of_path_separator() {
        // Regression test: the streaming handler decodes a forward-slash
        // path from the URI (the frontend replaces `\` with `/` before
        // encoding it), while `video_transcode_status` hashes the raw
        // Windows path straight from frontend state (backslashes) — both
        // MUST produce the same key for the same real file, or the status
        // poll can never see a job the streaming handler actually finished.
        let forward = Path::new("E:/Users/Ampere/Videos/clip.mp4");
        let backslash = Path::new("E:\\Users\\Ampere\\Videos\\clip.mp4");
        let k1 = compute_cache_key(forward, 1000, 500, 0, "transcode_hw");
        let k2 = compute_cache_key(backslash, 1000, 500, 0, "transcode_hw");
        assert_eq!(k1, k2, "cache key must not depend on path separator style");
    }

    #[test]
    fn test_probe_video_info_sample() {
        tauri::async_runtime::block_on(async {
            let sample = Path::new("target/test_sample.mkv");
            if sample.exists() {
                let res = probe_video_info("target/test_sample.mkv".to_string()).await;
                assert!(res.is_ok());
                let info = res.unwrap();
                assert!(info.probe_ok);
                assert!(info.needs_remux, "test_sample.mkv must require remux");
                assert!(info.needs_transcode, "yuv444p video must require transcode for Chromium");
            }
        });
    }

    #[test]
    fn test_probe_user_hevc_video() {
        tauri::async_runtime::block_on(async {
            let path_str = "E:\\Users\\Ampere\\Videos\\2026-09-15 05-37-41.mp4";
            if Path::new(path_str).exists() {
                let res = probe_video_info(path_str.to_string()).await;
                assert!(res.is_ok());
                let info = res.unwrap();
                assert_eq!(info.video_codec, "hevc");
                // "Safe" HEVC (Main profile, 8-bit 4:2:0) now plays natively,
                // same as H.264 — see `is_safe_video`'s comment for why the
                // earlier always-transcode rule was reverted.
                let profile = info.video_profile.to_lowercase();
                let pf = info.pix_fmt.to_lowercase();
                let is_safe = (profile.is_empty() || profile == "main") && (pf.is_empty() || pf == "yuv420p" || pf == "yuvj420p");
                assert_eq!(info.needs_transcode, !is_safe, "needs_transcode should match is_safe_video's HEVC branch for this file's actual profile/pix_fmt");
            }
        });
    }

    #[test]
    fn test_stream_user_hevc_video_yields_real_content_length() {
        // Uses a throwaway in-memory pool + real Tauri app builder is overkill
        // for a unit test; this exercises the encode path directly instead,
        // which is what actually changed (complete-file output, no more
        // indeterminate `Content-Range: .../*`).
        let path_str = "E:\\Users\\Ampere\\Videos\\2026-09-15 05-37-41.mp4";
        if Path::new(path_str).exists() {
            let manager = r2d2_sqlite::SqliteConnectionManager::memory();
            let pool = r2d2::Pool::builder().max_size(1).build(manager).unwrap();
            let mut conn = pool.get().unwrap();
            crate::library::migrations::run(&mut conn).unwrap();

            let source = Path::new(path_str);
            let remux_dir = std::env::temp_dir().join("wavedrift_test_video_cache");
            let _ = std::fs::create_dir_all(&remux_dir);
            let out_final = remux_dir.join("test_out.mp4");
            let out_part = remux_dir.join("test_out.part");
            let _ = std::fs::remove_file(&out_final);

            let ok = run_job_to_completion(&conn, "test_key", source, &out_final, &out_part, 0, "", true, true, Some(2), std::time::Duration::from_secs(60));
            assert!(ok, "head-clip transcode must complete");
            let len = std::fs::metadata(&out_final).map(|m| m.len()).unwrap_or(0);
            assert!(len > 1024, "output must be a real, complete file with actual bytes");
            let _ = std::fs::remove_file(&out_final);
        }
    }

    #[test]
    fn test_thumbnail_user_hevc_video() {
        let path_str = "E:\\Users\\Ampere\\Videos\\2026-09-15 05-37-41.mp4";
        if Path::new(path_str).exists() {
            if let Some(ffmpeg_bin) = crate::audio::ffmpeg::resolve_ffmpeg() {
                let jpeg = capture_frame_jpeg(&ffmpeg_bin, Path::new(path_str), 1.0);
                assert!(jpeg.is_some());
                assert!(jpeg.unwrap().len() > 100);
            }
        }
    }

    #[test]
    fn test_primary_window_building_cas_guard_stress_100_threads() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use std::sync::Arc;

        // Reset state before starting test
        PRIMARY_WINDOW_BUILDING.store(false, Ordering::SeqCst);

        let acquired_count = Arc::new(AtomicUsize::new(0));
        let rejected_count = Arc::new(AtomicUsize::new(0));
        let barrier = Arc::new(std::sync::Barrier::new(100));
        let mut handles = Vec::new();

        for _ in 0..100 {
            let ac = Arc::clone(&acquired_count);
            let rc = Arc::clone(&rejected_count);
            let b = Arc::clone(&barrier);

            handles.push(std::thread::spawn(move || {
                b.wait(); // Synchronize all 100 threads to race simultaneously
                if PRIMARY_WINDOW_BUILDING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok() {
                    ac.fetch_add(1, Ordering::SeqCst);
                    // Hold the "window building" flag until every other
                    // thread has made its CAS attempt. A fixed 50ms sleep
                    // here made `acquired == 1` flaky: any thread the OS
                    // scheduler happened to run after the release would
                    // legitimately acquire the flag a second time. Waiting
                    // on the losers' counter keeps the strict one-winner
                    // assertion deterministic under any scheduling.
                    while rc.load(Ordering::SeqCst) < 99 {
                        std::thread::sleep(std::time::Duration::from_millis(1));
                    }
                    PRIMARY_WINDOW_BUILDING.store(false, Ordering::SeqCst);
                } else {
                    rc.fetch_add(1, Ordering::SeqCst);
                }
            }));
        }

        for h in handles {
            h.join().unwrap();
        }

        // Exactly 1 thread must have acquired the build lock during the concurrent spike,
        // and 99 must have been rejected without race or duplicate builds.
        assert_eq!(acquired_count.load(Ordering::SeqCst), 1, "Exactly 1 thread must acquire the build lock");
        assert_eq!(rejected_count.load(Ordering::SeqCst), 99, "99 threads must be cleanly rejected");
        assert_eq!(PRIMARY_WINDOW_BUILDING.load(Ordering::SeqCst), false, "Lock must be released after guard drops");

        // Verify that after release, a subsequent call can acquire immediately
        assert!(PRIMARY_WINDOW_BUILDING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok());
        PRIMARY_WINDOW_BUILDING.store(false, Ordering::SeqCst);
    }

    #[test]
    fn test_multi_window_seq_labels_unique_under_concurrency() {
        use std::sync::Arc;

        let start = MULTI_WINDOW_SEQ.load(std::sync::atomic::Ordering::Relaxed);
        let barrier = Arc::new(std::sync::Barrier::new(50));
        let mut handles = Vec::new();
        for _ in 0..50 {
            let b = Arc::clone(&barrier);
            handles.push(std::thread::spawn(move || {
                b.wait();
                MULTI_WINDOW_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
            }));
        }
        let mut labels: Vec<u64> = handles.into_iter().map(|h| h.join().unwrap()).collect();
        labels.sort_unstable();
        labels.dedup();
        assert_eq!(labels.len(), 50, "all 50 concurrently-generated label sequence numbers must be unique");
        assert!(MULTI_WINDOW_SEQ.load(std::sync::atomic::Ordering::Relaxed) >= start + 50);
    }

    #[test]
    fn test_url_query_window_video_resolution() {
        let mut u1 = tauri::Url::parse("http://localhost:1420").unwrap();
        u1.set_query(Some("window=video"));
        assert_eq!(u1.as_str(), "http://localhost:1420/?window=video");

        let mut u2 = tauri::Url::parse("http://localhost:1420/").unwrap();
        u2.set_query(Some("window=video"));
        assert_eq!(u2.as_str(), "http://localhost:1420/?window=video");

        let mut u3 = tauri::Url::parse("http://127.0.0.1:5173/subpath").unwrap();
        u3.set_query(Some("window=video"));
        assert_eq!(u3.as_str(), "http://127.0.0.1:5173/subpath?window=video");
    }

    #[test]
    fn test_pending_open_paths_stash_and_drain() {
        let test_paths = vec!["C:\\video1.mp4".to_string(), "C:\\video2.mkv".to_string()];
        
        {
            let mut lock = PENDING_OPEN_PATHS.lock().unwrap();
            lock.clear();
            lock.extend(test_paths.clone());
        }

        let drained: Vec<String> = {
            let mut lock = PENDING_OPEN_PATHS.lock().unwrap();
            lock.drain(..).collect()
        };

        assert_eq!(drained, test_paths);

        // Subsequent drain must be empty
        let empty_drain: Vec<String> = {
            let mut lock = PENDING_OPEN_PATHS.lock().unwrap();
            lock.drain(..).collect()
        };
        assert!(empty_drain.is_empty());
    }

    #[test]
    fn test_scan_dir_recursive_with_excluded_extensions() {
        let temp_dir = std::env::temp_dir().join(format!("wd_test_video_scan_{}", std::process::id()));
        let _ = std::fs::create_dir_all(&temp_dir);

        let file_mp4 = temp_dir.join("movie.mp4");
        let file_ts = temp_dir.join("recording.ts");
        let file_vob = temp_dir.join("dvd.vob");
        let file_3gp = temp_dir.join("old_phone.3gp");
        let file_txt = temp_dir.join("notes.txt");

        std::fs::write(&file_mp4, b"test mp4").unwrap();
        std::fs::write(&file_ts, b"test ts").unwrap();
        std::fs::write(&file_vob, b"test vob").unwrap();
        std::fs::write(&file_3gp, b"test 3gp").unwrap();
        std::fs::write(&file_txt, b"test txt").unwrap();

        // 1. Scan with NO exclusions -> must find all 4 video files (.mp4, .ts, .vob, .3gp) and ignore .txt
        let mut results_all = Vec::new();
        let mut visited = std::collections::HashSet::new();
        let mut file_cap = 100;
        let empty_excluded = std::collections::HashSet::new();

        scan_dir_recursive(&temp_dir, &mut results_all, 4, &mut visited, &mut file_cap, &empty_excluded);
        assert_eq!(results_all.len(), 4, "Without exclusions, all 4 video files must be scanned");

        // 2. Scan with exclusions (.ts, .vob, .3gp) -> must ONLY find movie.mp4
        let mut results_filtered = Vec::new();
        let mut visited2 = std::collections::HashSet::new();
        let mut file_cap2 = 100;
        let mut excluded = std::collections::HashSet::new();
        excluded.insert("ts".to_string());
        excluded.insert("vob".to_string());
        excluded.insert("3gp".to_string());

        scan_dir_recursive(&temp_dir, &mut results_filtered, 4, &mut visited2, &mut file_cap2, &excluded);
        assert_eq!(results_filtered.len(), 1, "Excluded extensions must be skipped");
        assert_eq!(results_filtered[0].ext, "mp4");
        assert_eq!(results_filtered[0].name, "movie.mp4");

        // Cleanup
        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_ram_video_cache_insert_and_clear() {
        let key = "test_video_ram_key";
        let fake_data = vec![0x12, 0x34, 0x56, 0x78];
        let entry = Arc::new(RamVideoEntry {
            data: fake_data.clone(),
            mime_type: "video/mp4".to_string(),
            created_at: std::time::Instant::now(),
            duration_secs: 30,
            size_bytes: fake_data.len(),
        });

        {
            let mut cache = RAM_VIDEO_CACHE.lock().unwrap();
            cache.insert(key.to_string(), entry);
            assert!(cache.contains_key(key));
            assert_eq!(cache.get(key).unwrap().data, fake_data);
        }

        let freed = video_clear_ram_cache().unwrap();
        assert!(freed >= fake_data.len());
        {
            let cache = RAM_VIDEO_CACHE.lock().unwrap();
            assert!(!cache.contains_key(key));
        }
    }

    #[test]
    fn test_serve_memory_slice_range_and_partial() {
        let data: Vec<u8> = (0..100).collect();
        let mime = "video/mp4";

        // 1. Initial chunk request without Range
        let req_init = tauri::http::Request::builder()
            .uri("http://video.localhost/test.mp4")
            .body(Vec::new())
            .unwrap();
        let resp_init = serve_memory_slice(&data, mime, &req_init);
        assert_eq!(resp_init.status(), tauri::http::StatusCode::OK);
        assert_eq!(resp_init.body().len(), 100);

        // 2. Range request: bytes=10-19
        let req_range = tauri::http::Request::builder()
            .uri("http://video.localhost/test.mp4")
            .header("Range", "bytes=10-19")
            .body(Vec::new())
            .unwrap();
        let resp_range = serve_memory_slice(&data, mime, &req_range);
        assert_eq!(resp_range.status(), tauri::http::StatusCode::PARTIAL_CONTENT);
        assert_eq!(resp_range.headers().get("Content-Range").unwrap(), "bytes 10-19/100");
        assert_eq!(resp_range.headers().get("Content-Length").unwrap(), "10");
        assert_eq!(resp_range.body(), &(10..20).collect::<Vec<u8>>());
    }
}

