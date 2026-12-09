#[cfg(target_os = "windows")]
use std::collections::VecDeque;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use crossbeam_channel::{bounded, Receiver, Sender};
use rtrb::Consumer;
use wasapi::{
    initialize_mta, AudioClient, DeviceEnumerator, Direction,
    SampleType, ShareMode, StreamMode, WaveFormat,
};

use super::atomics::PlaybackAtomics;
use super::dsp::OutputSafetyLimiter;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExclusiveFormatKind {
    Float32,
    Int32,
    Int24In32,
    Int16,
}

#[allow(dead_code)]
pub struct WasapiExclusiveStream {
    stop_tx: Sender<()>,
    thread_handle: Option<JoinHandle<()>>,
    /// See `WasapiSharedStream::active`'s doc comment — same zombie-worker
    /// guard, same reason.
    active: Arc<std::sync::atomic::AtomicBool>,
    pub sample_rate: u32,
    pub channels: u16,
    pub format_kind: ExclusiveFormatKind,
    pub format_label: String,
    pub device_name: String,
}

impl WasapiExclusiveStream {
    pub fn new(
        consumer: Consumer<f32>,
        pre_consumer: Consumer<f32>,
        atomics: Arc<PlaybackAtomics>,
        device_name: Option<&str>,
        desired_rate: Option<u32>,
    ) -> Result<Self, String> {
        let (ready_tx, ready_rx) = bounded::<Result<(u32, u16, ExclusiveFormatKind, String, String), String>>(1);
        let (stop_tx, stop_rx) = bounded::<()>(1);
        let dev_name = device_name.map(|s| s.to_string());
        let atomics_clone = atomics.clone();
        let active = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let active_clone = active.clone();

        let thread_handle = thread::Builder::new()
            .name("wavedrift-wasapi-exclusive".to_string())
            .spawn(move || {
                run_exclusive_worker(
                    dev_name,
                    desired_rate,
                    consumer,
                    pre_consumer,
                    atomics_clone,
                    ready_tx,
                    stop_rx,
                    active_clone,
                );
            })
            .map_err(|e| format!("Failed to spawn exclusive pump thread: {e}"))?;

        match ready_rx.recv_timeout(Duration::from_millis(3000)) {
            Ok(Ok((sample_rate, channels, format_kind, format_label, dev_resolved))) => {
                Ok(Self {
                    stop_tx,
                    thread_handle: Some(thread_handle),
                    active,
                    sample_rate,
                    channels,
                    format_kind,
                    format_label,
                    device_name: dev_resolved,
                })
            }
            Ok(Err(e)) => {
                active.store(false, Ordering::Release);
                let _ = stop_tx.send(());
                super::wasapi_shared::safe_join_thread(thread_handle, "wavedrift-wasapi-exclusive");
                Err(e)
            }
            Err(e) => {
                active.store(false, Ordering::Release);
                let _ = stop_tx.send(());
                super::wasapi_shared::safe_join_thread(thread_handle, "wavedrift-wasapi-exclusive");
                Err(format!("WASAPI exclusive initialization timed out: {e}"))
            }
        }
    }
}

impl Drop for WasapiExclusiveStream {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
        let _ = self.stop_tx.send(());
        if let Some(h) = self.thread_handle.take() {
            super::wasapi_shared::safe_join_thread(h, "wavedrift-wasapi-exclusive");
        }
    }
}

fn negotiate_exclusive_format(
    client: &mut AudioClient,
    desired_rate: Option<u32>,
) -> Result<(WaveFormat, ExclusiveFormatKind, u32, u16), String> {
    let mix_format = client.get_mixformat().ok();
    let preferred_rate = mix_format
        .as_ref()
        .map(|f| f.get_samplespersec())
        .unwrap_or(44100);
    let channels = 2u16;

    let mut rates_to_try = Vec::new();
    if let Some(r) = desired_rate {
        rates_to_try.push(r);
    }
    for &r in &[preferred_rate, 44100, 48000, 88200, 96000, 176400, 192000] {
        if !rates_to_try.contains(&r) {
            rates_to_try.push(r);
        }
    }

    let candidate_types = [
        (ExclusiveFormatKind::Float32, 32, 32, SampleType::Float),
        (ExclusiveFormatKind::Int24In32, 32, 24, SampleType::Int),
        (ExclusiveFormatKind::Int32, 32, 32, SampleType::Int),
        (ExclusiveFormatKind::Int16, 16, 16, SampleType::Int),
    ];

    for &rate in &rates_to_try {
        for &(kind, container_bits, valid_bits, ref sample_type) in &candidate_types {
            let wf = WaveFormat::new(container_bits as usize, valid_bits as usize, sample_type, rate as usize, channels as usize, None);
            if client.is_supported(&wf, &ShareMode::Exclusive).is_ok() {
                return Ok((wf, kind, rate, channels));
            }
        }
    }

    if let Some(mf) = mix_format {
        // Only accept the mix format as a fallback if it's actually stereo —
        // the pump loop below hardcodes a 2-channel interleave (L/R only),
        // so reporting `2` here for e.g. a 6-channel device mix format would
        // size every buffer for 2 channels while the client is initialized
        // for 6, corrupting every write to the device.
        if mf.get_nchannels() == 2 && client.is_supported(&mf, &ShareMode::Exclusive).is_ok() {
            let rate = mf.get_samplespersec();
            let bits = mf.get_bitspersample();
            let kind = if bits == 16 {
                ExclusiveFormatKind::Int16
            } else if bits == 24 {
                ExclusiveFormatKind::Int24In32
            } else {
                ExclusiveFormatKind::Float32
            };
            return Ok((mf, kind, rate, 2));
        }
    }

    Err("Device does not support any tested Exclusive PCM format (tested Float32, Int24, Int32, Int16)".to_string())
}

