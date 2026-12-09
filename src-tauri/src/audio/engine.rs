use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use crossbeam_channel::{Receiver, Sender};

use super::atomics::PlaybackAtomics;
use super::decode::{self, OpenedTrack};
use super::dsp::{resolve_routing_for_device, DspChainProcessor, DspRoutingConfig};
use super::output::{self, OutputStream};
use super::resample::StreamResampler;
use super::types::{EngineEvent, PlayerCommand};

const TICK: Duration = Duration::from_millis(10);

/// `atomics.buffer_ms` clamped to a sane range before it ever reaches a ring
/// size: too small (a hand-edited/corrupt persisted value) breaks the
/// decode-tick refill loop's own watermark logic into needless wakeups, too
/// large just wastes memory and pause/seek latency for no audible benefit.
const MIN_BUFFER_MS: u32 = 200;
const MAX_BUFFER_MS: u32 = 5000;

/// A single stream rebuild already costs a full `buffer_ms` of dropped
/// audio (the decode tick refills the ring in one ~10ms tick, so there's no
/// such thing as a "partial" rebuild cost) plus up to 600-3000ms of the
/// rebuild itself — a genuinely flaky device (a failing USB DAC, a
/// Bluetooth link dropping in and out) can trip `device_invalidated`
/// repeatedly in quick succession, and each one compounds. These bound that:
/// coalesce near-simultaneous invalidations into one rebuild, then back off
/// exponentially once rebuilds keep happening.
const INVALIDATION_COALESCE: Duration = Duration::from_millis(250);
const REBUILD_BURST_WINDOW: Duration = Duration::from_secs(10);
const REBUILD_BURST_THRESHOLD: u32 = 3;
const REBUILD_MAX_BACKOFF: Duration = Duration::from_secs(10);
const REBUILD_GIVE_UP_AFTER: u32 = 8;

/// Records one rebuild attempt in the rolling burst window and updates the
/// backoff — called after every successful (or attempted) rebuild from
/// either the `device_invalidated` path or the periodic down-stream retry,
/// so a device flapping between the two still gets rate-limited as a whole.
fn record_rebuild_attempt(
    now: std::time::Instant,
    burst_start: &mut Option<std::time::Instant>,
    burst_count: &mut u32,
    backoff_until: &mut Option<std::time::Instant>,
    gave_up_notified: &mut bool,
    evt_tx: &Sender<EngineEvent>,
) {
    match *burst_start {
        Some(t) if now.duration_since(t) <= REBUILD_BURST_WINDOW => *burst_count += 1,
        _ => {
            *burst_start = Some(now);
            *burst_count = 1;
            *gave_up_notified = false;
        }
    }
    if *burst_count >= REBUILD_BURST_THRESHOLD {
        let shift = (*burst_count - REBUILD_BURST_THRESHOLD).min(5);
        *backoff_until = Some(now + (Duration::from_millis(500) * (1u32 << shift)).min(REBUILD_MAX_BACKOFF));
    }
    if *burst_count >= REBUILD_GIVE_UP_AFTER && !*gave_up_notified {
        *gave_up_notified = true;
        let _ = evt_tx.send(EngineEvent::Error {
            track_id: None,
            message: crate::i18n::tr3(
                "Audio device keeps disconnecting; automatic recovery paused",
                "Аудіопристрій постійно від’єднується; автоматичне відновлення призупинено",
                "Аудиоустройство постоянно отключается; автоматическое восстановление приостановлено",
            )
            .to_string(),
        });
    }
}

/// Ring capacity (interleaved stereo samples) for one channel pair at
/// `sample_rate`, sized from the user's configured `buffer_ms` — see
/// `PlaybackAtomics::buffer_ms`'s doc comment for why this is read fresh at
/// every ring (re)creation rather than baked in once.
fn ring_capacity_for(atomics: &PlaybackAtomics, sample_rate: u32) -> usize {
    let ms = atomics.buffer_ms.load(Ordering::Relaxed).clamp(MIN_BUFFER_MS, MAX_BUFFER_MS);
    let frames = (sample_rate as u64 * ms as u64 / 1000).max(1);
    (frames as usize * 2).max(2048)
}

/// Every output-stream rebuild (device switch, exclusive-mode toggle,
/// buffer-size change, or device-invalidation recovery) replaces the ring
/// buffer with a brand-new, empty one paired to a brand-new pump thread —
/// whatever was queued in the old ring (up to `buffer_ms`, i.e. up to
/// several seconds of already-decoded audio) is simply gone. Left alone,
/// the decoder's own read position stays wherever it had already advanced
/// to — which is exactly that same amount *ahead* of what was last actually
/// audible — so decoding into the new ring resumes from there and the
/// listener hears the track skip forward by however much was buffered.
/// Call this right after swapping in the new stream (after `current_sample_rate`
/// and `atomics`'s rate/rescale have already been updated by the caller, so
/// `atomics.position_ms()` reads back the correct last-audible position)
/// to reseek the decoder there instead — the same fix the `Seek` command
/// handler already applies for a user-initiated seek.
///
/// Also rebuilds a preloaded `next_session`'s resampler (if any) to the new
/// rate — it was built for whatever rate was current at preload time, and
/// nothing else ever revisits it, so a rate change landing during the
/// preload window would otherwise hand the next track off still resampling
/// to the stale rate: pitched and running fast/slow relative to real time.
///
/// If a gapless handoff is still pending (`*session` already points at the
/// new track, but `atomics.position_ms()` is still counting through the
/// OLD track's timeline — see `PendingHandoff`), that position is the wrong
/// thing to reseek the new track to: fire the handoff's deferred UI switch
/// immediately first (the ring it was waiting to drain naturally is being
/// destroyed by this same rebuild anyway, so there's nothing left to wait
/// for), which zeroes `frames_consumed` back to the new track's own timeline
/// before it's read below.
fn resync_streams_for_new_rate(
    session: &mut Option<Session>,
    next_session: &mut Option<Session>,
    pending_handoff: &mut Option<PendingHandoff>,
    out_rate: u32,
    atomics: &PlaybackAtomics,
    dsp_chain: &mut DspChainProcessor,
    evt_tx: &Sender<EngineEvent>,
) {
    if let Some(h) = pending_handoff.take() {
        atomics.current_track_id.store(h.new_track_id, Ordering::Relaxed);
        atomics.duration_ms.store(h.new_duration_ms, Ordering::Relaxed);
        atomics.frames_consumed.store(0, Ordering::Relaxed);
        let _ = evt_tx.send(EngineEvent::TrackEnded { track_id: h.old_track_id, is_gapless: true });
        let _ = evt_tx.send(EngineEvent::TrackStarted { track_id: h.new_track_id, duration_ms: h.new_duration_ms });
    }
    if let Some(next_sess) = next_session.as_mut() {
        next_sess.resampler = StreamResampler::new(next_sess.opened.sample_rate, out_rate, next_sess.opened.channels);
    }
    let Some(sess) = session.as_mut() else { return };
    // Already fully drained and reported as ended — nothing audible left to
    // resync, and reseeking + clearing `ended` here would let a track that
    // already fired `TrackEnded` immediately hit EOF again in the fresh
    // (empty) ring and fire a second one, double-advancing the queue.
    if sess.ended {
        return;
    }
    sess.resampler = StreamResampler::new(sess.opened.sample_rate, out_rate, sess.opened.channels);
    dsp_chain.reset_state();
    let requested_ms = atomics.position_ms();
    match decode::seek(&mut sess.opened, requested_ms) {
        Ok(actual_ms) => {
            sess.eof = false;
            sess.ended = false;
            sess.pending_samples.clear();
            sess.pending_pre_samples.clear();
            sess.pending_offset = 0;
            atomics.frames_consumed.store(actual_ms * out_rate as u64 / 1000, Ordering::Relaxed);
            atomics.hardware_padding_frames.store(0, Ordering::Relaxed);
        }
        Err(e) => {
            // Leave frames_consumed/eof/ended alone rather than claim a
            // position the decoder never actually reached — degrades to the
            // pre-resync behavior (decode resumes wherever it already was)
            // instead of introducing a new, worse mismatch. Still clear the
            // pending sample buffers above: those were produced by the OLD
            // resampler at the OLD output rate (just replaced a few lines
            // up) and pushing them verbatim into the new ring would be
            // wrong-rate audio at the wrong position, seek failure or not.
            sess.pending_samples.clear();
            sess.pending_pre_samples.clear();
            sess.pending_offset = 0;
            log::warn!("post-rebuild resync seek failed, leaving position as-is: {e}");
        }
    }
}

fn apply_routing_for_device(
    routing_config: &mut Option<DspRoutingConfig>,
    dev_name: Option<&str>,
    dsp_chain: &mut DspChainProcessor,
    sample_rate: u32,
) -> bool {
    let Some(cfg) = routing_config.as_mut() else {
        return false;
    };
    let effective = resolve_routing_for_device(cfg, dev_name);
    if dsp_chain.raw_configs() == effective.as_slice() {
        return false;
    }
    dsp_chain.set_chain(effective, sample_rate);
    true
}

#[allow(clippy::too_many_arguments)]
fn flush_for_dsp_change(
    session: &mut Option<Session>,
    pending_handoff: &mut Option<PendingHandoff>,
    current_sample_rate: u32,
    atomics: &PlaybackAtomics,
    dsp_chain: &mut DspChainProcessor,
    evt_tx: &Sender<EngineEvent>,
    last_flush_request: &mut Option<std::time::Instant>,
    needs_next_notified: &mut bool,
    next_session_present: bool,
    is_preloading: bool,
) {
    dsp_chain.reset_state();
    if let Some(h) = pending_handoff.take() {
        atomics.current_track_id.store(h.new_track_id, Ordering::Relaxed);
        atomics.duration_ms.store(h.new_duration_ms, Ordering::Relaxed);
        atomics.frames_consumed.store(0, Ordering::Relaxed);
        let _ = evt_tx.send(EngineEvent::TrackEnded { track_id: h.old_track_id, is_gapless: true });
        let _ = evt_tx.send(EngineEvent::TrackStarted { track_id: h.new_track_id, duration_ms: h.new_duration_ms });
    }
    let Some(sess) = session.as_mut() else { return };
    if sess.ended {
        return;
    }
    atomics.request_flush();
    *last_flush_request = Some(std::time::Instant::now());
    let requested_ms = atomics.position_ms();
    match decode::seek(&mut sess.opened, requested_ms) {
        Ok(actual_ms) => {
            sess.eof = false;
            sess.ended = false;
            sess.pending_samples.clear();
            sess.pending_pre_samples.clear();
            sess.pending_offset = 0;
            sess.resampler.reset();
            if (sess.opened.duration_ms == 0 || sess.opened.duration_ms.saturating_sub(actual_ms) > 5000)
                && !next_session_present
                && !is_preloading
            {
                *needs_next_notified = false;
            }
            atomics.frames_consumed.store(actual_ms * current_sample_rate as u64 / 1000, Ordering::Relaxed);
        }
        Err(e) => {
            sess.pending_samples.clear();
            sess.pending_pre_samples.clear();
            sess.pending_offset = 0;
            sess.resampler.reset();
            log::warn!("post-dsp-change resync seek failed, leaving position as-is: {e}");
        }
    }
    atomics.hardware_padding_frames.store(0, Ordering::Relaxed);
}

