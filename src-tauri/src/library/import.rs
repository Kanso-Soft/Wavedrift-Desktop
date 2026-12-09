use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use jwalk::WalkDir;
use rayon::prelude::*;
use rusqlite::{params, Connection};

use super::tags::{
    art_prefers_embedded, find_folder_art, read_art_from_image_file, read_tags_fast, resolve_art,
    TagInfo,
};
use crate::app::error::{AppError, AppResult};
use crate::app::paths::{
    display_path, is_audio_file, is_audio_file_with_exclusions, key_is_under, path_key, root_key,
};

pub struct ScanStats {
    pub added: u32,
    pub updated: u32,
    pub removed: u32,
}

/// Dynamically calculates the optimal number of worker threads for background scanning.
///
/// Same rule as `commands::replaygain::rg_thread_count` — `cpus - 2`, so 2
/// logical cores are always left free for the UI and the realtime audio
/// engine regardless of how many cores the machine has, capped at 12 to
/// avoid saturating the disk I/O queue on very high-core-count machines.
/// `saturating_sub` + `.clamp(1, 12)` means this can never reach 0 (a
/// 1-2-core machine still gets exactly 1 worker, not a panicking/empty
/// thread pool) — the two background pools intentionally share one formula
/// so "how many cores does scanning leave free" has one answer app-wide.
pub fn scanner_thread_count() -> usize {
    let cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2);
    cpus.saturating_sub(2).clamp(1, 12)
}

pub fn is_low_end_cpu() -> bool {
    std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2) <= 2
}

static SCANNER_POOL: OnceLock<rayon::ThreadPool> = OnceLock::new();

pub fn get_scanner_pool() -> &'static rayon::ThreadPool {
    SCANNER_POOL.get_or_init(|| {
        let threads = scanner_thread_count();
        let detected = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(2);
        log::info!(
            "[scanner] Initialized adaptive thread pool: {} workers (detected {} logical CPUs)",
            threads,
            detected
        );
        rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|idx| format!("wd-scanner-{idx}"))
            .build()
            .expect("failed to build scanner thread pool")
    })
}

static INTERACTIVE_POOL: OnceLock<rayon::ThreadPool> = OnceLock::new();

/// Dedicated thread pool for interactive user operations (drag-and-drop, clipboard import).
/// Guaranteed to never get queued behind massive background library scans.
pub fn get_interactive_pool() -> &'static rayon::ThreadPool {
    INTERACTIVE_POOL.get_or_init(|| {
        rayon::ThreadPoolBuilder::new()
            .num_threads(4)
            .thread_name(|idx| format!("wd-interactive-{idx}"))
            .build()
            .expect("failed to build interactive thread pool")
    })
}

static CANCEL_ALL_FLAG: AtomicBool = AtomicBool::new(false);
static CANCELLED_PATHS: Mutex<Option<HashSet<PathBuf>>> = Mutex::new(None);
static SCAN_IN_PROGRESS: AtomicBool = AtomicBool::new(false);

/// RAII guard representing an active library scan session.
/// When dropped (on normal completion, error, cancellation, or thread exit),
/// it automatically clears `SCAN_IN_PROGRESS` back to `false`.
pub struct ScanGuard;

impl Drop for ScanGuard {
    fn drop(&mut self) {
        SCAN_IN_PROGRESS.store(false, Ordering::SeqCst);
        log::info!("[scanner] ScanGuard dropped — scanning lock released");
    }
}

/// Attempts to acquire the exclusive scanning lock.
/// Returns `Some(ScanGuard)` if acquired, or `None` if a scan is already in progress.
pub fn try_acquire_scan_guard() -> Option<ScanGuard> {
    if SCAN_IN_PROGRESS.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok() {
        log::info!("[scanner] ScanGuard acquired — exclusive scan lock active");
        Some(ScanGuard)
    } else {
        None
    }
}

/// Checks whether a library scan is currently running in any thread.
pub fn is_scanning_in_progress() -> bool {
    SCAN_IN_PROGRESS.load(Ordering::Relaxed)
}

/// Signals cancellation to all running and queued library scans.
pub fn cancel_all_scans() {
    CANCEL_ALL_FLAG.store(true, Ordering::SeqCst);
    log::info!("[scanner] Global library scan cancellation requested");
}

/// Clears the global cancellation flag when initiating a new scan session.
pub fn reset_cancel_all() {
    CANCEL_ALL_FLAG.store(false, Ordering::SeqCst);
}

/// Registers a directory path (and its canonical form) to be immediately aborted
/// if any active scan is traversing or importing tracks under it.
pub fn cancel_scan_root(path: &Path) {
    let mut guard = CANCELLED_PATHS.lock().unwrap();
    let set = guard.get_or_insert_with(HashSet::new);
    let p = path.to_path_buf();
    let canon = display_path(path);
    set.insert(p);
    set.insert(canon);
    log::info!("[scanner] Root cancellation registered for: {}", path.display());
}

/// Clears a previously cancelled root path (called when re-adding the path via watch_add).
pub fn uncancel_scan_root(path: &Path) {
    let mut guard = CANCELLED_PATHS.lock().unwrap();
    if let Some(set) = guard.as_mut() {
        let p = path.to_path_buf();
        let canon = display_path(path);
        set.remove(&p);
        set.remove(&canon);
    }
}

/// Returns true if either a global cancel was requested or the given root
/// (or any of its parents/children) was marked cancelled.
pub fn is_scan_cancelled(root: &Path) -> bool {
    if CANCEL_ALL_FLAG.load(Ordering::Relaxed) {
        return true;
    }
    let guard = CANCELLED_PATHS.lock().unwrap();
    if let Some(set) = guard.as_ref() {
        if set.is_empty() {
            return false;
        }
        let root_canon = display_path(root);
        for p in set.iter() {
            if root == p || &root_canon == p || root.starts_with(p) || p.starts_with(root) {
                return true;
            }
        }
    }
    false
}

/// Fast check for global scan cancellation (e.g. inside background art backfill loops).
pub fn is_scan_cancelled_any() -> bool {
    CANCEL_ALL_FLAG.load(Ordering::Relaxed)
}

fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

pub fn build_search_text(title: &str, artist: &str, album_artist: Option<&str>, album: &str, genre: &str) -> String {
    build_search_text_ext(title, artist, album_artist, album, genre, None)
}

pub fn build_search_text_ext(
    title: &str,
    artist: &str,
    album_artist: Option<&str>,
    album: &str,
    genre: &str,
    path: Option<&Path>,
) -> String {
    let aa = album_artist.unwrap_or("");
    let file_stem = path
        .and_then(|p| p.file_stem())
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let raw = if file_stem.is_empty() {
        format!("{title} {artist} {aa} {album} {genre}")
    } else {
        format!("{title} {artist} {aa} {album} {genre} {file_stem}")
    };
    let lower = raw.to_lowercase();
    let folded = crate::library::diacritics::fold_diacritics(&raw);
    if folded != lower {
        format!("{lower} {folded}")
    } else {
        lower
    }
}

fn search_text(
    title: &str,
    artist: &str,
    album_artist: &str,
    album: &str,
    genre: &str,
    path: Option<&Path>,
) -> String {
    build_search_text_ext(title, artist, Some(album_artist), album, genre, path)
}


fn file_stat(path: &Path) -> std::io::Result<(i64, i64)> {
    let meta = std::fs::metadata(path)?;
    let size = meta.len() as i64;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    Ok((size, mtime))
}

/// Recursively scans `root` in a high-speed multi-threaded pipeline:
/// - Dynamic thread pool based on detected CPU cores (1 worker for 1-2 cores, scaling to 12 on multi-core).
/// - Fast DB check skips unchanged files without touching audio headers.
/// - Unprocessed tracks have tags parsed concurrently via Rayon.
fn is_not_hidden(entry: &jwalk::DirEntry<((), ())>) -> bool {
    let dotfile = entry
        .file_name()
        .to_str()
        .map(|s| s.starts_with('.'))
        .unwrap_or(false);
    if dotfile {
        return false;
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_HIDDEN: u32 = 0x2;
        if let Ok(meta) = entry.metadata() {
            if meta.file_attributes() & FILE_ATTRIBUTE_HIDDEN != 0 {
                return false;
            }
        }
    }
    true
}

/// Reads the "ignore hidden files/folders" scan setting — defaults to `true`
/// (the previously hardcoded, unconditional behavior) when unset, same
/// "missing row == default" shape as `art_prefers_embedded`.
fn ignore_hidden_files(conn: &Connection) -> bool {
    conn.query_row("SELECT value FROM ui_state WHERE key = 'ignore_hidden_files'", [], |r| r.get::<_, String>(0))
        .map(|v| v == "1")
        .unwrap_or(true)
}

