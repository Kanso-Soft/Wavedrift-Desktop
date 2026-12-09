use std::path::PathBuf;
use std::time::{Duration, Instant};

use rusqlite::params;
use tauri::{AppHandle, Manager, State};

use crate::app::error::{AppError, AppResult};
use crate::app::events::{self, LibraryChangedPayload, ScanProgressPayload};
use crate::app::state::AppState;
use crate::library::import;

use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
pub struct FolderStats {
    pub path: String,
    pub track_count: usize,
    pub total_bytes: u64,
}

#[tauri::command]
pub fn watch_list(state: State<AppState>) -> Vec<String> {
    if let Ok(conn) = state.db.get() {
        if let Ok(mut stmt) = conn.prepare("SELECT path FROM watched_roots ORDER BY added_at ASC") {
            if let Ok(roots) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                let list: Vec<String> = roots.filter_map(|r| r.ok()).collect();
                if !list.is_empty() {
                    return list;
                }
            }
        }
    }
    state.watcher.roots().into_iter().map(|p| p.to_string_lossy().to_string()).collect()
}

#[tauri::command]
pub fn watch_get_folder_stats(state: State<AppState>) -> AppResult<Vec<FolderStats>> {
    let conn = state.db.get()?;

    // 1. Watched roots
    let mut roots = Vec::new();
    if let Ok(mut stmt) = conn.prepare("SELECT path FROM watched_roots ORDER BY added_at ASC") {
        if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
            roots = rows.filter_map(|r| r.ok()).collect();
        }
    }
    if roots.is_empty() {
        roots = state.watcher.roots().into_iter().map(|p| p.to_string_lossy().to_string()).collect();
    }

    // 2. Query active library tracks (path and file_size)
    let mut stmt = conn.prepare_cached(
        "SELECT path, file_size FROM tracks WHERE missing_since IS NULL AND has_root = 1"
    )?;

    let mut total_count = 0usize;
    let mut total_bytes = 0u64;

    struct TrackEntry {
        norm_path: String,
        file_size: u64,
    }

    let mut entries = Vec::new();
    let rows = stmt.query_map([], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
    })?;

    for row in rows.flatten() {
        let size = (row.1).max(0) as u64;
        total_count += 1;
        total_bytes += size;
        entries.push(TrackEntry {
            norm_path: row.0.replace('/', "\\").to_lowercase(),
            file_size: size,
        });
    }

    let mut result = Vec::with_capacity(roots.len() + 1);
    result.push(FolderStats {
        path: "__all".to_string(),
        track_count: total_count,
        total_bytes,
    });

    for root in roots {
        let norm_root = root.replace('/', "\\").trim_end_matches('\\').to_lowercase();
        let root_prefix = format!("{}\\", norm_root);
        let mut count = 0usize;
        let mut bytes = 0u64;
        for entry in &entries {
            if entry.norm_path == norm_root || entry.norm_path.starts_with(&root_prefix) {
                count += 1;
                bytes += entry.file_size;
            }
        }
        result.push(FolderStats {
            path: root,
            track_count: count,
            total_bytes: bytes,
        });
    }

    Ok(result)
}