#[inline]
fn drain_ring(consumer: &mut Consumer<f32>) {
    while consumer.pop().is_ok() {}
}

// Mirrors `wasapi_shared.rs`'s `DelayedVizQuantum` (kept as a separate copy
// since each backend's pump is a fully self-contained realtime worker, same
// as `drain_ring` above). Exclusive mode refills the *entire* hardware
// buffer once per period (an `EventsExclusive` period boundary always finds
// the whole buffer drained), so a quantum written this tick is exactly one
// period away from starting to play — unlike shared mode's varying padding,
// the delay here is always the same one-tick lag, but it needs the same
// queue to actually apply it.
struct DelayedVizQuantum {
    frames: usize,
    max_l: f32,
    max_r: f32,
    max_pre: f32,
    rms_l: f32,
    rms_r: f32,
    rms_pre: f32,
    viz_post: Vec<f32>,
    viz_pre: Vec<f32>,
}

// MMCSS registration for this pump thread now goes through the shared
// `super::apply_realtime_audio_priority()` (see `audio/mod.rs`) instead of
// a local duplicate — that function used to also set raw
// `THREAD_PRIORITY_TIME_CRITICAL` alongside MMCSS and call `timeBeginPeriod(1)`
// here, both redundant: `AvSetMmThreadCharacteristicsW` takes over the
// thread's priority on success (so the manual `SetThreadPriority` call was
// dead code whenever MMCSS actually worked, and applied the *most*
// aggressive priority level exactly when the *safer* mechanism had failed —
// backwards), and a second `timeBeginPeriod(1)` alongside the one in
// `app/bridge.rs` bought nothing (this pump is event-driven via
// `event_handle.wait_for_event`, never a sleep/timeout that a finer timer
// resolution would help).

