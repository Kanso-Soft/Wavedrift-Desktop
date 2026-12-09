use std::path::PathBuf;

use serde::Serialize;
use tauri::State;

use crate::app::error::{AppError, AppResult};
use crate::app::state::{lock, AppState};
use crate::audio::{PlayerSnapshot, RepeatMode};
use crate::library::loudness as loudness_db;
use crate::library::model::Track;
use crate::library::query;

/// Applies a cached ReplayGain analysis immediately if one already exists
/// for `track_id`. If not cached, does NOT block or decode in the foreground;
/// ReplayGain is simply bypassed for untagged tracks until the background
/// scanner processes them.
pub fn ensure_track_loudness(state: &AppState, track_id: i64) {
    if !state.replaygain_enabled.load(std::sync::atomic::Ordering::Relaxed) {
        return;
    }
    let pool = state.db.clone();
    let player = state.player.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Ok(conn) = pool.get() {
            if let Some(l) = loudness_db::get_cached(&conn, track_id) {
                player.set_track_loudness(track_id, l);
            }
        }
    });
}

#[derive(Serialize)]
pub struct QueueSnapshot {
    pub repeat: RepeatMode,
    pub shuffle: bool,
    pub stop_after_current: bool,
    pub auto_advance: bool,
    pub order: PlaybackOrder,
    pub len: usize,
    pub current_pos: Option<usize>,
    pub total_items: usize,
}

#[tauri::command]
pub fn player_play(state: State<AppState>, track_id: i64, start_paused: Option<bool>) -> AppResult<()> {
    log::info!("player_play: track_id={}", track_id);
    let track = {
        let conn = state.db.get()?;
        let _ = crate::library::import::reconcile_single_track(&conn, track_id);
        query::track_by_id(&conn, track_id)?.ok_or_else(|| AppError::not_found("track not found"))?
    };
    let path = PathBuf::from(track.path);
    if !path.exists() {
        return Err(AppError::not_found("audio file missing on disk"));
    }
    lock(&state.queue).select(track_id);
    if start_paused.unwrap_or(false) {
        state.player.play_paused(path, track_id);
    } else {
        state.player.play(path, track_id);
    }
    ensure_track_loudness(&state, track_id);
    let upcoming = lock(&state.queue).peek_upcoming(10);
    crate::commands::waveform::enqueue_queue_lookahead(&state, upcoming);
    Ok(())
}

#[tauri::command]
pub fn player_toggle_pause(state: State<AppState>) {
    let snap = state.player.snapshot();
    if snap.current_track_id.is_none() {
        let cur = lock(&state.queue).current();
        if let Some(id) = cur {
            let _ = play_id(&state, Some(id));
            return;
        }
    }
    state.player.toggle_pause();
}

#[tauri::command]
pub fn player_stop(state: State<AppState>) {
    state.player.stop();
}

#[tauri::command]
pub fn player_seek(state: State<AppState>, position_ms: u64) {
    state.player.seek(position_ms);
}

#[tauri::command]
pub fn player_seek_relative(state: State<AppState>, delta_ms: i64) -> AppResult<()> {
    let snap = state.player.snapshot();
    if snap.duration_ms == 0 {
        return Ok(());
    }
    let cur = snap.position_ms as i64;
    let target = (cur + delta_ms).max(0).min(snap.duration_ms as i64) as u64;
    state.player.seek(target);
    Ok(())
}

#[tauri::command]
pub fn player_set_volume(state: State<AppState>, volume: f32) {
    state.player.set_volume(volume);
}

#[tauri::command]
pub fn player_list_output_devices() -> Result<Vec<crate::audio::output::AudioDeviceInfo>, String> {
    crate::audio::output::list_output_devices()
}

#[tauri::command]
pub fn player_set_output_device(state: State<AppState>, device_id: Option<String>) {
    state.player.set_output_device(device_id);
}

#[tauri::command]
pub fn player_set_fade_ms(state: State<AppState>, ms: u32) {
    state.player.set_fade_ms(ms.min(2000));
}

#[tauri::command]
pub fn player_set_buffer_ms(state: State<AppState>, ms: u32) {
    state.player.set_buffer_ms(ms);
}

#[tauri::command]
pub fn player_set_repeat(state: State<AppState>, mode: RepeatMode) {
    lock(&state.queue).repeat = mode;
}

#[tauri::command]
pub fn player_set_shuffle(state: State<AppState>, on: bool) {
    lock(&state.queue).set_shuffle(on);
}

#[tauri::command]
pub fn player_set_stop_after_current(state: State<AppState>, enabled: bool) {
    lock(&state.queue).stop_after_current = enabled;
    if enabled {
        state.player.cancel_preload();
    }
}