/// Adds a folder to the watch set and kicks off its initial scan in the
/// background — the command itself returns immediately (see
/// tauri-blocking-commands lesson: importing a large folder must never run
/// on the main thread) and progress arrives via `library:scan_progress`.
#[tauri::command]
pub fn watch_add(app: AppHandle, state: State<AppState>, path: String) -> AppResult<()> {
    let path = PathBuf::from(path);
    crate::library::import::uncancel_scan_root(&path);
    crate::library::import::reset_cancel_all();
    state.watcher.add_root(&path)?;

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let root_str = crate::app::paths::display_path(&path).to_string_lossy().to_string();
    {
        let conn = state.db.get()?;
        conn.execute(
            "INSERT OR IGNORE INTO watched_roots (path, added_at) VALUES (?, ?)",
            params![root_str, now],
        )?;
    }

    let pool = state.db.clone();
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let root_str = root_str.clone();
        let mut guard = None;
        for _ in 0..100 {
            if let Some(g) = crate::library::import::try_acquire_scan_guard() {
                guard = Some(g);
                break;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        let Some(_guard) = guard else {
            log::warn!("[watch_add] Could not acquire scan guard for {root_str}, skipping background scan");
            return;
        };
        let Ok(mut conn) = pool.get() else { return };
        let mut last_emit = Instant::now();
        let stats = match import::scan_root(&mut conn, &path, |done, total| {
            if done == 0 || done >= total || last_emit.elapsed() >= Duration::from_millis(120) {
                last_emit = Instant::now();
                events::emit(
                    &app2,
                    events::LIBRARY_SCAN_PROGRESS,
                    ScanProgressPayload { root: root_str.clone(), done, total, phase: "importing" },
                );
            }
        }) {
            Ok(s) => s,
            Err(e) => {
                log::info!("[watch_add] Scan stopped or cancelled for {}: {e}", root_str);
                return;
            }
        };

        events::emit(
            &app2,
            events::LIBRARY_CHANGED,
            LibraryChangedPayload { added: stats.added, updated: stats.updated, removed: stats.removed },
        );
        // ── Background art backfill: fills art_hash for any tracks that
        // don't have one yet. Runs AFTER the import so the library is already
        // visible and playable. Resumes automatically on next launch if
        // interrupted (any track still with art_hash IS NULL gets picked up).
        drop(conn); // release pooled conn before re-acquiring below
        if let Ok(mut art_conn) = pool.get() {
            let mut last_art_emit = Instant::now();
            match import::backfill_art_cache_with_progress(&mut art_conn, |done, total| {
                if done == 0 || done >= total || last_art_emit.elapsed() >= Duration::from_millis(150) {
                    last_art_emit = Instant::now();
                    events::emit(&app2, events::LIBRARY_SCAN_PROGRESS, ScanProgressPayload {
                        root: crate::i18n::tr3("Covers", "Обкладинки", "Обложки").to_string(), done, total, phase: "art",
                    });
                }
            }) {
                Ok(n) if n > 0 => {
                    log::info!("[art backfill] cached art for {n} tracks after watch_add");
                    events::emit(&app2, events::LIBRARY_CHANGED,
                        LibraryChangedPayload { added: 0, updated: n as u32, removed: 0 });
                }
                Ok(_) => {}
                Err(e) => log::warn!("[art backfill] watch_add: {e}"),
            }

            let mut last_thumb_emit = Instant::now();
            match crate::library::thumbnails::backfill_thumbnails_with_progress(&mut art_conn, |done, total| {
                if done == 0 || done >= total || last_thumb_emit.elapsed() >= Duration::from_millis(150) {
                    last_thumb_emit = Instant::now();
                    events::emit(&app2, events::LIBRARY_SCAN_PROGRESS, ScanProgressPayload {
                        root: crate::i18n::tr3("Thumbnails", "Мініатюри", "Миниатюры").to_string(), done, total, phase: "thumbnails",
                    });
                }
            }) {
                Ok(generated) if generated > 0 => {
                    log::info!("[art thumbnails] generated {generated} art thumbnails after watch_add");
                }
                Ok(_) => {}
                Err(e) => log::warn!("[art thumbnails] watch_add: {e}"),
            }
        }

        // Auto ReplayGain scan on new tracks
        if let Some(state) = app2.try_state::<AppState>() {
            if state.replaygain_enabled.load(std::sync::atomic::Ordering::Relaxed) {
                crate::commands::replaygain::start_background_scan(&app2, &pool, false);
                crate::commands::waveform::start_background_scan(&app2, &pool, false);
            }
        }
    });

    Ok(())
}