fn run_exclusive_worker(
    device_name: Option<String>,
    desired_rate: Option<u32>,
    mut consumer: Consumer<f32>,
    mut pre_consumer: Consumer<f32>,
    atomics: Arc<PlaybackAtomics>,
    ready_tx: Sender<Result<(u32, u16, ExclusiveFormatKind, String, String), String>>,
    stop_rx: Receiver<()>,
    active: Arc<std::sync::atomic::AtomicBool>,
) {
    let _ = initialize_mta();

    let enumerator = match DeviceEnumerator::new() {
        Ok(e) => e,
        Err(e) => {
            let _ = ready_tx.send(Err(format!("Failed to create DeviceEnumerator: {e}")));
            return;
        }
    };

    let device = if let Some(ref target_name) = device_name {
        if let Ok(collection) = enumerator.get_device_collection(&Direction::Render) {
            collection.get_device_with_name(target_name).ok()
        } else {
            None
        }
        .or_else(|| enumerator.get_default_device(&Direction::Render).ok())
    } else {
        enumerator.get_default_device(&Direction::Render).ok()
    };

    let device = match device {
        Some(d) => d,
        None => {
            let _ = ready_tx.send(Err("No WASAPI audio render device available".to_string()));
            return;
        }
    };
    let resolved_device_name = device.get_friendlyname().unwrap_or_else(|_| "Default Device".to_string());

    let mut client = match device.get_iaudioclient() {
        Ok(c) => c,
        Err(e) => {
            let _ = ready_tx.send(Err(format!("Failed to acquire IAudioClient: {e}")));
            return;
        }
    };

    let (format, format_kind, sample_rate, channels) = match negotiate_exclusive_format(&mut client, desired_rate) {
        Ok(res) => res,
        Err(e) => {
            let _ = ready_tx.send(Err(e));
            return;
        }
    };

    let format_label = format!("{:?} ({} Hz / {} ch)", format_kind, sample_rate, channels);
    log::info!("Negotiated WASAPI Exclusive format: {format_label}");

    let (_def_period, min_period) = match client.get_device_period() {
        Ok(p) => p,
        Err(e) => {
            let _ = ready_tx.send(Err(format!("Failed to query device periods: {e}")));
            return;
        }
    };

    // In Exclusive mode, request a responsive, low-latency hardware period (~20-50ms)
    // while the large anti-underrun safety buffer (e.g. 1000-2000ms) lives safely
    // in the software RingBuffer in RAM. This ensures instant (20-40ms) volume/mute
    // response with Anti-Zipper smoothing.
    let candidate_ms = vec![50, 40, 25, 20, 10];

    let mut init_success = false;
    for ms in candidate_ms {
        let desired_hns = (ms as i64) * 10_000;
        let period_hns = client
            .calculate_aligned_period_near(desired_hns, None, &format)
            .unwrap_or(min_period);
        if client.initialize_client(
            &format,
            &Direction::Render,
            &StreamMode::EventsExclusive { period_hns },
        ).is_ok() {
            log::info!("WASAPI Exclusive initialized with period: {ms} ms (aligned: {period_hns} hns)");
            init_success = true;
            break;
        }
    }

    if !init_success {
        // Fallback to driver's minimum period if all custom sizes were rejected
        let period_hns = client
            .calculate_aligned_period_near(min_period, None, &format)
            .unwrap_or(min_period);
        if let Err(e) = client.initialize_client(
            &format,
            &Direction::Render,
            &StreamMode::EventsExclusive { period_hns },
        ) {
            let _ = ready_tx.send(Err(format!("Exclusive mode init failed (device may be in use): {e}")));
            return;
        }
    }

    let event_handle = match client.set_get_eventhandle() {
        Ok(h) => h,
        Err(e) => {
            let _ = ready_tx.send(Err(format!("Failed to create WASAPI event handle: {e}")));
            return;
        }
    };

    let render_client = match client.get_audiorenderclient() {
        Ok(r) => r,
        Err(e) => {
            let _ = ready_tx.send(Err(format!("Failed to get IAudioRenderClient: {e}")));
            return;
        }
    };

    let buffer_frame_count = match client.get_buffer_size() {
        Ok(s) => s as usize,
        Err(e) => {
            let _ = ready_tx.send(Err(format!("Failed to get buffer size: {e}")));
            return;
        }
    };

    if let Err(e) = client.start_stream() {
        let _ = ready_tx.send(Err(format!("Failed to start exclusive stream: {e}")));
        return;
    }

    atomics.output_sample_rate.store(sample_rate, Ordering::Relaxed);
    atomics.is_exclusive_active.store(true, Ordering::Relaxed);
    atomics.exclusive_fallback.store(false, Ordering::Relaxed);

    let _ = ready_tx.send(Ok((sample_rate, channels, format_kind, format_label, resolved_device_name)));

    // Pre-fill initial buffer with silence
    let bytes_per_sample = match format_kind {
        ExclusiveFormatKind::Int16 => 2,
        ExclusiveFormatKind::Int24In32 | ExclusiveFormatKind::Int32 | ExclusiveFormatKind::Float32 => 4,
    };
    let silence_bytes = vec![0u8; buffer_frame_count * channels as usize * bytes_per_sample];
    let _ = render_client.write_to_device(buffer_frame_count, &silence_bytes, None);

    let total_samples = buffer_frame_count * channels as usize;
    let mut temp_samples = vec![0.0f32; total_samples];
    let mut byte_payload = vec![0u8; total_samples * bytes_per_sample];
    let mut consecutive_errors = 0u32;
    // Separate from `consecutive_errors` (write_to_device failures) — a
    // shared counter would let a successful wait_for_event silently erase
    // a run of write failures before they hit their own threshold below.
    let mut consecutive_wait_timeouts = 0u32;

    let mut fade_gain: f32 = 0.0;
    let mut smoothed_volume: f32 = atomics.volume();
    let mut dither_state = DitherState::new(0x12345678);
    let mut safety_limiter = OutputSafetyLimiter::new();
    let mut smoothed_rms_l = 0.0f32;
    let mut smoothed_rms_r = 0.0f32;
    let mut smoothed_rms_pre = 0.0f32;

    // Visualizer delay FIFO (see `DelayedVizQuantum` above) — compensates for
    // the one-period hardware latency so the spectrum visualizer and peak
    // meters land in sync with what's actually audible, matching shared mode.
    let mut viz_delay_queue: VecDeque<DelayedVizQuantum> = VecDeque::with_capacity(8);
    let mut total_viz_delay_frames: usize = 0;
    let mut viz_buf_pool: Vec<Vec<f32>> = Vec::with_capacity(8);

    // MMCSS "Pro Audio" — the Windows-sanctioned way to keep this thread
    // scheduled through background CPU load (shader compilation, a virus
    // scan, another app's build) without the risk raw priority boosting
    // carries: MMCSS is itself rate-limited by the OS to stay safe, unlike
    // THREAD_PRIORITY_TIME_CRITICAL. `output.rs`'s shared-mode callback gets
    // the equivalent treatment via `apply_realtime_audio_priority`, applied
    // per-stream at its own build site (cpal's own attempt to boost its
    // callback thread is a no-op due to a bug in cpal 0.15.3 — it passes a
    // thread ID where a thread HANDLE is required — so don't rely on cpal
    // for this on its own).
    let _mmcss_handle = super::apply_realtime_audio_priority();
    super::enable_denormals_flush();

    loop {
        // See `wasapi_shared.rs`'s identical loop-top comment — a detached
        // zombie (past `safe_join_thread`'s 600ms timeout) must stop
        // touching `atomics`/the ring immediately, not keep pumping into
        // whatever new stream replaced it.
        if !active.load(Ordering::Acquire) {
            return;
        }
        if stop_rx.try_recv().is_ok() {
            break;
        }

        if event_handle.wait_for_event(20).is_err() {
            if stop_rx.try_recv().is_ok() {
                break;
            }
            consecutive_wait_timeouts += 1;
            // 50 x 20ms = ~1s of total silence from the device before
            // declaring it dead. Was 10 (200ms) — too low: a stopped stream
            // (see the flush-while-paused fix below, which now always
            // restarts the stream) fires no events at all, so anything that
            // legitimately pauses the event clock even briefly tripped this.
            if consecutive_wait_timeouts >= 50 {
                log::error!("WASAPI Exclusive wait_for_event timed out ~1s. Signalling device invalidation...");
                atomics.device_invalidated.store(true, Ordering::Relaxed);
                break;
            }
            continue;
        }
        consecutive_wait_timeouts = 0;

        if stop_rx.try_recv().is_ok() {
            break;
        }

        let current_gen = atomics.flush_gen.load(Ordering::Acquire);
        let acknowledged_gen = atomics.flush_ack.load(Ordering::Relaxed);
        if current_gen != acknowledged_gen {
            let is_now_playing = atomics.playing.load(Ordering::Relaxed);
            let ch_count = channels as usize;
            let fade_out_frames = (sample_rate as usize * 20 / 1000).min(consumer.slots() / 2);
            // Must not exceed the currently FREE space in the endpoint
            // buffer — asking for more than that makes write_to_device
            // return AUDCLNT_E_BUFFER_TOO_LARGE, which used to be silently
            // swallowed by `let _ =`, so this fade almost never actually
            // wrote anything (padding is rarely 0 mid-playback).
            let padding = client.get_current_padding().unwrap_or(0) as usize;
            let free_frames = buffer_frame_count.saturating_sub(padding);
            let write_frames = fade_out_frames.min(free_frames);
            if write_frames > 0 && is_now_playing {
                {
                    let mut fade_samples = vec![0.0f32; write_frames * ch_count];
                    for i in 0..write_frames {
                        let gain = (write_frames - 1 - i) as f32 / write_frames as f32;
                        let l = consumer.pop().unwrap_or(0.0) * smoothed_volume * gain * fade_gain;
                        let r = consumer.pop().unwrap_or(0.0) * smoothed_volume * gain * fade_gain;
                        let base = i * ch_count;
                        fade_samples[base] = l;
                        if ch_count > 1 {
                            fade_samples[base + 1] = r;
                        }
                    }
                    safety_limiter.process_mode(
                        &mut fade_samples,
                        ch_count,
                        sample_rate,
                        atomics.output_limiter_mode.load(Ordering::Relaxed),
                    );
                    let mut fade_bytes = vec![0u8; write_frames * ch_count * bytes_per_sample];
                    convert_samples_to_bytes(&fade_samples, format_kind, ch_count, &mut dither_state, &mut fade_bytes);
                    if render_client.write_to_device(write_frames, &fade_bytes, None).is_err() {
                        atomics.exclusive_write_errors.fetch_add(1, Ordering::Relaxed);
                    }
                }
            }

            drain_ring(&mut consumer);
            drain_ring(&mut pre_consumer);
            fade_gain = 0.0;
            smoothed_volume = atomics.volume();
            safety_limiter.reset();
            viz_delay_queue.clear();
            total_viz_delay_frames = 0;
            // The write above is a COM call that can stall long enough to
            // have been detached as a zombie meanwhile.
            if !active.load(Ordering::Acquire) {
                return;
            }
            atomics.flush_ack.store(current_gen, Ordering::Release);
            continue;
        }

        let is_playing = atomics.playing.load(Ordering::Relaxed);
        let target_gain = if is_playing { 1.0 } else { 0.0 };

        let fade_ms = atomics.fade_ms.load(Ordering::Relaxed) as f32;
        let fade_frames = (sample_rate as f32 * (fade_ms / 1000.0)).max(1.0);
        let gain_step = 1.0 / fade_frames;

        if !is_playing && fade_gain <= 0.0001 {
            fade_gain = 0.0;
            if atomics.flush_after_fade.swap(false, Ordering::Acquire) {
                drain_ring(&mut consumer);
                drain_ring(&mut pre_consumer);
            }
            atomics.peak_l_bits.store(0f32.to_bits(), Ordering::Relaxed);
            atomics.peak_r_bits.store(0f32.to_bits(), Ordering::Relaxed);
            atomics.pre_peak_bits.store(0f32.to_bits(), Ordering::Relaxed);
            atomics.rms_l_bits.store(0f32.to_bits(), Ordering::Relaxed);
            atomics.rms_r_bits.store(0f32.to_bits(), Ordering::Relaxed);
            atomics.pre_rms_bits.store(0f32.to_bits(), Ordering::Relaxed);
            smoothed_rms_l = 0.0;
            smoothed_rms_r = 0.0;
            smoothed_rms_pre = 0.0;
            if render_client.write_to_device(buffer_frame_count, &silence_bytes, None).is_err() {
                atomics.exclusive_write_errors.fetch_add(1, Ordering::Relaxed);
                consecutive_errors += 1;
                if consecutive_errors >= 5 {
                    log::error!("WASAPI Exclusive silence write failed 5 times. Signalling device invalidation...");
                    atomics.device_invalidated.store(true, Ordering::Relaxed);
                    break;
                }
            } else {
                consecutive_errors = 0;
            }
            continue;
        }

        // If playing but ring is empty, wait briefly (up to 20ms) for decoder to push the first samples
        if is_playing && consumer.slots() < 2 {
            let wait_start = std::time::Instant::now();
            while consumer.slots() < 2 && wait_start.elapsed() < Duration::from_millis(20) {
                if stop_rx.try_recv().is_ok() {
                    return;
                }
                std::thread::sleep(Duration::from_millis(1));
            }
        }

        let frames_to_write = buffer_frame_count;
        let target_volume = atomics.volume();
        // Smooth volume transitions over ~20 ms (anti-zipper fader, eliminates micro-clicks and harmonic splatter)
        let vol_step = (1.0 / (sample_rate as f32 * 0.02)).max(0.0001);
        let mut consumed_frames = 0u64;
        let mut max_l = 0.0f32;
        let mut max_r = 0.0f32;
        let mut max_pre = 0.0f32;
        let mut sum_sq_l = 0.0f32;
        let mut sum_sq_r = 0.0f32;
        let mut sum_sq_pre = 0.0f32;

        let mut viz_post_chunk = viz_buf_pool.pop().unwrap_or_default();
        viz_post_chunk.clear();
        viz_post_chunk.reserve(frames_to_write);
        let mut viz_pre_chunk = viz_buf_pool.pop().unwrap_or_default();
        viz_pre_chunk.clear();
        viz_pre_chunk.reserve(frames_to_write);

        for frame_idx in 0..frames_to_write {
            if smoothed_volume < target_volume {
                smoothed_volume = (smoothed_volume + vol_step).min(target_volume);
            } else if smoothed_volume > target_volume {
                smoothed_volume = (smoothed_volume - vol_step).max(target_volume);
            }

            if fade_gain < target_gain {
                fade_gain = (fade_gain + gain_step).min(target_gain);
            } else if fade_gain > target_gain {
                fade_gain = (fade_gain - gain_step).max(target_gain);
            }

            let effective_gain = smoothed_volume * fade_gain;
            let (l, r, popped) = if consumer.slots() >= 2 {
                let l = consumer.pop().unwrap_or(0.0);
                let r = consumer.pop().unwrap_or(0.0);
                (l, r, true)
            } else {
                if is_playing {
                    atomics.underrun_count.fetch_add(1, Ordering::Relaxed);
                }
                (0.0, 0.0, false)
            };

            let al = l.abs();
            let ar = r.abs();
            if al > max_l { max_l = al; }
            if ar > max_r { max_r = ar; }
            sum_sq_l += l * l;
            sum_sq_r += r * r;

            temp_samples[frame_idx * 2] = l * effective_gain;
            temp_samples[frame_idx * 2 + 1] = r * effective_gain;

            let post_mono = (l + r) * 0.5;
            viz_post_chunk.push(post_mono);
            if popped {
                let pre = pre_consumer.pop().unwrap_or(post_mono);
                let apre = pre.abs();
                if apre > max_pre { max_pre = apre; }
                sum_sq_pre += pre * pre;
                viz_pre_chunk.push(pre);
                consumed_frames += 1;
            } else {
                viz_pre_chunk.push(post_mono);
            }
        }

        let frames_f = frames_to_write.max(1) as f32;
        let chunk_rms_l = (sum_sq_l / frames_f).sqrt();
        let chunk_rms_r = (sum_sq_r / frames_f).sqrt();
        let chunk_rms_pre = (sum_sq_pre / frames_f).sqrt();

        let dt = frames_to_write as f32 / sample_rate as f32;
        let alpha = (1.0 - (-dt / 0.300).exp()).clamp(0.01, 1.0);
        smoothed_rms_l += alpha * (chunk_rms_l - smoothed_rms_l);
        smoothed_rms_r += alpha * (chunk_rms_r - smoothed_rms_r);
        smoothed_rms_pre += alpha * (chunk_rms_pre - smoothed_rms_pre);

        // A detached zombie worker (see the loop-top comment) must not touch
        // these — they belong to whatever new stream/ring replaced it now.
        if !active.load(Ordering::Acquire) {
            return;
        }
        atomics.hardware_padding_frames.store(buffer_frame_count as u32, Ordering::Relaxed);
        // Only add this quantum's frames if a new flush/seek didn't land
        // mid-iteration (`current_gen` snapshotted before this quantum was
        // popped) — see `wasapi_shared.rs`'s identical comment.
        if atomics.flush_gen.load(Ordering::Acquire) == current_gen {
            atomics.frames_consumed.fetch_add(consumed_frames, Ordering::Relaxed);
        }

        // Apply optional post-volume output safety ceiling (0 = Off, 1 = SoftClip, 2 = Limiter)
        safety_limiter.process_mode(
            &mut temp_samples,
            channels as usize,
            sample_rate,
            atomics.output_limiter_mode.load(Ordering::Relaxed),
        );
        convert_samples_to_bytes(&temp_samples, format_kind, channels as usize, &mut dither_state, &mut byte_payload);
        if render_client.write_to_device(frames_to_write, &byte_payload, None).is_err() {
            atomics.exclusive_write_errors.fetch_add(1, Ordering::Relaxed);
            consecutive_errors += 1;
            if consecutive_errors >= 5 {
                log::error!("WASAPI Exclusive stream encountered 5 consecutive write errors. Signalling device invalidation...");
                atomics.device_invalidated.store(true, Ordering::Relaxed);
                break;
            }
        } else {
            consecutive_errors = 0;
        }

        // Visualizer & Peak Meter Delay Compensation: this quantum was just
        // handed to a buffer that's still fully occupied by the *previous*
        // quantum (exclusive mode only frees the whole buffer at the next
        // period boundary) — queue it and release the oldest one once a
        // full period's worth has been queued behind it, so what the
        // visualizer shows lags audio generation by exactly the one period
        // it actually takes to reach the speakers.
        viz_delay_queue.push_back(DelayedVizQuantum {
            frames: frames_to_write,
            max_l,
            max_r,
            max_pre,
            rms_l: smoothed_rms_l,
            rms_r: smoothed_rms_r,
            rms_pre: smoothed_rms_pre,
            viz_post: viz_post_chunk,
            viz_pre: viz_pre_chunk,
        });
        total_viz_delay_frames += frames_to_write;

        while total_viz_delay_frames > buffer_frame_count && !viz_delay_queue.is_empty() {
            if let Some(mut quantum) = viz_delay_queue.pop_front() {
                total_viz_delay_frames = total_viz_delay_frames.saturating_sub(quantum.frames);
                for &s in &quantum.viz_post {
                    atomics.viz.write(s);
                }
                for &s in &quantum.viz_pre {
                    atomics.viz_pre_dsp.write(s);
                }
                atomics.rms_l_bits.store(quantum.rms_l.min(1.0).to_bits(), Ordering::Relaxed);
                atomics.rms_r_bits.store(quantum.rms_r.min(1.0).to_bits(), Ordering::Relaxed);
                atomics.pre_rms_bits.store(quantum.rms_pre.min(1.0).to_bits(), Ordering::Relaxed);
                atomics.peak_l_bits.store(quantum.max_l.min(1.0).to_bits(), Ordering::Relaxed);
                atomics.peak_r_bits.store(quantum.max_r.min(1.0).to_bits(), Ordering::Relaxed);
                atomics.pre_peak_bits.store(quantum.max_pre.min(1.0).to_bits(), Ordering::Relaxed);
                if viz_buf_pool.len() < 8 {
                    quantum.viz_post.clear();
                    viz_buf_pool.push(quantum.viz_post);
                }
                if viz_buf_pool.len() < 8 {
                    quantum.viz_pre.clear();
                    viz_buf_pool.push(quantum.viz_pre);
                }
            }
        }
    }

    if !atomics.device_invalidated.load(Ordering::Relaxed) {
        let _ = client.stop_stream();
    }
    atomics.is_exclusive_active.store(false, Ordering::Relaxed);
}