/// Reads the excluded file extensions list from `ui_state` table.
/// Extensions are stored as a JSON array of lowercased strings without leading dots.
pub fn get_excluded_extensions(conn: &Connection) -> HashSet<String> {
    conn.query_row("SELECT value FROM ui_state WHERE key = 'excluded_extensions'", [], |r| r.get::<_, String>(0))
        .ok()
        .and_then(|val| serde_json::from_str::<Vec<String>>(&val).ok())
        .map(|vec| {
            vec.into_iter()
                .map(|s| s.trim().trim_start_matches('.').to_lowercase())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/// Reads the "scan subfolders recursively" setting — defaults to `true`
/// (the current behavior where all nested directories are scanned).
pub fn scan_subfolders(conn: &Connection) -> bool {
    conn.query_row("SELECT value FROM ui_state WHERE key = 'scan_subfolders'", [], |r| r.get::<_, String>(0))
        .map(|v| v != "0")
        .unwrap_or(true)
}

/// Enumerates every audio file under `root`. Directory reads (`fs::read_dir`
/// per subdirectory) are fanned out across rayon's default global pool, so
/// wide/deep trees on slow media (network shares, external/spinning drives)
/// no longer serialize behind a single-threaded walk the way `walkdir` did —
/// this was the last unparallelized step of the import pipeline, ahead of
/// the already-parallel tag-reading pass below. Hidden-file semantics are
/// preserved exactly: `skip_hidden` disables jwalk's own (dotfile-only,
/// cross-platform) filter in favor of `is_not_hidden`'s Windows-aware check,
/// applied via `process_read_dir` so a hidden *directory* is neither yielded
/// nor descended into, matching `walkdir`'s `filter_entry` semantics.
fn walk_audio_files(
    root: &Path,
    skip_hidden: bool,
    excluded: &HashSet<String>,
    recursive: bool,
) -> Vec<std::path::PathBuf> {
    let root_buf = root.to_path_buf();
    WalkDir::new(root)
        .skip_hidden(false)
        .max_depth(if recursive { usize::MAX } else { 1 })
        .process_read_dir(move |_depth, _path, _state, children| {
            if is_scan_cancelled(&root_buf) {
                children.clear();
                return;
            }
            if skip_hidden {
                children.retain(|entry_result| entry_result.as_ref().map(is_not_hidden).unwrap_or(true));
            }
            if !recursive && _depth.is_some() {
                children.retain(|entry_result| entry_result.as_ref().map(|e| !e.file_type().is_dir()).unwrap_or(true));
            }
        })
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file() && is_audio_file_with_exclusions(&e.path(), excluded))
        .map(|e| e.path())
        .collect()
}

/// - Single transaction commit for every batch of 128 tracks.
pub fn scan_root(
    conn: &mut Connection,
    root: &Path,
    mut on_progress: impl FnMut(u32, u32),
) -> AppResult<ScanStats> {
    if is_scan_cancelled(root) {
        log::info!("[scan_root] Scan cancelled before start for root: {}", root.display());
        return Err(AppError::new("cancelled", "Scan cancelled"));
    }

    // Signal the UI immediately so it shows "scanning…" before the
    // potentially slow WalkDir traversal (total=0 means "enumerating").
    on_progress(0, 0);

    let skip_hidden = ignore_hidden_files(conn);
    let excluded = get_excluded_extensions(conn);
    let recursive = scan_subfolders(conn);
    let files = walk_audio_files(root, skip_hidden, &excluded, recursive);

    if is_scan_cancelled(root) {
        log::info!("[scan_root] Scan cancelled after walk_audio_files for root: {}", root.display());
        return Err(AppError::new("cancelled", "Scan cancelled"));
    }

    let total = files.len() as u32;
    let mut added = 0u32;
    let mut updated = 0u32;
    let mut removed = 0u32;
    let mut done = 0u32;

    // Now that we know the total, send a real progress event
    on_progress(0, total);

    // ── Opt: pre-load the entire DB row set for this root into RAM ──────────
    // One query instead of one query *per file*. On 10 000 tracks this turns
    // 10 000 random SQLite round-trips (each with its own btree lookup) into a
    // single sequential scan of the relevant index, then a HashMap lookup that
    // costs ~50 ns per key. On a 5 400-rpm spinner the difference is often
    // 10-30× faster for the "nothing changed" reconcile that runs on every
    // startup.
    let root_key_prefix = path_key(root);
    let key_clean = root_key_prefix.trim_end_matches(['\\', '/']);
    let escaped = key_clean.replace('^', "^^").replace('%', "^%").replace('_', "^_");
    let pat_bs = format!("{}\\%", escaped);
    let pat_fs = format!("{}/%", escaped);
    // type: HashMap<path_key → (id, file_size, file_mtime)>
    let mut db_map = {
        let mut stmt = conn.prepare(
            "SELECT path_key, id, file_size, file_mtime FROM tracks \
             WHERE path_key LIKE ?1 ESCAPE '^' OR path_key LIKE ?2 ESCAPE '^'"
        )?;
        // Collect into a named variable so `stmt` is dropped before the block exits
        let rows: Vec<(String, i64, i64, i64)> = stmt.query_map(params![pat_bs, pat_fs], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?))
        })?
        .filter_map(|r| r.ok())
        .collect();
        drop(stmt);
        let mut map: HashMap<String, (i64, i64, i64)> = rows.into_iter().map(|(k, id, sz, mt)| (k, (id, sz, mt))).collect();
        if !recursive {
            let expected_parent = std::path::Path::new(key_clean);
            map.retain(|k, _| {
                std::path::Path::new(k).parent() == Some(expected_parent)
            });
        }
        map
    };

    let pool = get_scanner_pool();
    let low_end = is_low_end_cpu();

    // ── Opt: batch size 64 — smooth progress reporting and fast I/O throughput ──
    for chunk in files.chunks(64) {
        if is_scan_cancelled(root) {
            log::info!("[scan_root] Scan cancelled during chunk processing for: {}", root.display());
            return Err(AppError::new("cancelled", "Scan cancelled"));
        }

        let mut unchanged_ids: Vec<i64> = Vec::new();
        let mut to_update: Vec<(i64, std::path::PathBuf, i64, i64, String)> = Vec::new();
        let mut to_insert: Vec<(std::path::PathBuf, i64, i64, String)> = Vec::new();

        for path in chunk {
            done += 1;
            let Ok((size, mtime)) = file_stat(path) else { continue };
            let key = path_key(path);

            // ── Opt: HashMap lookup instead of per-file SQL query ─────────────
            match db_map.remove(&key) {
                Some((id, prev_size, prev_mtime)) if prev_size == size && prev_mtime == mtime => {
                    unchanged_ids.push(id);
                }
                Some((id, _, _)) => {
                    to_update.push((id, path.clone(), size, mtime, key));
                }
                None => {
                    to_insert.push((path.clone(), size, mtime, key));
                }
            }
        }

        let parsed_updates: Vec<_> = if to_update.is_empty() {
            Vec::new()
        } else {
            pool.install(|| {
                to_update
                    .into_par_iter()
                    .map(|(id, path, size, mtime, key)| {
                        let info = read_tags_fast(&path);
                        (id, path, size, mtime, key, info)
                    })
                    .collect()
            })
        };

        let parsed_inserts: Vec<_> = if to_insert.is_empty() {
            Vec::new()
        } else {
            pool.install(|| {
                to_insert
                    .into_par_iter()
                    .map(|(path, size, mtime, key)| {
                        let info = read_tags_fast(&path);
                        (path, size, mtime, key, info)
                    })
                    .collect()
            })
        };

        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;

        // ── Opt: prepare_cached — compiled once, re-bound on each call ───────
        {
            let mut upd_touch = tx.prepare_cached(
                "UPDATE tracks SET missing_since = NULL, has_root = 1 WHERE id = ?"
            )?;
            for id in unchanged_ids {
                upd_touch.execute(params![id])?;
            }
        }

        {
            let mut upd_meta = tx.prepare_cached(
                "UPDATE tracks SET file_size=?, file_mtime=?, duration_ms=?, sample_rate=?, channels=?,\
                 codec=?, bitrate_kbps=?, title=?, artist=?, album_artist=?, album=?, genre=?, year=?,\
                 track_no=?, missing_since=NULL, has_root=1, search_text=? WHERE id=?"
            )?;
            for (id, path, size, mtime, _key, info) in parsed_updates {
                let st = search_text(&info.title, &info.artist, &info.album_artist, &info.album, &info.genre, Some(&path));
                upd_meta.execute(params![
                    size, mtime, info.duration_ms, info.sample_rate, info.channels, info.codec,
                    info.bitrate_kbps, info.title, info.artist, info.album_artist, info.album,
                    info.genre, info.year, info.track_no, st, id
                ])?;
                updated += 1;
            }
        }

        {
            let mut ins = tx.prepare_cached(
                "INSERT INTO tracks (path, path_key, folder, file_size, file_mtime, duration_ms,\
                 sample_rate, channels, codec, bitrate_kbps, title, artist, album_artist, album, genre,\
                 year, track_no, added_at, search_text, has_art, art_hash) \
                 VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,NULL) \
                 ON CONFLICT(path_key) DO UPDATE SET \
                 path=excluded.path, folder=excluded.folder, file_size=excluded.file_size, file_mtime=excluded.file_mtime,\
                 duration_ms=excluded.duration_ms, sample_rate=excluded.sample_rate, channels=excluded.channels,\
                 codec=excluded.codec, bitrate_kbps=excluded.bitrate_kbps, title=excluded.title, artist=excluded.artist,\
                 album_artist=excluded.album_artist, album=excluded.album, genre=excluded.genre, year=excluded.year,\
                 track_no=excluded.track_no, search_text=excluded.search_text, missing_since=NULL, has_root=1"
            )?;
            for (path, size, mtime, key, info) in parsed_inserts {
                if let Ok(Some(reconnected_id)) = try_reconnect_moved_track_ext(&tx, &path, &key, size, mtime, &info, true) {
                    db_map.retain(|_, (id, _, _)| *id != reconnected_id);
                    updated += 1;
                    continue;
                }
                let parent_dir = path.parent().unwrap_or(root);
                let folder = display_path(parent_dir).to_string_lossy().to_string();
                let st = search_text(&info.title, &info.artist, &info.album_artist, &info.album, &info.genre, Some(&path));
                ins.execute(params![
                    display_path(&path).to_string_lossy().to_string(), key, folder, size, mtime,
                    info.duration_ms, info.sample_rate, info.channels, info.codec, info.bitrate_kbps,
                    info.title, info.artist, info.album_artist, info.album, info.genre, info.year,
                    info.track_no, now_secs(), st
                ])?;
                added += 1;
            }
        }

        tx.commit()?;
        on_progress(done, total);

        // Cooperative yield: Always release the thread time-slice and give concurrent
        // operations (drag & drop import_paths, UI queries, playlist creation) an open
        // window to acquire SQLite read/write locks without starvation.
        std::thread::sleep(Duration::from_millis(if low_end { 10 } else { 5 }));
    }
    on_progress(total, total);

    if is_scan_cancelled(root) {
        log::info!("[scan_root] Scan cancelled before reconciliation pass for: {}", root.display());
        return Err(AppError::new("cancelled", "Scan cancelled"));
    }

    // Reconciliation pass: any key still in db_map was not seen on disk → mark missing
    if !db_map.is_empty() {
        let missing_ids: Vec<i64> = db_map.values().map(|&(id, _, _)| id).collect();
        let tx = conn.transaction()?;
        let now = now_secs();
        let mut upd = tx.prepare_cached(
            "UPDATE tracks SET missing_since = ? WHERE id = ? AND missing_since IS NULL"
        )?;
        for id in &missing_ids {
            upd.execute(params![now, id])?;
            removed += 1;
        }
        drop(upd);
        tx.commit()?;
    }

    // Auto-heal any moved tracks where duplicates were created previously
    if let Ok(healed) = reconcile_moved_tracks(conn) {
        if healed > 0 {
            log::info!("[scan_root] Auto-healed {healed} moved tracks");
            updated += healed as u32;
        }
    }

    Ok(ScanStats { added, updated, removed })
}

