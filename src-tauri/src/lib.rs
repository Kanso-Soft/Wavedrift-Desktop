mod app;
mod audio;
mod commands;
mod i18n;
mod library;
mod playback;
mod watcher;
mod window_geom;

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

use tauri::{Emitter, Manager, RunEvent, WindowEvent};

use app::bridge;
use app::state::AppState;
use audio::PlayerHandle;
use playback::Queue;

// Forces `tauri dev`'s watcher to actually rebuild — a `Cargo.toml`-only
// change (enabling the `devtools` feature) doesn't always trigger it on its
// own, and F12 kept opening a build compiled before that feature was on.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    app::crash_guard::init();
    tauri::Builder::default()
        .register_asynchronous_uri_scheme_protocol("art", |ctx, request, responder| {
            let app_handle = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let response = crate::commands::library::handle_art_protocol_request(&app_handle, &request);
                responder.respond(response);
            });
        })
        .register_asynchronous_uri_scheme_protocol("video", |ctx, request, responder| {
            let app_handle = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let response = crate::commands::video::handle_video_stream_request(&app_handle, &request);
                responder.respond(response);
            });
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_log::Builder::default()
                .max_file_size(2 * 1024 * 1024)
                .rotation_strategy(tauri_plugin_log::RotationStrategy::KeepOne)
                // Default is UTC, formatted identically to local time (no
                // "Z"/UTC marker) — every timestamp in the log silently read
                // 3 hours behind real wall-clock time here, which is exactly
                // as confusing to correlate against a user's own report of
                // when something happened as it sounds.
                .timezone_strategy(tauri_plugin_log::TimezoneStrategy::UseLocal)
                // Without an explicit level this defaults to Trace, and the
                // `wasapi` crate's `write_to_device`/`get_current_padding`
                // emit a `trace!` on every single audio quantum — hundreds
                // of synchronous log writes per second, from the realtime
                // WASAPI pump thread itself (the one with a ~30ms hard
                // deadline). Confirmed the actual cause of intermittent
                // ~500ms audio glitches: the log file hits its 2MB rotation
                // threshold roughly every 5 minutes of playback at that
                // write rate, and `KeepOne` does a synchronous delete+rename
                // of a 2MB file on whichever thread happens to log at that
                // moment — including the pump thread. Info also keeps
                // `audio health:`-class diagnostics (engine.rs) usable
                // instead of being overwritten within minutes by trace spam.
                .level(log::LevelFilter::Info)
                .level_for("wasapi", log::LevelFilter::Warn)
                .level_for("symphonia", log::LevelFilter::Warn)
                .build(),
        )
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            let is_cinema_flag = args.iter().any(|a| a == "--cinema" || a == "-c");
            let files: Vec<String> = args
                .into_iter()
                .skip(1)
                .filter(|a| !a.starts_with("--") && !a.starts_with("-"))
                .collect();

            let (video_files, audio_files): (Vec<String>, Vec<String>) = files.into_iter().partition(|f| {
                let ext = std::path::Path::new(f).extension().and_then(|s| s.to_str()).map(|s| s.to_lowercase()).unwrap_or_default();
                matches!(
                    ext.as_str(),
                    "mp4" | "mkv" | "webm" | "avi" | "mov" | "flv" | "ts" | "m4v" | "wmv" | "3gp" | "ogv"
                    | "vob" | "mpg" | "mpeg" | "m2ts" | "mts" | "divx" | "rm" | "rmvb" | "asf"
                )
            });

            let cinema_enabled = app.try_state::<AppState>().map(|s| s.cinema_enabled.load(Ordering::Relaxed)).unwrap_or(true);
            let allow_multi = app.try_state::<AppState>().map(|s| s.cinema_allow_multi_windows.load(Ordering::Relaxed)).unwrap_or(false);
            let has_video = !video_files.is_empty() && cinema_enabled;
            let has_audio = !audio_files.is_empty();

            if !video_files.is_empty() && !cinema_enabled {
                log::info!("Ignored {} video file(s) forwarded by a second launch — Cinema is disabled", video_files.len());
            }

            if has_video || is_cinema_flag {
                log::info!("Single instance forwarded to Cinema (has_video: {}, is_flag: {}, multi_windows: {}): {:?}", has_video, is_cinema_flag, allow_multi, video_files);
                let _ = crate::commands::video::open_video_window_impl(app.clone(), if video_files.is_empty() { None } else { Some(video_files) }, allow_multi);
            }

            if has_audio {
                app::tray::show_window(app);
                log::info!("Single instance forwarded {} audio file(s): {:?}", audio_files.len(), audio_files);
                let _ = app.emit("open-files-requested", audio_files);
            } else if !has_video && !is_cinema_flag {
                app::tray::show_window(app);
            }
        }))
        .setup(|app| {
            app::taskbar::init_process_app_id();
            migrate_legacy_app_data();
            let handle = app.handle().clone();

            let data_dir = app.path().app_data_dir()?;
            std::fs::create_dir_all(&data_dir)?;
            let db_path = data_dir.join("library.db");
            let pool = match library::db::open_pool(&db_path) {
                Ok(p) => p,
                Err(e) => {
                    log::error!("Failed to initialize library database at {}: {e}", db_path.display());
                    #[cfg(target_os = "windows")]
                    {
                        use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK};
                        let msg = format!(
                            "Failed to open library database ({}):\n\n{e}\n\n\
                             If you opened an older build after an update, please install or launch the latest Wavedrift build.\0",
                            db_path.display()
                        );
                        let title = "Wavedrift — Startup Error\0";
                        let msg_w: Vec<u16> = msg.encode_utf16().collect();
                        let title_w: Vec<u16> = title.encode_utf16().collect();
                        unsafe {
                            MessageBoxW(std::ptr::null_mut(), msg_w.as_ptr(), title_w.as_ptr(), MB_OK | MB_ICONERROR);
                        }
                    }
                    return Err(e.into());
                }
            };

            // Read before spawning the audio-engine thread — its priority is
            // set once at spawn (see PlayerHandle::spawn), so this has to be
            // known before that call, unlike minimize_to_tray below which
            // only needs to exist by the time the tray menu builds.
            let high_priority_audio: bool = {
                let conn = pool.get()?;
                crate::i18n::init_from_db(&conn);
                conn.query_row("SELECT value FROM ui_state WHERE key = 'high_priority_audio'", [], |r| r.get::<_, String>(0))
                    .map(|v| v == "1")
                    .unwrap_or(true)
            };

            let (player, evt_rx) = PlayerHandle::spawn(high_priority_audio);

            let handle_for_watch = handle.clone();
            let pool_for_watch = pool.clone();
            let watcher = watcher::Watcher::start(pool.clone(), move || {
                app::events::emit(&handle_for_watch, app::events::LIBRARY_CHANGED, app::events::LibraryChangedPayload {
                    added: 0, updated: 0, removed: 0,
                });
                if let Some(state) = handle_for_watch.try_state::<AppState>() {
                    if state.replaygain_enabled.load(std::sync::atomic::Ordering::Relaxed) {
                        crate::commands::replaygain::start_background_scan(&handle_for_watch, &pool_for_watch, false);
                    }
                    if state.auto_scan_waveforms.load(std::sync::atomic::Ordering::Relaxed) {
                        crate::commands::waveform::start_background_scan(&handle_for_watch, &pool_for_watch, false);
                    }
                }
            })?;

            // Re-arm previously registered roots on every launch and clean up orphans
            {
                let conn = pool.get()?;
                let mut stmt = conn.prepare("SELECT path FROM watched_roots")?;
                let roots: Vec<String> = stmt
                    .query_map([], |r| r.get(0))?
                    .filter_map(|r| r.ok())
                    .collect();
                drop(stmt);
                drop(conn);

                if roots.is_empty() {
                    // No watched roots configured: purge any orphaned library tracks
                    if let Ok(conn) = pool.get() {
                        let count: i64 = conn.query_row("SELECT count(*) FROM tracks WHERE has_root = 1", [], |r| r.get(0)).unwrap_or(0);
                        if count > 0 {
                            log::info!("No watched roots configured, purging {count} orphan tracks with has_root = 1");
                            let _ = conn.execute("DELETE FROM tracks WHERE has_root = 1", []);
                            let _ = conn.execute("DELETE FROM art_cache WHERE art_hash NOT IN (SELECT DISTINCT art_hash FROM tracks WHERE art_hash IS NOT NULL AND art_hash != '')", []);
                            app::events::emit(&handle, app::events::LIBRARY_CHANGED, app::events::LibraryChangedPayload {
                                added: 0, updated: 0, removed: count as u32,
                            });
                        }
                    }
                } else {
                    if let Ok(mut conn) = pool.get() {
                        let root_keys: Vec<String> = roots.iter().map(|r| {
                            app::paths::path_key(std::path::Path::new(r)).trim_end_matches(['\\', '/']).to_lowercase()
                        }).collect();

                        let all_tracks: Vec<(i64, String)> = {
                            if let Ok(mut stmt) = conn.prepare("SELECT id, path_key FROM tracks WHERE has_root = 1") {
                                stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                                    .ok()
                                    .map(|iter| iter.filter_map(|r| r.ok()).collect())
                                    .unwrap_or_default()
                            } else {
                                Vec::new()
                            }
                        };

                        let mut orphan_ids = Vec::new();
                        for (id, key) in all_tracks {
                            let key_norm = key.replace('/', "\\").to_lowercase();
                            let in_any_root = root_keys.iter().any(|rk| {
                                key_norm == *rk || key_norm.starts_with(&format!("{rk}\\"))
                            });
                            if !in_any_root {
                                orphan_ids.push(id);
                            }
                        }

                        if !orphan_ids.is_empty() {
                            log::info!("Purging {} orphan tracks not under any active watched root", orphan_ids.len());
                            if let Ok(tx) = conn.transaction() {
                                for chunk in orphan_ids.chunks(500) {
                                    let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                                    let sql = format!("DELETE FROM tracks WHERE id IN ({placeholders})");
                                    let params: Vec<&dyn rusqlite::ToSql> = chunk.iter().map(|id| id as &dyn rusqlite::ToSql).collect();
                                    let _ = tx.execute(&sql, rusqlite::params_from_iter(params));
                                }
                                let _ = tx.execute(
                                    "DELETE FROM art_cache WHERE art_hash NOT IN (SELECT DISTINCT art_hash FROM tracks WHERE art_hash IS NOT NULL AND art_hash != '')",
                                    [],
                                );
                                let _ = tx.commit();
                                app::events::emit(&handle, app::events::LIBRARY_CHANGED, app::events::LibraryChangedPayload {
                                    added: 0, updated: 0, removed: orphan_ids.len() as u32,
                                });
                            }
                        }
                    }

                    let mut root_paths = Vec::new();
                    for root in roots {
                        let path = std::path::PathBuf::from(&root);
                        if let Err(e) = watcher.add_root(&path) {
                            log::warn!("failed to re-arm watch root {root}: {e}");
                            continue;
                        }
                        root_paths.push(path);
                    }

                    let pool2 = pool.clone();
                    let handle2 = handle.clone();
                    tauri::async_runtime::spawn_blocking(move || {
                        // 1.5s initial grace period so app startup, UI rendering,
                        // and immediate user actions (like drag-and-drop) get 100% idle database.
                        std::thread::sleep(std::time::Duration::from_millis(1500));

                        let Some(_guard) = library::import::try_acquire_scan_guard() else {
                            log::info!("[startup reconcile] Scan already in progress, skipping startup reconcile pass");
                            return;
                        };

                        let mut total_added = 0u32;
                        let mut total_updated = 0u32;
                        let mut total_removed = 0u32;

                        if !root_paths.is_empty() {
                            if let Ok(mut conn) = pool2.get() {
                                let mut last_emit = std::time::Instant::now();

                                for path in root_paths {
                                    let root_str = path.to_string_lossy().to_string();
                                    if let Ok(stats) = library::import::scan_root(&mut conn, &path, |done, total| {
                                        if done == 0 || done >= total || last_emit.elapsed() >= std::time::Duration::from_millis(150) {
                                            last_emit = std::time::Instant::now();
                                            app::events::emit(&handle2, app::events::LIBRARY_SCAN_PROGRESS, app::events::ScanProgressPayload {
                                                root: root_str.clone(), done, total, phase: "reconciling",
                                            });
                                        }
                                    }) {
                                        total_added += stats.added;
                                        total_updated += stats.updated;
                                        total_removed += stats.removed;
                                    }
                                }
                            }

                            if total_added > 0 || total_updated > 0 || total_removed > 0 {
                                app::events::emit(&handle2, app::events::LIBRARY_CHANGED, app::events::LibraryChangedPayload {
                                    added: total_added, updated: total_updated, removed: total_removed,
                                });
                            }
                        }

                        // Background art backfill: runs sequentially AFTER scan_root, never concurrently!
                        // This eliminates lock contention between scan_root and backfill_art_cache.
                        if let Ok(mut art_conn) = pool2.get() {
                            let mut last_art_emit = std::time::Instant::now();
                            match library::import::backfill_art_cache_with_progress(&mut art_conn, |done, total| {
                                if done == 0 || done >= total || last_art_emit.elapsed() >= std::time::Duration::from_millis(150) {
                                    last_art_emit = std::time::Instant::now();
                                    app::events::emit(&handle2, app::events::LIBRARY_SCAN_PROGRESS, app::events::ScanProgressPayload {
                                        root: crate::i18n::tr3("Covers", "Обкладинки", "Обложки").to_string(), done, total, phase: "art",
                                    });
                                }
                            }) {
                                Ok(updated) if updated > 0 => {
                                    log::info!("backfilled art cache for {updated} tracks");
                                    app::events::emit(&handle2, app::events::LIBRARY_CHANGED, app::events::LibraryChangedPayload {
                                        added: 0, updated: updated as u32, removed: 0,
                                    });
                                }
                                Ok(_) => {}
                                Err(e) => log::warn!("backfill_art_cache error: {e}"),
                            }
                        }

                        // Thumbnail generation: runs sequentially AFTER the
                        // art-cache backfill above, for the same reason that
                        // one runs after scan_root — decode/resize is real
                        // CPU work on the scanner pool, no point contending
                        // with a pass that's still discovering covers to
                        // generate thumbnails from.
                        if let Ok(mut thumb_conn) = pool2.get() {
                            let mut last_thumb_emit = std::time::Instant::now();
                            match library::thumbnails::backfill_thumbnails_with_progress(&mut thumb_conn, |done, total| {
                                if done == 0 || done >= total || last_thumb_emit.elapsed() >= std::time::Duration::from_millis(150) {
                                    last_thumb_emit = std::time::Instant::now();
                                    app::events::emit(&handle2, app::events::LIBRARY_SCAN_PROGRESS, app::events::ScanProgressPayload {
                                        root: crate::i18n::tr3("Thumbnails", "Мініатюри", "Миниатюры").to_string(), done, total, phase: "thumbnails",
                                    });
                                }
                            }) {
                                Ok(generated) if generated > 0 => {
                                    log::info!("generated {generated} art thumbnails");
                                }
                                Ok(_) => {}
                                Err(e) => log::warn!("backfill_thumbnails error: {e}"),
                            }
                        }

                        if total_added > 0 {
                            if let Some(state) = handle2.try_state::<AppState>() {
                                if state.replaygain_enabled.load(std::sync::atomic::Ordering::Relaxed) {
                                    crate::commands::replaygain::start_background_scan(&handle2, &pool2, false);
                                }
                                if state.auto_scan_waveforms.load(std::sync::atomic::Ordering::Relaxed) {
                                    crate::commands::waveform::start_background_scan(&handle2, &pool2, false);
                                }
                            }
                        }
                    });
                }
            }

            let minimize_to_tray: bool = {
                let conn = pool.get()?;
                conn.query_row("SELECT value FROM ui_state WHERE key = 'minimize_to_tray'", [], |r| r.get::<_, String>(0))
                    .map(|v| v == "1")
                    .unwrap_or(true)
            };

            let trim_ram_in_tray: bool = {
                let conn = pool.get()?;
                conn.query_row("SELECT value FROM ui_state WHERE key = 'trim_ram_in_tray'", [], |r| r.get::<_, String>(0))
                    .map(|v| v == "1")
                    .unwrap_or(true)
            };

            let cinema_enabled: bool = {
                let conn = pool.get()?;
                conn.query_row("SELECT value FROM ui_state WHERE key = 'cinema_enabled'", [], |r| r.get::<_, String>(0))
                    .map(|v| v == "1")
                    .unwrap_or(true)
            };

            let cinema_separate_tray: bool = {
                let conn = pool.get()?;
                conn.query_row("SELECT value FROM ui_state WHERE key = 'cinema_separate_tray'", [], |r| r.get::<_, String>(0))
                    .map(|v| v == "1")
                    .unwrap_or(false)
            };

            let cinema_allow_multi_windows: bool = {
                let conn = pool.get()?;
                conn.query_row("SELECT value FROM ui_state WHERE key = 'cinema_allow_multi_windows'", [], |r| r.get::<_, String>(0))
                    .map(|v| v == "1")
                    .unwrap_or(false)
            };

            let cinema_trim_ram_in_tray: bool = {
                let conn = pool.get()?;
                conn.query_row("SELECT value FROM ui_state WHERE key = 'cinema_trim_ram_in_tray'", [], |r| r.get::<_, String>(0))
                    .map(|v| v == "1")
                    .unwrap_or(true)
            };

            let auto_scan_replaygain: bool = {
                let conn = pool.get()?;
                conn.query_row("SELECT value FROM ui_state WHERE key = 'auto_scan_replaygain'", [], |r| r.get::<_, String>(0))
                    .map(|v| v == "1")
                    .unwrap_or(false)
            };

            let auto_scan_waveforms: bool = {
                let conn = pool.get()?;
                conn.query_row("SELECT value FROM ui_state WHERE key = 'auto_scan_waveforms'", [], |r| r.get::<_, String>(0))
                    .map(|v| v == "1")
                    .unwrap_or(false)
            };

            app.manage(AppState {
                player,
                db: pool,
                watcher,
                queue: Mutex::new(Queue::default()),
                minimize_to_tray: AtomicBool::new(minimize_to_tray),
                trim_ram_in_tray: AtomicBool::new(trim_ram_in_tray),
                cinema_enabled: AtomicBool::new(cinema_enabled),
                cinema_separate_tray: AtomicBool::new(cinema_separate_tray),
                cinema_allow_multi_windows: AtomicBool::new(cinema_allow_multi_windows),
                cinema_trim_ram_in_tray: AtomicBool::new(cinema_trim_ram_in_tray),
                spectrum_bars: AtomicUsize::new(80),
                spectrum_fft_len: AtomicUsize::new(8192),
                high_priority_audio: AtomicBool::new(high_priority_audio),
                replaygain_enabled: AtomicBool::new(false),
                auto_scan_replaygain: AtomicBool::new(auto_scan_replaygain),
                auto_scan_waveforms: AtomicBool::new(auto_scan_waveforms),
                spectrum_pre_dsp: AtomicBool::new(false),
                spectrum_enabled: AtomicBool::new(true),
            });

            app::tray::setup(&handle)?;

            bridge::spawn_bridge(handle.clone(), evt_rx);
            bridge::spawn_progress_ticker(handle.clone());
            bridge::spawn_spectrum_ticker(handle.clone());

            // Cold-start CLI video files or --cinema flag detection -> route to Cinema
            let cli_args: Vec<String> = std::env::args().skip(1).filter(|a| !a.starts_with("--") && !a.starts_with("-")).collect();
            let (cold_video_files, _cold_audio): (Vec<String>, Vec<String>) = cli_args.into_iter().partition(|f| {
                let ext = std::path::Path::new(f).extension().and_then(|s| s.to_str()).map(|s| s.to_lowercase()).unwrap_or_default();
                matches!(
                    ext.as_str(),
                    "mp4" | "mkv" | "webm" | "avi" | "mov" | "flv" | "ts" | "m4v" | "wmv" | "3gp" | "ogv"
                    | "vob" | "mpg" | "mpeg" | "m2ts" | "mts" | "divx" | "rm" | "rmvb" | "asf"
                )
            });

            let is_cinema_flag = std::env::args().any(|a| a == "--cinema" || a == "-c");
            let cinema_enabled = handle.state::<AppState>().cinema_enabled.load(Ordering::Relaxed);
            let is_video_launch = (!cold_video_files.is_empty() && cinema_enabled) || is_cinema_flag;

            // Only show the audio player window if this is NOT a video launch
            if !is_video_launch {
                app::tray::show_window(&handle);
            }

            if is_video_launch {
                if cinema_enabled {
                    let video_app_handle = handle.clone();
                    let files_arg = if cold_video_files.is_empty() { None } else { Some(cold_video_files) };
                    tauri::async_runtime::spawn_blocking(move || {
                        std::thread::sleep(std::time::Duration::from_millis(50));
                        let _ = crate::commands::video::open_video_window_impl(video_app_handle, files_arg, false);
                    });
                } else {
                    log::info!("Ignored cold-start Cinema launch — Cinema is disabled");
                }
            }

            if app::crash_guard::is_safe_mode_active() {
                let handle_safe = handle.clone();
                let _ = app::events::emit(&handle_safe, app::events::APP_SAFE_MODE_TRIGGERED, true);
            }

            #[cfg(windows)]
            {
                if let Some(w) = handle.get_webview_window(app::events::MAIN_WINDOW) {
                    app::webview_harden::harden(&w);
                    app::taskbar::configure_studio_window(&w);
                    if let Ok(hwnd) = w.hwnd() {
                        app::thumbbar::init(&handle, hwnd.0 as windows_sys::Win32::Foundation::HWND);
                    }
                }
                if let Some(video_w) = handle.get_webview_window(app::events::VIDEO_WINDOW) {
                    app::webview_harden::harden(&video_w);
                    app::taskbar::configure_cinema_window(&video_w);
                }
            }

            // Start a 4-second watchdog thread to monitor WebView2 health while window is visible.
            // When Windows goes to Modern Standby (connected standby) or sleeps, it can silently kill
            // the msedgewebview2.exe child processes while leaving the parent running, which other
            // events don't catch if the user didn't minimize/unminimize.
            let watchdog_handle = handle.clone();
            std::thread::spawn(move || {
                loop {
                    std::thread::sleep(std::time::Duration::from_secs(4));
                    if app::tray::is_restarting_ui() {
                        continue;
                    }
                    let Some(window) = watchdog_handle.get_webview_window(app::events::MAIN_WINDOW) else {
                        break;
                    };
                    if !window.is_visible().unwrap_or(false) || crate::window_geom::is_hidden(&window) {
                        continue;
                    }
                    if app::tray::is_webview_healthy(&window) {
                        continue;
                    }

                    // WebView2 legitimately restarts its own child processes sometimes (e.g. GPU bounce).
                    // Give it a 500ms grace period before declaring it dead and re-creating the window.
                    std::thread::sleep(std::time::Duration::from_millis(500));
                    if app::tray::is_restarting_ui() {
                        continue;
                    }
                    if let Some(w) = watchdog_handle.get_webview_window(app::events::MAIN_WINDOW) {
                        if app::tray::is_webview_healthy(&w) {
                            continue;
                        }
                    }

                    log::warn!("Watchdog: WebView2 appears dead/unhealthy while window is visible — recovering...");
                    let recover_handle = watchdog_handle.clone();
                    std::thread::spawn(move || {
                        app::tray::restart_webview_window(&recover_handle);
                    });
                }
            });

            Ok(())
        })
        .on_window_event(|window, event| {
            let label = window.label();
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    if label == app::events::MAIN_WINDOW {
                        let state = window.state::<AppState>();
                        if state.minimize_to_tray.load(Ordering::Relaxed) {
                            api.prevent_close();
                            if let Some(w) = window.get_webview_window(app::events::MAIN_WINDOW) {
                                window_geom::save_current(&w);
                            }
                            let _ = app::events::emit(window.app_handle(), app::events::WINDOW_VISIBILITY, false);
                            app::tray::schedule_debounced_trim(window.app_handle());
                            let _ = window.hide();
                        }
                    } else if label == app::events::VIDEO_WINDOW {
                        api.prevent_close();
                        // `emit` (unlike `emit_to`) broadcasts to every webview in
                        // the app, Cinema windows included — with multiple Cinema
                        // windows open, hiding/closing just THIS one would pause
                        // every other one too. Target this window specifically.
                        let _ = window.emit_to(label, "video:pause", ());
                        let _ = window.hide();
                        app::tray::schedule_debounced_trim(window.app_handle());
                    } else if label.starts_with("video-") {
                        let _ = window.emit_to(label, "video:pause", ());
                        app::tray::schedule_debounced_trim(window.app_handle());
                    }
                }
                // If msedgewebview2.exe was killed while the window was merely
                // minimized to the taskbar (not sent to tray), unminimizing via
                // the taskbar never goes through tray::show_window() — inspect
                // the child process here so a plain taskbar restore also
                // resurrects a dead WebView2 instead of showing a black canvas.
                WindowEvent::Focused(true) => {
                    if label == app::events::MAIN_WINDOW {
                        app::tray::cancel_scheduled_trim();
                        let _ = app::events::emit(window.app_handle(), app::events::WINDOW_VISIBILITY, true);
                    } else if label == app::events::VIDEO_WINDOW || label.starts_with("video-") {
                        app::tray::cancel_scheduled_trim();
                    }
                }
                // Detects taskbar minimize / restore to pause animation loops and schedule RAM trim.
                WindowEvent::Resized(_) => {
                    if label == app::events::MAIN_WINDOW {
                        if let Some(w) = window.get_webview_window(app::events::MAIN_WINDOW) {
                            if let Ok(minimized) = w.is_minimized() {
                                if minimized {
                                    let _ = app::events::emit(window.app_handle(), app::events::WINDOW_VISIBILITY, false);
                                    app::tray::schedule_debounced_trim(window.app_handle());
                                } else if w.is_visible().unwrap_or(false) {
                                    app::tray::cancel_scheduled_trim();
                                    let _ = app::events::emit(window.app_handle(), app::events::WINDOW_VISIBILITY, true);
                                }
                            }
                        }
                    } else if label == app::events::VIDEO_WINDOW || label.starts_with("video-") {
                        // Cinema minimizes: emit pause and schedule safe debounced RAM trim
                        if let Some(w) = window.get_webview_window(label) {
                            if w.is_minimized().unwrap_or(false) {
                                let _ = w.emit_to(label, "video:pause", ());
                                app::tray::schedule_debounced_trim(window.app_handle());
                            } else if w.is_visible().unwrap_or(false) {
                                app::tray::cancel_scheduled_trim();
                            }
                        }
                    }
                }
                WindowEvent::Destroyed => {
                    if label == app::events::VIDEO_WINDOW {
                        crate::commands::video::reset_cinema_mounted();
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::player::player_play,
            commands::player::player_play_in_context,
            commands::player::player_set_playback_order,
            commands::player::player_get_playback_order,
            commands::player::player_toggle_pause,
            commands::player::player_stop,
            commands::player::player_seek,
            commands::player::player_set_volume,
            commands::player::player_list_output_devices,
            commands::player::player_set_output_device,
            commands::player::player_set_wasapi_exclusive,
            commands::player::player_set_output_limiter_mode,
            commands::player::player_set_dsp_chain,
            commands::player::player_set_dsp_routing,
            commands::player::player_set_fade_ms,
            commands::player::player_set_buffer_ms,
            commands::player::player_set_repeat,
            commands::player::player_set_shuffle,
            commands::player::player_set_stop_after_current,
            commands::player::player_get_stop_after_current,
            commands::player::player_set_auto_advance,
            commands::player::player_get_auto_advance,
            commands::player::player_peek_next,
            commands::player::player_peek_prev,
            commands::player::player_seek_relative,
            commands::player::player_set_spectrum_bars,
            commands::player::player_set_spectrum_fft_len,
            commands::player::player_set_spectrum_source,
            commands::player::player_get_spectrum_source,
            commands::player::player_set_spectrum_enabled,
            commands::player::player_get_waveform,
            commands::player::player_snapshot,
            commands::player::queue_snapshot,
            commands::player::player_set_play_order,
            commands::player::player_next,
            commands::player::player_prev,
            commands::player::queue_add,
            commands::player::queue_remove,
            commands::player::queue_clear,
            commands::player::queue_list,
            commands::player::queue_move,
            commands::player::queue_upcoming,
            commands::library::library_query,
            commands::library::library_ordered_ids,
            commands::library::library_track,
            commands::library::library_tracks_by_ids,
            commands::library::library_track_ids_under,
            commands::library::library_facet_values,
            commands::library::library_track_art,
            commands::library::library_track_arts_batch,
            commands::library::library_art_micro_map,
            commands::library::library_save_art,
            commands::library::library_reset_art,
            commands::library::library_remove_track,
            commands::library::library_count_unrooted_tracks,
            commands::library::library_get_unrooted_tracks,
            commands::library::library_remove_unrooted_tracks,
            commands::library::library_count_excluded_tracks,
            commands::library::library_remove_excluded_tracks,
            commands::library::library_import_paths,
            commands::library::library_resolve_playlist_tracks,
            commands::library::get_clipboard_files,
            commands::library::tags_write,
            commands::watch::watch_list,
            commands::watch::watch_get_folder_stats,
            commands::watch::watch_add,
            commands::watch::watch_remove,
            commands::watch::library_rescan_all,
            commands::watch::watch_rescan_one,
            commands::watch::library_clean_orphans,
            commands::watch::library_cancel_scan,
            commands::system::sys_reveal_in_explorer,
            commands::system::sys_reveal_path,
            commands::system::system_set_minimize_to_tray,
            commands::system::system_set_trim_ram_in_tray,
            commands::system::system_set_high_priority_audio,
            commands::system::system_set_art_prefer_embedded,
            commands::system::system_set_ignore_hidden_files,
            commands::system::system_set_excluded_extensions,
            commands::system::system_set_scan_subfolders,
            commands::system::system_is_safe_mode,
            commands::system::system_get_safe_mode_status,
            commands::system::system_reset_safe_mode,
            commands::system::system_get_cli_args,
            commands::system::system_register_file_associations,
            commands::system::system_get_file_associations_status,
            commands::system::system_is_file_associations_registered,
            commands::system::system_open_default_apps,
            commands::system::system_open_powershell,
            commands::system::system_set_cinema_separate_tray,
            commands::system::system_set_auto_scan_replaygain,
            commands::system::system_set_auto_scan_waveforms,
            commands::system::system_get_auto_scan_waveforms,
            commands::system::system_open_hevc_store_search,
            commands::system::system_write_text_file,
            commands::system::system_read_text_file,
            commands::system::minimize_app,
            commands::system::close_app,
            commands::system::toggle_maximize_app,
            commands::converter::converter_check_dependencies,
            commands::converter::converter_start,
            commands::converter::converter_cancel,
            commands::converter::converter_scan_folder,
            commands::converter::get_ffmpeg_info,
            commands::converter::update_ffmpeg,
            commands::cache::cache_get_stats,
            commands::cache::cache_clear,
            commands::cache::cache_set_limit,
            commands::replaygain::replaygain_scan_library,
            commands::replaygain::replaygain_cancel_scan,
            commands::replaygain::replaygain_get_status,
            commands::replaygain::replaygain_get_track_info,
            commands::replaygain::replaygain_analyze_track,
            commands::replaygain::replaygain_analyze_tracks,
            commands::replaygain::replaygain_analyze_album_for_track,
            commands::storage::storage_bootstrap,
            commands::storage::storage_set_batch,
            commands::storage::storage_sync_playlists,
            commands::storage::storage_sync_favorites,
            commands::waveform::waveform_status,
            commands::waveform::waveform_start_scan,
            commands::waveform::waveform_cancel_scan,
            commands::waveform::player_precompute_waveforms,
            commands::vst::vst_scan_plugins,
            commands::vst::vst_open_editor,
            commands::vst::vst_close_editor,
            commands::vst::vst_get_state,
            commands::vst::vst_set_state,
            commands::vst::vst_measure_frequency_response,
            commands::vst::dsp_load_impulse,
            commands::lyrics::get_local_lyrics,
            commands::video::open_video_window,
            commands::video::video_set_always_on_top,
            commands::video::get_video_subtitles,
            commands::video::probe_video_info,
            commands::video::get_default_screenshots_dir,
            commands::video::save_video_screenshot,
            commands::video::get_video_thumbnail,
            commands::video::video_get_watched_folders,
            commands::video::video_set_watched_folders,
            commands::video::video_scan_watched_folders,
            commands::video::video_transcode_status,
            commands::video::video_ready,
            commands::video::video_get_enabled,
            commands::video::video_set_enabled,
            commands::video::video_get_allow_multi_windows,
            commands::video::video_set_allow_multi_windows,
            commands::video::video_get_trim_ram_in_tray,
            commands::video::video_set_trim_ram_in_tray,
            commands::video::video_get_cache_budget_gb,
            commands::video::video_set_cache_budget_gb,
            commands::video::video_get_cache_mode,
            commands::video::video_set_cache_mode,
            commands::video::video_get_ram_buffer_secs,
            commands::video::video_set_ram_buffer_secs,
            commands::video::video_clear_ram_cache,
            commands::video::video_get_thumbs_budget_mb,
            commands::video::video_set_thumbs_budget_mb,
            commands::video::video_cancel_scan,
            commands::video::video_generate_missing_thumbnails,
            commands::video_converter::video_convert_start,
            commands::video_converter::video_convert_cancel,
            commands::video_converter::video_convert_is_running,
            commands::video_ram::video_ram_open,
            commands::video_ram::video_ram_seek,
            commands::video_ram::video_ram_close,
            i18n::set_app_language,
        ])
        .build(tauri::generate_context!())
        .map_err(|e| {
            #[cfg(target_os = "windows")]
            {
                use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_YESNO, IDYES, SW_SHOWNORMAL};
                use windows_sys::Win32::UI::Shell::ShellExecuteW;

                let msg = format!(
                    "Microsoft Edge WebView2 Runtime is required to run the graphical interface.\n\n\
                    The component is missing or corrupted on this system:\n{e}\n\n\
                    Open the official Microsoft page to download WebView2 now?\0"
                );
                let title = "Wavedrift\0";
                let msg_w: Vec<u16> = msg.encode_utf16().collect();
                let title_w: Vec<u16> = title.encode_utf16().collect();

                let res = unsafe {
                    MessageBoxW(
                        std::ptr::null_mut(),
                        msg_w.as_ptr(),
                        title_w.as_ptr(),
                        MB_YESNO | MB_ICONERROR,
                    )
                };

                if res == IDYES {
                    let op: Vec<u16> = "open\0".encode_utf16().collect();
                    let url: Vec<u16> = "https://go.microsoft.com/fwlink/p/?LinkId=2124703\0".encode_utf16().collect();
                    unsafe {
                        ShellExecuteW(
                            std::ptr::null_mut(),
                            op.as_ptr(),
                            url.as_ptr(),
                            std::ptr::null(),
                            std::ptr::null(),
                            SW_SHOWNORMAL,
                        );
                    }
                }
            }
            e
        })
        .expect("error while building tauri application")
        .run(|app_handle, event| {
            match event {
                RunEvent::ExitRequested { code, api, .. } => {
                    // When all windows are closed/hidden, Tao fires ExitRequested with code: None.
                    // If minimize_to_tray is active or UI restart is in progress, prevent Tao from killing the process loop.
                    if code.is_none() {
                        let state = app_handle.state::<AppState>();
                        let is_restarting = app::tray::is_restarting_ui();
                        if is_restarting || state.minimize_to_tray.load(Ordering::Relaxed) {
                            api.prevent_exit();
                            return;
                        }
                    }
                    log::info!("exiting with code: {:?}", code);
                }
                RunEvent::Exit => {
                    if let Some(w) = app_handle.get_webview_window(app::events::MAIN_WINDOW) {
                        window_geom::save_current(&w);
                    }
                }
                _ => {}
            }
        });
}