#[tauri::command]
pub fn player_get_stop_after_current(state: State<AppState>) -> bool {
    lock(&state.queue).stop_after_current
}

#[tauri::command]
pub fn player_set_auto_advance(state: State<AppState>, enabled: bool) {
    lock(&state.queue).auto_advance = enabled;
    if !enabled {
        state.player.cancel_preload();
    }
}

#[tauri::command]
pub fn player_get_auto_advance(state: State<AppState>) -> bool {
    lock(&state.queue).auto_advance
}

#[tauri::command]
pub fn player_peek_next(state: State<AppState>) -> AppResult<Option<Track>> {
    let next_id = lock(&state.queue).peek_next();
    let Some(id) = next_id else {
        return Ok(None);
    };
    let conn = state.db.get()?;
    query::track_by_id(&conn, id)
}

#[tauri::command]
pub fn player_peek_prev(state: State<AppState>) -> AppResult<Option<Track>> {
    let prev_id = lock(&state.queue).peek_prev();
    let Some(id) = prev_id else {
        return Ok(None);
    };
    let conn = state.db.get()?;
    query::track_by_id(&conn, id)
}

#[tauri::command]
pub fn player_snapshot(state: State<AppState>) -> PlayerSnapshot {
    state.player.snapshot()
}

use crate::playback::PlaybackOrder;

#[tauri::command]
pub fn queue_snapshot(state: State<AppState>) -> QueueSnapshot {
    let q = lock(&state.queue);
    QueueSnapshot {
        repeat: q.repeat,
        shuffle: q.shuffle,
        stop_after_current: q.stop_after_current,
        auto_advance: q.auto_advance,
        order: q.playback_order(),
        len: q.explicit_queue.len(),
        current_pos: q.pos,
        total_items: q.items.len(),
    }
}

#[tauri::command]
pub fn player_play_in_context(state: State<AppState>, track_ids: Vec<i64>, track_id: i64) -> AppResult<()> {
    log::info!("player_play_in_context: track_id={}, queue_len={}", track_id, track_ids.len());
    let track = {
        let conn = state.db.get()?;
        let _ = crate::library::import::reconcile_single_track(&conn, track_id);
        query::track_by_id(&conn, track_id)?.ok_or_else(|| AppError::not_found("track not found"))?
    };
    let path = PathBuf::from(track.path);
    if !path.exists() {
        return Err(AppError::not_found("audio file missing on disk"));
    }
    {
        let mut q = lock(&state.queue);
        q.set_items(track_ids, Some(track_id));
    }
    state.player.play(path, track_id);
    ensure_track_loudness(&state, track_id);
    let upcoming = lock(&state.queue).peek_upcoming(10);
    crate::commands::waveform::enqueue_queue_lookahead(&state, upcoming);
    Ok(())
}

#[tauri::command]
pub fn player_set_playback_order(state: State<AppState>, order: PlaybackOrder) {
    lock(&state.queue).set_playback_order(order);
}

#[tauri::command]
pub fn player_get_playback_order(state: State<AppState>) -> PlaybackOrder {
    lock(&state.queue).playback_order()
}

/// Sets the background playlist order (tracks in active view/table)
#[tauri::command]
pub fn player_set_play_order(state: State<AppState>, track_ids: Vec<i64>, start_track_id: Option<i64>) {
    lock(&state.queue).set_items(track_ids, start_track_id);
    let upcoming = lock(&state.queue).peek_upcoming(10);
    crate::commands::waveform::enqueue_queue_lookahead(&state, upcoming);
}

fn play_id(state: &AppState, id: Option<i64>) -> AppResult<()> {
    let Some(id) = id else {
        state.player.stop();
        return Ok(());
    };
    let track = {
        let conn = state.db.get()?;
        let _ = crate::library::import::reconcile_single_track(&conn, id);
        query::track_by_id(&conn, id)?.ok_or_else(|| AppError::not_found("track not found"))?
    };
    let path = PathBuf::from(track.path);
    if !path.exists() {
        return Err(AppError::not_found("audio file missing on disk"));
    }
    state.player.play(path, id);
    ensure_track_loudness(state, id);
    let upcoming = lock(&state.queue).peek_upcoming(10);
    crate::commands::waveform::enqueue_queue_lookahead(state, upcoming);
    Ok(())
}

#[tauri::command]
pub fn player_next(state: State<AppState>) -> AppResult<()> {
    let next = lock(&state.queue).skip_next();
    play_id(&state, next)
}