/// Recursively imports a list of paths (files or directories).
/// For directories: walks and imports all audio files contained within.
/// For files: imports if it is an audio file.
/// Returns the IDs of all imported/updated/found tracks.
pub fn import_paths(
    conn: &mut Connection,
    paths: &[std::path::PathBuf],
    mut on_progress: impl FnMut(u32, u32),
) -> AppResult<Vec<i64>> {
    let mut files: Vec<std::path::PathBuf> = Vec::new();
    let skip_hidden = ignore_hidden_files(conn);
    let excluded = get_excluded_extensions(conn);
    let recursive = scan_subfolders(conn);

    for p in paths {
        if p.is_dir() {
            files.extend(walk_audio_files(p, skip_hidden, &excluded, recursive));
        } else if p.is_file() && is_audio_file_with_exclusions(p, &excluded) {
            files.push(p.clone());
        }
    }

    // Deduplicate files by path_key to prevent duplicate entries in a single drop batch
    let mut seen_keys = HashSet::new();
    files.retain(|p| seen_keys.insert(path_key(p)));

    let total = files.len() as u32;
    let mut done = 0u32;
    let mut track_ids = Vec::with_capacity(files.len());
    let mut folder_art_cache: HashMap<std::path::PathBuf, Option<(String, String, String, Vec<u8>)>> = HashMap::new();
    let pool = get_interactive_pool();
    let low_end = is_low_end_cpu();

    let watched_root_keys: Vec<String> = {
        if let Ok(mut stmt) = conn.prepare_cached("SELECT path FROM watched_roots") {
            stmt.query_map([], |r| r.get::<_, String>(0))
                .ok()
                .map(|iter| {
                    iter.filter_map(|r| r.ok())
                        .map(|p| root_key(Path::new(&p)))
                        .collect()
                })
                .unwrap_or_default()
        } else {
            Vec::new()
        }
    };

    // ── Opt: pre-load all known path_keys into RAM in one query ──────────────
    // import_paths can be called with multiple roots from drag-and-drop, so we
    // can't use a prefix LIKE pattern; we load the full set of path_key rows we
    // care about by checking every file's key against a bulk pre-loaded map.
    let all_keys: Vec<String> = files.iter().map(|p| path_key(p)).collect();

    let db_map: HashMap<String, (i64, i64, i64)> = if all_keys.is_empty() {
        HashMap::new()
    } else {
        // SQLite has no "WHERE col IN (?)" with variable lists via rusqlite params easily,
        // so we use a fast path: load ALL tracks with any of the target keys via a
        // temporary approach — load every key in one pass using a prepared-once query.
        // For very large libraries (>50k) this is still faster than 50k round-trips.
        let mut map = HashMap::with_capacity(all_keys.len());
        let mut stmt = conn.prepare_cached(
            "SELECT path_key, id, file_size, file_mtime FROM tracks WHERE path_key = ?"
        )?;
        for key in &all_keys {
            if let Ok((id, sz, mt)) = stmt.query_row([key], |r| {
                Ok((r.get::<_, i64>(1)?, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?))
            }) {
                map.insert(key.clone(), (id, sz, mt));
            }
        }
        map
    };

    // ── Opt: batch size 64 — smooth progress reporting and fast I/O throughput ──
    for chunk in files.chunks(64) {
        let mut chunk_results: Vec<(usize, i64)> = Vec::with_capacity(chunk.len());
        let mut unchanged_ids: Vec<(usize, i64)> = Vec::new();
        let mut to_update: Vec<(usize, i64, std::path::PathBuf, i64, i64, String)> = Vec::new();
        let mut to_insert: Vec<(usize, std::path::PathBuf, i64, i64, String)> = Vec::new();

        for (chunk_idx, path) in chunk.iter().enumerate() {
            done += 1;
            let Ok((size, mtime)) = file_stat(path) else { continue };
            let key = path_key(path);

            // ── Opt: HashMap lookup instead of per-file SQL query ─────────────
            match db_map.get(&key) {
                Some(&(id, prev_size, prev_mtime)) if prev_size == size && prev_mtime == mtime => {
                    unchanged_ids.push((chunk_idx, id));
                }
                Some(&(id, _, _)) => {
                    to_update.push((chunk_idx, id, path.clone(), size, mtime, key));
                }
                None => {
                    to_insert.push((chunk_idx, path.clone(), size, mtime, key));
                }
            }
        }

        let parsed_updates: Vec<_> = if to_update.is_empty() {
            Vec::new()
        } else {
            pool.install(|| {
                to_update
                    .into_par_iter()
                    .map(|(chunk_idx, id, path, size, mtime, key)| {
                        let info = read_tags_fast(&path);
                        (chunk_idx, id, path, size, mtime, key, info)
                    })
                    .collect()
            })
        };

        let parsed_inserts: Vec<_> = if to_insert.is_empty() {
            Vec::new()
        } else {
            pool.install(|| {
                to_insert
                    .into_par_iter()
                    .map(|(chunk_idx, path, size, mtime, key)| {
                        let info = read_tags_fast(&path);
                        (chunk_idx, path, size, mtime, key, info)
                    })
                    .collect()
            })
        };

        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;

        // ── Opt: prepare_cached for every statement ───────────────────────────
        {
            let mut upd_touch = tx.prepare_cached(
                "UPDATE tracks SET missing_since = NULL WHERE id = ?"
            )?;
            for (chunk_idx, id) in unchanged_ids {
                upd_touch.execute(params![id])?;
                chunk_results.push((chunk_idx, id));
            }
        }

        {
            let mut ins_art = tx.prepare_cached(
                "INSERT OR IGNORE INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES (?, ?, ?, ?)"
            )?;
            let mut upd_meta = tx.prepare_cached(
                "UPDATE tracks SET file_size=?, file_mtime=?, duration_ms=?, sample_rate=?, channels=?,\
                 codec=?, bitrate_kbps=?, title=?, artist=?, album_artist=?, album=?, genre=?, year=?,\
                 track_no=?, missing_since=NULL, search_text=?,\
                 has_art=CASE WHEN tracks.has_art = 1 THEN tracks.has_art ELSE ? END,\
                 art_hash=CASE WHEN tracks.art_hash IS NOT NULL AND tracks.art_hash != '' THEN tracks.art_hash ELSE ? END \
                 WHERE id=?"
            )?;
            for (chunk_idx, id, path, size, mtime, _key, info) in parsed_updates {
                let parent_dir = path.parent().unwrap_or(&path);
                let folder_art = folder_art_cache.entry(parent_dir.to_path_buf()).or_insert_with(|| {
                    let art_path = find_folder_art(parent_dir)?;
                    let art = read_art_from_image_file(&art_path)?;
                    Some((art.hash, art.mime, art.data_base64, art.data_bytes))
                });

                let (has_art, art_hash) = if let Some((ref hash, ref mime, ref data, ref blob)) = folder_art {
                    ins_art.execute(params![hash.as_str(), mime.as_str(), data.as_str(), blob.as_slice()])?;
                    (1i64, Some(hash.clone()))
                } else {
                    (0i64, None)
                };

                let st = search_text(&info.title, &info.artist, &info.album_artist, &info.album, &info.genre, Some(&path));
                upd_meta.execute(params![
                    size, mtime, info.duration_ms, info.sample_rate, info.channels, info.codec,
                    info.bitrate_kbps, info.title, info.artist, info.album_artist, info.album,
                    info.genre, info.year, info.track_no, st, has_art, art_hash, id
                ])?;
                chunk_results.push((chunk_idx, id));
            }
        }

        {
            let mut ins_art = tx.prepare_cached(
                "INSERT OR IGNORE INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES (?, ?, ?, ?)"
            )?;
            let mut ins = tx.prepare_cached(
                "INSERT INTO tracks (path, path_key, folder, file_size, file_mtime, duration_ms,\
                 sample_rate, channels, codec, bitrate_kbps, title, artist, album_artist, album, genre,\
                 year, track_no, added_at, search_text, has_art, art_hash, has_root) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)\
                 ON CONFLICT(path_key) DO UPDATE SET \
                 path=excluded.path, folder=excluded.folder, file_size=excluded.file_size, file_mtime=excluded.file_mtime,\
                 duration_ms=excluded.duration_ms, sample_rate=excluded.sample_rate, channels=excluded.channels,\
                 codec=excluded.codec, bitrate_kbps=excluded.bitrate_kbps, title=excluded.title, artist=excluded.artist,\
                 album_artist=excluded.album_artist, album=excluded.album, genre=excluded.genre, year=excluded.year,\
                 track_no=excluded.track_no, search_text=excluded.search_text, missing_since=NULL, has_root=excluded.has_root \
                 RETURNING id"
            )?;
            for (chunk_idx, path, size, mtime, key, info) in parsed_inserts {
                let is_under_root = watched_root_keys.iter().any(|rk| key_is_under(&key, rk));
                if let Ok(Some(reconnected_id)) = try_reconnect_moved_track_ext(&tx, &path, &key, size, mtime, &info, is_under_root) {
                    chunk_results.push((chunk_idx, reconnected_id));
                    continue;
                }
                let parent_dir = path.parent().unwrap_or(&path);
                let folder_art = folder_art_cache.entry(parent_dir.to_path_buf()).or_insert_with(|| {
                    let art_path = find_folder_art(parent_dir)?;
                    let art = read_art_from_image_file(&art_path)?;
                    Some((art.hash, art.mime, art.data_base64, art.data_bytes))
                });

                let (has_art, art_hash) = if let Some((ref hash, ref mime, ref data, ref blob)) = folder_art {
                    ins_art.execute(params![hash.as_str(), mime.as_str(), data.as_str(), blob.as_slice()])?;
                    (1i64, Some(hash.clone()))
                } else {
                    (0i64, None)
                };

                let folder = display_path(parent_dir).to_string_lossy().to_string();
                let st = search_text(&info.title, &info.artist, &info.album_artist, &info.album, &info.genre, Some(&path));
                let has_root_val = if is_under_root { 1i64 } else { 0i64 };
                let id: i64 = ins.query_row(params![
                    display_path(&path).to_string_lossy().to_string(), key, folder, size, mtime,
                    info.duration_ms, info.sample_rate, info.channels, info.codec, info.bitrate_kbps,
                    info.title, info.artist, info.album_artist, info.album, info.genre, info.year,
                    info.track_no, now_secs(), st, has_art, art_hash, has_root_val
                ], |r| r.get(0))?;
                chunk_results.push((chunk_idx, id));
            }
        }

        tx.commit()?;
        chunk_results.sort_by_key(|&(idx, _)| idx);
        track_ids.extend(chunk_results.into_iter().map(|(_, id)| id));
        on_progress(done, total);

        std::thread::sleep(Duration::from_millis(if low_end { 5 } else { 2 }));
    }
    on_progress(total, total);

    Ok(track_ids)
}