/// Re-walks every currently watched root on demand — the live `notify`
/// watcher only ever sees changes made while the app is running (plus the
/// startup reconcile pass), so this is the explicit "no, really, check
/// again right now" the user reaches for after e.g. editing files on
/// another machine that shares the folder over a network drive.
#[tauri::command]
pub fn library_rescan_all(app: AppHandle, state: State<AppState>) -> AppResult<()> {
    let Some(guard) = crate::library::import::try_acquire_scan_guard() else {
        log::info!("[library_rescan_all] Scan already in progress, skipping duplicate request");
        return Ok(());
    };
    crate::library::import::reset_cancel_all();
    let roots = state.watcher.roots();
    let pool = state.db.clone();
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let Ok(mut conn) = pool.get() else { return };
        let mut added = 0u32;
        let mut updated = 0u32;
        let mut removed = 0u32;
        let mut last_emit = Instant::now();
        for root in roots {
            if import::is_scan_cancelled(&root) {
                continue;
            }

            // Check if root was removed from DB while rescanning
            let root_str_db = root.to_string_lossy().to_string();
            let canon_str_db = crate::app::paths::display_path(&root).to_string_lossy().to_string();
            let is_watched: bool = conn
                .query_row(
                    "SELECT 1 FROM watched_roots WHERE path = ?1 OR path = ?2",
                    params![root_str_db, canon_str_db],
                    |_| Ok(true),
                )
                .unwrap_or(false);
            if !is_watched {
                log::info!("[library_rescan_all] Skipping root no longer watched: {}", root.display());
                continue;
            }

            let root_str = root.to_string_lossy().to_string();
            match import::scan_root(&mut conn, &root, |done, total| {
                if done == 0 || done >= total || last_emit.elapsed() >= Duration::from_millis(120) {
                    last_emit = Instant::now();
                    events::emit(
                        &app2,
                        events::LIBRARY_SCAN_PROGRESS,
                        ScanProgressPayload { root: root_str.clone(), done, total, phase: "rescanning" },
                    );
                }
            }) {
                Ok(stats) => {
                    added += stats.added;
                    updated += stats.updated;
                    removed += stats.removed;
                }
                Err(e) if e.code == "cancelled" => {
                    log::info!("[library_rescan_all] Scan cancelled for root: {}", root.display());
                    if import::is_scan_cancelled_any() {
                        break;
                    }
                }
                Err(e) => {
                    log::warn!("[library_rescan_all] Error scanning root {}: {e}", root.display());
                }
            }
        }

        if import::is_scan_cancelled_any() {
            log::info!("[library_rescan_all] Rescan aborted by cancellation");
            return;
        }

        events::emit(&app2, events::LIBRARY_CHANGED, LibraryChangedPayload { added, updated, removed });
        // Art backfill after full rescan
        drop(conn);
        if let Ok(mut art_conn) = pool.get() {
            let mut last_art_emit = Instant::now();
            match import::backfill_art_cache_with_progress(&mut art_conn, |done, total| {
                if done == 0 || done >= total || last_art_emit.elapsed() >= Duration::from_millis(150) {
                    last_art_emit = Instant::now();
                    events::emit(&app2, events::LIBRARY_SCAN_PROGRESS, ScanProgressPayload {
                        root: crate::i18n::tr3("Covers", "Обкладинки", "Обложки").to_string(), done, total, phase: "art",
                    });
                }
            }) {
                Ok(n) if n > 0 => {
                    log::info!("[art backfill] cached art for {n} tracks after rescan_all");
                    events::emit(&app2, events::LIBRARY_CHANGED,
                        LibraryChangedPayload { added: 0, updated: n as u32, removed: 0 });
                }
                Ok(_) => {}
                Err(e) => log::warn!("[art backfill] rescan_all: {e}"),
            }

            let mut last_thumb_emit = Instant::now();
            match crate::library::thumbnails::backfill_thumbnails_with_progress(&mut art_conn, |done, total| {
                if done == 0 || done >= total || last_thumb_emit.elapsed() >= Duration::from_millis(150) {
                    last_thumb_emit = Instant::now();
                    events::emit(&app2, events::LIBRARY_SCAN_PROGRESS, ScanProgressPayload {
                        root: crate::i18n::tr3("Thumbnails", "Мініатюри", "Миниатюры").to_string(), done, total, phase: "thumbnails",
                    });
                }
            }) {
                Ok(generated) if generated > 0 => {
                    log::info!("[art thumbnails] generated {generated} art thumbnails after rescan_all");
                }
                Ok(_) => {}
                Err(e) => log::warn!("[art thumbnails] rescan_all: {e}"),
            }
        }
        if let Some(state) = app2.try_state::<AppState>() {
            if state.replaygain_enabled.load(std::sync::atomic::Ordering::Relaxed) {
                crate::commands::replaygain::start_background_scan(&app2, &pool, false);
                crate::commands::waveform::start_background_scan(&app2, &pool, false);
            }
        }
    });
    Ok(())
}