#[tauri::command]
pub fn player_prev(state: State<AppState>) -> AppResult<()> {
    let snap = state.player.snapshot();
    if snap.position_ms > 2000 {
        state.player.seek(0);
        return Ok(());
    }
    let prev = lock(&state.queue).prev();
    play_id(&state, prev)
}

/// Appends to the user's explicit queue (plays next before returning to playlist)
#[tauri::command]
pub fn queue_add(state: State<AppState>, track_ids: Vec<i64>) {
    lock(&state.queue).add_explicit(&track_ids);
}

#[tauri::command]
pub fn queue_remove(state: State<AppState>, item_index: usize) {
    lock(&state.queue).remove_explicit(item_index);
}

#[tauri::command]
pub fn queue_clear(state: State<AppState>) {
    lock(&state.queue).clear_explicit();
}

#[derive(serde::Serialize)]
pub struct QueueUpcomingResponse {
    pub explicit: Vec<Track>,
    pub upcoming: Vec<Track>,
}

/// The explicit user queue's tracks (instant, 0 ms query)
#[tauri::command]
pub fn queue_list(state: State<AppState>) -> AppResult<Vec<Track>> {
    let ids = lock(&state.queue).explicit_queue.clone();
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let conn = state.db.get()?;
    query::tracks_by_ids(&conn, &ids)
}

#[tauri::command]
pub fn queue_move(state: State<AppState>, from_index: usize, to_index: usize) {
    lock(&state.queue).move_explicit(from_index, to_index);
}

#[tauri::command]
pub fn queue_upcoming(state: State<AppState>, max_count: Option<usize>) -> AppResult<QueueUpcomingResponse> {
    let limit = max_count.unwrap_or(20).min(100);
    let (explicit_ids, upcoming_ids) = {
        let q = lock(&state.queue);
        (q.explicit_queue.clone(), q.peek_playlist_upcoming(limit))
    };
    let conn = state.db.get()?;
    let explicit = if explicit_ids.is_empty() {
        Vec::new()
    } else {
        query::tracks_by_ids(&conn, &explicit_ids)?
    };
    let upcoming = if upcoming_ids.is_empty() {
        Vec::new()
    } else {
        query::tracks_by_ids(&conn, &upcoming_ids)?
    };
    Ok(QueueUpcomingResponse { explicit, upcoming })
}

/// Called by the engine-event bridge on `TrackEnded` — auto-advance lives
/// entirely on the Rust side (see app/bridge.rs) so playback survives a
/// WebView2 rebuild instead of stopping the moment the frontend that would
/// otherwise drive it disappears.
pub fn advance_on_track_end(state: &AppState) {
    let mut attempts = 0;
    while attempts < 10 {
        let next = lock(&state.queue).next();
        if next.is_none() {
            state.player.stop();
            break;
        }
        match play_id(state, next) {
            Ok(_) => break,
            Err(e) => {
                log::warn!("advance_on_track_end: track {:?} unplayable ({e}), advancing to next", next);
                attempts += 1;
            }
        }
    }
    if attempts >= 10 {
        log::warn!("advance_on_track_end: stopped after 10 consecutive unplayable tracks");
        state.player.stop();
    }
}

#[tauri::command]
pub fn player_set_spectrum_bars(state: State<AppState>, bars: usize) {
    let valid_bars = match bars {
        10 | 20 | 40 | 80 | 160 => bars,
        _ => 80,
    };
    state.spectrum_bars.store(valid_bars, std::sync::atomic::Ordering::Relaxed);
}

#[tauri::command]
pub fn player_set_spectrum_fft_len(state: State<AppState>, len: usize) {
    let valid_len = match len {
        2048 | 4096 | 8192 => len,
        _ => 8192,
    };
    state.spectrum_fft_len.store(valid_len, std::sync::atomic::Ordering::Relaxed);
}

/// `source`: `"pre_dsp"` = raw audio before DSP processing,
/// `"post_dsp"` (default) = audio after the full DSP chain.
#[tauri::command]
pub fn player_set_spectrum_source(state: State<AppState>, source: String) {
    let pre_dsp = source == "pre_dsp";
    state.spectrum_pre_dsp.store(pre_dsp, std::sync::atomic::Ordering::Relaxed);
    log::info!("Spectrum source switched: source='{}' (pre_dsp={})", source, pre_dsp);
}

#[tauri::command]
pub fn player_get_spectrum_source(state: State<AppState>) -> String {
    if state.spectrum_pre_dsp.load(std::sync::atomic::Ordering::Relaxed) {
        "pre_dsp".to_string()
    } else {
        "post_dsp".to_string()
    }
}