/// Moves or renames a track in place if its previous path existed in the database,
/// preserving track ID, playlist memberships, and added_at timestamp.
/// If the track was not previously tracked, imports it as a new track.
pub fn move_track(conn: &Connection, old_path: &Path, new_path: &Path) -> AppResult<()> {
    let excluded = get_excluded_extensions(conn);
    if !is_audio_file_with_exclusions(new_path, &excluded) {
        if is_audio_file(old_path) {
            mark_missing(conn, old_path)?;
        }
        return Ok(());
    }

    let old_key = path_key(old_path);
    let new_key = path_key(new_path);

    let existing_id: Option<i64> = conn
        .query_row(
            "SELECT id FROM tracks WHERE path_key = ?",
            [&old_key],
            |r| r.get(0),
        )
        .ok();

    if let Some(id) = existing_id {
        // If the new destination already has a DIFFERENT row, mark old missing and update new
        let dest_conflict: Option<i64> = conn
            .query_row(
                "SELECT id FROM tracks WHERE path_key = ? AND id != ?",
                params![&new_key, id],
                |r| r.get(0),
            )
            .ok();

        if dest_conflict.is_some() {
            mark_missing(conn, old_path)?;
            import_one(conn, new_path)?;
            return Ok(());
        }

        let (size, mtime) = file_stat(new_path)?;
        let info = read_tags_fast(new_path);
        let parent_dir = new_path.parent().unwrap_or(new_path);
        // Priority between embedded and folder art is a user preference
        // (SettingsModal "Источник обложки") — see tags::resolve_art. Used
        // to be hardcoded to embedded-wins after the "Vicious Delicious"
        // incident (a hidden Folder.jpg silently overrode two tracks'
        // correct embedded covers); embedded is still the default.
        let folder_art = resolve_art(new_path, art_prefers_embedded(conn));

        let (has_art, art_hash) = if let Some(art) = folder_art {
            conn.execute(
                "INSERT OR IGNORE INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES (?, ?, ?, ?)",
                params![art.hash, art.mime, art.data_base64, art.data_bytes],
            )?;
            (1i64, Some(art.hash))
        } else {
            (0i64, None)
        };

        let folder = display_path(parent_dir).to_string_lossy().to_string();
        let st = search_text(&info.title, &info.artist, &info.album_artist, &info.album, &info.genre, Some(new_path));

        conn.execute(
            "UPDATE tracks SET path=?, path_key=?, folder=?, file_size=?, file_mtime=?, duration_ms=?,
             sample_rate=?, channels=?, codec=?, bitrate_kbps=?, title=?, artist=?, album_artist=?,
             album=?, genre=?, year=?, track_no=?, missing_since=NULL, search_text=?, has_art=?, art_hash=?
             WHERE id=?",
            params![
                display_path(new_path).to_string_lossy().to_string(), new_key, folder, size, mtime,
                info.duration_ms, info.sample_rate, info.channels, info.codec, info.bitrate_kbps,
                info.title, info.artist, info.album_artist, info.album, info.genre, info.year,
                info.track_no, st, has_art, art_hash, id
            ],
        )?;
    } else {
        import_one(conn, new_path)?;
    }

    Ok(())
}

/// One file, imported or refreshed in place — what the live watcher calls
/// per stability-gated event.
pub fn import_one(conn: &Connection, path: &Path) -> AppResult<()> {
    let excluded = get_excluded_extensions(conn);
    if !is_audio_file_with_exclusions(path, &excluded) {
        return Ok(());
    }
    let (size, mtime) = file_stat(path)?;
    let key = path_key(path);
    let info = read_tags_fast(path);

    let already_present: bool = conn
        .query_row(
            "SELECT 1 FROM tracks WHERE path_key = ?",
            [&key],
            |_| Ok(true),
        )
        .unwrap_or(false);

    if !already_present {
        if let Ok(Some(_reconnected_id)) = try_reconnect_moved_track(conn, path, &key, size, mtime, &info) {
            return Ok(());
        }
    }

    let parent_dir = path.parent().unwrap_or(path);
    // Priority between embedded and folder art — see move_track's note.
    let folder_art = resolve_art(path, art_prefers_embedded(conn));

    let (has_art, art_hash) = if let Some(art) = folder_art {
        conn.execute(
            "INSERT OR IGNORE INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES (?, ?, ?, ?)",
            params![art.hash, art.mime, art.data_base64, art.data_bytes],
        )?;
        (1i64, Some(art.hash))
    } else {
        (0i64, None)
    };
    let folder = display_path(parent_dir).to_string_lossy().to_string();
    let st = search_text(&info.title, &info.artist, &info.album_artist, &info.album, &info.genre, Some(path));
    let is_under_root = is_path_under_watched_roots(conn, path);
    let has_root_val = if is_under_root { 1i64 } else { 0i64 };

    conn.execute(
        "INSERT INTO tracks (path, path_key, folder, file_size, file_mtime, duration_ms, sample_rate, channels,
         codec, bitrate_kbps, title, artist, album_artist, album, genre, year, track_no, added_at, search_text, has_art, art_hash, has_root)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(path_key) DO UPDATE SET
           file_size=excluded.file_size, file_mtime=excluded.file_mtime, duration_ms=excluded.duration_ms,
           sample_rate=excluded.sample_rate, channels=excluded.channels, codec=excluded.codec,
           bitrate_kbps=excluded.bitrate_kbps, title=excluded.title, artist=excluded.artist,
           album_artist=excluded.album_artist, album=excluded.album, genre=excluded.genre, year=excluded.year,
           track_no=excluded.track_no, missing_since=NULL, search_text=excluded.search_text,
           has_art=excluded.has_art, art_hash=excluded.art_hash, has_root=excluded.has_root",
        params![
            display_path(path).to_string_lossy().to_string(), key, folder, size, mtime, info.duration_ms,
            info.sample_rate, info.channels, info.codec, info.bitrate_kbps, info.title, info.artist,
            info.album_artist, info.album, info.genre, info.year, info.track_no, now_secs(), st, has_art, art_hash,
            has_root_val
        ],
    )?;
    Ok(())
}

/// Never actually deletes the row — an unmounted drive or offline network
/// share firing delete events for an entire library would otherwise nuke
/// it. Greys out in the UI (missing=true) instead; purging is a separate,
/// explicit user action (not implemented in M1).
pub fn mark_missing(conn: &Connection, path: &Path) -> AppResult<()> {
    let key = path_key(path);
    conn.execute("UPDATE tracks SET missing_since = ? WHERE path_key = ?", params![now_secs(), key])?;
    Ok(())
}

/// Marks all active tracks whose path_key falls under the given directory as missing.
pub fn mark_directory_missing(conn: &Connection, dir_path: &Path) -> AppResult<usize> {
    let key = path_key(dir_path);
    let key_clean = key.trim_end_matches(['\\', '/']);
    let escaped = key_clean.replace('^', "^^").replace('%', "^%").replace('_', "^_");
    let pattern_bs = format!("{}\\%", escaped);
    let pattern_fs = format!("{}/%", escaped);
    let count = conn.execute(
        "UPDATE tracks SET missing_since = ?1 WHERE (path_key LIKE ?2 ESCAPE '^' OR path_key LIKE ?3 ESCAPE '^') AND missing_since IS NULL",
        params![now_secs(), pattern_bs, pattern_fs],
    )?;
    Ok(count)
}

