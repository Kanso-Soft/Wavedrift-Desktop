use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;
use rayon::prelude::*;
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::app::events::{self, ReplayGainProgressPayload, REPLAYGAIN_COMPLETE, REPLAYGAIN_PROGRESS};
use crate::app::state::AppState;
use crate::library::db::Pool;
use crate::library::loudness as loudness_db;

static IS_SCANNING: AtomicBool = AtomicBool::new(false);
static CANCEL_REQUESTED: AtomicBool = AtomicBool::new(false);

/// Deliberately its own pool, not `library::import::get_scanner_pool()` —
/// this needs to be background-priority (see `apply_background_priority`)
/// and, unlike a one-shot user-initiated library import, can run
/// opportunistically any time the watcher sees new files, so it stays more
/// conservative than the import scanner's thread count even on beefy
/// machines: each track here is a *full audio decode* (and for anything
/// needing the ffmpeg fallback, a spawned child process), not a cheap tag
/// read, so the cost per parallel worker is much higher than the import
/// scanner's per-file cost.
pub(crate) fn compute_rg_thread_count(cpus: usize) -> usize {
    // Use at most 1/4 of available logical threads (clamped to 1..=2).
    // Audio decoding is CPU- and I/O-intensive. On spinning HDDs (e.g. 7200 RPM), excessive
    // concurrent reads cause severe seek-thrashing, freezing the system. Limiting to 1..=2
    // workers leaves plenty of physical cores and disk bandwidth free for the UI and playback.
    (cpus / 4).clamp(1, 2)
}

fn rg_thread_count() -> usize {
    let cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2);
    compute_rg_thread_count(cpus)
}

pub(crate) fn should_emit_progress(
    count: usize,
    total: usize,
    now_ms: u64,
    last_emit_ms: &AtomicU64,
) -> bool {
    let prev_ms = last_emit_ms.load(Ordering::Relaxed);
    let is_first = count == 1;
    let is_last = count >= total;
    let should_emit = is_first
        || is_last
        || (now_ms.saturating_sub(prev_ms) >= 250
            && last_emit_ms
                .compare_exchange(prev_ms, now_ms, Ordering::Relaxed, Ordering::Relaxed)
                .is_ok());

    if should_emit && (is_first || is_last) {
        last_emit_ms.store(now_ms, Ordering::Relaxed);
    }
    should_emit
}

static RG_POOL: OnceLock<rayon::ThreadPool> = OnceLock::new();

pub(crate) fn rg_pool() -> &'static rayon::ThreadPool {
    RG_POOL.get_or_init(|| {
        let threads = rg_thread_count();
        log::info!("[replaygain] analysis pool: {threads} workers");
        rayon::ThreadPoolBuilder::new()
            .num_threads(threads)
            .thread_name(|idx| format!("wd-replaygain-{idx}"))
            .start_handler(|_| apply_background_priority())
            .build()
            .expect("failed to build replaygain thread pool")
    })
}

#[derive(Clone, Serialize)]
pub struct ReplayGainStatus {
    pub is_scanning: bool,
    pub scanned: u64,
    pub total: u64,
}

pub fn is_scanning() -> bool {
    IS_SCANNING.load(Ordering::Relaxed)
}

pub fn cancel_scan() {
    CANCEL_REQUESTED.store(true, Ordering::Relaxed);
}

#[cfg(windows)]
pub(crate) fn apply_background_priority() {
    use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_LOWEST};
    unsafe {
        // Lower CPU scheduling priority to lowest so audio playback, WebView2 rendering,
        // and window GUI message pump always take precedence without UI stutters.
        // NOTE: We deliberately do NOT use `THREAD_MODE_BACKGROUND_BEGIN` because
        // in Windows it triggers IoPriorityVeryLow, which chokes HDD disk read throughput
        // down to near zero (0% disk activity) and artificially delays scanning.
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_LOWEST);
    }
}
#[cfg(not(windows))]
pub(crate) fn apply_background_priority() {}

pub fn start_background_scan(app: &AppHandle, pool: &Pool, force_rescan: bool) {
    if !force_rescan {
        if let Some(state) = app.try_state::<AppState>() {
            if !state.auto_scan_replaygain.load(Ordering::Relaxed) {
                log::debug!("ReplayGain auto-scan skipped (auto_scan_replaygain is disabled)");
                return;
            }
        }
    }
    start_scan_internal(app, pool, force_rescan);
}