#[tauri::command]
pub fn player_set_spectrum_enabled(state: State<AppState>, enabled: bool) {
    state.spectrum_enabled.store(enabled, std::sync::atomic::Ordering::Relaxed);
}

#[tauri::command]
pub fn player_set_wasapi_exclusive(state: State<AppState>, enabled: bool) {
    state.player.set_wasapi_exclusive(enabled);
}

#[tauri::command]
pub fn player_set_output_limiter_mode(state: State<AppState>, mode: String) {
    let code = match mode.as_str() {
        "soft_clip" => 1,
        "limiter" => 2,
        _ => 0,
    };
    state.player.set_output_limiter_mode(code);
}

#[tauri::command]
pub fn player_set_dsp_chain(
    app: tauri::AppHandle,
    state: State<AppState>,
    chain: Vec<crate::audio::dsp::DspItemConfig>,
    flush: Option<bool>,
) {
    if crate::app::crash_guard::is_safe_mode_active() && !chain.is_empty() {
        log::warn!("player_set_dsp_chain ignored because Safe Mode is active!");
        state.player.set_dsp_chain(Vec::new(), true);
        return;
    }
    let do_flush = flush.unwrap_or(false);
    let has_replaygain = chain.iter().any(|item| item.enabled && item.dsp_type == "replaygain");
    let was_enabled = state.replaygain_enabled.swap(has_replaygain, std::sync::atomic::Ordering::Relaxed);
    state.player.set_dsp_chain(chain, do_flush);

    if has_replaygain && (!was_enabled || do_flush) {
        let current_tid = state.player.atomics().current_track_id.load(std::sync::atomic::Ordering::Relaxed);
        if current_tid >= 0 {
            ensure_track_loudness(&state, current_tid);
        }
        if !was_enabled {
            crate::commands::replaygain::start_background_scan(&app, &state.db, false);
        }
    }
}

#[tauri::command]
pub fn player_set_dsp_routing(
    app: tauri::AppHandle,
    state: State<AppState>,
    mut routing: crate::audio::dsp::DspRoutingConfig,
    flush: Option<bool>,
) {
    if crate::app::crash_guard::is_safe_mode_active() {
        routing.master_enabled = false;
        routing.raw_chain.clear();
    }
    let do_flush = flush.unwrap_or(false);
    let has_replaygain = routing.master_enabled
        && (routing.raw_chain.iter().any(|item| item.enabled && item.dsp_type == "replaygain")
            || routing
                .active_profile_id
                .as_deref()
                .and_then(|aid| routing.profiles.iter().find(|p| p.id == aid))
                .map_or(false, |p| p.chain.iter().any(|item| item.enabled && item.dsp_type == "replaygain")));
    let was_enabled = state.replaygain_enabled.swap(has_replaygain, std::sync::atomic::Ordering::Relaxed);
    state.player.set_dsp_routing(routing, do_flush);

    if has_replaygain && (!was_enabled || do_flush) {
        let current_tid = state.player.atomics().current_track_id.load(std::sync::atomic::Ordering::Relaxed);
        if current_tid >= 0 {
            ensure_track_loudness(&state, current_tid);
        }
        if !was_enabled {
            crate::commands::replaygain::start_background_scan(&app, &state.db, false);
        }
    }
}

#[tauri::command]
pub async fn player_get_waveform(state: State<'_, AppState>, track_id: i64) -> AppResult<Vec<u8>> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || player_get_waveform_blocking(&pool, track_id))
        .await
        .map_err(|e| AppError::io(e.to_string()))?
}

fn player_get_waveform_blocking(pool: &crate::library::db::Pool, track_id: i64) -> AppResult<Vec<u8>> {
    let conn = pool.get()?;
    let cached: Option<Vec<u8>> = conn
        .query_row(
            "SELECT peaks FROM track_waveforms WHERE track_id = ?",
            [track_id],
            |r| r.get(0),
        )
        .ok();

    if let Some(peaks) = cached {
        if peaks.len() >= 1600 {
            return Ok(peaks);
        }
    }

    let track = query::track_by_id(&conn, track_id)?
        .ok_or_else(|| AppError::not_found("track not found"))?;

    drop(conn);

    let path = PathBuf::from(track.path);
    let peaks = crate::audio::decode::compute_waveform(&path, 800)
        .map_err(|e| AppError::new("waveform_error", e))?;

    if let Ok(conn) = pool.get() {
        let _ = conn.execute(
            "INSERT OR REPLACE INTO track_waveforms (track_id, peaks) VALUES (?, ?)",
            rusqlite::params![track_id, peaks],
        );
    }

    Ok(peaks)
}
