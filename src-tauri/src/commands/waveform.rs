use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::app::error::AppResult;
use crate::app::events::{self, WaveformScanProgressPayload, WAVEFORM_SCAN_COMPLETE, WAVEFORM_SCAN_PROGRESS};
use crate::app::state::AppState;
use crate::library::db::Pool;

static IS_LIBRARY_SCANNING: AtomicBool = AtomicBool::new(false);
static CANCEL_REQUESTED: AtomicBool = AtomicBool::new(false);

static QUEUE_PENDING: OnceLock<Mutex<VecDeque<i64>>> = OnceLock::new();
static QUEUE_WORKER_RUNNING: AtomicBool = AtomicBool::new(false);

fn queue_pending() -> &'static Mutex<VecDeque<i64>> {
    QUEUE_PENDING.get_or_init(|| Mutex::new(VecDeque::new()))
}

#[cfg(windows)]
pub(crate) fn apply_background_priority() {
    use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_LOWEST};
    unsafe {
        let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_LOWEST);
    }
}
#[cfg(not(windows))]
pub(crate) fn apply_background_priority() {}

pub fn is_library_scanning() -> bool {
    IS_LIBRARY_SCANNING.load(Ordering::Relaxed)
}

pub fn cancel_scan() {
    CANCEL_REQUESTED.store(true, Ordering::Relaxed);
}

#[derive(Clone, Serialize)]
pub struct WaveformStatus {
    pub is_scanning: bool,
    pub scanned: usize,
    pub total: usize,
}