/// Lipshitz-Vanderkooy High-Pass TPDF dither state for stereo and multi-channel audio.
/// Standard flat TPDF dither has flat white noise power across the spectrum.
/// High-pass filtered TPDF dither passes the uniform random generator through
/// H(z) = 1 - z^-1: d[n] = r[n] - r[n-1], where r[n] is uniform random in [-0.5, 0.5] LSB.
/// This maintains an exact triangular PDF of width 2 LSB (peak-to-peak), zero mean,
/// complete elimination of quantization distortion and limit cycles, while reducing perceived
/// noise in the critical 2-4 kHz human hearing band by 5.3 dB (A-weighted) and pushing
/// the energy harmlessly up into ultrasound (>15 kHz).
#[derive(Clone, Debug)]
pub struct DitherState {
    pub rng: u32,
    pub prev_r: [f32; 8],
}

impl Default for DitherState {
    fn default() -> Self {
        Self {
            rng: 0x12345678,
            prev_r: [0.0; 8],
        }
    }
}

impl DitherState {
    pub fn new(seed: u32) -> Self {
        Self {
            rng: if seed == 0 { 0x12345678 } else { seed },
            prev_r: [0.0; 8],
        }
    }

    /// Generates high-pass TPDF dither in units of LSB (range [-1.0, 1.0]) for channel `ch`.
    #[inline]
    pub fn high_pass_tpdf_lsb(&mut self, channel: usize) -> f32 {
        let ch = channel % 8;
        let r = xorshift32(&mut self.rng) * 0.5;
        let dither = r - self.prev_r[ch];
        self.prev_r[ch] = r;
        dither
    }
}