/// Same as `library_rescan_all` but for exactly one watched root — the
/// per-folder "rescan this one" action next to a specific entry in the
/// watched-folders panel, as opposed to the global "rescan everything"
/// button.
#[tauri::command]
pub fn watch_rescan_one(app: AppHandle, state: State<AppState>, path: String) -> AppResult<()> {
    let Some(guard) = crate::library::import::try_acquire_scan_guard() else {
        log::info!("[watch_rescan_one] Scan already in progress, skipping duplicate request for: {}", path);
        return Ok(());
    };
    let root = std::path::PathBuf::from(path);
    crate::library::import::uncancel_scan_root(&root);
    crate::library::import::reset_cancel_all();
    let pool = state.db.clone();
    let app2 = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let Ok(mut conn) = pool.get() else { return };
        let root_str = root.to_string_lossy().to_string();
        let mut last_emit = Instant::now();
        let stats = match import::scan_root(&mut conn, &root, |done, total| {
            if done == 0 || done >= total || last_emit.elapsed() >= Duration::from_millis(120) {
                last_emit = Instant::now();
                events::emit(
                    &app2,
                    events::LIBRARY_SCAN_PROGRESS,
                    ScanProgressPayload { root: root_str.clone(), done, total, phase: "rescanning" },
                );
            }
        }) {
            Ok(s) => s,
            Err(e) => {
                log::info!("[watch_rescan_one] Scan stopped or cancelled for {}: {e}", root_str);
                return;
            }
        };

        events::emit(
            &app2,
            events::LIBRARY_CHANGED,
            LibraryChangedPayload { added: stats.added, updated: stats.updated, removed: stats.removed },
        );
        // Art backfill after single-root rescan
        drop(conn);
        if let Ok(mut art_conn) = pool.get() {
            let mut last_art_emit = Instant::now();
            match import::backfill_art_cache_with_progress(&mut art_conn, |done, total| {
                if done == 0 || done >= total || last_art_emit.elapsed() >= Duration::from_millis(150) {
                    last_art_emit = Instant::now();
                    events::emit(&app2, events::LIBRARY_SCAN_PROGRESS, ScanProgressPayload {
                        root: crate::i18n::tr3("Covers", "Обкладинки", "Обложки").to_string(), done, total, phase: "art",
                    });
                }
            }) {
                Ok(n) if n > 0 => {
                    log::info!("[art backfill] cached art for {n} tracks after rescan_one");
                    events::emit(&app2, events::LIBRARY_CHANGED,
                        LibraryChangedPayload { added: 0, updated: n as u32, removed: 0 });
                }
                Ok(_) => {}
                Err(e) => log::warn!("[art backfill] rescan_one: {e}"),
            }

            let mut last_thumb_emit = Instant::now();
            match crate::library::thumbnails::backfill_thumbnails_with_progress(&mut art_conn, |done, total| {
                if done == 0 || done >= total || last_thumb_emit.elapsed() >= Duration::from_millis(150) {
                    last_thumb_emit = Instant::now();
                    events::emit(&app2, events::LIBRARY_SCAN_PROGRESS, ScanProgressPayload {
                        root: crate::i18n::tr3("Thumbnails", "Мініатюри", "Миниатюры").to_string(), done, total, phase: "thumbnails",
                    });
                }
            }) {
                Ok(generated) if generated > 0 => {
                    log::info!("[art thumbnails] generated {generated} art thumbnails after rescan_one");
                }
                Ok(_) => {}
                Err(e) => log::warn!("[art thumbnails] rescan_one: {e}"),
            }
        }
        if let Some(state) = app2.try_state::<AppState>() {
            if state.replaygain_enabled.load(std::sync::atomic::Ordering::Relaxed) {
                crate::commands::replaygain::start_background_scan(&app2, &pool, false);
                crate::commands::waveform::start_background_scan(&app2, &pool, false);
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn watch_remove(app: AppHandle, path: String, protect_ids: Option<Vec<i64>>) -> AppResult<()> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || watch_remove_blocking(&app_clone, path, protect_ids))
        .await
        .map_err(|e| AppError::io(e.to_string()))?
}

fn watch_remove_blocking(app: &AppHandle, path: String, protect_ids: Option<Vec<i64>>) -> AppResult<()> {
    let state = app.state::<AppState>();
    let p = PathBuf::from(&path);
    let canon = crate::app::paths::display_path(&p);
    let root_str = canon.to_string_lossy().to_string();

    // ── CANCEL any active scan for this root immediately ──
    crate::library::import::cancel_scan_root(&p);
    crate::library::import::cancel_scan_root(&canon);

    let _ = state.watcher.remove_root(&p);
    let _ = state.watcher.remove_root(&canon);

    let mut conn = state.db.get()?;
    let track_ids = crate::library::query::track_ids_under_path(&conn, &p)?;
    let mut removed_count = track_ids.len() as u32;
    let protect_set: std::collections::HashSet<i64> = protect_ids.unwrap_or_default().into_iter().collect();

    let key = crate::app::paths::path_key(&p);
    let key_clean = key.trim_end_matches(['\\', '/']);
    let prefix_bs = key_clean.replace('/', "\\");
    let prefix_fs = key_clean.replace('\\', "/");
    let escaped_bs = prefix_bs.replace('^', "^^").replace('%', "^%").replace('_', "^_");
    let escaped_fs = prefix_fs.replace('^', "^^").replace('%', "^%").replace('_', "^_");
    let pattern_bs = format!("{}\\%", escaped_bs);
    let pattern_fs = format!("{}/%", escaped_fs);

    let to_delete_ids: Vec<i64> = track_ids.iter().copied().filter(|id| !protect_set.contains(id)).collect();

    {
        let tx = conn.transaction()?;
        let norm_path = path.replace('/', "\\").trim_end_matches('\\').to_string();
        let norm_path_fs = path.replace('\\', "/").trim_end_matches('/').to_string();
        tx.execute(
            "DELETE FROM watched_roots WHERE path = ?1 OR path = ?2 OR path = ?3 OR path = ?4",
            params![root_str, path, norm_path, norm_path_fs],
        )?;

        // 1. Any tracks under this path that are protected (e.g. in manual user playlists):
        // Demote them to unrooted (has_root = 0) so they stay in DB and playlists!
        if !protect_set.is_empty() {
            let protected_ids: Vec<i64> = track_ids.iter().copied().filter(|id| protect_set.contains(id)).collect();
            for chunk in protected_ids.chunks(500) {
                let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                let sql = format!("UPDATE tracks SET has_root = 0 WHERE id IN ({placeholders})");
                let params: Vec<&dyn rusqlite::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::ToSql).collect();
                tx.execute(&sql, rusqlite::params_from_iter(params))?;
            }
        }

        // 2. Delete non-protected tracks using both slash patterns
        let affected = if protect_set.is_empty() {
            tx.execute(
                "DELETE FROM tracks WHERE path_key = ?1 OR path_key = ?2 OR (path_key LIKE ?3 ESCAPE '^') OR (path_key LIKE ?4 ESCAPE '^')",
                params![prefix_bs, prefix_fs, pattern_bs, pattern_fs],
            )?
        } else {
            // Protected tracks now have has_root = 0, so deleting WHERE has_root = 1 safely deletes only non-protected tracks
            tx.execute(
                "DELETE FROM tracks WHERE (path_key = ?1 OR path_key = ?2 OR (path_key LIKE ?3 ESCAPE '^') OR (path_key LIKE ?4 ESCAPE '^')) AND has_root = 1",
                params![prefix_bs, prefix_fs, pattern_bs, pattern_fs],
            )?
        };
        if affected as u32 > removed_count {
            removed_count = affected as u32;
        }

        // Also delete specifically by track_ids if any were matched and not protected
        if !to_delete_ids.is_empty() {
            for chunk in to_delete_ids.chunks(500) {
                let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                let sql = format!("DELETE FROM tracks WHERE id IN ({placeholders})");
                let params: Vec<&dyn rusqlite::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::ToSql).collect();
                tx.execute(&sql, rusqlite::params_from_iter(params))?;
            }
        }

        // If no watched roots remain at all, purge any remaining watched library tracks (preserving protected tracks)
        let remaining_roots: i64 = tx.query_row("SELECT count(*) FROM watched_roots", [], |r| r.get(0)).unwrap_or(0);
        if remaining_roots == 0 {
            let total_deleted = tx.execute("DELETE FROM tracks WHERE has_root = 1", [])?;
            if total_deleted as u32 > removed_count {
                removed_count = total_deleted as u32;
            }
        }
        tx.commit()?;
    }

    if !to_delete_ids.is_empty() {
        let removed_set: std::collections::HashSet<i64> = to_delete_ids.into_iter().collect();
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
    }

    events::emit(
        app,
        events::LIBRARY_CHANGED,
        LibraryChangedPayload {
            added: 0,
            updated: 0,
            removed: removed_count,
        },
    );

    Ok(())
}