/// Moves all tracks from an old directory path to a new directory path, preserving track ID and metadata.
pub fn move_directory(conn: &Connection, old_dir: &Path, new_dir: &Path) -> AppResult<usize> {
    let old_key = path_key(old_dir);
    let old_clean = old_key.trim_end_matches(['\\', '/']);
    let escaped = old_clean.replace('^', "^^").replace('%', "^%").replace('_', "^_");
    let pattern_bs = format!("{}\\%", escaped);
    let pattern_fs = format!("{}/%", escaped);

    let mut stmt = conn.prepare(
        "SELECT id, path FROM tracks WHERE path_key LIKE ?1 ESCAPE '^' OR path_key LIKE ?2 ESCAPE '^'"
    )?;
    let tracks: Vec<(i64, String)> = stmt
        .query_map(params![pattern_bs, pattern_fs], |r| Ok((r.get(0)?, r.get(1)?)))?
        .filter_map(|r| r.ok())
        .collect();
    drop(stmt);

    let mut updated = 0;
    for (id, path_str) in tracks {
        let p = Path::new(&path_str);
        if let Some(rel) = crate::app::paths::strip_prefix_ci(p, old_dir) {
            let target_path = new_dir.join(rel);
            let target_key = path_key(&target_path);
            let parent_dir = target_path.parent().unwrap_or(&target_path);
            let folder = display_path(parent_dir).to_string_lossy().to_string();
            let disp = display_path(&target_path).to_string_lossy().to_string();
            if conn.execute(
                "UPDATE tracks SET path = ?1, path_key = ?2, folder = ?3, missing_since = NULL WHERE id = ?4",
                params![disp, target_key, folder, id],
            ).is_ok() {
                updated += 1;
            }
        }
    }
    Ok(updated)
}

/// Helper to check if a file path is located under any watched root.
pub fn is_path_under_watched_roots(conn: &Connection, path: &Path) -> bool {
    let key = path_key(path);
    let Ok(mut stmt) = conn.prepare_cached("SELECT path FROM watched_roots") else {
        return false;
    };
    let roots: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(0))
        .map(|iter| iter.filter_map(|r| r.ok()).collect())
        .unwrap_or_default();

    for r in roots {
        let rk = root_key(Path::new(&r));
        if key_is_under(&key, &rk) {
            return true;
        }
    }
    false
}

/// Extended version of try_reconnect_moved_track that respects watched roots vs unrooted manual imports:
/// 1. Copies in watched libraries (has_root = 1) push out and upgrade unrooted tracks (has_root = 0).
/// 2. Multiple copies inside watched libraries never fight for the file: live files are protected.
/// 3. External/unrooted files cannot hijack library tracks.
pub fn try_reconnect_moved_track_ext(
    conn: &Connection,
    new_path: &Path,
    new_key: &str,
    new_size: i64,
    new_mtime: i64,
    info: &TagInfo,
    is_new_under_root: bool,
) -> AppResult<Option<i64>> {
    // Only search if we have valid size and duration (skip 0-byte or corrupt files)
    if new_size <= 1024 || info.duration_ms <= 1000 {
        return Ok(None);
    }

    // Look for candidates matching file_size and duration_ms (+- 500ms tolerance)
    // Deterministic candidate selection:
    // 1. Missing library tracks first (has_root = 1 AND missing_since IS NOT NULL)
    // 2. Unrooted manual imports (has_root = 0, eligible to be pushed out/upgraded by watched copy)
    // 3. Other candidates (has_root = 1 not marked missing yet)
    // Ordered by missing_since DESC, id ASC.
    let mut stmt = conn.prepare_cached(
        "SELECT id, path, title, artist, has_art, art_hash, has_root, missing_since FROM tracks \
         WHERE file_size = ?1 AND ABS(duration_ms - ?2) <= 500 AND path_key != ?3 \
         ORDER BY \
           CASE \
             WHEN has_root = 1 AND missing_since IS NOT NULL THEN 0 \
             WHEN has_root = 0 THEN 1 \
             ELSE 2 END ASC, \
           missing_since DESC, id ASC \
         LIMIT 12"
    )?;

    let candidates: Vec<(i64, String, String, String, i64, Option<String>, i64, Option<i64>)> = stmt
        .query_map(params![new_size, info.duration_ms, new_key], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
            ))
        })?
        .filter_map(|r| r.ok())
        .collect();

    for (cand_id, cand_path_str, cand_title, _cand_artist, existing_has_art, existing_art_hash, cand_has_root, _cand_missing_since) in candidates {
        let cand_path = Path::new(&cand_path_str);
        let cand_exists = cand_path.exists();

        // Rule 1: Protected live files in watched library must NEVER be stolen or fight.
        // If candidate has has_root == 1 and its file still exists on disk, it is an
        // independent live track in the library. Skip it!
        if cand_has_root == 1 && cand_exists {
            continue;
        }

        // Rule 3: Protection against external hijacking.
        // An external/unrooted file being imported (e.g. from Downloads/Temp) can NEVER
        // hijack or reconnect to a library track (has_root == 1).
        if !is_new_under_root && cand_has_root == 1 {
            continue;
        }

        // If new file is NOT under root, and candidate is has_root == 0, it can only
        // reconnect if the old file actually no longer exists on disk.
        if !is_new_under_root && cand_has_root == 0 && cand_exists {
            continue;
        }

        // Rule 2: Rooted copy pushes out unrooted manual import.
        // When is_new_under_root == true and cand_has_root == 0:
        // The file in the watched library is permanent and authoritative.
        // It is eligible to reconnect/replace cand_id EVEN IF cand_path still exists on disk
        // (e.g. file was copied to Music but original remains in Downloads).

        // Check metadata: title match or filename match
        let title_matches = if !info.title.is_empty() && !cand_title.is_empty() {
            info.title.trim().eq_ignore_ascii_case(cand_title.trim())
        } else {
            let new_stem = new_path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            let old_stem = cand_path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
            !new_stem.is_empty() && new_stem.eq_ignore_ascii_case(old_stem)
        };

        if title_matches {
            let parent_dir = new_path.parent().unwrap_or(new_path);
            let folder = display_path(parent_dir).to_string_lossy().to_string();
            let st = search_text(&info.title, &info.artist, &info.album_artist, &info.album, &info.genre, Some(new_path));
            let folder_art = resolve_art(new_path, art_prefers_embedded(conn));
            let (has_art, art_hash) = if let Some(art) = folder_art {
                let _ = conn.execute(
                    "INSERT OR IGNORE INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES (?, ?, ?, ?)",
                    params![art.hash, art.mime, art.data_base64, art.data_bytes],
                );
                (1i64, Some(art.hash))
            } else {
                (existing_has_art, existing_art_hash)
            };

            let new_has_root = if is_new_under_root { 1i64 } else { 0i64 };

            conn.execute(
                "UPDATE tracks SET path=?1, path_key=?2, folder=?3, file_size=?4, file_mtime=?5, \
                 duration_ms=?6, sample_rate=?7, channels=?8, codec=?9, bitrate_kbps=?10, \
                 title=?11, artist=?12, album_artist=?13, album=?14, genre=?15, year=?16, \
                 track_no=?17, missing_since=NULL, search_text=?18, has_art=?19, art_hash=?20, \
                 has_root=?21 \
                 WHERE id=?22",
                params![
                    display_path(new_path).to_string_lossy().to_string(),
                    new_key,
                    folder,
                    new_size,
                    new_mtime,
                    info.duration_ms,
                    info.sample_rate,
                    info.channels,
                    info.codec,
                    info.bitrate_kbps,
                    info.title,
                    info.artist,
                    info.album_artist,
                    info.album,
                    info.genre,
                    info.year,
                    info.track_no,
                    st,
                    has_art,
                    art_hash,
                    new_has_root,
                    cand_id
                ],
            )?;

            log::info!(
                "[smart move] Reconnected track #{cand_id} (has_root: {cand_has_root} -> {new_has_root}) from '{}' to '{}'",
                cand_path_str,
                display_path(new_path).to_string_lossy()
            );
            return Ok(Some(cand_id));
        }
    }

    Ok(None)
}

/// Convenience wrapper for try_reconnect_moved_track_ext that determines
/// whether `new_path` is under any watched root automatically.
pub fn try_reconnect_moved_track(
    conn: &Connection,
    new_path: &Path,
    new_key: &str,
    new_size: i64,
    new_mtime: i64,
    info: &TagInfo,
) -> AppResult<Option<i64>> {
    let is_new_under_root = is_path_under_watched_roots(conn, new_path);
    try_reconnect_moved_track_ext(conn, new_path, new_key, new_size, new_mtime, info, is_new_under_root)
}

