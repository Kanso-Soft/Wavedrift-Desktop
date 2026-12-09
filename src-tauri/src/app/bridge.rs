use std::path::PathBuf;
use std::thread;
use std::time::Duration;

use crossbeam_channel::Receiver;
use tauri::{AppHandle, Manager};

use super::events::{self, PlayerErrorPayload, ProgressPayload};
use super::state::{lock, AppState};
use crate::audio::EngineEvent;
use crate::commands::player::advance_on_track_end;
use crate::library::query;

/// Forwards engine events to the frontend and drives auto-advance —
/// deliberately outside `audio::engine` so the realtime decoder thread
/// never holds an `AppHandle` (see audio/mod.rs's own note on why).
fn record_and_emit_play(app: &AppHandle, state: &AppState, track_id: i64) {
    if let Ok(conn) = state.db.get() {
        if let Ok(Some((play_count, last_played_at))) = query::record_track_play(&conn, track_id) {
            events::emit(
                app,
                events::LIBRARY_PLAY_STATS,
                events::TrackPlayStatsPayload {
                    track_id,
                    play_count,
                    last_played_at,
                },
            );
        }
    }
}

pub fn spawn_bridge(app: AppHandle, evt_rx: Receiver<EngineEvent>) {
    thread::Builder::new()
        .name("engine-bridge".into())
        .spawn(move || {
            let mut counted_current_track: Option<i64> = None;
            for evt in evt_rx.iter() {
                match evt {
                    EngineEvent::NeedsNextTrack { current_track_id } => {
                        let state = app.state::<AppState>();
                        let next_id = lock(&state.queue).peek_next();
                        if let Some(next_id) = next_id {
                            if let Ok(conn) = state.db.get() {
                                if let Ok(Some(track)) = query::track_by_id(&conn, next_id) {
                                    log::info!("Bridge: preloading next track_id={} ({}) for current track_id={}", next_id, track.path, current_track_id);
                                    state.player.preload_next(PathBuf::from(track.path), next_id);
                                    crate::commands::player::ensure_track_loudness(&state, next_id);
                                }
                            }
                        }
                    }
                    EngineEvent::TrackStarted { track_id, duration_ms } => {
                        super::thumbbar::update_playing_state(true);
                        {
                            let state = app.state::<AppState>();
                            let upcoming = lock(&state.queue).peek_upcoming(10);
                            crate::commands::waveform::enqueue_queue_lookahead(&state, upcoming);
                        }
                        crate::commands::player::ensure_track_loudness(&app.state::<AppState>(), track_id);
                        let state = app.state::<AppState>();
                        let snap = state.player.snapshot();
                        counted_current_track = None;
                        if snap.playing {
                            counted_current_track = Some(track_id);
                            record_and_emit_play(&app, &state, track_id);
                        }
                        events::emit(&app, events::PLAYER_TRACK_CHANGED, serde_json::json!({
                            "track_id": track_id, "duration_ms": duration_ms,
                        }));
                    }
                    EngineEvent::TrackEnded { track_id, is_gapless } => {
                        let state = app.state::<AppState>();
                        let should_stop = {
                            let mut q = lock(&state.queue);
                            if q.stop_after_current {
                                q.stop_after_current = false;
                                true
                            } else if !q.auto_advance {
                                true
                            } else {
                                false
                            }
                        };

                        if should_stop {
                            state.player.stop();
                            events::emit(&app, events::PLAYER_STATE, "stopped");
                        } else if is_gapless {
                            let mut q = lock(&state.queue);
                            let _ = q.next();
                            log::info!("Bridge: gapless track end acknowledged for track_id={track_id}; queue advanced");
                        } else {
                            advance_on_track_end(&state);
                        }
                        counted_current_track = None;
                        events::emit(&app, events::PLAYER_STATE, "track_ended");
                    }
                    EngineEvent::Error { track_id, message } => {
                        super::thumbbar::update_playing_state(false);
                        events::emit(&app, events::PLAYER_ERROR, PlayerErrorPayload { track_id, message });
                    }
                    EngineEvent::Paused => {
                        super::thumbbar::update_playing_state(false);
                        events::emit(&app, events::PLAYER_STATE, "paused");
                    }
                    EngineEvent::Resumed => {
                        super::thumbbar::update_playing_state(true);
                        {
                            let state = app.state::<AppState>();
                            let upcoming = lock(&state.queue).peek_upcoming(10);
                            crate::commands::waveform::enqueue_queue_lookahead(&state, upcoming);
                        }
                        if counted_current_track.is_none() {
                            if let Some(tid) = app.state::<AppState>().player.snapshot().current_track_id {
                                counted_current_track = Some(tid);
                                record_and_emit_play(&app, &app.state::<AppState>(), tid);
                            }
                        }
                        events::emit(&app, events::PLAYER_STATE, "resumed");
                    }
                    EngineEvent::Stopped => {
                        super::thumbbar::update_playing_state(false);
                        counted_current_track = None;
                        events::emit(&app, events::PLAYER_STATE, "stopped");
                    }
                    EngineEvent::OutputDeviceChanged { device_name } => {
                        events::emit(&app, events::PLAYER_DEVICE_CHANGED, events::DeviceChangedPayload { device_name });
                    }
                }
            }
        })
        .expect("spawn engine bridge thread");
}