#[tauri::command]
pub async fn library_clean_orphans(app: AppHandle, protect_ids: Option<Vec<i64>>) -> AppResult<u32> {
    let app_clone = app.clone();
    tauri::async_runtime::spawn_blocking(move || library_clean_orphans_blocking(&app_clone, protect_ids))
        .await
        .map_err(|e| AppError::io(e.to_string()))?
}

fn library_clean_orphans_blocking(app: &AppHandle, protect_ids: Option<Vec<i64>>) -> AppResult<u32> {
    let state = app.state::<AppState>();
    let mut conn = state.db.get()?;
    let roots = watch_list(state.clone());
    let protect_set: std::collections::HashSet<i64> = protect_ids.unwrap_or_default().into_iter().collect();

    let (removed_count, deleted_ids): (u32, Vec<i64>) = if roots.is_empty() {
        let mut stmt = conn.prepare("SELECT id FROM tracks WHERE has_root = 1")?;
        let all_ids: Vec<i64> = stmt.query_map([], |r| r.get(0))?.filter_map(|r| r.ok()).collect();
        drop(stmt);

        let mut to_delete = Vec::new();
        let mut to_demote = Vec::new();
        for id in all_ids {
            if protect_set.contains(&id) {
                to_demote.push(id);
            } else {
                to_delete.push(id);
            }
        }

        let count = to_delete.len() as u32;
        if count > 0 || !to_demote.is_empty() {
            let tx = conn.transaction()?;
            for chunk in to_demote.chunks(500) {
                let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                let sql = format!("UPDATE tracks SET has_root = 0 WHERE id IN ({placeholders})");
                let params: Vec<&dyn rusqlite::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::ToSql).collect();
                tx.execute(&sql, rusqlite::params_from_iter(params))?;
            }
            for chunk in to_delete.chunks(500) {
                let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                let sql = format!("DELETE FROM tracks WHERE id IN ({placeholders})");
                let params: Vec<&dyn rusqlite::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::ToSql).collect();
                tx.execute(&sql, rusqlite::params_from_iter(params))?;
            }
            let _ = tx.execute("DELETE FROM track_waveforms WHERE track_id NOT IN (SELECT id FROM tracks)", []);
            let _ = tx.execute(
                "DELETE FROM art_cache WHERE art_hash NOT IN (SELECT DISTINCT art_hash FROM tracks WHERE art_hash IS NOT NULL AND art_hash != '')",
                [],
            );
            tx.commit()?;
        }
        (count, to_delete)
    } else {
        let mut stmt = conn.prepare("SELECT id, path_key FROM tracks WHERE has_root = 1")?;
        let tracks: Vec<(i64, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .filter_map(|r| r.ok())
            .collect();
        drop(stmt);

        let root_keys: Vec<String> = roots.iter().map(|r| {
            crate::app::paths::path_key(std::path::Path::new(r)).trim_end_matches(['\\', '/']).to_lowercase()
        }).collect();

        let mut to_delete = Vec::new();
        let mut to_demote = Vec::new();
        for (id, key) in tracks {
            let key_norm = key.replace('/', "\\").to_lowercase();
            let in_root = root_keys.iter().any(|rk| {
                key_norm == *rk || key_norm.starts_with(&format!("{rk}\\"))
            });
            if !in_root {
                if protect_set.contains(&id) {
                    to_demote.push(id);
                } else {
                    to_delete.push(id);
                }
            }
        }

        let count = to_delete.len() as u32;
        if count > 0 || !to_demote.is_empty() {
            let tx = conn.transaction()?;
            for chunk in to_demote.chunks(500) {
                let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                let sql = format!("UPDATE tracks SET has_root = 0 WHERE id IN ({placeholders})");
                let params: Vec<&dyn rusqlite::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::ToSql).collect();
                tx.execute(&sql, rusqlite::params_from_iter(params))?;
            }
            for chunk in to_delete.chunks(500) {
                let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                let sql = format!("DELETE FROM tracks WHERE id IN ({placeholders})");
                let params: Vec<&dyn rusqlite::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::ToSql).collect();
                tx.execute(&sql, rusqlite::params_from_iter(params))?;
            }
            tx.commit()?;
        }
        (count, to_delete)
    };

    if !deleted_ids.is_empty() {
        let removed_set: std::collections::HashSet<i64> = deleted_ids.into_iter().collect();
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
    }

    if removed_count > 0 {
        events::emit(app, events::LIBRARY_CHANGED, LibraryChangedPayload { added: 0, updated: 0, removed: removed_count });
    }
    Ok(removed_count)
}