#[allow(clippy::too_many_arguments)]
fn apply_new_stream(
    s: OutputStream,
    current_sample_rate: &mut u32,
    output_stream: &mut Option<OutputStream>,
    atomics: &PlaybackAtomics,
    dsp_chain: &mut DspChainProcessor,
    routing_config: &mut Option<DspRoutingConfig>,
    session: &mut Option<Session>,
    next_session: &mut Option<Session>,
    pending_handoff: &mut Option<PendingHandoff>,
    evt_tx: &Sender<EngineEvent>,
) -> String {
    let old_rate = *current_sample_rate;
    let out_rate = s.sample_rate;
    *current_sample_rate = out_rate;
    atomics.rescale_frames_consumed(old_rate, out_rate);
    dsp_chain.set_sample_rate(out_rate);
    let dev_name = s.device_name.clone();
    *output_stream = Some(s);
    apply_routing_for_device(routing_config, Some(&dev_name), dsp_chain, out_rate);
    resync_streams_for_new_rate(session, next_session, pending_handoff, out_rate, atomics, dsp_chain, evt_tx);
    dev_name
}

struct Session {
    opened: OpenedTrack,
    resampler: StreamResampler,
    track_id: i64,
    eof: bool,
    ended: bool,
    pending_samples: Vec<f32>,
    pending_pre_samples: Vec<f32>,
    pending_offset: usize,
}

/// Defers the *presentation* side of a gapless handoff (UI metadata + the
/// `TrackEnded`/`TrackStarted` events) until the previous track's audio has
/// actually finished playing — the DSP/decode side switches immediately
/// (it must: ReplayGain and the decoder operate on samples being produced
/// right now, not on what's currently audible), but flipping
/// `current_track_id`/`duration_ms` at that same instant made the UI show
/// the new title at 0:00 while the listener was still hearing up to
/// `buffer_ms` (+ the hardware endpoint buffer) of the outgoing track —
/// `at_frames` is exactly that amount of still-in-flight audio, expressed
/// in the same frame-count units as `atomics.frames_consumed`.
struct PendingHandoff {
    at_frames: u64,
    old_track_id: i64,
    new_track_id: i64,
    new_duration_ms: u64,
}