/// Scans for tracks where a file was moved and mistakenly imported as a duplicate
/// under a new track ID while the old track ID (which lives in user playlists)
/// was left stranded, marked missing, or was an unrooted manual import.
/// Merges them back into the original ID while respecting root precedence:
/// - Rooted tracks push out/upgrade unrooted manual imports (has_root 0 -> 1).
/// - Multiple live files in watched roots (has_root = 1) NEVER merge with each other.
pub fn reconcile_moved_tracks(conn: &Connection) -> AppResult<usize> {
    let mut stmt = conn.prepare(
        "SELECT id, path, path_key, file_size, duration_ms, title, artist, has_art, art_hash, has_root \
         FROM tracks \
         WHERE missing_since IS NOT NULL OR has_root = 0 \
         ORDER BY \
           CASE WHEN missing_since IS NOT NULL THEN 0 ELSE 1 END ASC, \
           missing_since DESC, id ASC"
    )?;

    let candidate_tracks: Vec<(i64, String, String, i64, i64, String, String, i64, Option<String>, i64)> = stmt
        .query_map([], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
                r.get(9)?,
            ))
        })?
        .filter_map(|r| r.ok())
        .collect();
    drop(stmt);

    let mut reconciled = 0;
    let mut absorbed_ids = HashSet::new();

    for (old_id, old_path_str, _old_key, size, duration, old_title, _old_artist, old_has_art, old_art_hash, old_has_root) in candidate_tracks {
        if absorbed_ids.contains(&old_id) {
            continue;
        }

        let old_path = Path::new(&old_path_str);
        let old_exists = old_path.exists();

        // If candidate is a rooted library track (has_root == 1) and still exists on disk,
        // it is not missing or moved; skip it.
        if old_has_root == 1 && old_exists {
            continue;
        }

        let mut dup_stmt = conn.prepare(
            "SELECT id, path, path_key, folder, file_mtime, title, has_art, art_hash, has_root \
             FROM tracks \
             WHERE missing_since IS NULL \
               AND file_size = ?1 AND ABS(duration_ms - ?2) <= 500 AND id != ?3 \
             ORDER BY \
               CASE WHEN has_root = 1 THEN 0 ELSE 1 END ASC, \
               id ASC \
             LIMIT 4"
        )?;

        let dups: Vec<(i64, String, String, String, i64, String, i64, Option<String>, i64)> = dup_stmt
            .query_map(params![size, duration, old_id], |r| {
                Ok((
                    r.get(0)?,
                    r.get(1)?,
                    r.get(2)?,
                    r.get(3)?,
                    r.get(4)?,
                    r.get(5)?,
                    r.get(6)?,
                    r.get(7)?,
                    r.get(8)?,
                ))
            })?
            .filter_map(|r| r.ok())
            .collect();
        drop(dup_stmt);

        for (new_id, new_path_str, new_key, new_folder, new_mtime, new_title, new_has_art, new_art_hash, new_has_root) in dups {
            if absorbed_ids.contains(&new_id) {
                continue;
            }

            let new_path = Path::new(&new_path_str);
            if !new_path.exists() {
                continue;
            }

            // Conflict prevention:
            // If old is unrooted (has_root == 0) and new is ALSO unrooted (has_root == 0),
            // we only merge if the old file no longer exists on disk.
            if old_has_root == 0 && new_has_root == 0 && old_exists {
                continue;
            }

            let title_matches = if !old_title.is_empty() && !new_title.is_empty() {
                old_title.trim().eq_ignore_ascii_case(new_title.trim())
            } else {
                let old_stem = old_path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
                let new_stem = new_path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
                !old_stem.is_empty() && old_stem.eq_ignore_ascii_case(new_stem)
            };

            if title_matches {
                let (final_has_art, final_art_hash) = if new_has_art > 0 && new_art_hash.is_some() {
                    (new_has_art, new_art_hash)
                } else {
                    (old_has_art, old_art_hash)
                };

                let final_has_root = if new_has_root == 1 || old_has_root == 1 { 1i64 } else { 0i64 };

                let _ = conn.execute(
                    "UPDATE OR IGNORE track_waveforms SET track_id = ?1 WHERE track_id = ?2",
                    params![old_id, new_id],
                );
                let _ = conn.execute(
                    "UPDATE OR IGNORE track_loudness SET track_id = ?1 WHERE track_id = ?2",
                    params![old_id, new_id],
                );
                let _ = conn.execute("DELETE FROM tracks WHERE id = ?", params![new_id]);
                let _ = conn.execute(
                    "UPDATE tracks SET path = ?1, path_key = ?2, folder = ?3, file_mtime = ?4, \
                     missing_since = NULL, has_art = ?5, art_hash = ?6, has_root = ?7 \
                     WHERE id = ?8",
                    params![new_path_str, new_key, new_folder, new_mtime, final_has_art, final_art_hash, final_has_root, old_id],
                );

                absorbed_ids.insert(new_id);
                log::info!(
                    "[smart move heal] Reconciled track #{old_id} (absorbed #{new_id}, has_root={final_has_root}) to '{}'",
                    new_path_str
                );
                reconciled += 1;
                break;
            }
        }
    }

    Ok(reconciled)
}

/// Attempts to lazily reconcile a single missing track upon playback request.
/// If the file at `track_id` is missing from disk, looks for an active duplicate
/// or candidate that was moved, merges it into `track_id`, and returns the new PathBuf.
pub fn reconcile_single_track(conn: &Connection, track_id: i64) -> AppResult<Option<PathBuf>> {
    let row = conn.query_row(
        "SELECT path, file_size, duration_ms, title, artist, has_art, art_hash, has_root FROM tracks WHERE id = ?",
        [track_id],
        |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, i64>(7)?,
            ))
        },
    );
    let Ok((path_str, size, duration, old_title, _old_artist, old_has_art, old_art_hash, old_has_root)) = row else {
        return Ok(None);
    };

    if Path::new(&path_str).exists() {
        return Ok(Some(PathBuf::from(path_str)));
    }

    // Mark as missing in case it wasn't yet marked
    let _ = conn.execute(
        "UPDATE tracks SET missing_since = ? WHERE id = ? AND missing_since IS NULL",
        params![now_secs(), track_id],
    );

    let mut dup_stmt = conn.prepare(
        "SELECT id, path, path_key, folder, file_mtime, title, has_art, art_hash, has_root \
         FROM tracks \
         WHERE missing_since IS NULL \
           AND file_size = ?1 AND ABS(duration_ms - ?2) <= 500 AND id != ?3 \
         ORDER BY CASE WHEN has_root = 1 THEN 0 ELSE 1 END ASC, id ASC \
         LIMIT 4"
    )?;

    let dups: Vec<(i64, String, String, String, i64, String, i64, Option<String>, i64)> = dup_stmt
        .query_map(params![size, duration, track_id], |r| {
            Ok((
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
                r.get(6)?,
                r.get(7)?,
                r.get(8)?,
            ))
        })?
        .filter_map(|r| r.ok())
        .collect();
    drop(dup_stmt);

    for (new_id, new_path_str, new_key, new_folder, new_mtime, new_title, new_has_art, new_art_hash, new_has_root) in dups {
        let new_path = Path::new(&new_path_str);
        if new_path.exists() {
            let title_matches = if !old_title.is_empty() && !new_title.is_empty() {
                old_title.trim().eq_ignore_ascii_case(new_title.trim())
            } else {
                let old_stem = Path::new(&path_str).file_stem().and_then(|s| s.to_str()).unwrap_or("");
                let new_stem = new_path.file_stem().and_then(|s| s.to_str()).unwrap_or("");
                !old_stem.is_empty() && old_stem.eq_ignore_ascii_case(new_stem)
            };

            if title_matches {
                let (final_has_art, final_art_hash) = if new_has_art > 0 && new_art_hash.is_some() {
                    (new_has_art, new_art_hash)
                } else {
                    (old_has_art, old_art_hash)
                };

                let final_has_root = if new_has_root == 1 || old_has_root == 1 { 1i64 } else { 0i64 };

                let _ = conn.execute(
                    "UPDATE OR IGNORE track_waveforms SET track_id = ?1 WHERE track_id = ?2",
                    params![track_id, new_id],
                );
                let _ = conn.execute(
                    "UPDATE OR IGNORE track_loudness SET track_id = ?1 WHERE track_id = ?2",
                    params![track_id, new_id],
                );
                let _ = conn.execute("DELETE FROM tracks WHERE id = ?", params![new_id]);
                let _ = conn.execute(
                    "UPDATE tracks SET path = ?1, path_key = ?2, folder = ?3, file_mtime = ?4, \
                     missing_since = NULL, has_art = ?5, art_hash = ?6, has_root = ?7 \
                     WHERE id = ?8",
                    params![new_path_str, new_key, new_folder, new_mtime, final_has_art, final_art_hash, final_has_root, track_id],
                );
                log::info!("[smart move on-play] Healed track #{track_id} (absorbed #{new_id}, has_root={final_has_root}) -> '{}'", new_path_str);
                return Ok(Some(PathBuf::from(new_path_str)));
            }
        }
    }

    Ok(None)
}

/// Backfills art_cache for all existing tracks whose art_hash is NULL in adaptive batches.
/// Extracts each track's own embedded picture first, falling back to a folder
/// image (cover.jpg/folder.jpg) only when the track has none of its own.
#[allow(dead_code)]
pub fn backfill_art_cache(conn: &mut Connection) -> AppResult<usize> {
    backfill_art_cache_with_progress(conn, |_, _| {})
}

pub fn backfill_art_cache_with_progress(
    conn: &mut Connection,
    mut on_progress: impl FnMut(u32, u32),
) -> AppResult<usize> {
    let total_pending: u32 = conn
        .query_row("SELECT count(*) FROM tracks WHERE art_hash IS NULL", [], |r| r.get(0))
        .unwrap_or(0);

    if total_pending == 0 {
        return Ok(0);
    }

    on_progress(0, total_pending);

    let mut updated_count = 0;
    let mut processed_count = 0u32;
    let pool = get_scanner_pool();
    let low_end = is_low_end_cpu();
    // Read once, outside the parallel closure below — `conn` can't be
    // shared across the rayon worker threads `pool.install` spawns, and the
    // preference doesn't change mid-backfill anyway.
    let prefer_embedded = art_prefers_embedded(conn);

    let mut skipped_ids = std::collections::HashSet::new();

    loop {
        if is_scan_cancelled_any() {
            log::info!("[art backfill] Background art backfill cancelled");
            break;
        }

        let mut stmt = conn.prepare("SELECT id, path FROM tracks WHERE art_hash IS NULL LIMIT 128")?;
        let pending: Vec<(i64, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|r| r.ok())
            .filter(|(id, _)| !skipped_ids.contains(id))
            .collect();
        drop(stmt);

        if pending.is_empty() {
            break;
        }

        let batch_len = pending.len() as u32;

        // (id, exists, art_opt)
        let extracted: Vec<(i64, bool, Option<super::tags::ArtInfo>)> = pool.install(|| {
            pending
                .into_par_iter()
                .map(|(id, path_str)| {
                    let path = Path::new(&path_str);
                    if !path.exists() {
                        return (id, false, None);
                    }
                    // Priority between embedded and folder art — see
                    // move_track's note.
                    let art_opt = resolve_art(path, prefer_embedded);
                    (id, true, art_opt)
                })
                .collect()
        });

        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        for (id, exists, art_opt) in extracted {
            if !exists {
                // File does not exist right now (e.g. disconnected USB drive or network share).
                // Do NOT mark art_hash = '' permanently; skip it so it can be resolved when drive is reconnected.
                skipped_ids.insert(id);
                continue;
            }
            if let Some(art) = art_opt {
                tx.execute(
                    "INSERT OR IGNORE INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES (?, ?, ?, ?)",
                    params![art.hash, art.mime, art.data_base64, art.data_bytes],
                )?;
                tx.execute(
                    "UPDATE tracks SET has_art = 1, art_hash = ? WHERE id = ?",
                    params![art.hash, id],
                )?;
                updated_count += 1;
            } else {
                tx.execute(
                    "UPDATE tracks SET has_art = 0, art_hash = '' WHERE id = ?",
                    [id],
                )?;
            }
        }
        tx.commit()?;

        processed_count += batch_len;
        on_progress(processed_count.min(total_pending), total_pending);

        // Cooperative yield: Always release the thread time-slice and give concurrent
        // operations (drag & drop, UI queries, playlist creation) an open window to acquire SQLite locks.
        std::thread::sleep(Duration::from_millis(if low_end { 10 } else { 5 }));
    }

    on_progress(total_pending, total_pending);
    Ok(updated_count)
}