pub fn start_manual_scan(app: &AppHandle, pool: &Pool, force_rescan: bool) {
    start_scan_internal(app, pool, force_rescan);
}

fn start_scan_internal(app: &AppHandle, pool: &Pool, force_rescan: bool) {
    if IS_SCANNING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        // Already running
        return;
    }
    CANCEL_REQUESTED.store(false, Ordering::Relaxed);

    let app_handle = app.clone();
    let pool_clone = pool.clone();
    let atomics = app.try_state::<AppState>().map(|s| s.player.atomics());

    tauri::async_runtime::spawn_blocking(move || {
        // Guarantees `IS_SCANNING` clears no matter how this closure ends —
        // including an unexpected panic partway through — so one bad track
        // can't permanently wedge every future scan behind the `compare_exchange`
        // guard above for the rest of the process's life.
        struct ScanGuard;
        impl Drop for ScanGuard {
            fn drop(&mut self) {
                IS_SCANNING.store(false, Ordering::Relaxed);
            }
        }
        let _scan_guard = ScanGuard;

        apply_background_priority();
        log::info!("Starting ReplayGain background library scan (force: {})", force_rescan);

        if force_rescan {
            if let Ok(conn) = pool_clone.get() {
                let _ = loudness_db::delete_all(&conn);
            }
        }

        let tracks = match pool_clone.get() {
            Ok(conn) => loudness_db::unscanned_tracks(&conn),
            Err(e) => {
                log::error!("Failed to get DB connection for RG scan: {e}");
                IS_SCANNING.store(false, Ordering::Relaxed);
                return;
            }
        };

        let total = tracks.len();
        if total == 0 {
            log::info!("ReplayGain scan: all tracks already analyzed");
            IS_SCANNING.store(false, Ordering::Relaxed);
            events::emit(&app_handle, REPLAYGAIN_COMPLETE, ());
            return;
        }

        log::info!("ReplayGain scan: found {total} unscanned tracks");

        let (initial_scanned_u64, absolute_total_u64) = match pool_clone.get() {
            Ok(conn) => loudness_db::count_scanned_and_total(&conn),
            Err(_) => (0, total as u64),
        };
        let initial_scanned = initial_scanned_u64 as usize;
        let absolute_total = absolute_total_u64 as usize;

        // Immediately inform the frontend so the UI badge appears without delay
        events::emit(
            &app_handle,
            REPLAYGAIN_PROGRESS,
            ReplayGainProgressPayload {
                current: initial_scanned,
                total: absolute_total,
                track_title: crate::i18n::tr3("Preparing...", "Підготовка...", "Подготовка...").to_string(),
            },
        );

        // Analyzing a track means fully decoding it via a *second*,
        // independent decode session (`decode::open_low_priority`) — for
        // anything that needs the ffmpeg fallback (Opus etc.), that's a
        // second `ffmpeg.exe` process. If that happens to be the exact file
        // the realtime engine is *already* decoding for playback, two
        // concurrent ffmpeg processes against one file is exactly what
        // froze the engine thread earlier (see `audio::decode`'s
        // `skip_symphonia_for` doc comment and `commands::player`'s
        // `ensure_track_loudness`, which learned the same lesson for the
        // per-switch analysis path this scanner replaced). Skip whatever is
        // currently playing on this pass and retry it in a second, short
        // pass at the end — by then playback has almost always moved on.
        let is_now_playing = |track_id: i64| {
            atomics
                .as_ref()
                .map(|a| a.current_track_id.load(Ordering::Relaxed) == track_id)
                .unwrap_or(false)
        };

        let deferred: Mutex<Vec<crate::library::loudness::UnscannedTrack>> = Mutex::new(Vec::new());
        let total_tracks = tracks;
        let progress_counter = AtomicUsize::new(0);
        let scan_start = Instant::now();
        let last_emit_ms = AtomicU64::new(0);

        // Analyzing one track is a full audio decode (a spawned `ffmpeg.exe`
        // for anything needing that fallback) — independent per track, so it
        // parallelizes cleanly across the pool's worker threads, each pinned
        // to background OS priority. Cancellation just stops *launching*
        // new work (`return`s early from in-flight closures) rather than
        // aborting mid-decode — rayon's `for_each` has no clean early-exit,
        // and this is the correct UX for a "cancel" button anyway.
        let analyze_one = |track: &crate::library::loudness::UnscannedTrack, is_deferred_pass: bool| {
            if CANCEL_REQUESTED.load(Ordering::Relaxed) {
                return;
            }

            if !is_deferred_pass {
                let count = progress_counter.fetch_add(1, Ordering::Relaxed) + 1;
                let current = initial_scanned + count;
                let now_ms = scan_start.elapsed().as_millis() as u64;

                if should_emit_progress(count, total, now_ms, &last_emit_ms) {
                    let total_to_report = absolute_total.max(current);
                    events::emit(
                        &app_handle,
                        REPLAYGAIN_PROGRESS,
                        ReplayGainProgressPayload {
                            current,
                            total: total_to_report,
                            track_title: track.title.clone(),
                        },
                    );
                }
            }

            // Skip if track was already analyzed in the meantime (e.g. by an
            // overlapping worker, or a previous run).
            if !force_rescan {
                if let Ok(conn) = pool_clone.get() {
                    let already_has: bool = conn
                        .query_row(
                            "SELECT 1 FROM track_loudness WHERE track_id = ?1",
                            rusqlite::params![track.id],
                            |_| Ok(true),
                        )
                        .unwrap_or(false);
                    if already_has {
                        return;
                    }
                }
            }

            if is_now_playing(track.id) {
                if !is_deferred_pass {
                    deferred.lock().unwrap_or_else(|p| p.into_inner()).push(track.clone());
                }
                // Still playing on the deferred pass too — leave it for the
                // next scan trigger (next track change, next library rescan)
                // rather than wait here indefinitely.
                return;
            }

            // Compute loudness (BS.1770) at low OS process priority (IDLE_PRIORITY_CLASS).
            match crate::audio::loudness::analyze(&track.path) {
                Ok(result) => {
                    if let Ok(conn) = pool_clone.get() {
                        loudness_db::store(&conn, track.id, &result);
                        // If this happens to be the track currently playing, activate ReplayGain live!
                        if let Some(state) = app_handle.try_state::<AppState>() {
                            if state.player.snapshot().current_track_id == Some(track.id) {
                                if let Some(l) = loudness_db::get_cached(&conn, track.id) {
                                    state.player.set_track_loudness(track.id, l);
                                }
                            }
                        }
                    }
                }
                Err(e) => {
                    log::debug!("ReplayGain analyze skipped/failed for {}: {e}", track.path.display());
                }
            }
            // Settling sleep: 15ms (~1 frame) allows SQLite WAL locks to fully release
            // and clears disk elevator queue before opening the next track
            std::thread::sleep(std::time::Duration::from_millis(15));
        };

        rg_pool().install(|| {
            total_tracks.par_iter().for_each(|track| analyze_one(track, false));
        });

        let deferred_tracks: Vec<_> = std::mem::take(&mut *deferred.lock().unwrap_or_else(|p| p.into_inner()));
        if !deferred_tracks.is_empty() && !CANCEL_REQUESTED.load(Ordering::Relaxed) {
            rg_pool().install(|| {
                deferred_tracks.par_iter().for_each(|track| analyze_one(track, true));
            });
        }

        IS_SCANNING.store(false, Ordering::Relaxed);
        events::emit(&app_handle, REPLAYGAIN_COMPLETE, ());
        log::info!("ReplayGain scan finished");
    });
}