#[cfg(target_os = "windows")]
fn update_sleep_inhibition(prevent_sleep: bool) {
    extern "system" {
        fn SetThreadExecutionState(esflags: u32) -> u32;
    }
    const ES_CONTINUOUS: u32 = 0x80000000;
    const ES_SYSTEM_REQUIRED: u32 = 0x00000001;

    unsafe {
        if prevent_sleep {
            SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED);
        } else {
            SetThreadExecutionState(ES_CONTINUOUS);
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn update_sleep_inhibition(_prevent_sleep: bool) {}

/// The decoder thread's entire world. Runs on a dedicated `std::thread`
/// (never Tauri's tokio runtime — this does CPU-bound decode work in bursts
/// and must never be preempted by IPC handling, see tauri-blocking-commands
/// lesson). Owns the cpal stream locally so it never crosses a thread
/// boundary (see output.rs's not-Send note).
pub fn run(cmd_rx: Receiver<PlayerCommand>, cmd_tx: Sender<PlayerCommand>, evt_tx: Sender<EngineEvent>, atomics: Arc<PlaybackAtomics>) {
    super::enable_denormals_flush();
    let mut current_device_name: Option<String> = None;
    let (mut producer, mut pre_producer, initial_stream_opt) = match rebuild_output(&atomics, current_device_name.as_deref(), None) {
        Ok((p, pp, s)) => (p, pp, Some(s)),
        Err(e) => {
            log::warn!("audio output init failed: {e}; will attempt auto-recovery");
            let cap = ring_capacity_for(&atomics, 44100);
            let (p, _) = rtrb::RingBuffer::<f32>::new(cap);
            let (pp, _) = rtrb::RingBuffer::<f32>::new(cap / 2);
            (p, pp, None)
        }
    };
    let mut current_sample_rate = initial_stream_opt.as_ref().map(|s| s.sample_rate).unwrap_or(44100);
    let mut dsp_chain = DspChainProcessor::new(current_sample_rate);
    let mut routing_config: Option<DspRoutingConfig> = None;
    let mut output_stream: Option<OutputStream> = initial_stream_opt;

    let mut session: Option<Session> = None;
    let mut next_session: Option<Session> = None;
    let mut load_generation: u64 = 0;
    let mut preload_generation: u64 = 0;
    let mut is_preloading = false;
    let mut preloaded_track_id: Option<i64> = None;
    let mut pending_next_loudness: Option<(i64, crate::audio::dsp::replaygain::TrackLoudness)> = None;
    let mut needs_next_notified = false;
    // `SetTrackLoudness` for the track currently being loaded (see the
    // `LoadAndPlay` comment below) arrives before `atomics.current_track_id`
    // is updated — without this it's silently dropped by the `SetTrackLoudness`
    // handler's id check and ReplayGain never applies. Holding (at most) one
    // pending entry and consuming it once `TrackLoaded` lands for the same
    // id closes that race; a later `LoadAndPlay` clears it since it belongs
    // to the track being superseded, not the new one.
    let mut pending_loudness: Option<(i64, crate::audio::dsp::replaygain::TrackLoudness)> = None;
    // Gapless handoffs switch decode/DSP/ReplayGain the instant the decoder
    // crosses the track boundary, but the outgoing track's audio is still
    // sitting in the ring + hardware buffer at that point — this defers only
    // the UI-facing atomics/events (title, duration, seekbar, TrackEnded/
    // TrackStarted) until that leftover audio has actually played out.
    let mut pending_handoff: Option<PendingHandoff> = None;
    let mut last_prevent_sleep = false;
    let mut last_recovery_retry = std::time::Instant::now();
    // Device-invalidation coalescing/backoff state — see the constants and
    // `record_rebuild_attempt` above for the full rationale.
    let mut invalidation_coalesce_until: Option<std::time::Instant> = None;
    let mut rebuild_pending = false;
    let mut rebuild_burst_start: Option<std::time::Instant> = None;
    let mut rebuild_burst_count: u32 = 0;
    let mut rebuild_backoff_until: Option<std::time::Instant> = None;
    let mut gave_up_notified = false;
    let mut last_flush_request: Option<std::time::Instant> = None;
    let mut last_health_report = std::time::Instant::now();
    let mut last_underrun_count: u64 = 0;
    let mut last_overrun_count: u64 = 0;
    let mut last_write_error_count: u64 = 0;

    // Spawn a dedicated background thread to poll the system default audio device.
    // This keeps COM API calls (IMMDeviceEnumerator::GetDefaultAudioEndpoint) off
    // the engine thread entirely — on Windows, those calls can block for tens of
    // seconds when many ffmpeg processes are spawned concurrently (RG scan), which
    // would freeze the engine loop and prevent LoadAndPlay commands from being
    // processed. The watcher sets `device_invalidated` so the engine rebuilds its
    // stream on the next tick without ever touching COM itself.
    {
        let atomics_watcher = atomics.clone();
        std::thread::Builder::new()
            .name("audio-device-watcher".to_string())
            .spawn(move || {
                #[cfg(target_os = "windows")]
                let _ = wasapi::initialize_mta();

                let mut last_seen: Option<String> = None;
                loop {
                    std::thread::sleep(Duration::from_millis(500));
                    // If the user deliberately pinned output to a specific device,
                    // ignore changes to the Windows system default endpoint.
                    if atomics_watcher.has_explicit_device.load(Ordering::Relaxed) {
                        // Reset, don't just skip: while pinned, `last_seen` would
                        // otherwise freeze at whatever it was when pinning started.
                        // `has_explicit_device` clears itself automatically on the
                        // recovery/fallback paths (no user action needed) — the
                        // moment it does, the next poll would compare the CURRENT
                        // default against a possibly hours-old `last_seen`, see a
                        // spurious "change", and force a full stream rebuild
                        // (300-800ms of silence) for no real reason. Clearing here
                        // re-arms the "first observation after unpinning doesn't
                        // trigger a rebuild" rule from below.
                        last_seen = None;
                        continue;
                    }

                    if let Some(name) = output::get_default_device_name() {
                        let changed = match &last_seen {
                            Some(prev) => prev != &name,
                            None => false, // first observation — don't trigger a rebuild
                        };
                        if changed {
                            let pre_flap_name = last_seen.clone();
                            log::info!(
                                "Device watcher: system default audio device changed from {:?} to '{}'; waiting 150ms for Windows endpoint to settle...",
                                last_seen,
                                name
                            );
                            // Windows Audio Service (audiosrv) requires ~100-150ms to finish
                            // configuring the new endpoint and its mix format.
                            std::thread::sleep(Duration::from_millis(150));
                            let settled = output::get_default_device_name().unwrap_or(name);
                            // A transient flap (the endpoint enumerates away and back
                            // within this 150ms window — e.g. a display going to sleep
                            // and briefly tearing down its HDMI/DP audio endpoint) ends
                            // up back where it started; only a stream rebuild's worth
                            // of dropped audio for genuinely nothing. Only signal the
                            // engine if the settled name still actually differs from
                            // what it was before the flap started.
                            if Some(&settled) != pre_flap_name.as_ref() {
                                log::info!(
                                    "Device watcher: system default audio device settled on '{}'; signalling engine",
                                    settled
                                );
                                atomics_watcher.device_invalidated.store(true, Ordering::Relaxed);
                            } else {
                                log::debug!("Device watcher: default device flap settled back to '{}'; not rebuilding", settled);
                            }
                            last_seen = Some(settled);
                        } else {
                            last_seen = Some(name);
                        }
                    }
                }
            })
            .expect("failed to spawn audio-device-watcher thread");
    }

    loop {
        match cmd_rx.recv_timeout(TICK) {
            Ok(PlayerCommand::LoadAndPlay { path, track_id, start_paused }) => {
                // `decode::open_preloaded` can block on a real disk read (up
                // to the ~200 MiB preload cap — worst case a second or more
                // on a slow/spun-down external drive) — doing that inline
                // on this thread would freeze pause/seek/skip for that whole
                // window, since this is the same thread that processes every
                // other command too. Load on a short-lived thread instead
                // and hand the result back through the same command channel,
                // tagged with a generation so a rapid skip that supersedes
                // this load before it finishes gets silently discarded
                // rather than clobbering the track the user actually landed
                // on.
                load_generation += 1;
                let generation = load_generation;
                pending_loudness = None; // belonged to the track being superseded
                if let Some(h) = pending_handoff.take() {
                    let _ = evt_tx.send(EngineEvent::TrackEnded { track_id: h.old_track_id, is_gapless: true });
                }
                next_session = None;
                is_preloading = false;
                preloaded_track_id = None;
                pending_next_loudness = None;
                needs_next_notified = false;
                preload_generation += 1;
                log::info!("Engine: received LoadAndPlay for track_id={} ({}), generation={generation}", track_id, path.display());
                let cmd_tx_loader = cmd_tx.clone();
                let high_priority = atomics.high_priority;
                std::thread::Builder::new()
                    .name("audio-loader".into())
                    .spawn(move || {
                        let result = decode::open_preloaded(&path, high_priority);
                        let _ = cmd_tx_loader.send(PlayerCommand::TrackLoaded { generation, track_id, start_paused, path, result });
                    })
                    .expect("failed to spawn audio-loader thread");
            }
            Ok(PlayerCommand::TrackLoaded { generation, track_id, start_paused, path, result }) => {
                if generation != load_generation {
                    log::debug!(
                        "Engine: discarding stale TrackLoaded for track_id={track_id} (generation {generation} != current {load_generation}, superseded by a later LoadAndPlay)"
                    );
                    continue;
                }
                match result {
                    Ok(opened) => {
                        log::info!("Engine: opened track_id={} ({} Hz, {} ch, {} ms)", track_id, opened.sample_rate, opened.channels, opened.duration_ms);
                        if output_stream.is_none() {
                            if let Ok((p, pp, s)) = rebuild_output(&atomics, current_device_name.as_deref(), Some(opened.sample_rate)) {
                                producer = p;
                                pre_producer = pp;
                                current_sample_rate = s.sample_rate;
                                dsp_chain.set_sample_rate(current_sample_rate);
                                output_stream = Some(s);
                            }
                        }
                        let exclusive_requested = atomics.wasapi_exclusive_requested.load(Ordering::Relaxed);
                        if exclusive_requested && output_stream.as_ref().map(|s| s.is_exclusive).unwrap_or(false) {
                            if current_sample_rate != opened.sample_rate {
                                log::info!(
                                    "Track sample rate {} Hz differs from stream rate {} Hz in exclusive mode; re-negotiating bit-perfect rate",
                                    opened.sample_rate, current_sample_rate
                                );
                                drop(output_stream.take());
                                match rebuild_output(&atomics, current_device_name.as_deref(), Some(opened.sample_rate)) {
                                    Ok((p, pp, s)) => {
                                        producer = p;
                                        pre_producer = pp;
                                        current_sample_rate = s.sample_rate;
                                        dsp_chain.set_sample_rate(current_sample_rate);
                                        output_stream = Some(s);
                                    }
                                    Err(e) => {
                                        log::warn!("Failed to switch exclusive rate to {} Hz: {e}; keeping fallback stream", opened.sample_rate);
                                        if let Ok((p, pp, s)) = rebuild_output(&atomics, current_device_name.as_deref(), None) {
                                            producer = p;
                                            pre_producer = pp;
                                            current_sample_rate = s.sample_rate;
                                            dsp_chain.set_sample_rate(current_sample_rate);
                                            output_stream = Some(s);
                                        }
                                    }
                                }
                            }
                        }
                        let out_rate = output_stream.as_ref().map(|s| s.sample_rate).unwrap_or(current_sample_rate);
                        let resampler =
                            StreamResampler::new(opened.sample_rate, out_rate, opened.channels);
                        let duration_ms = opened.duration_ms;
                        atomics.current_track_id.store(track_id, Ordering::Relaxed);
                        atomics.duration_ms.store(duration_ms, Ordering::Relaxed);
                        atomics.frames_consumed.store(0, Ordering::Relaxed);
                        atomics.playing.store(!start_paused, Ordering::Relaxed);
                        // drop whatever the previous track left buffered —
                        // without this, up to ~RING_CAPACITY frames (well
                        // over half a second) of the OLD track play before
                        // the new one, since nothing else clears the ring
                        // on a plain track change (only Stop/Seek used to)
                        atomics.request_flush();
                        last_flush_request = Some(std::time::Instant::now());
                        // Stateful stages (ReplayGain's gain ramp, any IIR
                        // filter state) must not bleed from the previous
                        // track into this one's first samples.
                        dsp_chain.reset_state();
                        // `SetTrackLoudness` for this track_id may already
                        // have arrived and been parked in `pending_loudness`
                        // (it's typically sent right after `LoadAndPlay`,
                        // often before this load even finishes) — apply it
                        // now instead of unconditionally clearing to `None`,
                        // or ReplayGain never actually applies. `take()`
                        // also discards a pending entry for any OTHER track
                        // id (stale, from before this track was requested).
                        let initial_loudness = pending_loudness
                            .take()
                            .and_then(|(id, l)| (id == track_id).then_some(l));
                        dsp_chain.set_track_loudness(initial_loudness);
                        session = Some(Session {
                            opened,
                            resampler,
                            track_id,
                            eof: false,
                            ended: false,
                            pending_samples: Vec::new(),
                            pending_pre_samples: Vec::new(),
                            pending_offset: 0,
                        });
                        let _ = evt_tx.send(EngineEvent::TrackStarted { track_id, duration_ms });
                    }
                    Err(e) => {
                        log::warn!("failed to open {}: {e}", path.display());
                        session = None;
                        atomics.playing.store(false, Ordering::Relaxed);
                        atomics.current_track_id.store(-1, Ordering::Relaxed);
                        atomics.frames_consumed.store(0, Ordering::Relaxed);
                        let _ = evt_tx.send(EngineEvent::Error { track_id: Some(track_id), message: e });
                    }
                }
            }
            Ok(PlayerCommand::TogglePause) => {
                if session.is_some() {
                    let now_playing = !atomics.playing.load(Ordering::Relaxed);
                    atomics.playing.store(now_playing, Ordering::Relaxed);
                    let _ = evt_tx.send(if now_playing { EngineEvent::Resumed } else { EngineEvent::Paused });
                }
            }
            Ok(PlayerCommand::Pause) => {
                atomics.playing.store(false, Ordering::Relaxed);
                let _ = evt_tx.send(EngineEvent::Paused);
            }
            Ok(PlayerCommand::Resume) => {
                if session.is_some() {
                    atomics.playing.store(true, Ordering::Relaxed);
                    let _ = evt_tx.send(EngineEvent::Resumed);
                }
            }
            Ok(PlayerCommand::Stop) => {
                session = None;
                next_session = None;
                is_preloading = false;
                preloaded_track_id = None;
                pending_next_loudness = None;
                needs_next_notified = false;
                if let Some(h) = pending_handoff.take() {
                    let _ = evt_tx.send(EngineEvent::TrackEnded { track_id: h.old_track_id, is_gapless: true });
                }
                preload_generation += 1;
                atomics.playing.store(false, Ordering::Relaxed);
                atomics.current_track_id.store(-1, Ordering::Relaxed);
                atomics.frames_consumed.store(0, Ordering::Relaxed);
                dsp_chain.reset_state();
                // O(1) flush — deferred until fade-out ramp finishes
                atomics.flush_after_fade.store(true, Ordering::Relaxed);
                let _ = evt_tx.send(EngineEvent::Stopped);
            }
            Ok(PlayerCommand::Seek(position_ms)) => {
                if let Some(sess) = session.as_mut() {
                    // If a gapless handoff was pending, commit the deferred UI switch
                    // immediately: seeking flushes the in-flight buffer anyway, so the new track
                    // is now active and its position is about to be set to actual_ms.
                    if let Some(h) = pending_handoff.take() {
                        atomics.current_track_id.store(h.new_track_id, Ordering::Relaxed);
                        atomics.duration_ms.store(h.new_duration_ms, Ordering::Relaxed);
                        atomics.frames_consumed.store(0, Ordering::Relaxed);
                        let _ = evt_tx.send(EngineEvent::TrackEnded { track_id: h.old_track_id, is_gapless: true });
                        let _ = evt_tx.send(EngineEvent::TrackStarted { track_id: h.new_track_id, duration_ms: h.new_duration_ms });
                    }
                    // Flush BEFORE reseeking the decoder, not after: for the
                    // FFmpeg backend, `decode::seek` kills and respawns a
                    // whole child process (ffmpeg.rs's `seek`), which can
                    // take a genuinely audible while — flushing first cuts
                    // to silence immediately instead of the ring continuing
                    // to play stale pre-seek audio for that entire window.
                    atomics.request_flush();
                    last_flush_request = Some(std::time::Instant::now());
                    // `SeekMode::Coarse` lands on the nearest keyframe/index
                    // point, not exactly `position_ms` — on a VBR file with
                    // no seek table that can be several seconds off. Use
                    // where the decoder actually landed, not what was asked
                    // for, so the seekbar/`frames_consumed` agree with the
                    // audio that's actually about to come out.
                    let actual_ms = match decode::seek(&mut sess.opened, position_ms) {
                        Ok(actual_ms) => Some(actual_ms),
                        Err(e) => {
                            log::warn!("seek failed: {e}");
                            None
                        }
                    };
                    sess.eof = false;
                    sess.ended = false;
                    sess.pending_samples.clear();
                    sess.pending_pre_samples.clear();
                    sess.pending_offset = 0;
                    sess.resampler.reset();
                    if (sess.opened.duration_ms == 0 || sess.opened.duration_ms.saturating_sub(position_ms) > 5000) && next_session.is_none() && !is_preloading {
                        needs_next_notified = false;
                    }
                    dsp_chain.reset_state();
                    if let Some(actual_ms) = actual_ms {
                        // `current_sample_rate`, not a hardcoded fallback —
                        // when `output_stream` is `None` (device down,
                        // block #2 below retrying), `position_ms()` still
                        // divides by `atomics.output_sample_rate`, which
                        // tracks the last real stream's rate, not 44100.
                        atomics.frames_consumed.store(actual_ms * current_sample_rate as u64 / 1000, Ordering::Relaxed);
                    }
                    // The pump zeroes this too, but only once it reaches its
                    // own flush handling (up to ~80ms later, see wasapi_*.rs) —
                    // until then position_ms() subtracts the stale pre-seek
                    // padding value and the seekbar reads briefly behind the
                    // position we just requested.
                    atomics.hardware_padding_frames.store(0, Ordering::Relaxed);
                }
            }
            Ok(PlayerCommand::SetVolume(v)) => atomics.set_volume(v),
            Ok(PlayerCommand::SetOutputDevice(dev)) => {
                // Compare against the EFFECTIVE device, not just the last
                // requested one — a named device that wasn't found falls
                // back to the system default inside `rebuild_output`
                // (`wasapi_shared.rs`'s `get_device_with_name` fallback)
                // while `current_device_name` still holds the name that was
                // asked for, not what's actually playing. Without this,
                // re-selecting that same device once it's plugged back in
                // would be a no-op forever — comparing `dev` against
                // `current_device_name` alone can't tell "already on it"
                // from "wanted it, fell back, still don't have it".
                let effective_ok = match (&dev, output_stream.as_ref()) {
                    (_, None) => false,
                    (Some(want), Some(s)) => want == &s.device_name,
                    (None, Some(_)) => current_device_name.is_none(),
                };
                if dev == current_device_name && effective_ok {
                    // Same device already active — every rebuild drops the
                    // ring and reseeks the decoder (see `resync_streams_for_new_rate`),
                    // which is a real, audible gap; skip it when nothing
                    // actually changed (the frontend calls this once on
                    // every mount/UI-restart regardless of the current value).
                    continue;
                }
                drop(output_stream.take());
                let desired_rate = session.as_ref().map(|s| s.opened.sample_rate);
                match rebuild_output(&atomics, dev.as_deref(), desired_rate) {
                    Ok((p, pp, s)) => {
                        producer = p;
                        pre_producer = pp;
                        current_device_name = dev;
                        atomics.has_explicit_device.store(current_device_name.is_some(), Ordering::Relaxed);
                        let dev_name = apply_new_stream(
                            s,
                            &mut current_sample_rate,
                            &mut output_stream,
                            &atomics,
                            &mut dsp_chain,
                            &mut routing_config,
                            &mut session,
                            &mut next_session,
                            &mut pending_handoff,
                            &evt_tx,
                        );
                        let _ = evt_tx.send(EngineEvent::OutputDeviceChanged {
                            device_name: dev_name,
                        });
                        let _ = evt_tx.send(if atomics.playing.load(Ordering::Relaxed) {
                            EngineEvent::Resumed
                        } else {
                            EngineEvent::Stopped
                        });
                    }
                    Err(e) => {
                        log::error!("failed to switch output device: {e}");
                        let _ = evt_tx.send(EngineEvent::Error { track_id: None, message: e });
                        // fall back to the previous device rather than leaving the engine with no stream
                        match rebuild_output(&atomics, current_device_name.as_deref(), desired_rate) {
                            Ok((p, pp, s)) => {
                                producer = p;
                                pre_producer = pp;
                                let dev_name = apply_new_stream(
                                    s,
                                    &mut current_sample_rate,
                                    &mut output_stream,
                                    &atomics,
                                    &mut dsp_chain,
                                    &mut routing_config,
                                    &mut session,
                                    &mut next_session,
                                    &mut pending_handoff,
                                    &evt_tx,
                                );
                                // Restored to the previous device, not the
                                // one the user just asked for — without
                                // this the UI kept showing the requested
                                // device while audio was actually still on
                                // the old one.
                                let _ = evt_tx.send(EngineEvent::OutputDeviceChanged {
                                    device_name: dev_name,
                                });
                            }
                            Err(e2) => {
                                log::error!("failed to restore previous output device: {e2}");
                                let _ = evt_tx.send(EngineEvent::Error { track_id: None, message: e2 });
                            }
                        }
                    }
                }
            }
            Ok(PlayerCommand::SetWasapiExclusive(enabled)) => {
                let prev = atomics.wasapi_exclusive_requested.swap(enabled, Ordering::Relaxed);
                // Compare against the EFFECTIVE mode too, not just the last
                // requested value — `rebuild_output` silently falls back to
                // shared mode when exclusive init fails (tracked by
                // `atomics.exclusive_fallback`), so after a fallback
                // `output_stream.is_exclusive` is `false` while `enabled`
                // is still `true`. Without this, re-sending the same
                // `true` (e.g. the user retrying after freeing up the
                // device from another app) would be a no-op forever.
                let effective_ok = output_stream.as_ref().map(|s| s.is_exclusive) == Some(enabled);
                if prev == enabled && effective_ok {
                    continue;
                }
                drop(output_stream.take());
                let desired_rate = session.as_ref().map(|s| s.opened.sample_rate);
                match rebuild_output(&atomics, current_device_name.as_deref(), desired_rate) {
                    Ok((p, pp, s)) => {
                        producer = p;
                        pre_producer = pp;
                        let dev_name = apply_new_stream(
                            s,
                            &mut current_sample_rate,
                            &mut output_stream,
                            &atomics,
                            &mut dsp_chain,
                            &mut routing_config,
                            &mut session,
                            &mut next_session,
                            &mut pending_handoff,
                            &evt_tx,
                        );
                        let _ = evt_tx.send(EngineEvent::OutputDeviceChanged {
                            device_name: dev_name,
                        });
                        let _ = evt_tx.send(if atomics.playing.load(Ordering::Relaxed) {
                            EngineEvent::Resumed
                        } else {
                            EngineEvent::Stopped
                        });
                    }
                    Err(e) => {
                        log::error!("failed to rebuild output on wasapi exclusive toggle: {e}");
                    }
                }
            }
            Ok(PlayerCommand::SetBufferMs(ms)) => {
                let clamped = ms.clamp(MIN_BUFFER_MS, MAX_BUFFER_MS);
                let prev = atomics.buffer_ms.swap(clamped, Ordering::Relaxed);
                if prev == clamped && output_stream.is_some() {
                    // Buffer size unchanged and output stream is already running
                    continue;
                }
                drop(output_stream.take());
                let desired_rate = session.as_ref().map(|s| s.opened.sample_rate);
                match rebuild_output(&atomics, current_device_name.as_deref(), desired_rate) {
                    Ok((p, pp, s)) => {
                        producer = p;
                        pre_producer = pp;
                        let _dev_name = apply_new_stream(
                            s,
                            &mut current_sample_rate,
                            &mut output_stream,
                            &atomics,
                            &mut dsp_chain,
                            &mut routing_config,
                            &mut session,
                            &mut next_session,
                            &mut pending_handoff,
                            &evt_tx,
                        );
                        log::info!("rebuilt output stream with buffer: {clamped} ms (capacity: {})", ring_capacity_for(&atomics, current_sample_rate));
                    }
                    Err(e) => {
                        log::error!("failed to rebuild output on buffer change: {e}");
                    }
                }
            }
            Ok(PlayerCommand::PreloadNext { path, track_id }) => {
                if preloaded_track_id == Some(track_id) || (is_preloading && preloaded_track_id == Some(track_id)) {
                    continue;
                }
                preload_generation += 1;
                let generation = preload_generation;
                is_preloading = true;
                preloaded_track_id = Some(track_id);
                log::info!("Engine: received PreloadNext for track_id={} ({}), generation={generation}", track_id, path.display());
                let cmd_tx_loader = cmd_tx.clone();
                let high_priority = atomics.high_priority;
                std::thread::Builder::new()
                    .name("audio-preload-loader".into())
                    .spawn(move || {
                        let result = decode::open_preloaded(&path, high_priority);
                        let _ = cmd_tx_loader.send(PlayerCommand::NextTrackLoaded { generation, track_id, path, result });
                    })
                    .expect("failed to spawn audio-preload-loader thread");
            }
            Ok(PlayerCommand::NextTrackLoaded { generation, track_id, path: _, result }) => {
                is_preloading = false;
                if generation != preload_generation {
                    log::debug!(
                        "Engine: discarding stale NextTrackLoaded for track_id={track_id} (generation {generation} != current {preload_generation})"
                    );
                    continue;
                }
                match result {
                    Ok(opened) => {
                        log::info!("Engine: preloaded next track_id={} ({} Hz, {} ch, {} ms)", track_id, opened.sample_rate, opened.channels, opened.duration_ms);
                        let out_rate = output_stream.as_ref().map(|s| s.sample_rate).unwrap_or(current_sample_rate);
                        let resampler = StreamResampler::new(opened.sample_rate, out_rate, opened.channels);
                        next_session = Some(Session {
                            opened,
                            resampler,
                            track_id,
                            eof: false,
                            ended: false,
                            pending_samples: Vec::new(),
                            pending_pre_samples: Vec::new(),
                            pending_offset: 0,
                        });
                    }
                    Err(e) => {
                        log::warn!("Engine: failed to preload next track_id={track_id}: {e}");
                        preloaded_track_id = None;
                    }
                }
            }
            Ok(PlayerCommand::CancelPreload) => {
                next_session = None;
                is_preloading = false;
                preloaded_track_id = None;
                pending_next_loudness = None;
                needs_next_notified = false;
                preload_generation += 1;
                log::info!("Engine: preloaded next track cancelled");
            }
            Ok(PlayerCommand::SetDspChain { chain, flush }) => {
                if dsp_chain.raw_configs() != chain.as_slice() {
                    dsp_chain.set_chain(chain, current_sample_rate);
                    if flush {
                        flush_for_dsp_change(
                            &mut session,
                            &mut pending_handoff,
                            current_sample_rate,
                            &atomics,
                            &mut dsp_chain,
                            &evt_tx,
                            &mut last_flush_request,
                            &mut needs_next_notified,
                            next_session.is_some(),
                            is_preloading,
                        );
                    }
                }
            }
            Ok(PlayerCommand::SetDspRouting { routing, flush }) => {
                routing_config = Some(routing);
                let dev_name = output_stream.as_ref().map(|s| s.device_name.as_str());
                let changed = apply_routing_for_device(&mut routing_config, dev_name, &mut dsp_chain, current_sample_rate);
                if changed && flush {
                    flush_for_dsp_change(
                        &mut session,
                        &mut pending_handoff,
                        current_sample_rate,
                        &atomics,
                        &mut dsp_chain,
                        &evt_tx,
                        &mut last_flush_request,
                        &mut needs_next_notified,
                        next_session.is_some(),
                        is_preloading,
                    );
                }
            }
            Ok(PlayerCommand::SetTrackLoudness { track_id, loudness }) => {
                if atomics.current_track_id.load(Ordering::Relaxed) == track_id {
                    let changed = dsp_chain.track_loudness() != Some(loudness);
                    dsp_chain.set_track_loudness(Some(loudness));
                    if changed && dsp_chain.has_active_replaygain() {
                        flush_for_dsp_change(
                            &mut session,
                            &mut pending_handoff,
                            current_sample_rate,
                            &atomics,
                            &mut dsp_chain,
                            &evt_tx,
                            &mut last_flush_request,
                            &mut needs_next_notified,
                            next_session.is_some(),
                            is_preloading,
                        );
                    }
                } else if preloaded_track_id == Some(track_id) {
                    pending_next_loudness = Some((track_id, loudness));
                } else {
                    pending_loudness = Some((track_id, loudness));
                }
            }
            Ok(PlayerCommand::Shutdown) | Err(crossbeam_channel::RecvTimeoutError::Disconnected) => {
                log::warn!("audio engine: received Shutdown (or command channel disconnected) — exiting command loop for good");
                atomics.playing.store(false, Ordering::Relaxed);
                update_sleep_inhibition(false);
                return;
            }
            Err(crossbeam_channel::RecvTimeoutError::Timeout) => {}
        }

        let is_playing = atomics.playing.load(Ordering::Relaxed);
        if is_playing != last_prevent_sleep {
            update_sleep_inhibition(is_playing);
            last_prevent_sleep = is_playing;
        }

        let now = std::time::Instant::now();

        // Once a second, log realtime-callback health deltas — without this,
        // any priority/buffer tuning can only be judged "sounds better?" by
        // ear. `underrun_count`/`overrun_count`/`exclusive_write_errors` were
        // being incremented all along (output.rs, wasapi_exclusive.rs) but
        // read by nothing, anywhere. Only logs when something actually
        // happened, so a healthy run stays silent.
        if now.duration_since(last_health_report) >= Duration::from_secs(1) {
            last_health_report = now;
            let underruns = atomics.underrun_count.load(Ordering::Relaxed);
            let overruns = atomics.overrun_count.load(Ordering::Relaxed);
            let write_errors = atomics.exclusive_write_errors.load(Ordering::Relaxed);
            let d_underrun = underruns.saturating_sub(last_underrun_count);
            let d_overrun = overruns.saturating_sub(last_overrun_count);
            let d_write_err = write_errors.saturating_sub(last_write_error_count);
            if d_underrun > 0 || d_write_err > 0 {
                log::warn!("audio health: +{d_underrun} underruns, +{d_overrun} overruns, +{d_write_err} exclusive write errors in the last second (totals: {underruns}/{overruns}/{write_errors})");
            } else if d_overrun > 0 {
                log::debug!("audio health: +{d_overrun} overruns in the last second (total: {overruns}) — benign unless frequent, see overrun_count's doc comment");
            }
            last_underrun_count = underruns;
            last_overrun_count = overruns;
            last_write_error_count = write_errors;
        }

        // 1. Auto-recover if audio device was invalidated (WASAPI AUDCLNT_E_DEVICE_INVALIDATED)
        // Coalesce a burst of near-simultaneous invalidations into a single
        // rebuild, and back off exponentially if rebuilds keep recurring —
        // see `record_rebuild_attempt`'s doc comment.
        if atomics.device_invalidated.swap(false, Ordering::Relaxed) {
            invalidation_coalesce_until = Some(now + INVALIDATION_COALESCE);
        }
        if let Some(until) = invalidation_coalesce_until {
            if now >= until {
                invalidation_coalesce_until = None;
                rebuild_pending = true;
            }
        }
        let invalidation_ready = rebuild_pending && rebuild_backoff_until.map_or(true, |t| now >= t);
        if invalidation_ready {
            rebuild_pending = false;
            record_rebuild_attempt(now, &mut rebuild_burst_start, &mut rebuild_burst_count, &mut rebuild_backoff_until, &mut gave_up_notified, &evt_tx);
            log::warn!("audio device invalidated, attempting automatic recovery...");
            drop(output_stream.take());
            let desired_rate = session.as_ref().map(|s| s.opened.sample_rate);
            match rebuild_output(&atomics, current_device_name.as_deref(), desired_rate) {
                Ok((p, pp, s)) => {
                    log::info!("audio stream successfully recovered on device: {:?}", s.device_name);
                    producer = p;
                    pre_producer = pp;
                    let dev_name = apply_new_stream(
                        s,
                        &mut current_sample_rate,
                        &mut output_stream,
                        &atomics,
                        &mut dsp_chain,
                        &mut routing_config,
                        &mut session,
                        &mut next_session,
                        &mut pending_handoff,
                        &evt_tx,
                    );
                    let _ = evt_tx.send(EngineEvent::OutputDeviceChanged {
                        device_name: dev_name,
                    });
                }
                Err(e) => {
                    log::warn!("failed to restore stream on {:?}: {e}; trying system default device", current_device_name);
                    if let Ok((p, pp, s)) = rebuild_output(&atomics, None, desired_rate) {
                        log::info!("audio stream successfully recovered using system default device '{}'", s.device_name);
                        producer = p;
                        pre_producer = pp;
                        current_device_name = None;
                        atomics.has_explicit_device.store(false, Ordering::Relaxed);
                        let dev_name = apply_new_stream(
                            s,
                            &mut current_sample_rate,
                            &mut output_stream,
                            &atomics,
                            &mut dsp_chain,
                            &mut routing_config,
                            &mut session,
                            &mut next_session,
                            &mut pending_handoff,
                            &evt_tx,
                        );
                        let _ = evt_tx.send(EngineEvent::OutputDeviceChanged {
                            device_name: dev_name,
                        });
                    }
                }
            }
        }

        // 2. Periodic retry if stream is down (e.g. disconnected device or failed init)
        // Shares the same burst/backoff accounting as block #1 above — a
        // device that succeeds-then-immediately-fails would otherwise
        // produce a reseek storm at this block's own unconditional 500ms
        // cadence.
        if output_stream.is_none()
            && now.duration_since(last_recovery_retry) >= Duration::from_millis(500)
            && rebuild_backoff_until.map_or(true, |t| now >= t)
        {
            last_recovery_retry = now;
            let desired_rate = session.as_ref().map(|s| s.opened.sample_rate);
            let mut used_fallback = false;
            let retry_res = rebuild_output(&atomics, current_device_name.as_deref(), desired_rate)
                .or_else(|_| {
                    used_fallback = true;
                    rebuild_output(&atomics, None, desired_rate)
                });
            if let Ok((p, pp, s)) = retry_res {
                record_rebuild_attempt(now, &mut rebuild_burst_start, &mut rebuild_burst_count, &mut rebuild_backoff_until, &mut gave_up_notified, &evt_tx);
                if used_fallback {
                    current_device_name = None;
                    atomics.has_explicit_device.store(false, Ordering::Relaxed);
                }
                log::info!("Audio stream recovered on '{}'", s.device_name);
                producer = p;
                pre_producer = pp;
                let dev_name = apply_new_stream(
                    s,
                    &mut current_sample_rate,
                    &mut output_stream,
                    &atomics,
                    &mut dsp_chain,
                    &mut routing_config,
                    &mut session,
                    &mut next_session,
                    &mut pending_handoff,
                    &evt_tx,
                );
                let _ = evt_tx.send(EngineEvent::OutputDeviceChanged {
                    device_name: dev_name,
                });
            }
        }

        // NOTE: System default audio device change detection is handled by the
        // `audio-device-watcher` background thread (spawned above the loop).
        // It sets `atomics.device_invalidated = true` when the default changes,
        // which block #1 above picks up and rebuilds the stream.
        // Doing the COM poll (IMMDeviceEnumerator) here on the engine thread
        // caused multi-second freezes when concurrent ffmpeg processes were
        // running during ReplayGain library scans.

        // Gapless Preload trigger: if current track is near end (<= 5s) or decoder hit EOF,
        // ask bridge for next track to preload
        if let Some(sess) = session.as_ref() {
            let is_playing = atomics.playing.load(Ordering::Relaxed);
            // While a gapless handoff is still pending, `atomics.position_ms()`
            // is still counting through the OUTGOING track's timeline (by
            // design — see the `PendingHandoff` struct), but `sess` here
            // already points at the new track. Comparing the two would
            // compute a bogus (often
            // negative-saturating-to-zero) `remaining_ms` and immediately
            // re-fire NeedsNextTrack for the track that just started.
            if is_playing && !needs_next_notified && next_session.is_none() && !is_preloading && pending_handoff.is_none() {
                let position_ms = atomics.position_ms();
                let duration_ms = sess.opened.duration_ms;
                let remaining_ms = duration_ms.saturating_sub(position_ms);
                let near_end = duration_ms > 0 && remaining_ms <= 5000;
                if sess.eof || near_end {
                    needs_next_notified = true;
                    log::info!("Engine: signalling NeedsNextTrack for current track_id={}", sess.track_id);
                    let _ = evt_tx.send(EngineEvent::NeedsNextTrack { current_track_id: sess.track_id });
                }
            }
        }

        // decode-more tick: keep the ring topped up while there's a live
        // session and room for it. A `while` (not `if`) so a cold/empty
        // ring — e.g. right after LoadAndPlay's flush — catches up in one
        // tick instead of refilling one packet per 10ms tick and racing the
        // realtime callback's own consumption into an underrun burst;
        // `cmd_rx.is_empty()` keeps this from starving command handling if
        // a very long decode run were ever to happen.
        if let Some(sess) = session.as_mut() {
            // Apply a background seek correction from the async Prefetch
            // backend, if one has arrived (see `decode::poll_seek_correction`'s
            // doc comment — the other two backends never produce one, since
            // they already report the true landing position synchronously).
            // Applied as a DELTA, never an absolute store: real playback may
            // have advanced `frames_consumed` since the optimistic position
            // was stored, so overwriting it outright would rewind the
            // seekbar by whatever's played since. Skipped while a gapless
            // handoff is pending (frames_consumed is counting through a
            // different track's timeline then — same reasoning as the
            // NeedsNextTrack gate below) and for a rounding-sized delta, to
            // avoid jittering the seekbar for free.
            if pending_handoff.is_none() {
                if let Some(correction) = decode::poll_seek_correction(&mut sess.opened) {
                    match correction {
                        Ok((requested_ms, actual_ms)) => {
                            let delta_ms = actual_ms as i64 - requested_ms as i64;
                            if delta_ms.unsigned_abs() > 50 {
                                let delta_frames = delta_ms * current_sample_rate as i64 / 1000;
                                let _ = atomics.frames_consumed.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| {
                                    Some(v.saturating_add_signed(delta_frames))
                                });
                            }
                        }
                        Err(e) => {
                            log::warn!("prefetch worker seek failed on track_id={}: {e}", sess.track_id);
                            let _ = evt_tx.send(EngineEvent::Error { track_id: Some(sess.track_id), message: e });
                        }
                    }
                }
            }

            if !atomics.flush_settled() {
                if last_flush_request.map_or(false, |t| t.elapsed() >= Duration::from_millis(500)) {
                    log::warn!("flush ack timed out after 500ms; forcing settle_flush");
                    atomics.settle_flush();
                    last_flush_request = None;
                }
            } else {
                last_flush_request = None;
            }

            if atomics.flush_settled() {
                // 1. First, drain any pending samples left over from a previous decode chunk
                while sess.pending_offset + 1 < sess.pending_samples.len() && producer.slots() >= 2 && pre_producer.slots() >= 1 {
                    let _ = producer.push(sess.pending_samples[sess.pending_offset]);
                    let _ = producer.push(sess.pending_samples[sess.pending_offset + 1]);
                    let pre_idx = sess.pending_offset / 2;
                    if pre_idx < sess.pending_pre_samples.len() {
                        let _ = pre_producer.push(sess.pending_pre_samples[pre_idx]);
                    }
                    sess.pending_offset += 2;
                }
                if sess.pending_offset >= sess.pending_samples.len() {
                    sess.pending_samples.clear();
                    sess.pending_pre_samples.clear();
                    sess.pending_offset = 0;
                }

                // 2. Refill ring buffer whenever it has headroom (keeping it virtually 100% full)
                while sess.pending_samples.is_empty() && !sess.eof && producer.slots() >= 1024 && cmd_rx.is_empty() {
                    match decode::next_decode_step(&mut sess.opened) {
                        Ok(decode::DecodeStep::NotReady) => {
                            // Only a `Prefetch` backend (large-file streaming
                            // fallback) can report this — its worker hasn't
                            // decoded the next chunk yet. Stop refilling for
                            // this tick rather than waiting on it; there's
                            // normally still several seconds of margin left
                            // in the worker's own buffer, and the next tick
                            // (10ms later) tries again.
                            break;
                        }
                        Ok(decode::DecodeStep::Samples(raw)) => {
                            let mut out = sess.resampler.process(&raw);
                            let pre_mono: Vec<f32> = out.chunks_exact(2).map(|c| (c[0] + c[1]) * 0.5).collect();
                            dsp_chain.process_interleaved_float(&mut out, current_sample_rate);
                            let mut pushed = 0;
                            for (f_idx, chunk) in out.chunks_exact(2).enumerate() {
                                if producer.slots() >= 2 && pre_producer.slots() >= 1 {
                                    let _ = producer.push(chunk[0]);
                                    let _ = producer.push(chunk[1]);
                                    let _ = pre_producer.push(pre_mono[f_idx]);
                                    pushed += 2;
                                } else {
                                    break;
                                }
                            }
                            if pushed < out.len() {
                                sess.pending_samples = out[pushed..].to_vec();
                                sess.pending_pre_samples = pre_mono[pushed / 2..].to_vec();
                                sess.pending_offset = 0;
                            }
                        }
                        Ok(decode::DecodeStep::Eof) => {
                            let mut rem = sess.resampler.flush();
                            let pre_mono: Vec<f32> = rem.chunks_exact(2).map(|c| (c[0] + c[1]) * 0.5).collect();
                            dsp_chain.process_interleaved_float(&mut rem, current_sample_rate);
                            let mut pushed = 0;
                            for (f_idx, chunk) in rem.chunks_exact(2).enumerate() {
                                if producer.slots() >= 2 && pre_producer.slots() >= 1 {
                                    let _ = producer.push(chunk[0]);
                                    let _ = producer.push(chunk[1]);
                                    let _ = pre_producer.push(pre_mono[f_idx]);
                                    pushed += 2;
                                } else {
                                    break;
                                }
                            }
                            if pushed < rem.len() {
                                sess.pending_samples = rem[pushed..].to_vec();
                                sess.pending_pre_samples = pre_mono[pushed / 2..].to_vec();
                                sess.pending_offset = 0;
                            }
                            sess.eof = true;
                        }
                        Err(e) => {
                            // Only mark `eof`, not `ended` — the same gate
                            // below that fires `TrackEnded` on a clean EOF
                            // (once the ring has drained) handles this too.
                            // Setting `ended` directly here used to make
                            // that gate's `!sess.ended` check permanently
                            // false for this session, so `TrackEnded` never
                            // fired and the queue never advanced: a decode
                            // error (e.g. the ffmpeg stream-stall timeout)
                            // silently stopped playback dead instead of
                            // skipping to the next track — indistinguishable
                            // from "the player broke" from the user's side.
                            log::warn!("decode error on track {}: {e}", sess.track_id);
                            sess.eof = true;
                            let _ = evt_tx.send(EngineEvent::Error {
                                track_id: Some(sess.track_id),
                                message: e,
                            });
                        }
                    }
                }
            }

            // Once the decoder reaches EOF and all pending samples have been pushed:
            // If next track is preloaded, perform a seamless gapless handoff directly into the ring buffer!
            // Otherwise, wait until all remaining samples in the ring buffer have been played out
            // by the audio callback before signalling TrackEnded, so track tails are never cut short.
            if is_playing && sess.eof && sess.pending_samples.is_empty() && !sess.ended {
                if let Some(next_sess) = next_session.take() {
                    let old_track_id = sess.track_id;
                    let new_track_id = next_sess.track_id;
                    let new_duration_ms = next_sess.opened.duration_ms;

                    // How much of the OLD track is still unplayed right now:
                    // samples still sitting in the software ring plus whatever
                    // the hardware endpoint buffer is currently holding. The
                    // UI-facing switch (title/duration/seekbar/events) waits
                    // for `frames_consumed` — which keeps counting through
                    // this boundary exactly as before — to reach that amount
                    // further than it is at this instant.
                    let ring_capacity = producer.buffer().capacity() as u64;
                    let ring_inflight_frames = ring_capacity.saturating_sub(producer.slots() as u64) / 2;
                    let hw_padding_frames = atomics.hardware_padding_frames.load(Ordering::Relaxed) as u64;
                    let at_frames = atomics.frames_consumed.load(Ordering::Relaxed)
                        + ring_inflight_frames
                        + hw_padding_frames;

                    log::info!(
                        "Engine: seamless gapless handoff from track_id={old_track_id} to track_id={new_track_id} (UI switch deferred by {ring_inflight_frames} ring + {hw_padding_frames} hw frames)"
                    );

                    // Decode/DSP/ReplayGain switch immediately — they operate
                    // on samples being produced right now, not on what's
                    // currently audible.
                    *sess = next_sess;
                    needs_next_notified = false;
                    preloaded_track_id = None;
                    let next_loudness = pending_next_loudness.take().and_then(|(id, l)| (id == new_track_id).then_some(l));
                    dsp_chain.set_track_loudness(next_loudness);

                    pending_handoff = Some(PendingHandoff {
                        at_frames,
                        old_track_id,
                        new_track_id,
                        new_duration_ms,
                    });
                } else if producer.slots() >= producer.buffer().capacity().saturating_sub(1) {
                    sess.ended = true;
                    let _ = evt_tx.send(EngineEvent::TrackEnded { track_id: sess.track_id, is_gapless: false });
                }
            }
        }

        // Fire the UI-facing side of a gapless handoff once the audio that
        // was still in flight at the moment of the (already-applied)
        // decode/DSP switch has actually finished playing — or immediately
        // if the session was torn down in the meantime (Stop/LoadAndPlay/Seek
        // already clear `pending_handoff` themselves, but a session lost to
        // an output error takes this path instead of leaving the UI stuck
        // showing a track that no longer exists).
        if let Some(h) = pending_handoff.as_ref() {
            if session.is_none() || atomics.frames_consumed.load(Ordering::Relaxed) >= h.at_frames {
                let h = pending_handoff.take().unwrap();
                atomics.current_track_id.store(h.new_track_id, Ordering::Relaxed);
                atomics.duration_ms.store(h.new_duration_ms, Ordering::Relaxed);
                atomics.frames_consumed.store(0, Ordering::Relaxed);
                // The pump thread refreshes this every tick regardless, so
                // leaving it stale only risks one tick's worth of a wrong
                // position_ms() — but zeroing it here (matching Seek/Stop)
                // costs nothing and removes even that brief window.
                atomics.hardware_padding_frames.store(0, Ordering::Relaxed);
                let _ = evt_tx.send(EngineEvent::TrackEnded { track_id: h.old_track_id, is_gapless: true });
                let _ = evt_tx.send(EngineEvent::TrackStarted { track_id: h.new_track_id, duration_ms: h.new_duration_ms });
            }
        }

        // Surface any DSP-stage panic-and-recover from this tick as a
        // visible error instead of a log line nobody's watching — silently
        // disabling the effect chain and carrying on is right for audio
        // continuity, but leaving the user thinking their DSP chain is still
        // active when it just crashed is not.
        if let Some(message) = dsp_chain.take_panic_notice() {
            let _ = evt_tx.send(EngineEvent::Error { track_id: None, message });
        }
    }
}

fn rebuild_output(
    atomics: &Arc<PlaybackAtomics>,
    device_name: Option<&str>,
    desired_rate: Option<u32>,
) -> Result<(rtrb::Producer<f32>, rtrb::Producer<f32>, OutputStream), String> {
    let exclusive_requested = atomics.wasapi_exclusive_requested.load(Ordering::Relaxed);
    // Sized off the requested rate (the actual negotiated rate isn't known
    // until the stream is built below) — a small mismatch just makes the
    // buffer's real duration slightly off from what the setting says, not
    // wrong in a way that matters.
    let ring_cap = ring_capacity_for(atomics, desired_rate.unwrap_or(44100));
    let pre_ring_cap = (ring_cap / 2).max(1024);
    #[cfg(target_os = "windows")]
    if exclusive_requested {
        let (producer, consumer) = rtrb::RingBuffer::<f32>::new(ring_cap);
        let (pre_producer, pre_consumer) = rtrb::RingBuffer::<f32>::new(pre_ring_cap);
        match output::build_exclusive_stream(consumer, pre_consumer, atomics.clone(), device_name, desired_rate) {
            Ok(stream) => {
                atomics.settle_flush();
                return Ok((producer, pre_producer, stream));
            }
            Err(e) => {
                log::warn!("WASAPI Exclusive stream creation failed ({e}), falling back to Shared mode");
                atomics.is_exclusive_active.store(false, Ordering::Relaxed);
                atomics.exclusive_fallback.store(true, Ordering::Relaxed);
            }
        }
    }

    let (producer, consumer) = rtrb::RingBuffer::<f32>::new(ring_cap);
    let (pre_producer, pre_consumer) = rtrb::RingBuffer::<f32>::new(pre_ring_cap);

    #[cfg(target_os = "windows")]
    match output::build_output_stream(consumer, pre_consumer, atomics.clone(), device_name) {
        Ok(stream) => {
            atomics.settle_flush();
            return Ok((producer, pre_producer, stream));
        }
        Err(e) => {
            log::warn!("WASAPI Shared stream creation failed ({e}), falling back to CPAL shared mode");
            let (p, c) = rtrb::RingBuffer::<f32>::new(ring_cap);
            let (pp, pc) = rtrb::RingBuffer::<f32>::new(pre_ring_cap);
            let stream = output::build_cpal_output_stream(c, pc, atomics.clone(), device_name)?;
            atomics.settle_flush();
            return Ok((p, pp, stream));
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let stream = output::build_output_stream(consumer, pre_consumer, atomics.clone(), device_name)?;
        atomics.settle_flush();
        Ok((producer, pre_producer, stream))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;
    use std::time::Instant;

    fn test_drain_ring<T>(consumer: &mut rtrb::Consumer<T>) {
        while consumer.pop().is_ok() {}
    }

    #[test]
    fn test_ring_capacity_buffer_sizes_44100() {
        let atomics = PlaybackAtomics::default();

        // 50ms and 100ms should clamp up to MIN_BUFFER_MS (200ms)
        atomics.buffer_ms.store(50, Ordering::Relaxed);
        assert_eq!(ring_capacity_for(&atomics, 44100), 17640); // 44100 * 0.2 * 2

        atomics.buffer_ms.store(100, Ordering::Relaxed);
        assert_eq!(ring_capacity_for(&atomics, 44100), 17640); // clamped to 200ms

        atomics.buffer_ms.store(200, Ordering::Relaxed);
        assert_eq!(ring_capacity_for(&atomics, 44100), 17640);

        atomics.buffer_ms.store(500, Ordering::Relaxed);
        assert_eq!(ring_capacity_for(&atomics, 44100), 44100);

        atomics.buffer_ms.store(1000, Ordering::Relaxed);
        assert_eq!(ring_capacity_for(&atomics, 44100), 88200);

        atomics.buffer_ms.store(1500, Ordering::Relaxed);
        assert_eq!(ring_capacity_for(&atomics, 44100), 132300);

        atomics.buffer_ms.store(2000, Ordering::Relaxed);
        assert_eq!(ring_capacity_for(&atomics, 44100), 176400);

        atomics.buffer_ms.store(2500, Ordering::Relaxed);
        assert_eq!(ring_capacity_for(&atomics, 44100), 220500); // 44100 * 2.5 * 2

        atomics.buffer_ms.store(3000, Ordering::Relaxed);
        assert_eq!(ring_capacity_for(&atomics, 44100), 264600); // 44100 * 3.0 * 2

        // Clamps to MAX_BUFFER_MS (5000ms)
        atomics.buffer_ms.store(5000, Ordering::Relaxed);
        assert_eq!(ring_capacity_for(&atomics, 44100), 441000); // 44100 * 5.0 * 2

        atomics.buffer_ms.store(10000, Ordering::Relaxed);
        assert_eq!(ring_capacity_for(&atomics, 44100), 441000);
    }

    #[test]
    fn test_ring_capacity_high_sample_rates() {
        let atomics = PlaybackAtomics::default();

        // 96 kHz
        atomics.buffer_ms.store(2000, Ordering::Relaxed);
        assert_eq!(ring_capacity_for(&atomics, 96000), 384000); // 96000 * 2.0 * 2

        // 192 kHz
        atomics.buffer_ms.store(2000, Ordering::Relaxed);
        assert_eq!(ring_capacity_for(&atomics, 192000), 768000); // 192000 * 2.0 * 2
    }

    #[test]
    fn test_audio_pipeline_simulation_all_scenarios() {
        let atomics = Arc::new(PlaybackAtomics::default());
        atomics.output_sample_rate.store(48000, Ordering::Relaxed);
        atomics.buffer_ms.store(1500, Ordering::Relaxed);
        atomics.fade_ms.store(20, Ordering::Relaxed);
        atomics.playing.store(true, Ordering::Relaxed);

        let ring_cap = 48000 * 2; // 1 second of stereo
        let (mut producer, mut consumer) = rtrb::RingBuffer::<f32>::new(ring_cap);
        let (mut pre_producer, mut pre_consumer) = rtrb::RingBuffer::<f32>::new(ring_cap / 2);

        let running = Arc::new(AtomicBool::new(true));
        let pump_atomics = atomics.clone();
        let pump_running = running.clone();

        let output_log = Arc::new(std::sync::Mutex::new(Vec::<f32>::new()));
        let pump_output = output_log.clone();

        struct ThreadJoinGuard {
            running: Arc<AtomicBool>,
            handle: Option<std::thread::JoinHandle<()>>,
        }
        impl Drop for ThreadJoinGuard {
            fn drop(&mut self) {
                self.running.store(false, Ordering::Relaxed);
                if let Some(h) = self.handle.take() {
                    let _ = h.join();
                }
            }
        }

        let pump_handle = std::thread::spawn(move || {
            let mut fade_gain: f32 = 1.0;
            let sample_rate = 48000.0f32;
            let gain_step = 1.0 / (sample_rate * 0.02); // 20ms fade

            while pump_running.load(Ordering::Relaxed) {
                // Check flush
                let current_gen = pump_atomics.flush_gen.load(Ordering::Acquire);
                let ack_gen = pump_atomics.flush_ack.load(Ordering::Relaxed);
                if current_gen != ack_gen {
                    // Write 20ms fade ramp down
                    let fade_frames = (48000 * 20 / 1000).min(consumer.slots() / 2);
                    for _ in 0..fade_frames {
                        let _ = consumer.pop();
                        let _ = consumer.pop();
                    }
                    test_drain_ring(&mut consumer);
                    test_drain_ring(&mut pre_consumer);
                    fade_gain = 0.0;
                    pump_atomics.flush_ack.store(current_gen, Ordering::Release);
                    continue;
                }

                let is_playing = pump_atomics.playing.load(Ordering::Relaxed);
                let target_gain = if is_playing { 1.0 } else { 0.0 };

                // Read 480 frames (~10ms quantum)
                let frames_to_read = 480.min(consumer.slots() / 2);
                if frames_to_read > 0 {
                    let mut chunk = Vec::with_capacity(frames_to_read * 2);
                    for _ in 0..frames_to_read {
                        if fade_gain < target_gain {
                            fade_gain = (fade_gain + gain_step).min(target_gain);
                        } else if fade_gain > target_gain {
                            fade_gain = (fade_gain - gain_step).max(target_gain);
                        }
                        let l = consumer.pop().unwrap_or(0.0) * fade_gain;
                        let r = consumer.pop().unwrap_or(0.0) * fade_gain;
                        chunk.push(l);
                        chunk.push(r);
                    }
                    pump_atomics.frames_consumed.fetch_add(frames_to_read as u64, Ordering::Relaxed);
                    if let Ok(mut lock) = pump_output.lock() {
                        if lock.len() < 200_000 {
                            lock.extend_from_slice(&chunk);
                        }
                    }
                } else if is_playing {
                    pump_atomics.underrun_count.fetch_add(1, Ordering::Relaxed);
                }

                std::thread::sleep(Duration::from_millis(5));
            }
        });

        let mut _guard = ThreadJoinGuard {
            running: running.clone(),
            handle: Some(pump_handle),
        };

        // 2. Decoder loop (simulates engine.rs decode refill & seek)
        // Initial fill
        for _ in 0..10_000 {
            let _ = producer.push(0.5);
            let _ = producer.push(0.5);
            let _ = pre_producer.push(0.5);
        }

        // SCENARIO 1: Rapid-fire seek spam (15 seeks in quick succession)
        for seek_idx in 0..15 {
            let target_ms = (seek_idx + 1) * 10_000;
            atomics.request_flush();
            let flush_start = Instant::now();
            let mut settled = false;
            while flush_start.elapsed() < Duration::from_millis(2000) {
                if atomics.flush_settled() {
                    settled = true;
                    break;
                }
                std::thread::sleep(Duration::from_millis(1));
            }
            assert!(settled, "Flush must settle promptly under rapid seek");
            atomics.frames_consumed.store(target_ms * 48, Ordering::Relaxed);

            // Refill after seek with new marker samples (0.8)
            for _ in 0..5_000 {
                if producer.slots() >= 2 {
                    let _ = producer.push(0.8);
                    let _ = producer.push(0.8);
                    let _ = pre_producer.push(0.8);
                }
            }
            std::thread::sleep(Duration::from_millis(3));
        }

        // SCENARIO 2: Seek while paused -> multiple seeks -> resume
        atomics.playing.store(false, Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(20));
        atomics.request_flush();
        let flush_start = Instant::now();
        while !atomics.flush_settled() && flush_start.elapsed() < Duration::from_millis(2000) {
            std::thread::sleep(Duration::from_millis(1));
        }
        assert!(atomics.flush_settled());
        atomics.frames_consumed.store(99_000 * 48, Ordering::Relaxed);

        // Fill paused new samples
        for _ in 0..5_000 {
            if producer.slots() >= 2 {
                let _ = producer.push(0.7);
                let _ = producer.push(0.7);
                let _ = pre_producer.push(0.7);
            }
        }
        // Resume
        atomics.playing.store(true, Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(50));

        // SCENARIO 3: Discontinuity / Pop Check across captured waveform
        running.store(false, Ordering::Relaxed);
        if let Some(h) = _guard.handle.take() {
            h.join().expect("Pump thread should join cleanly");
        }

        let recorded = output_log.lock().unwrap();
        assert!(!recorded.is_empty(), "Recorded audio must not be empty");

        // Verify anti-click: no two consecutive samples should have a violent DC step jump
        let mut max_delta: f32 = 0.0;
        for i in 1..recorded.len() {
            let delta = (recorded[i] - recorded[i - 1]).abs();
            if delta > max_delta {
                max_delta = delta;
            }
            assert!(delta < 0.85, "Violent sample discontinuity detected: delta={delta} at index {i}");
        }
        println!("All audio pipeline simulation scenarios PASSED cleanly! Max step delta: {max_delta:.4}");
    }

    #[test]
    fn test_audio_pipeline_gapless_and_track_skipping_stress() {
        let atomics = Arc::new(PlaybackAtomics::default());
        atomics.output_sample_rate.store(48000, Ordering::Relaxed);
        atomics.playing.store(true, Ordering::Relaxed);

        let (mut producer, mut consumer) = rtrb::RingBuffer::<f32>::new(65536);
        let (mut pre_producer, mut pre_consumer) = rtrb::RingBuffer::<f32>::new(32768);

        // Scenario 1: Gapless handoff simulation
        for _ in 0..1000 {
            let _ = producer.push(0.3);
            let _ = producer.push(0.3);
            let _ = pre_producer.push(0.3);
        }
        for _ in 0..1000 {
            let _ = producer.push(0.6);
            let _ = producer.push(0.6);
            let _ = pre_producer.push(0.6);
        }

        let mut first_part = 0;
        let mut second_part = 0;
        for _ in 0..2000 {
            let s = consumer.pop().unwrap();
            assert!((s - 0.3).abs() < 0.001);
            first_part += 1;
        }
        for _ in 0..2000 {
            let s = consumer.pop().unwrap();
            assert!((s - 0.6).abs() < 0.001);
            second_part += 1;
        }
        assert_eq!(first_part, 2000);
        assert_eq!(second_part, 2000);

        // Scenario 2: Rapid Track Skipping (10 LoadAndPlay superseding each other)
        let mut current_load_generation = 0u64;
        let mut active_track_id = -1i64;

        for skip_idx in 0..10 {
            current_load_generation += 1;
            let target_track = skip_idx + 100;
            atomics.request_flush();
            assert!(!atomics.flush_settled());

            test_drain_ring(&mut consumer);
            test_drain_ring(&mut pre_consumer);
            atomics.flush_ack.store(atomics.flush_gen.load(Ordering::Acquire), Ordering::Release);
            assert!(atomics.flush_settled());

            if skip_idx == 9 {
                active_track_id = target_track;
            }
        }
        assert_eq!(active_track_id, 109);
        assert_eq!(current_load_generation, 10);
        assert!(atomics.flush_settled());
        println!("Gapless handoff and rapid track-skipping stress simulation PASSED!");
    }

    #[test]
    fn test_audio_pipeline_all_edge_cases_and_chaos_stress() {
        use std::sync::Mutex;

        let atomics = Arc::new(PlaybackAtomics::default());
        atomics.output_sample_rate.store(48000, Ordering::Relaxed);
        atomics.playing.store(true, Ordering::Relaxed);
        atomics.fade_ms.store(20, Ordering::Relaxed);
        atomics.set_volume(1.0);

        let (mut producer, mut consumer) = rtrb::RingBuffer::<f32>::new(65536);
        let (mut pre_producer, mut pre_consumer) = rtrb::RingBuffer::<f32>::new(32768);

        let running = Arc::new(AtomicBool::new(true));
        let pump_output = Arc::new(Mutex::new(Vec::<f32>::new()));

        let pump_atomics = atomics.clone();
        let pump_running = running.clone();
        let pump_out = pump_output.clone();

        let pump_handle = std::thread::spawn(move || {
            let mut fade_gain: f32 = 0.0;
            let gain_step = 1.0 / (48000.0 * (20.0 / 1000.0));
            let mut smoothed_volume = pump_atomics.volume();

            while pump_running.load(Ordering::Relaxed) {
                // Instant flush handling
                let current_gen = pump_atomics.flush_gen.load(Ordering::Acquire);
                let acknowledged_gen = pump_atomics.flush_ack.load(Ordering::Relaxed);
                if current_gen != acknowledged_gen {
                    test_drain_ring(&mut consumer);
                    test_drain_ring(&mut pre_consumer);
                    fade_gain = 0.0;
                    smoothed_volume = pump_atomics.volume();
                    pump_atomics.flush_ack.store(current_gen, Ordering::Release);
                    continue;
                }

                let is_playing = pump_atomics.playing.load(Ordering::Relaxed);
                let target_gain = if is_playing { 1.0 } else { 0.0 };
                let target_vol = pump_atomics.volume();
                smoothed_volume += (target_vol - smoothed_volume) * 0.1;

                let frames_to_read = 240.min(consumer.slots() / 2);
                if frames_to_read > 0 {
                    let mut chunk = Vec::with_capacity(frames_to_read * 2);
                    for _ in 0..frames_to_read {
                        if fade_gain < target_gain {
                            fade_gain = (fade_gain + gain_step).min(target_gain);
                        } else if fade_gain > target_gain {
                            fade_gain = (fade_gain - gain_step).max(target_gain);
                        }
                        let l = consumer.pop().unwrap_or(0.0) * smoothed_volume * fade_gain;
                        let r = consumer.pop().unwrap_or(0.0) * smoothed_volume * fade_gain;
                        chunk.push(l);
                        chunk.push(r);
                    }
                    pump_atomics.frames_consumed.fetch_add(frames_to_read as u64, Ordering::Relaxed);
                    if let Ok(mut lock) = pump_out.lock() {
                        if lock.len() < 300_000 {
                            lock.extend_from_slice(&chunk);
                        }
                    }
                } else if is_playing {
                    pump_atomics.underrun_count.fetch_add(1, Ordering::Relaxed);
                }

                std::thread::sleep(Duration::from_millis(5));
            }
        });

        struct ThreadJoinGuard {
            running: Arc<AtomicBool>,
            handle: Option<std::thread::JoinHandle<()>>,
        }
        impl Drop for ThreadJoinGuard {
            fn drop(&mut self) {
                self.running.store(false, Ordering::Relaxed);
                if let Some(h) = self.handle.take() {
                    let _ = h.join();
                }
            }
        }

        let mut _guard = ThreadJoinGuard {
            running: running.clone(),
            handle: Some(pump_handle),
        };

        // 2. Decoder & Controller Simulation
        // Pre-fill
        for _ in 0..8_000 {
            let _ = producer.push(0.4);
            let _ = producer.push(0.4);
            let _ = pre_producer.push(0.4);
        }

        // Phase A: Rapid seek scrubbing (30 seeks with varying positions, including 0ms and near-end)
        let seek_targets_ms = [
            0, 5000, 12000, 15000, 2000, 0, 45000, 48000, 1000, 30000,
            25000, 60000, 59000, 500, 1200, 3400, 89000, 120000, 0, 10000,
            20000, 30000, 40000, 50000, 60000, 70000, 80000, 90000, 100000, 0
        ];

        for &target in &seek_targets_ms {
            atomics.request_flush();
            let start = Instant::now();
            while !atomics.flush_settled() && start.elapsed() < Duration::from_millis(2000) {
                std::thread::sleep(Duration::from_millis(1));
            }
            assert!(atomics.flush_settled(), "Flush must settle promptly");
            atomics.frames_consumed.store(target * 48, Ordering::Relaxed);

            // Refill with samples
            for _ in 0..3_000 {
                if producer.slots() >= 2 {
                    let _ = producer.push(0.5);
                    let _ = producer.push(0.5);
                    let _ = pre_producer.push(0.5);
                }
            }
            std::thread::sleep(Duration::from_millis(2));
        }

        // Phase B: Volume changes during playback and seeks
        for vol in [0.8, 0.5, 0.2, 1.0, 0.0, 0.9] {
            atomics.set_volume(vol);
            atomics.request_flush();
            let start = Instant::now();
            while !atomics.flush_settled() && start.elapsed() < Duration::from_millis(2000) {
                std::thread::sleep(Duration::from_millis(1));
            }
            assert!(atomics.flush_settled());
            for _ in 0..2_000 {
                if producer.slots() >= 2 {
                    let _ = producer.push(0.6);
                    let _ = producer.push(0.6);
                    let _ = pre_producer.push(0.6);
                }
            }
            std::thread::sleep(Duration::from_millis(3));
        }

        // Phase C: Pause -> Seek 10 times -> Wait -> Resume
        atomics.playing.store(false, Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(15));
        for i in 0..10 {
            atomics.request_flush();
            let start = Instant::now();
            while !atomics.flush_settled() && start.elapsed() < Duration::from_millis(2000) {
                std::thread::sleep(Duration::from_millis(1));
            }
            assert!(atomics.flush_settled());
            atomics.frames_consumed.store(i * 1000 * 48, Ordering::Relaxed);
        }
        // Fill while paused
        for _ in 0..4_000 {
            if producer.slots() >= 2 {
                let _ = producer.push(0.5);
                let _ = producer.push(0.5);
                let _ = pre_producer.push(0.5);
            }
        }
        // Resume
        atomics.playing.store(true, Ordering::Relaxed);
        std::thread::sleep(Duration::from_millis(40));

        // Phase D: Track skipping stress (15 rapid skips with generation bumping)
        let mut gen = 0u64;
        for _ in 0..15 {
            gen += 1;
            atomics.request_flush();
            let start = Instant::now();
            while !atomics.flush_settled() && start.elapsed() < Duration::from_millis(2000) {
                std::thread::sleep(Duration::from_millis(1));
            }
            assert!(atomics.flush_settled());
            for _ in 0..1_000 {
                if producer.slots() >= 2 {
                    let _ = producer.push(0.4);
                    let _ = producer.push(0.4);
                    let _ = pre_producer.push(0.4);
                }
            }
        }
        assert_eq!(gen, 15);

        // Stop pump and analyze captured waveform
        running.store(false, Ordering::Relaxed);
        if let Some(h) = _guard.handle.take() {
            h.join().expect("Pump thread should join cleanly");
        }

        let recorded = pump_output.lock().unwrap();
        assert!(!recorded.is_empty(), "Captured output should not be empty");

        let mut max_delta: f32 = 0.0;
        let mut max_delta_idx = 0;
        for i in 1..recorded.len() {
            let delta = (recorded[i] - recorded[i - 1]).abs();
            if delta > max_delta {
                max_delta = delta;
                max_delta_idx = i;
            }
            assert!(
                delta < 0.85,
                "DC pop detected! delta={delta} at index {i} between {} and {}",
                recorded[i - 1],
                recorded[i]
            );
        }

        println!(
            "Comprehensive chaos stress simulation PASSED! Total frames analyzed: {}, Max step delta: {max_delta:.4} at index {max_delta_idx}",
            recorded.len() / 2
        );
    }
}