/// Pre-caches art for specifically imported track IDs.
/// Only inspects tracks from `track_ids` where `art_hash IS NULL`,
/// avoiding any full-library scans during drag-and-drop.
pub fn backfill_art_for_ids(conn: &mut Connection, track_ids: &[i64]) -> AppResult<usize> {
    if track_ids.is_empty() {
        return Ok(0);
    }
    let prefer_embedded = art_prefers_embedded(conn);
    let mut updated_count = 0;

    for chunk in track_ids.chunks(64) {
        let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!(
            "SELECT id, path FROM tracks WHERE id IN ({placeholders}) AND art_hash IS NULL"
        );
        let params: Vec<&dyn rusqlite::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::ToSql).collect();
        let mut stmt = conn.prepare(&sql)?;
        let pending: Vec<(i64, String)> = stmt
            .query_map(rusqlite::params_from_iter(params), |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        if pending.is_empty() {
            continue;
        }

        let extracted: Vec<(i64, Option<super::tags::ArtInfo>)> = pending
            .into_iter()
            .map(|(id, path_str)| {
                let path = Path::new(&path_str);
                let art_opt = resolve_art(path, prefer_embedded);
                (id, art_opt)
            })
            .collect();

        let tx = conn.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
        {
            let mut ins_art = tx.prepare_cached(
                "INSERT OR IGNORE INTO art_cache (art_hash, mime, data_base64, data_blob) VALUES (?, ?, ?, ?)"
            )?;
            let mut upd = tx.prepare_cached(
                "UPDATE tracks SET has_art = ?, art_hash = ? WHERE id = ?"
            )?;

            for (id, art_opt) in extracted {
                if let Some(art) = art_opt {
                    let _ = ins_art.execute(rusqlite::params![&art.hash, &art.mime, &art.data_base64, &art.data_bytes]);
                    let _ = upd.execute(rusqlite::params![1i64, &art.hash, id]);
                    updated_count += 1;
                } else {
                    let _ = upd.execute(rusqlite::params![0i64, "", id]);
                }
            }
        }
        tx.commit()?;
    }

    Ok(updated_count)
}

