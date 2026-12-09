use std::path::{Path, PathBuf};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

use crate::app::error::{AppError, AppResult};
use crate::app::state::AppState;

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct CacheStats {
    pub art_cache_bytes: u64,
    pub art_count: u64,
    pub waveforms_cache_bytes: u64,
    pub waveforms_count: u64,
    pub webview_cache_bytes: u64,
    pub db_file_bytes: u64,
    pub replaygain_cache_bytes: u64,
    pub replaygain_count: u64,
    pub video_transcode_bytes: u64,
    pub video_transcode_count: u64,
    pub video_thumbs_bytes: u64,
    pub video_thumbs_count: u64,
    pub play_stats_total_plays: u64,
    pub play_stats_tracks_count: u64,
    pub play_stats_bytes: u64,
    pub total_bytes: u64,
}

fn dir_size(path: &Path) -> u64 {
    if !path.exists() {
        return 0;
    }
    let mut total = 0u64;
    if let Ok(entries) = std::fs::read_dir(path) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                total += dir_size(&p);
            } else if let Ok(meta) = entry.metadata() {
                total += meta.len();
            }
        }
    }
    total
}

fn get_webview_cache_dir(app: &AppHandle) -> Option<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(local_app_data) = std::env::var("LOCALAPPDATA") {
            let p = PathBuf::from(&local_app_data)
                .join("wavedrift")
                .join("EBWebView");
            if p.exists() {
                return Some(p);
            }
            let old_p = PathBuf::from(&local_app_data)
                .join("com.wavedrift.audioplayer")
                .join("EBWebView");
            if old_p.exists() {
                return Some(old_p);
            }
        }
    }
    // Fallback: app data dir
    if let Ok(p) = app.path().app_data_dir() {
        let eb = p.join("EBWebView");
        if eb.exists() {
            return Some(eb);
        }
    }
    None
}

#[tauri::command]
pub async fn cache_get_stats(app: AppHandle, state: State<'_, AppState>) -> AppResult<CacheStats> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || cache_get_stats_blocking(&app, &pool))
        .await
        .map_err(|e| AppError::io(e.to_string()))?
}