#[tauri::command]
pub fn replaygain_scan_library(app: AppHandle, state: State<'_, AppState>, force: Option<bool>) -> Result<(), String> {
    start_manual_scan(&app, &state.db, force.unwrap_or(false));
    Ok(())
}

#[tauri::command]
pub fn replaygain_cancel_scan() -> Result<(), String> {
    cancel_scan();
    Ok(())
}

#[derive(Serialize)]
pub struct ReplayGainTrackInfo {
    pub track_id: i64,
    pub title: String,
    pub analyzed: bool,
    pub track_lufs: Option<f32>,
    pub album_lufs: Option<f32>,
    pub sample_peak: Option<f32>,
}

fn load_track_info(conn: &rusqlite::Connection, track_id: i64) -> Option<ReplayGainTrackInfo> {
    let track = crate::library::query::track_by_id(conn, track_id).ok()??;
    let cached = loudness_db::get_cached(conn, track_id);
    Some(ReplayGainTrackInfo {
        track_id,
        title: track.title,
        analyzed: cached.is_some(),
        track_lufs: cached.map(|c| c.track_lufs),
        album_lufs: cached.and_then(|c| c.album_lufs),
        sample_peak: cached.map(|c| c.peak),
    })
}

#[tauri::command]
pub fn replaygain_get_track_info(
    state: State<'_, AppState>,
    track_id: Option<i64>,
) -> Result<Option<ReplayGainTrackInfo>, String> {
    let tid = match track_id.or_else(|| state.player.snapshot().current_track_id) {
        Some(id) if id >= 0 => id,
        _ => return Ok(None),
    };
    let conn = state.db.get().map_err(|e| e.to_string())?;
    Ok(load_track_info(&conn, tid))
}