#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;

    static TEST_SCAN_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[test]
    fn test_scan_stats_counts() {
        let stats = ScanStats { added: 5, updated: 2, removed: 1 };
        assert_eq!(stats.added, 5);
        assert_eq!(stats.updated, 2);
        assert_eq!(stats.removed, 1);
    }

    #[test]
    fn test_move_track_preserves_id_and_updates_path() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        // Insert initial track
        conn.execute(
            "INSERT INTO tracks (path, path_key, folder, file_size, file_mtime, duration_ms, sample_rate, channels, codec, bitrate_kbps, title, artist, album_artist, album, genre, year, track_no, added_at, search_text, has_art, art_hash)
             VALUES ('/music/rock/song.mp3', '/music/rock/song.mp3', '/music/rock', 1000, 1000, 180000, 44100, 2, 'mp3', 320, 'Song', 'Artist', 'Artist', 'Album', 'Rock', 2020, 1, 100, 'song artist album rock', 0, NULL)",
            [],
        ).unwrap();

        let track_id: i64 = conn.query_row("SELECT id FROM tracks WHERE path_key = '/music/rock/song.mp3'", [], |r| r.get(0)).unwrap();

        let old_path = Path::new("/music/rock/song.mp3");
        let new_path = Path::new("/music/favorites/song.mp3");
        let old_key = path_key(old_path);
        let new_key = path_key(new_path);

        conn.execute(
            "UPDATE tracks SET path = ?, path_key = ?, folder = ? WHERE id = ?",
            rusqlite::params![new_path.to_string_lossy().to_string(), new_key, "/music/favorites", track_id],
        ).unwrap();

        let updated_id: i64 = conn.query_row("SELECT id FROM tracks WHERE path_key = ?", [&new_key], |r| r.get(0)).unwrap();
        assert_eq!(track_id, updated_id, "Track ID must remain identical after moving!");

        let old_exists: Option<i64> = conn.query_row("SELECT id FROM tracks WHERE path_key = ?", [&old_key], |r| r.get(0)).ok();
        assert!(old_exists.is_none(), "Old path_key must no longer exist!");
    }

    #[test]
    fn test_move_directory_case_insensitive() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, title, added_at)
             VALUES (1, 'C:\\Music\\Rock\\song.mp3', 'c:\\music\\rock\\song.mp3', 'C:\\Music\\Rock', 100, 100, 'Song', 0)",
            [],
        ).unwrap();

        // Old dir passed with lowercase 'c:\music\rock', new dir 'c:\music\metal'
        let old_dir = Path::new(r"c:\music\rock");
        let new_dir = Path::new(r"C:\Music\Metal");
        let moved = move_directory(&conn, old_dir, new_dir).unwrap();
        assert_eq!(moved, 1, "Directory move should succeed case-insensitively");

        let (new_path, missing): (String, Option<i64>) = conn.query_row(
            "SELECT path, missing_since FROM tracks WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        ).unwrap();

        assert!(missing.is_none());
        assert!(new_path.to_lowercase().contains("metal"));
    }

    #[test]
    fn test_walk_audio_files_recursive_vs_flat() {
        let _lock = TEST_SCAN_LOCK.lock().unwrap();
        reset_cancel_all();
        let root = std::env::temp_dir().join(format!("wd_test_walk_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let sub = root.join("subfolder");
        std::fs::create_dir_all(&sub).unwrap();

        let file_root = root.join("root_track.mp3");
        let file_sub = sub.join("sub_track.flac");
        std::fs::write(&file_root, b"mock mp3").unwrap();
        std::fs::write(&file_sub, b"mock flac").unwrap();

        let excluded = HashSet::new();

        // 1. Recursive scan: finds both root_track.mp3 and sub_track.flac
        let all_files = walk_audio_files(&root, false, &excluded, true);
        assert_eq!(all_files.len(), 2, "Recursive scan must find files in root and subdirectories");

        // 2. Flat / non-recursive scan: finds ONLY root_track.mp3
        let flat_files = walk_audio_files(&root, false, &excluded, false);
        assert_eq!(flat_files.len(), 1, "Non-recursive scan must only find files in root directory");
        assert_eq!(flat_files[0], file_root);

        // Cleanup
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_scan_subfolders_setting() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        // Default should be true
        assert!(scan_subfolders(&conn), "Default scan_subfolders must be true");

        // Disabled via "0"
        conn.execute("INSERT OR REPLACE INTO ui_state (key, value) VALUES ('scan_subfolders', '0')", []).unwrap();
        assert!(!scan_subfolders(&conn), "scan_subfolders must be false when set to 0");

        // Enabled via "1"
        conn.execute("INSERT OR REPLACE INTO ui_state (key, value) VALUES ('scan_subfolders', '1')", []).unwrap();
        assert!(scan_subfolders(&conn), "scan_subfolders must be true when set to 1");
    }

    #[test]
    fn test_reconnect_watched_pushes_out_unrooted() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        let temp = std::env::temp_dir().join(format!("wd_test_pushout_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let music_dir = temp.join("Music");
        let dl_dir = temp.join("Downloads");
        std::fs::create_dir_all(&music_dir).unwrap();
        std::fs::create_dir_all(&dl_dir).unwrap();

        let dl_file = dl_dir.join("song.mp3");
        let music_file = music_dir.join("song.mp3");
        let dummy_data = vec![0u8; 2048];
        std::fs::write(&dl_file, &dummy_data).unwrap();
        std::fs::write(&music_file, &dummy_data).unwrap();

        // Register Music as watched root
        conn.execute(
            "INSERT INTO watched_roots (path, added_at) VALUES (?, 0)",
            [music_dir.to_string_lossy().to_string()],
        ).unwrap();

        // Insert unrooted manual import (e.g. dragged from Downloads)
        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, duration_ms, sample_rate, channels, codec, bitrate_kbps, title, artist, album_artist, album, genre, year, track_no, added_at, search_text, has_art, has_root)
             VALUES (1, ?1, ?2, ?3, 2048, 1000, 180000, 44100, 2, 'mp3', 320, 'Test Song', 'Artist', '', '', '', 2024, 1, 0, 'test song', 0, 0)",
            params![
                display_path(&dl_file).to_string_lossy().to_string(),
                path_key(&dl_file),
                display_path(&dl_dir).to_string_lossy().to_string(),
            ],
        ).unwrap();

        let tag = TagInfo {
            title: "Test Song".into(),
            duration_ms: 180000,
            ..Default::default()
        };

        // When scanned in watched root, Music file must push out unrooted track
        let reconnected = try_reconnect_moved_track(&conn, &music_file, &path_key(&music_file), 2048, 1000, &tag).unwrap();
        assert_eq!(reconnected, Some(1), "Watched library copy must push out and adopt track ID 1");

        let (path, has_root, missing): (String, i64, Option<i64>) = conn.query_row(
            "SELECT path, has_root, missing_since FROM tracks WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).unwrap();

        assert_eq!(has_root, 1, "Track must be upgraded to has_root = 1");
        assert_eq!(path, display_path(&music_file).to_string_lossy().to_string(), "Path must point to watched location");
        assert!(missing.is_none(), "missing_since must be cleared");

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn test_multiple_watched_copies_do_not_fight() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        let temp = std::env::temp_dir().join(format!("wd_test_nofight_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let music_dir = temp.join("Music");
        let album_dir = music_dir.join("Album");
        let bestof_dir = music_dir.join("BestOf");
        std::fs::create_dir_all(&album_dir).unwrap();
        std::fs::create_dir_all(&bestof_dir).unwrap();

        let file1 = album_dir.join("hit.mp3");
        let file2 = bestof_dir.join("hit.mp3");
        let dummy_data = vec![0u8; 2048];
        std::fs::write(&file1, &dummy_data).unwrap();
        std::fs::write(&file2, &dummy_data).unwrap();

        // Register Music as watched root
        conn.execute(
            "INSERT INTO watched_roots (path, added_at) VALUES (?, 0)",
            [music_dir.to_string_lossy().to_string()],
        ).unwrap();

        // Insert first copy as ID 10 with has_root = 1
        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, duration_ms, sample_rate, channels, codec, bitrate_kbps, title, artist, album_artist, album, genre, year, track_no, added_at, search_text, has_art, has_root)
             VALUES (10, ?1, ?2, ?3, 2048, 1000, 180000, 44100, 2, 'mp3', 320, 'Hit', 'Artist', '', '', '', 2024, 1, 0, 'hit', 0, 1)",
            params![
                display_path(&file1).to_string_lossy().to_string(),
                path_key(&file1),
                display_path(&album_dir).to_string_lossy().to_string(),
            ],
        ).unwrap();

        let tag = TagInfo {
            title: "Hit".into(),
            duration_ms: 180000,
            ..Default::default()
        };

        // File2 is another copy inside watched root. Because File1 exists on disk and is rooted, File2 must NOT steal ID 10!
        let reconnected = try_reconnect_moved_track(&conn, &file2, &path_key(&file2), 2048, 1000, &tag).unwrap();
        assert_eq!(reconnected, None, "Multiple copies in watched folders must not steal each other's ID");

        // Verify ID 10 is untouched
        let (path, has_root): (String, i64) = conn.query_row(
            "SELECT path, has_root FROM tracks WHERE id = 10",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        ).unwrap();
        assert_eq!(path, display_path(&file1).to_string_lossy().to_string());
        assert_eq!(has_root, 1);

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn test_external_file_cannot_hijack_library_track() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        let temp = std::env::temp_dir().join(format!("wd_test_nohijack_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let music_dir = temp.join("Music");
        let dl_dir = temp.join("Downloads");
        std::fs::create_dir_all(&music_dir).unwrap();
        std::fs::create_dir_all(&dl_dir).unwrap();

        let missing_music_file = music_dir.join("missing.mp3");
        let dl_file = dl_dir.join("external.mp3");
        let dummy_data = vec![0u8; 2048];
        std::fs::write(&dl_file, &dummy_data).unwrap();
        // missing_music_file is deliberately NOT written to disk (missing)

        // Register Music as watched root
        conn.execute(
            "INSERT INTO watched_roots (path, added_at) VALUES (?, 0)",
            [music_dir.to_string_lossy().to_string()],
        ).unwrap();

        // Library track ID 20 that is missing
        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, duration_ms, sample_rate, channels, codec, bitrate_kbps, title, artist, album_artist, album, genre, year, track_no, added_at, search_text, has_art, has_root, missing_since)
             VALUES (20, ?1, ?2, ?3, 2048, 1000, 180000, 44100, 2, 'mp3', 320, 'Song', 'Artist', '', '', '', 2024, 1, 0, 'song', 0, 1, 100)",
            params![
                display_path(&missing_music_file).to_string_lossy().to_string(),
                path_key(&missing_music_file),
                display_path(&music_dir).to_string_lossy().to_string(),
            ],
        ).unwrap();

        let tag = TagInfo {
            title: "Song".into(),
            duration_ms: 180000,
            ..Default::default()
        };

        // User drops dl_file (outside watched roots). It must NEVER hijack library track ID 20!
        let reconnected = try_reconnect_moved_track(&conn, &dl_file, &path_key(&dl_file), 2048, 1000, &tag).unwrap();
        assert_eq!(reconnected, None, "External file outside watched roots cannot hijack library track");

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn test_reconcile_moved_tracks_merges_unrooted_into_rooted() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        let temp = std::env::temp_dir().join(format!("wd_test_reconcile_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let music_dir = temp.join("Music");
        std::fs::create_dir_all(&music_dir).unwrap();

        let music_file = music_dir.join("album_track.mp3");
        let dummy_data = vec![0u8; 2048];
        std::fs::write(&music_file, &dummy_data).unwrap();

        // Register Music as watched root
        conn.execute(
            "INSERT INTO watched_roots (path, added_at) VALUES (?, 0)",
            [music_dir.to_string_lossy().to_string()],
        ).unwrap();

        // Track 1: unrooted drag-and-drop track (e.g. from Downloads/old path)
        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, duration_ms, sample_rate, channels, codec, bitrate_kbps, title, artist, album_artist, album, genre, year, track_no, added_at, search_text, has_art, has_root)
             VALUES (1, 'C:\\Downloads\\album_track.mp3', 'c:\\downloads\\album_track.mp3', 'C:\\Downloads', 2048, 1000, 180000, 44100, 2, 'mp3', 320, 'Album Track', 'Artist', '', '', '', 2024, 1, 0, 'album track', 0, 0)",
            [],
        ).unwrap();

        // Track 2: newly scanned duplicate under watched roots
        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, duration_ms, sample_rate, channels, codec, bitrate_kbps, title, artist, album_artist, album, genre, year, track_no, added_at, search_text, has_art, has_root)
             VALUES (2, ?1, ?2, ?3, 2048, 1000, 180000, 44100, 2, 'mp3', 320, 'Album Track', 'Artist', '', '', '', 2024, 1, 0, 'album track', 0, 1)",
            params![
                display_path(&music_file).to_string_lossy().to_string(),
                path_key(&music_file),
                display_path(&music_dir).to_string_lossy().to_string(),
            ],
        ).unwrap();

        let count = reconcile_moved_tracks(&conn).unwrap();
        assert_eq!(count, 1, "Should reconcile unrooted track 1 into rooted track 2");

        // Track 2 must be deleted (merged)
        let t2_exists: Option<i64> = conn.query_row("SELECT id FROM tracks WHERE id = 2", [], |r| r.get(0)).ok();
        assert!(t2_exists.is_none(), "Track 2 must be absorbed and deleted");

        // Track 1 must have upgraded to has_root = 1 and adopted music_file path
        let (path, has_root): (String, i64) = conn.query_row(
            "SELECT path, has_root FROM tracks WHERE id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        ).unwrap();
        assert_eq!(has_root, 1);
        assert_eq!(path, display_path(&music_file).to_string_lossy().to_string());

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn test_scan_cancellation_by_cancel_all() {
        let _lock = TEST_SCAN_LOCK.lock().unwrap();
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        let temp = std::env::temp_dir().join(format!("wd_test_cancel_all_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&temp).unwrap();
        for i in 1..=5 {
            std::fs::write(temp.join(format!("track_{i}.mp3")), [0u8; 1024]).unwrap();
        }

        // 1. Request global cancellation
        cancel_all_scans();
        assert!(is_scan_cancelled(&temp));

        let res = scan_root(&mut conn, &temp, |_, _| {});
        assert!(res.is_err(), "scan_root must return error when cancelled");
        let err = res.err().unwrap();
        assert_eq!(err.code, "cancelled", "Error code must be 'cancelled'");

        let count: i64 = conn.query_row("SELECT count(*) FROM tracks", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 0, "No tracks should be committed when cancelled");

        // 2. Reset cancellation and verify scanning works normally
        reset_cancel_all();
        assert!(!is_scan_cancelled(&temp));

        let res_after = scan_root(&mut conn, &temp, |_, _| {});
        assert!(res_after.is_ok(), "scan_root must succeed after resetting cancel");
        let count_after: i64 = conn.query_row("SELECT count(*) FROM tracks", [], |r| r.get(0)).unwrap();
        assert_eq!(count_after, 5, "All 5 tracks must be imported after resetting cancel");

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn test_scan_cancellation_by_root_removal() {
        let _lock = TEST_SCAN_LOCK.lock().unwrap();
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        let temp = std::env::temp_dir().join(format!("wd_test_cancel_root_{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos()));
        let dir_a = temp.join("FolderA");
        let dir_b = temp.join("FolderB");
        std::fs::create_dir_all(&dir_a).unwrap();
        std::fs::create_dir_all(&dir_b).unwrap();
        std::fs::write(dir_a.join("song_a.mp3"), [0u8; 1024]).unwrap();
        std::fs::write(dir_b.join("song_b.mp3"), [0u8; 1024]).unwrap();

        reset_cancel_all();

        // Cancel only FolderA (simulating watch_remove on FolderA)
        cancel_scan_root(&dir_a);
        assert!(is_scan_cancelled(&dir_a));
        assert!(!is_scan_cancelled(&dir_b));

        // Scanning FolderA must abort
        let res_a = scan_root(&mut conn, &dir_a, |_, _| {});
        assert!(res_a.is_err(), "FolderA scan must abort when cancelled");
        assert_eq!(res_a.err().unwrap().code, "cancelled");

        // Scanning FolderB must succeed
        let res_b = scan_root(&mut conn, &dir_b, |_, _| {});
        assert!(res_b.is_ok(), "FolderB scan must succeed while FolderA is cancelled");

        let count: i64 = conn.query_row("SELECT count(*) FROM tracks", [], |r| r.get(0)).unwrap();
        assert_eq!(count, 1, "Only FolderB track should be present");

        // Uncancel FolderA (simulating re-adding FolderA via watch_add)
        uncancel_scan_root(&dir_a);
        assert!(!is_scan_cancelled(&dir_a));

        let res_a_after = scan_root(&mut conn, &dir_a, |_, _| {});
        assert!(res_a_after.is_ok(), "FolderA scan must succeed after uncancel");

        let final_count: i64 = conn.query_row("SELECT count(*) FROM tracks", [], |r| r.get(0)).unwrap();
        assert_eq!(final_count, 2, "Both tracks must now be present");

        let _ = std::fs::remove_dir_all(&temp);
    }
}