/// Cancels any currently running library scan (rescan, add, art backfill)
/// and notifies the UI.
#[tauri::command]
pub fn library_cancel_scan(app: AppHandle) -> AppResult<()> {
    crate::library::import::cancel_all_scans();
    events::emit(&app, events::LIBRARY_SCAN_CANCELLED, ());
    events::emit(
        &app,
        events::LIBRARY_SCAN_PROGRESS,
        ScanProgressPayload {
            root: String::new(),
            done: 0,
            total: 0,
            phase: "cancelled",
        },
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use rusqlite::Connection;
    use std::collections::HashSet;

    #[test]
    fn test_protect_ids_demotes_instead_of_delete() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        // Insert two tracks: one protected, one not
        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, title, added_at, has_root)
             VALUES (1, 'C:\\Music\\song1.mp3', 'c:\\music\\song1.mp3', 'C:\\Music', 100, 100, 'Song1', 0, 1),
                    (2, 'C:\\Music\\song2.mp3', 'c:\\music\\song2.mp3', 'C:\\Music', 100, 100, 'Song2', 0, 1)",
            [],
        ).unwrap();

        let protect_set: HashSet<i64> = [1].into_iter().collect();
        let target_ids = vec![1, 2];

        let mut to_delete = Vec::new();
        let mut to_demote = Vec::new();
        for id in target_ids {
            if protect_set.contains(&id) {
                to_demote.push(id);
            } else {
                to_delete.push(id);
            }
        }

        assert_eq!(to_demote, vec![1]);
        assert_eq!(to_delete, vec![2]);

        for id in to_demote {
            conn.execute("UPDATE tracks SET has_root = 0 WHERE id = ?", [id]).unwrap();
        }
        for id in to_delete {
            conn.execute("DELETE FROM tracks WHERE id = ?", [id]).unwrap();
        }

        // Check track 1 is preserved with has_root = 0
        let has_root: i64 = conn.query_row("SELECT has_root FROM tracks WHERE id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(has_root, 0, "Protected track must be demoted to has_root = 0");

        // Check track 2 is deleted
        let track2_exists: Option<i64> = conn.query_row("SELECT id FROM tracks WHERE id = 2", [], |r| r.get(0)).ok();
        assert!(track2_exists.is_none(), "Unprotected track must be deleted");
    }

    #[test]
    fn test_clean_orphans_empty_roots_with_protect_ids() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        // 3 tracks: track 1 and 2 has_root = 1 (orphaned library tracks), track 3 has_root = 0 (unrooted)
        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, title, added_at, has_root)
             VALUES (1, 'C:\\Music\\song1.mp3', 'c:\\music\\song1.mp3', 'C:\\Music', 100, 100, 'Song1', 0, 1),
                    (2, 'C:\\Music\\song2.mp3', 'c:\\music\\song2.mp3', 'C:\\Music', 100, 100, 'Song2', 0, 1),
                    (3, 'C:\\Music\\song3.mp3', 'c:\\music\\song3.mp3', 'C:\\Music', 100, 100, 'Song3', 0, 0)",
            [],
        ).unwrap();

        // User protects track 1 (it's in a playlist tab)
        let protect_set: HashSet<i64> = [1].into_iter().collect();

        // Simulate the empty-roots branch:
        let mut stmt = conn.prepare("SELECT id FROM tracks WHERE has_root = 1").unwrap();
        let all_ids: Vec<i64> = stmt.query_map([], |r| r.get(0)).unwrap().filter_map(|r| r.ok()).collect();
        drop(stmt);

        let mut to_delete = Vec::new();
        let mut to_demote = Vec::new();
        for id in all_ids {
            if protect_set.contains(&id) {
                to_demote.push(id);
            } else {
                to_delete.push(id);
            }
        }

        assert_eq!(to_demote, vec![1]);
        assert_eq!(to_delete, vec![2]);

        for id in to_demote {
            conn.execute("UPDATE tracks SET has_root = 0 WHERE id = ?", [id]).unwrap();
        }
        for id in to_delete {
            conn.execute("DELETE FROM tracks WHERE id = ?", [id]).unwrap();
        }

        // Check track 1 is demoted to has_root = 0 (no longer appears in library showcase)
        let has_root_1: i64 = conn.query_row("SELECT has_root FROM tracks WHERE id = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(has_root_1, 0);

        // Check track 2 is deleted
        let track2_exists: Option<i64> = conn.query_row("SELECT id FROM tracks WHERE id = 2", [], |r| r.get(0)).ok();
        assert!(track2_exists.is_none());

        // Check track 3 is still untouched with has_root = 0
        let has_root_3: i64 = conn.query_row("SELECT has_root FROM tracks WHERE id = 3", [], |r| r.get(0)).unwrap();
        assert_eq!(has_root_3, 0);

        // Check count of has_root = 1 is 0
        let remaining_library_count: i64 = conn.query_row("SELECT count(*) FROM tracks WHERE has_root = 1", [], |r| r.get(0)).unwrap();
        assert_eq!(remaining_library_count, 0, "All library tracks must be cleaned from showcase");
    }
}