fn migrate_legacy_app_data() {
    // 1. Roaming AppData: library.db and bin
    if let Some(roaming) = std::env::var_os("APPDATA") {
        let roaming_path = std::path::PathBuf::from(roaming);
        let old_dir = roaming_path.join("com.wavedrift.audioplayer");
        let new_dir = roaming_path.join("wavedrift");

        if old_dir.exists() {
            let _ = std::fs::create_dir_all(&new_dir);

            // Migrate library.db if missing in target
            let old_db = old_dir.join("library.db");
            let new_db = new_dir.join("library.db");
            if old_db.exists() && !new_db.exists() {
                if let Err(e) = std::fs::copy(&old_db, &new_db) {
                    log::warn!("Failed to copy library.db from legacy folder: {e}");
                } else {
                    log::info!("Migrated library.db from {old_db:?} to {new_db:?}");
                    let old_wal = old_dir.join("library.db-wal");
                    let new_wal = new_dir.join("library.db-wal");
                    if old_wal.exists() && !new_wal.exists() {
                        let _ = std::fs::copy(&old_wal, &new_wal);
                    }
                    let old_shm = old_dir.join("library.db-shm");
                    let new_shm = new_dir.join("library.db-shm");
                    if old_shm.exists() && !new_shm.exists() {
                        let _ = std::fs::copy(&old_shm, &new_shm);
                    }
                }
            }

            // Migrate bin directory (FFmpeg / FFprobe) if missing in target
            let old_bin = old_dir.join("bin");
            let new_bin = new_dir.join("bin");
            if old_bin.exists() && !new_bin.exists() {
                if std::fs::create_dir_all(&new_bin).is_ok() {
                    if let Ok(entries) = std::fs::read_dir(&old_bin) {
                        for entry in entries.flatten() {
                            let src = entry.path();
                            if src.is_file() {
                                let dst = new_bin.join(entry.file_name());
                                if !dst.exists() {
                                    let _ = std::fs::copy(&src, &dst);
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    // 2. Local AppData: EBWebView and window geometry
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        let local_path = std::path::PathBuf::from(local);
        let old_dir = local_path.join("com.wavedrift.audioplayer");
        let new_dir = local_path.join("wavedrift");

        if old_dir.exists() {
            let old_eb = old_dir.join("EBWebView");
            let new_eb = new_dir.join("EBWebView");
            if old_eb.exists() && !new_eb.exists() {
                let _ = std::fs::create_dir_all(&new_eb);
                copy_dir_recursive(&old_eb, &new_eb);
                log::info!("Migrated EBWebView directory from legacy folder");
            }
        }

        // Migrate window_geometry.json from legacy "Wavedrift" folder if present
        let old_capitalized = local_path.join("Wavedrift").join("window_geometry.json");
        let new_geom = new_dir.join("window_geometry.json");
        if old_capitalized.exists() && !new_geom.exists() {
            let _ = std::fs::create_dir_all(&new_dir);
            let _ = std::fs::copy(&old_capitalized, &new_geom);
        }
    }
}

fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) {
    if let Ok(entries) = std::fs::read_dir(src) {
        for entry in entries.flatten() {
            let path = entry.path();
            let dest_path = dst.join(entry.file_name());
            if path.is_dir() {
                let _ = std::fs::create_dir_all(&dest_path);
                copy_dir_recursive(&path, &dest_path);
            } else if path.is_file() {
                if !dest_path.exists() {
                    let _ = std::fs::copy(&path, &dest_path);
                }
            }
        }
    }
}