pub fn should_emit_progress(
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

/// Computes and caches waveform for a single track if not already cached.
/// Returns true if waveform was computed, false if already cached or missing.
pub fn compute_and_cache_waveform(pool: &Pool, track_id: i64) -> Result<bool, String> {
    let conn = pool.get().map_err(|e| e.to_string())?;

    // 1. Check if already cached (800 points * 2 bytes = 1600 bytes)
    let cached_len: Option<usize> = conn
        .query_row(
            "SELECT length(peaks) FROM track_waveforms WHERE track_id = ?",
            [track_id],
            |r| r.get(0),
        )
        .ok();

    if let Some(len) = cached_len {
        if len >= 1600 {
            return Ok(false);
        }
    }

    // 2. Query track path
    let track_path: Option<String> = conn
        .query_row(
            "SELECT path FROM tracks WHERE id = ?",
            [track_id],
            |r| r.get(0),
        )
        .ok();

    drop(conn);

    let Some(path_str) = track_path else {
        return Ok(false);
    };

    let path = PathBuf::from(path_str);
    if !path.exists() {
        return Ok(false);
    }

    // 3. Compute waveform (800 points, 1600 bytes)
    let peaks = crate::audio::decode::compute_waveform(&path, 800)?;

    // 4. Save to DB
    if let Ok(conn) = pool.get() {
        let _ = conn.execute(
            "INSERT OR REPLACE INTO track_waveforms (track_id, peaks) VALUES (?, ?)",
            rusqlite::params![track_id, peaks],
        );
    }

    Ok(true)
}

/// Enqueues upcoming playback queue tracks (high priority) for waveform precalculation.
/// Runs in a dedicated background task at lowest OS thread priority, ensuring
/// upcoming tracks are ready in SQLite when the user advances or selects them.
pub fn enqueue_queue_lookahead(state: &AppState, upcoming_ids: Vec<i64>) {
    if upcoming_ids.is_empty() {
        return;
    }

    // Add unique IDs to the pending queue
    {
        let mut q = queue_pending().lock().unwrap();
        for id in upcoming_ids {
            if !q.contains(&id) {
                // Keep queue bounded to at most 20 tracks
                if q.len() >= 20 {
                    q.pop_back();
                }
                q.push_back(id);
            }
        }
    }

    // Launch worker if not already running
    if QUEUE_WORKER_RUNNING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_ok() {
        let pool = state.db.clone();
        let atomics = state.player.atomics();

        tauri::async_runtime::spawn_blocking(move || {
            apply_background_priority();

            struct WorkerGuard;
            impl Drop for WorkerGuard {
                fn drop(&mut self) {
                    QUEUE_WORKER_RUNNING.store(false, Ordering::Relaxed);
                }
            }
            let _guard = WorkerGuard;

            loop {
                let next_id = {
                    let mut q = queue_pending().lock().unwrap();
                    q.pop_front()
                };

                let Some(track_id) = next_id else {
                    break;
                };

                // Check if playing track
                let is_playing = atomics.current_track_id.load(Ordering::Relaxed) == track_id;
                if !is_playing {
                    let _ = compute_and_cache_waveform(&pool, track_id);
                }

                // Cooperative pacing: 15ms sleep between tracks to keep I/O light
                thread::sleep(Duration::from_millis(15));
            }
        });
    }
}

/// Starts opportunistic background scan of the entire library if `auto_scan_waveforms` is enabled.
pub fn start_background_scan(app: &AppHandle, pool: &Pool, force_rescan: bool) {
    if !force_rescan {
        if let Some(state) = app.try_state::<AppState>() {
            if !state.auto_scan_waveforms.load(Ordering::Relaxed) {
                log::debug!("Waveform library auto-scan skipped (auto_scan_waveforms is disabled)");
                return;
            }
        }
    }
    start_scan_internal(app, pool, force_rescan);
}

pub fn start_manual_scan(app: &AppHandle, pool: &Pool, force_rescan: bool) {
    start_scan_internal(app, pool, force_rescan);
}

struct UnscannedWaveformTrack {
    id: i64,
    title: String,
}

fn fetch_unscanned_tracks(pool: &Pool) -> Vec<UnscannedWaveformTrack> {
    let Ok(conn) = pool.get() else {
        return Vec::new();
    };

    let mut stmt = match conn.prepare(
        "SELECT id, title FROM tracks 
         WHERE id NOT IN (SELECT track_id FROM track_waveforms WHERE length(peaks) >= 1600)
         ORDER BY id ASC"
    ) {
        Ok(s) => s,
        Err(e) => {
            log::error!("Failed to prepare unscanned waveform query: {e}");
            return Vec::new();
        }
    };

    let rows = stmt.query_map([], |r| {
        Ok(UnscannedWaveformTrack {
            id: r.get(0)?,
            title: r.get::<_, Option<String>>(1)?.unwrap_or_else(|| crate::i18n::tr3("Untitled", "Без назви", "Без названия").to_string()),
        })
    });

    match rows {
        Ok(iter) => iter.filter_map(|r| r.ok()).collect(),
        Err(e) => {
            log::error!("Failed to query unscanned waveform tracks: {e}");
            Vec::new()
        }
    }
}

fn count_waveform_stats(pool: &Pool) -> (usize, usize) {
    let Ok(conn) = pool.get() else {
        return (0, 0);
    };

    let scanned: usize = conn
        .query_row(
            "SELECT count(*) FROM track_waveforms WHERE length(peaks) >= 1600",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    let total: usize = conn
        .query_row("SELECT count(*) FROM tracks", [], |r| r.get(0))
        .unwrap_or(0);

    (scanned, total)
}

fn start_scan_internal(app: &AppHandle, pool: &Pool, force_rescan: bool) {
    if IS_LIBRARY_SCANNING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        log::debug!("Waveform library scan already in progress");
        return;
    }
    CANCEL_REQUESTED.store(false, Ordering::Relaxed);

    let app_handle = app.clone();
    let pool_clone = pool.clone();

    tauri::async_runtime::spawn_blocking(move || {
        struct ScanGuard;
        impl Drop for ScanGuard {
            fn drop(&mut self) {
                IS_LIBRARY_SCANNING.store(false, Ordering::Relaxed);
            }
        }
        let _guard = ScanGuard;

        apply_background_priority();
        log::info!("Starting background Waveform library pre-scan (force: {force_rescan})");

        if force_rescan {
            if let Ok(conn) = pool_clone.get() {
                let _ = conn.execute("DELETE FROM track_waveforms", []);
            }
        }

        let tracks = fetch_unscanned_tracks(&pool_clone);
        let total_unscanned = tracks.len();

        let (scanned_count, total_count) = count_waveform_stats(&pool_clone);
        if total_unscanned == 0 {
            log::info!("Waveform pre-scan: all tracks already computed ({scanned_count}/{total_count})");
            events::emit(&app_handle, WAVEFORM_SCAN_COMPLETE, ());
            return;
        }

        log::info!("Waveform pre-scan: {total_unscanned} unscanned tracks (total library: {total_count})");

        events::emit(
            &app_handle,
            WAVEFORM_SCAN_PROGRESS,
            WaveformScanProgressPayload {
                current: scanned_count,
                total: total_count,
                track_title: crate::i18n::tr3("Preparing waveform...", "Підготовка форми хвилі...", "Подготовка формы волны...").to_string(),
            },
        );

        let progress_counter = AtomicUsize::new(0);
        let scan_start = Instant::now();
        let last_emit_ms = AtomicU64::new(0);

        for track in tracks {
            // Check cancellation or auto-scan toggle
            if CANCEL_REQUESTED.load(Ordering::Relaxed) {
                log::info!("Waveform library pre-scan cancelled by request");
                break;
            }
            if let Some(state) = app_handle.try_state::<AppState>() {
                if !state.auto_scan_waveforms.load(Ordering::Relaxed) && !force_rescan {
                    log::info!("Waveform library pre-scan stopped (auto_scan_waveforms turned off)");
                    break;
                }
            }

            // Yield if ReplayGain is actively scanning to avoid CPU/disk thrashing
            while crate::commands::replaygain::is_scanning() {
                if CANCEL_REQUESTED.load(Ordering::Relaxed) {
                    break;
                }
                thread::sleep(Duration::from_millis(250));
            }

            // Yield if high priority queue worker is active
            while QUEUE_WORKER_RUNNING.load(Ordering::Relaxed) {
                if CANCEL_REQUESTED.load(Ordering::Relaxed) {
                    break;
                }
                thread::sleep(Duration::from_millis(50));
            }

            // Skip if currently playing
            let is_playing = app_handle
                .try_state::<AppState>()
                .map(|s| s.player.atomics().current_track_id.load(Ordering::Relaxed) == track.id)
                .unwrap_or(false);

            if !is_playing {
                let _ = compute_and_cache_waveform(&pool_clone, track.id);
            }

            let count = progress_counter.fetch_add(1, Ordering::Relaxed) + 1;
            let current = scanned_count + count;
            let now_ms = scan_start.elapsed().as_millis() as u64;

            if should_emit_progress(count, total_unscanned, now_ms, &last_emit_ms) {
                let total_to_report = total_count.max(current);
                events::emit(
                    &app_handle,
                    WAVEFORM_SCAN_PROGRESS,
                    WaveformScanProgressPayload {
                        current,
                        total: total_to_report,
                        track_title: track.title.clone(),
                    },
                );
            }

            // Cooperative settling pause: 25ms between tracks
            thread::sleep(Duration::from_millis(25));
        }

        log::info!("Waveform library pre-scan finished");
        events::emit(&app_handle, WAVEFORM_SCAN_COMPLETE, ());
    });
}

// ---------------------------------------------------------------------------
// Tauri IPC Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn waveform_status(state: State<AppState>) -> AppResult<WaveformStatus> {
    let (scanned, total) = count_waveform_stats(&state.db);
    Ok(WaveformStatus {
        is_scanning: is_library_scanning(),
        scanned,
        total,
    })
}

#[tauri::command]
pub fn waveform_start_scan(app: AppHandle, state: State<AppState>, force_rescan: Option<bool>) -> AppResult<()> {
    start_manual_scan(&app, &state.db, force_rescan.unwrap_or(false));
    Ok(())
}

#[tauri::command]
pub fn waveform_cancel_scan() -> AppResult<()> {
    cancel_scan();
    Ok(())
}

#[tauri::command]
pub fn player_precompute_waveforms(state: State<AppState>, track_ids: Vec<i64>) -> AppResult<()> {
    enqueue_queue_lookahead(&state, track_ids);
    Ok(())
}