fn cache_get_stats_blocking(app: &AppHandle, pool: &crate::library::db::Pool) -> AppResult<CacheStats> {
    let conn = pool.get()?;

    let (art_count, art_cache_bytes): (u64, u64) = conn
        .query_row(
            "SELECT count(*), coalesce(sum(length(data_base64)), 0) FROM art_cache",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or((0, 0));

    let (waveforms_count, waveforms_cache_bytes): (u64, u64) = conn
        .query_row(
            "SELECT count(*), coalesce(sum(length(peaks)), 0) FROM track_waveforms",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or((0, 0));

    let webview_cache_bytes = get_webview_cache_dir(app)
        .map(|p| dir_size(&p))
        .unwrap_or(0);

    let (replaygain_count, replaygain_cache_bytes): (u64, u64) = conn
        .query_row(
            "SELECT count(*), count(*) * 48 FROM track_loudness",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or((0, 0));

    let db_file_bytes = app
        .path()
        .app_data_dir()
        .map(|p| {
            let db = p.join("library.db");
            let wal = p.join("library.db-wal");
            let shm = p.join("library.db-shm");
            let mut s = 0u64;
            if let Ok(m) = std::fs::metadata(db) { s += m.len(); }
            if let Ok(m) = std::fs::metadata(wal) { s += m.len(); }
            if let Ok(m) = std::fs::metadata(shm) { s += m.len(); }
            s
        })
        .unwrap_or(0);

    let (video_transcode_count, video_transcode_bytes): (u64, u64) = conn
        .query_row(
            "SELECT count(*), coalesce(sum(out_bytes), 0) FROM video_cache WHERE status = 'ready'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or((0, 0));

    let (video_thumbs_count, video_thumbs_bytes): (u64, u64) = conn
        .query_row(
            "SELECT count(*), coalesce(sum(length(blob)), 0) FROM video_thumbs",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or((0, 0));

    let (play_stats_tracks_count, play_stats_total_plays): (u64, u64) = conn
        .query_row(
            "SELECT count(*), coalesce(sum(play_count), 0) FROM tracks WHERE missing_since IS NULL AND play_count > 0",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap_or((0, 0));
    let play_stats_bytes = play_stats_tracks_count * 16;

    let total_bytes = art_cache_bytes + waveforms_cache_bytes + webview_cache_bytes + replaygain_cache_bytes + video_transcode_bytes + video_thumbs_bytes;

    Ok(CacheStats {
        art_cache_bytes,
        art_count,
        waveforms_cache_bytes,
        waveforms_count,
        webview_cache_bytes,
        db_file_bytes,
        replaygain_cache_bytes,
        replaygain_count,
        video_transcode_bytes,
        video_transcode_count,
        video_thumbs_bytes,
        video_thumbs_count,
        play_stats_total_plays,
        play_stats_tracks_count,
        play_stats_bytes,
        total_bytes,
    })
}

#[tauri::command]
pub async fn cache_clear(app: AppHandle, state: State<'_, AppState>, scope: String) -> AppResult<CacheStats> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || cache_clear_blocking(&app, &pool, &scope))
        .await
        .map_err(|e| AppError::io(e.to_string()))?
}

fn cache_clear_blocking(app: &AppHandle, pool: &crate::library::db::Pool, scope: &str) -> AppResult<CacheStats> {
    let conn = pool.get()?;

    let clear_art = scope == "all" || scope == "art";
    let clear_waveforms = scope == "all" || scope == "waveforms";
    let clear_webview = scope == "all" || scope == "webview";
    let clear_replaygain = scope == "all" || scope == "replaygain";
    let clear_video = scope == "all" || scope == "video";
    let clear_video_transcode = scope == "video_transcode" || clear_video;
    let clear_video_thumbs = scope == "video_thumbs" || clear_video;
    let clear_play_stats = scope == "play_stats";

    if clear_video_transcode {
        let out_paths: Vec<String> = conn
            .prepare("SELECT out_path FROM video_cache")
            .and_then(|mut s| {
                let v = s.query_map([], |r| r.get(0))?.filter_map(|r| r.ok()).collect();
                Ok(v)
            })
            .unwrap_or_default();
        for p in out_paths {
            let _ = std::fs::remove_file(p);
        }
        let _ = conn.execute("DELETE FROM video_cache", []);
        // `.part` files and extracted subtitles aren't tracked per-row —
        // sweep the whole cache directory rather than leaving them orphaned.
        let remux_dir = crate::commands::video::get_video_remux_dir();
        let _ = std::fs::remove_dir_all(&remux_dir);
        let _ = std::fs::create_dir_all(&remux_dir);
    }

    if clear_video_thumbs {
        let _ = conn.execute("DELETE FROM video_thumbs", []);
    }

    if clear_art {
        crate::commands::library::clear_art_ram_cache();
        let _ = conn.execute("DELETE FROM art_cache", []);
        let _ = conn.execute("UPDATE tracks SET art_hash = NULL, has_art = 0", []);
        crate::app::events::emit(
            app,
            crate::app::events::LIBRARY_CHANGED,
            crate::app::events::LibraryChangedPayload { added: 0, updated: 1, removed: 0 },
        );
    }

    if clear_waveforms {
        let _ = conn.execute("DELETE FROM track_waveforms", []);
    }

    if clear_replaygain {
        crate::commands::replaygain::cancel_scan();
        let _ = crate::library::loudness::delete_all(&conn);
    }

    if clear_play_stats {
        let _ = conn.execute("UPDATE tracks SET play_count = 0, last_played_at = NULL", []);
        crate::app::events::emit(
            app,
            crate::app::events::LIBRARY_CHANGED,
            crate::app::events::LibraryChangedPayload { added: 0, updated: 1, removed: 0 },
        );
    }

    if clear_art || clear_waveforms || clear_replaygain || clear_video_transcode || clear_video_thumbs || clear_play_stats {
        // Reclaim deleted pages from database without stalling active readers/writers:
        // First checkpoint WAL pages, then attempt VACUUM. If SQLite is busy with a background
        // scan or write transaction, log gracefully rather than blocking.
        let _ = conn.execute_batch("PRAGMA wal_checkpoint(PASSIVE);");
        match conn.execute("VACUUM", []) {
            Ok(_) => log::info!("[cache_clear] VACUUM completed successfully"),
            Err(e) => log::info!("[cache_clear] VACUUM deferred (database busy: {e})"),
        }
    }

    if clear_webview {
        if let Some(wv_dir) = get_webview_cache_dir(app) {
            // Only clean Cache subdirectories to avoid corrupting active browser session profile
            let targets = [
                wv_dir.join("Default").join("Cache").join("Cache_Data"),
                wv_dir.join("Default").join("Code Cache"),
                wv_dir.join("Default").join("GPUCache"),
            ];
            for t in &targets {
                if t.exists() {
                    let _ = std::fs::remove_dir_all(t);
                }
            }
        }
    }

    let stats = cache_get_stats_blocking(app, pool);

    if clear_art {
        static ART_REBUILD_GEN: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let gen = ART_REBUILD_GEN.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;

        let app_bg = app.clone();
        let pool_bg = pool.clone();
        let trigger_rg_after_art = clear_replaygain;

        std::thread::Builder::new()
            .name("wavedrift-art-rebuild".into())
            .spawn(move || {
                if let Ok(mut art_conn) = pool_bg.get() {
                    let mut last_art_emit = std::time::Instant::now();
                    match crate::library::import::backfill_art_cache_with_progress(&mut art_conn, |done, total| {
                        if ART_REBUILD_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen {
                            return;
                        }
                        if done == 0 || done >= total || last_art_emit.elapsed() >= std::time::Duration::from_millis(150) {
                            last_art_emit = std::time::Instant::now();
                            crate::app::events::emit(&app_bg, crate::app::events::LIBRARY_SCAN_PROGRESS, crate::app::events::ScanProgressPayload {
                                root: crate::i18n::tr3("Covers", "Обкладинки", "Обложки").to_string(), done, total, phase: "art",
                            });
                        }
                    }) {
                        Ok(updated) if updated > 0 => {
                            log::info!("[cache_clear] auto-rebuilt art cache for {updated} tracks");
                            crate::app::events::emit(&app_bg, crate::app::events::LIBRARY_CHANGED, crate::app::events::LibraryChangedPayload {
                                added: 0, updated: updated as u32, removed: 0,
                            });
                        }
                        Ok(_) => {}
                        Err(e) => log::warn!("[cache_clear] backfill_art_cache error: {e}"),
                    }

                    if ART_REBUILD_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen {
                        return;
                    }

                    let mut last_thumb_emit = std::time::Instant::now();
                    match crate::library::thumbnails::backfill_thumbnails_with_progress(&mut art_conn, |done, total| {
                        if ART_REBUILD_GEN.load(std::sync::atomic::Ordering::SeqCst) != gen {
                            return;
                        }
                        if done == 0 || done >= total || last_thumb_emit.elapsed() >= std::time::Duration::from_millis(150) {
                            last_thumb_emit = std::time::Instant::now();
                            crate::app::events::emit(&app_bg, crate::app::events::LIBRARY_SCAN_PROGRESS, crate::app::events::ScanProgressPayload {
                                root: crate::i18n::tr3("Thumbnails", "Мініатюри", "Миниатюры").to_string(), done, total, phase: "thumbnails",
                            });
                        }
                    }) {
                        Ok(generated) if generated > 0 => {
                            log::info!("[cache_clear] generated {generated} art thumbnails");
                        }
                        Ok(_) => {}
                        Err(e) => log::warn!("[cache_clear] backfill_thumbnails error: {e}"),
                    }
                }

                // If this was a full clear (both art and replaygain), run ReplayGain sequentially AFTER art+thumbs
                if trigger_rg_after_art && ART_REBUILD_GEN.load(std::sync::atomic::Ordering::SeqCst) == gen {
                    if let Some(state) = app_bg.try_state::<crate::app::state::AppState>() {
                        if state.replaygain_enabled.load(std::sync::atomic::Ordering::Relaxed) {
                            crate::commands::replaygain::start_background_scan(&app_bg, &pool_bg, false);
                        }
                    }
                }
            })
            .ok();
    } else if clear_replaygain {
        // Individual ReplayGain clear: start scan immediately (no art backfill in progress)
        if let Some(state) = app.try_state::<crate::app::state::AppState>() {
            if state.replaygain_enabled.load(std::sync::atomic::Ordering::Relaxed) {
                crate::commands::replaygain::start_background_scan(app, pool, false);
            }
        }
    }

    stats
}

#[tauri::command]
pub fn cache_set_limit(state: tauri::State<'_, crate::app::state::AppState>, max_mb: u32) -> AppResult<()> {
    let effective_mb = max_mb.max(1024);

    // Deliberately NOT setting WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS here
    // anymore (it used to overwrite the same env var `main.rs` sets before
    // the WebView2 environment is created). Runtime env mutation here
    // could never have resized the ALREADY-RUNNING browser process's disk
    // cache anyway — WebView2 reads its browser arguments once, at
    // environment creation. Worse, overwriting the var after startup made
    // every SUBSEQUENT `WebviewWindowBuilder::build()` (every Cinema
    // multi-window open) create its environment with a DIFFERENT argument
    // string than the already-running browser process for the same
    // user-data folder — which WebView2 rejects outright with
    // HRESULT 0x8007139F (ERROR_INVALID_STATE). That's the actual reason
    // Ctrl+N / multi-window Cinema silently never produced a second
    // window: this bug, not a build-order race. `std::env::set_var` is
    // also unsound to call from a multi-threaded process in the first
    // place (can race any concurrent `getenv`, including WebView2's own
    // loader). The DB write below is what actually matters — it's read
    // back by `main.rs` at the NEXT launch, before the WebView2
    // environment is created, which is the only point this setting can
    // ever take effect. The settings UI should say "applies after
    // restart" for this control.
    if let Ok(conn) = state.db.get() {
        let _ = conn.execute(
            "INSERT OR REPLACE INTO ui_state (key, value) VALUES ('cache_limit_mb', ?)",
            rusqlite::params![effective_mb.to_string()],
        );
    }

    Ok(())
}