#[tauri::command]
pub async fn replaygain_analyze_track(
    state: State<'_, AppState>,
    track_id: Option<i64>,
) -> Result<Option<ReplayGainTrackInfo>, String> {
    let tid = match track_id.or_else(|| state.player.snapshot().current_track_id) {
        Some(id) if id >= 0 => id,
        _ => return Ok(None),
    };
    let pool = state.db.clone();
    let player = state.player.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let track = {
            let conn = pool.get().map_err(|e| e.to_string())?;
            match crate::library::query::track_by_id(&conn, tid).map_err(|e| e.to_string())? {
                Some(t) => t,
                None => return Ok(None),
            }
        };
        let path = std::path::PathBuf::from(&track.path);
        let result = crate::audio::loudness::analyze(&path).map_err(|e| e.to_string())?;
        let conn = pool.get().map_err(|e| e.to_string())?;
        loudness_db::store(&conn, tid, &result);
        if let Some(l) = loudness_db::get_cached(&conn, tid) {
            player.set_track_loudness(tid, l);
        }
        Ok(load_track_info(&conn, tid))
    })
    .await
    .map_err(|e| e.to_string())?
}

async fn analyze_track_ids_batch(
    app: AppHandle,
    pool: Pool,
    player: crate::audio::PlayerHandle,
    track_ids: Vec<i64>,
) -> Result<usize, String> {
    let mut unique_ids = Vec::with_capacity(track_ids.len());
    let mut seen = std::collections::HashSet::with_capacity(track_ids.len());
    for id in track_ids {
        if id > 0 && seen.insert(id) {
            unique_ids.push(id);
        }
    }
    if unique_ids.is_empty() {
        return Ok(0);
    }

    tauri::async_runtime::spawn_blocking(move || {
        let tracks_to_scan: Vec<(i64, std::path::PathBuf, String)> = {
            let conn = pool.get().map_err(|e| e.to_string())?;
            unique_ids
                .iter()
                .filter_map(|&id| {
                    crate::library::query::track_by_id(&conn, id)
                        .ok()
                        .flatten()
                        .map(|t| (t.id, std::path::PathBuf::from(t.path), t.title))
                })
                .collect()
        };

        let total = tracks_to_scan.len();
        if total == 0 {
            return Ok(0);
        }

        let completed = AtomicUsize::new(0);
        let analyzed_count = AtomicUsize::new(0);
        let last_emit = AtomicU64::new(0);
        let start_time = Instant::now();

        rg_pool().install(|| {
            tracks_to_scan.par_iter().for_each(|(id, path, title)| {
                let done = completed.fetch_add(1, Ordering::Relaxed) + 1;
                let elapsed_ms = start_time.elapsed().as_millis() as u64;
                if should_emit_progress(done, total, elapsed_ms, &last_emit) {
                    events::emit(
                        &app,
                        REPLAYGAIN_PROGRESS,
                        ReplayGainProgressPayload {
                            current: done,
                            total,
                            track_title: title.clone(),
                        },
                    );
                }

                if let Ok(result) = crate::audio::loudness::analyze(path) {
                    if let Ok(conn) = pool.get() {
                        loudness_db::store(&conn, *id, &result);
                        analyzed_count.fetch_add(1, Ordering::Relaxed);
                        if player.snapshot().current_track_id == Some(*id) {
                            if let Some(l) = loudness_db::get_cached(&conn, *id) {
                                player.set_track_loudness(*id, l);
                            }
                        }
                    }
                }
            });
        });

        // Refresh active track's loudness once more so updated album_lufs aggregates apply live.
        if let Some(cur_id) = player.snapshot().current_track_id {
            if let Ok(conn) = pool.get() {
                if let Some(l) = loudness_db::get_cached(&conn, cur_id) {
                    player.set_track_loudness(cur_id, l);
                }
            }
        }
        events::emit(&app, REPLAYGAIN_COMPLETE, ());
        Ok(analyzed_count.load(Ordering::Relaxed))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn replaygain_analyze_tracks(
    app: AppHandle,
    state: State<'_, AppState>,
    track_ids: Vec<i64>,
) -> Result<usize, String> {
    analyze_track_ids_batch(app, state.db.clone(), state.player.clone(), track_ids).await
}

#[tauri::command]
pub async fn replaygain_analyze_album_for_track(
    app: AppHandle,
    state: State<'_, AppState>,
    track_id: i64,
) -> Result<usize, String> {
    let track_ids = {
        let conn = state.db.get().map_err(|e| e.to_string())?;
        loudness_db::album_track_ids(&conn, track_id)
    };
    analyze_track_ids_batch(app, state.db.clone(), state.player.clone(), track_ids).await
}

#[tauri::command]
pub fn replaygain_get_status(state: State<'_, AppState>) -> Result<ReplayGainStatus, String> {
    let (scanned, total) = state
        .db
        .get()
        .map(|conn| loudness_db::count_scanned_and_total(&conn))
        .unwrap_or((0, 0));

    Ok(ReplayGainStatus {
        is_scanning: is_scanning(),
        scanned,
        total,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_compute_rg_thread_count() {
        assert_eq!(compute_rg_thread_count(1), 1);
        assert_eq!(compute_rg_thread_count(2), 1);
        assert_eq!(compute_rg_thread_count(3), 1);
        assert_eq!(compute_rg_thread_count(4), 1);
        assert_eq!(compute_rg_thread_count(6), 1);
        assert_eq!(compute_rg_thread_count(8), 2);
        assert_eq!(compute_rg_thread_count(12), 2); // Ryzen 5600: 2 workers (leaves 10 threads, avoids HDD thrashing)
        assert_eq!(compute_rg_thread_count(16), 2);
        assert_eq!(compute_rg_thread_count(32), 2);
        assert_eq!(compute_rg_thread_count(64), 2);
    }

    #[test]
    fn test_should_emit_progress_first_and_last_guarantee() {
        let last_emit_ms = AtomicU64::new(0);
        let total = 100;

        // First track must always emit regardless of time
        assert!(should_emit_progress(1, total, 10, &last_emit_ms));
        assert_eq!(last_emit_ms.load(Ordering::Relaxed), 10);

        // Track 2 arriving 10ms later (< 250ms) must be throttled
        assert!(!should_emit_progress(2, total, 20, &last_emit_ms));

        // Track 10 arriving 260ms after track 1 (now_ms=270, prev_ms=10: 260 >= 250) must emit
        assert!(should_emit_progress(10, total, 270, &last_emit_ms));
        assert_eq!(last_emit_ms.load(Ordering::Relaxed), 270);

        // Track 11 arriving 5ms later (275 - 270 = 5 < 250) must be throttled
        assert!(!should_emit_progress(11, total, 275, &last_emit_ms));

        // Last track (count == total) must always emit even if within 250ms window
        assert!(should_emit_progress(100, total, 280, &last_emit_ms));
        assert_eq!(last_emit_ms.load(Ordering::Relaxed), 280);

        // Track count >= total (overflow edge case) must also emit
        assert!(should_emit_progress(101, total, 185, &last_emit_ms));
    }

    #[test]
    fn test_should_emit_progress_single_track() {
        let last_emit_ms = AtomicU64::new(0);
        // Single track total = 1: track 1 is both first and last
        assert!(should_emit_progress(1, 1, 5, &last_emit_ms));
        assert_eq!(last_emit_ms.load(Ordering::Relaxed), 5);
    }
}