/// Position ticks at 5Hz while playing — low enough to be free, plenty for
/// a UI to interpolate a smooth-looking seek bar from with
/// requestAnimationFrame between ticks.
pub fn spawn_progress_ticker(app: AppHandle) {
    thread::Builder::new()
        .name("progress-ticker".into())
        .spawn(move || loop {
            thread::sleep(Duration::from_millis(200));
            let state = app.state::<AppState>();
            let snap = state.player.snapshot();
            if snap.playing {
                events::emit(
                    &app,
                    events::PLAYER_PROGRESS,
                    ProgressPayload { position_ms: snap.position_ms, duration_ms: snap.duration_ms },
                );
            }
        })
        .expect("spawn progress ticker thread");
}

use std::sync::atomic::Ordering;

#[derive(serde::Serialize, Clone)]
pub struct SpectrumPayload {
    pub bars: Vec<f32>,
    pub left: f32,
    pub right: f32,
    pub peak_left: f32,
    pub peak_right: f32,
}

#[cfg(windows)]
extern "system" {
    fn timeBeginPeriod(uPeriod: u32) -> u32;
}

/// Spectrum ticks at ~60Hz (16ms) for fluid, responsive real-time animation.
/// Uses 1ms system timer precision on Windows so sleep(16ms) does not oversleep to 31ms.
/// Only emits while something's actually playing.
pub fn spawn_spectrum_ticker(app: AppHandle) {
    thread::Builder::new()
        .name("spectrum-ticker".into())
        .spawn(move || {
            #[cfg(windows)]
            unsafe {
                timeBeginPeriod(1);
            }
            loop {
                thread::sleep(Duration::from_millis(25));
                let state = app.state::<AppState>();
                // If visualizer is hidden/disabled in UI, skip FFT and IPC completely
                if !state.spectrum_enabled.load(Ordering::Relaxed) {
                    thread::sleep(Duration::from_millis(75));
                    continue;
                }
                if !state.player.snapshot().playing {
                    continue;
                }
                // Minimized-to-tray or minimized-to-taskbar means the window is hidden/minimized:
                // skip computing FFTs and pushing evaluate_script payloads into WebView2.
                let is_window_active = app
                    .get_webview_window(events::MAIN_WINDOW)
                    .map(|w| {
                        let visible = w.is_visible().unwrap_or(true);
                        let minimized = w.is_minimized().unwrap_or(false);
                        visible && !minimized
                    })
                    .unwrap_or(true);
                if !is_window_active {
                    thread::sleep(Duration::from_millis(75));
                    continue;
                }
                let n_bars = state.spectrum_bars.load(Ordering::Relaxed);
                let fft_len = state.spectrum_fft_len.load(Ordering::Relaxed);
                let pre_dsp = state.spectrum_pre_dsp.load(Ordering::Relaxed);
                let (bars, left, right, peak_left, peak_right) = state.player.spectrum_and_peaks(n_bars, fft_len, pre_dsp);
                events::emit(&app, events::PLAYER_SPECTRUM, SpectrumPayload { bars, left, right, peak_left, peak_right });
            }
        })
        .expect("spawn spectrum ticker thread");
}