#[inline]
fn xorshift32(state: &mut u32) -> f32 {
    let mut x = *state;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    *state = x;
    (x as f32 / 2147483648.0) - 1.0
}

#[cfg(test)]
#[inline]
pub fn tpdf_dither(state: &mut u32) -> f32 {
    let r1 = xorshift32(state);
    let r2 = xorshift32(state);
    (r1 + r2) * 0.5
}

pub fn convert_samples_to_bytes(
    samples: &[f32],
    format: ExclusiveFormatKind,
    channels: usize,
    dither: &mut DitherState,
    out: &mut [u8],
) {
    let ch_count = channels.max(1);
    match format {
        ExclusiveFormatKind::Float32 => {
            for (i, &s) in samples.iter().enumerate() {
                // Sanitize only NaN/Inf/runaway garbage while preserving full 32-bit float
                // headroom above 0 dBFS for Windows Mixer / APO (matching foobar2000 Shared).
                let clean = if s.is_finite() { s.clamp(-32.0, 32.0) } else { 0.0 };
                out[i * 4..(i + 1) * 4].copy_from_slice(&clean.to_le_bytes());
            }
        }
        ExclusiveFormatKind::Int16 => {
            for (i, &s) in samples.iter().enumerate() {
                let clean = if s.is_finite() { s as f64 } else { 0.0 };
                let scaled = clean * 32768.0;
                // Bit-perfect passthrough bypass: if sample is already an exact integer multiple
                // of 1 LSB (e.g. unmodified 16-bit PCM at unity volume), do not contaminate with dither!
                let is_exact_integer = (scaled - scaled.round()).abs() < 1e-4;
                let val = if is_exact_integer {
                    scaled.round()
                } else {
                    let d = dither.high_pass_tpdf_lsb(i % ch_count) as f64;
                    (scaled + d).round()
                };
                let clamped = val.clamp(-32768.0, 32767.0) as i16;
                let bytes = clamped.to_le_bytes();
                out[i * 2..(i + 1) * 2].copy_from_slice(&bytes);
            }
        }
        ExclusiveFormatKind::Int24In32 => {
            for (i, &s) in samples.iter().enumerate() {
                let clean = if s.is_finite() { s as f64 } else { 0.0 };
                let scaled = clean * 8388608.0;
                let is_exact_integer = (scaled - scaled.round()).abs() < 1e-4;
                let val = if is_exact_integer {
                    scaled.round()
                } else {
                    let d = dither.high_pass_tpdf_lsb(i % ch_count) as f64;
                    (scaled + d).round()
                };
                let clamped = val.clamp(-8388608.0, 8388607.0) as i32;
                let shifted = clamped << 8;
                let bytes = shifted.to_le_bytes();
                out[i * 4..(i + 1) * 4].copy_from_slice(&bytes);
            }
        }
        ExclusiveFormatKind::Int32 => {
            for (i, &s) in samples.iter().enumerate() {
                let clean = if s.is_finite() { s as f64 } else { 0.0 };
                let scaled = clean * 2147483648.0;
                let is_exact_integer = (scaled - scaled.round()).abs() < 1e-4;
                let val = if is_exact_integer {
                    scaled.round()
                } else {
                    let d = dither.high_pass_tpdf_lsb(i % ch_count) as f64;
                    (scaled + d).round()
                };
                let clamped = val.clamp(-2147483648.0, 2147483647.0) as i32;
                let bytes = clamped.to_le_bytes();
                out[i * 4..(i + 1) * 4].copy_from_slice(&bytes);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sample_conversion_clamping_and_boundaries() {
        let mut rng = 0x1337;
        let test_vals = [0.0f32, 1.0, -1.0, 1.5, -2.0, 0.5];
        for &s in &test_vals {
            let d = tpdf_dither(&mut rng) / 32768.0;
            let val = ((s + d) * 32768.0).round().clamp(-32768.0, 32767.0) as i16;
            if s >= 1.0 {
                assert!(val >= 32760, "High signal must clamp to near max positive i16");
            }
            if s <= -1.0 {
                assert!(val <= -32760, "Negative signal must clamp to near min negative i16");
            }
        }

        for &s in &test_vals {
            let d = tpdf_dither(&mut rng) / 8388608.0;
            let val = ((s + d) * 8388608.0).round().clamp(-8388608.0, 8388607.0) as i32;
            let shifted = val << 8;
            if s >= 1.0 {
                assert!(shifted > 0x7E000000, "High signal must shift to upper 24-bits");
            }
        }
    }

    #[test]
    fn test_tpdf_dither_distribution() {
        let mut rng = 0x98765432;
        let mut sum = 0.0f32;
        let n = 10000;
        for _ in 0..n {
            let d = tpdf_dither(&mut rng);
            assert!(d >= -1.0 && d <= 1.0, "TPDF dither must be strictly bounded in [-1, 1]");
            sum += d;
        }
        let mean = sum / (n as f32);
        assert!(mean.abs() < 0.05, "TPDF dither mean must be close to zero, got {mean}");
    }

    #[test]
    fn test_high_pass_tpdf_dither_distribution() {
        let mut dither = DitherState::new(0x98765432);
        let mut sum = 0.0f32;
        let n = 10000;
        for _ in 0..n {
            let d = dither.high_pass_tpdf_lsb(0);
            assert!(d >= -1.0 && d <= 1.0, "High-pass TPDF dither must be strictly bounded in [-1, 1] LSB");
            sum += d;
        }
        let mean = sum / (n as f32);
        assert!(mean.abs() < 0.05, "High-pass TPDF dither mean must be close to zero, got {mean}");
    }

    #[test]
    fn test_convert_samples_to_bytes_all_formats() {
        let mut dither = DitherState::new(0x54321);
        let samples = [0.0f32, 0.5, -0.5, 1.0, -1.0];

        // Float32 (4 bytes per sample)
        let mut out_f32 = vec![0u8; samples.len() * 4];
        convert_samples_to_bytes(&samples, ExclusiveFormatKind::Float32, 2, &mut dither, &mut out_f32);
        for (i, &s) in samples.iter().enumerate() {
            let val = f32::from_le_bytes(out_f32[i * 4..(i + 1) * 4].try_into().unwrap());
            assert_eq!(val, s);
        }

        // Int16 (2 bytes per sample)
        let mut out_i16 = vec![0u8; samples.len() * 2];
        convert_samples_to_bytes(&samples, ExclusiveFormatKind::Int16, 2, &mut dither, &mut out_i16);
        let val_1_0 = i16::from_le_bytes(out_i16[3 * 2..4 * 2].try_into().unwrap());
        assert!(val_1_0 >= 32766, "1.0f32 must convert close to i16::MAX (got {val_1_0})");

        // Int24In32 (4 bytes per sample, 24-bit in high bits)
        let mut out_i24 = vec![0u8; samples.len() * 4];
        convert_samples_to_bytes(&samples, ExclusiveFormatKind::Int24In32, 2, &mut dither, &mut out_i24);
        let val_i24 = i32::from_le_bytes(out_i24[3 * 4..4 * 4].try_into().unwrap());
        assert!(val_i24 > 0x7E000000, "1.0f32 must shift to upper 24-bits (got 0x{val_i24:08X})");

        // Int32 (4 bytes per sample, full 32-bit range)
        let mut out_i32 = vec![0u8; samples.len() * 4];
        convert_samples_to_bytes(&samples, ExclusiveFormatKind::Int32, 2, &mut dither, &mut out_i32);
        let val_i32 = i32::from_le_bytes(out_i32[3 * 4..4 * 4].try_into().unwrap());
        assert!(val_i32 > 0x7E000000, "1.0f32 must scale to 32-bit int max range (got 0x{val_i32:08X})");
    }

    #[test]
    fn test_bit_perfect_passthrough() {
        let mut dither = DitherState::new(0x12345);
        let original_i16 = [0i16, 1000, -1000, 32767, -32768, 16384, -16384];
        let samples: Vec<f32> = original_i16.iter().map(|&x| (x as f32) / 32768.0).collect();
        let mut out_i16 = vec![0u8; samples.len() * 2];
        convert_samples_to_bytes(&samples, ExclusiveFormatKind::Int16, 2, &mut dither, &mut out_i16);

        for (i, &orig) in original_i16.iter().enumerate() {
            let reconstructed = i16::from_le_bytes(out_i16[i * 2..(i + 1) * 2].try_into().unwrap());
            assert_eq!(reconstructed, orig, "Bit-perfect passthrough must preserve exact i16 samples bit-for-bit");
        }
    }

    #[test]
    fn test_convert_samples_non_finite_sanitizes_to_zero() {
        let mut dither = DitherState::new(0x1234);
        let bad = [f32::NAN, f32::INFINITY, f32::NEG_INFINITY, 0.0f32];

        let mut out_f32 = vec![0u8; bad.len() * 4];
        convert_samples_to_bytes(&bad, ExclusiveFormatKind::Float32, 2, &mut dither, &mut out_f32);
        for chunk in out_f32.chunks_exact(4) {
            assert_eq!(f32::from_le_bytes(chunk.try_into().unwrap()), 0.0);
        }

        let mut out_i16 = vec![0u8; bad.len() * 2];
        convert_samples_to_bytes(&bad, ExclusiveFormatKind::Int16, 2, &mut dither, &mut out_i16);
        for chunk in out_i16.chunks_exact(2) {
            assert_eq!(i16::from_le_bytes(chunk.try_into().unwrap()), 0);
        }

        let mut out_i24 = vec![0u8; bad.len() * 4];
        convert_samples_to_bytes(&bad, ExclusiveFormatKind::Int24In32, 2, &mut dither, &mut out_i24);
        for chunk in out_i24.chunks_exact(4) {
            assert_eq!(i32::from_le_bytes(chunk.try_into().unwrap()), 0);
        }
    }

    #[test]
    fn test_wasapi_device_enumeration() {
        let _ = initialize_mta();
        if let Ok(enumerator) = DeviceEnumerator::new() {
            if let Ok(collection) = enumerator.get_device_collection(&Direction::Render) {
                let count = collection.get_nbr_devices().unwrap_or(0);
                println!("WASAPI detected {} render devices", count);
                for i in 0..count {
                    if let Ok(dev) = collection.get_device_at_index(i) {
                        if let Ok(name) = dev.get_friendlyname() {
                            println!("  Device {}: {}", i, name);
                        }
                    }
                }
            }
        }
    }

    #[test]
    #[ignore = "requires exclusive hardware lock on default render endpoint which invalidates active playback"]
    fn test_wasapi_exclusive_mutual_exclusion_proof() {
        let _ = initialize_mta();

        let Ok(enumerator) = DeviceEnumerator::new() else {
            return;
        };

        let Ok(device) = enumerator.get_default_device(&Direction::Render) else {
            return;
        };

        let Ok(mut client_a) = device.get_iaudioclient() else {
            return;
        };

        let Ok((format, _kind, _rate, _channels)) = negotiate_exclusive_format(&mut client_a, None) else {
            return;
        };

        let Ok((_def_time, min_period)) = client_a.get_device_period() else {
            return;
        };
        let period_hns = client_a
            .calculate_aligned_period_near(min_period, None, &format)
            .unwrap_or(min_period);

        if client_a
            .initialize_client(
                &format,
                &Direction::Render,
                &StreamMode::EventsExclusive { period_hns },
            )
            .is_err()
        {
            println!("Default audio device in use or not available for exclusive test");
            return;
        }

        let Ok(mut client_b) = device.get_iaudioclient() else {
            return;
        };

        let result_b = client_b.initialize_client(
            &format,
            &Direction::Render,
            &StreamMode::EventsExclusive { period_hns },
        );

        assert!(
            result_b.is_err(),
            "Client B should have failed with DEVICE_IN_USE because Client A holds exclusive lock"
        );
        println!("Mutual exclusion verified: Client B failed as expected while Client A holds exclusive lock");

        drop(client_a);

        let Ok(mut client_c) = device.get_iaudioclient() else {
            return;
        };
        let result_c = client_c.initialize_client(
            &format,
            &Direction::Render,
            &StreamMode::EventsExclusive { period_hns },
        );
        assert!(
            result_c.is_ok(),
            "Client C should succeed after Client A dropped its exclusive lock"
        );
        println!("Re-acquisition verified: Client C succeeded after Client A released lock");
    }
}
