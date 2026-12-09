#[cfg(target_os = "windows")]
use std::collections::VecDeque;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use crossbeam_channel::{bounded, Receiver, Sender};
use rtrb::Consumer;
use wasapi::{
    initialize_mta, DeviceEnumerator, Direction,
    SampleType, StreamMode,
};

use super::atomics::PlaybackAtomics;
use super::dsp::OutputSafetyLimiter;
use super::wasapi_exclusive::{convert_samples_to_bytes, DitherState, ExclusiveFormatKind};

#[allow(dead_code)]
pub struct WasapiSharedStream {
    stop_tx: Sender<()>,
    thread_handle: Option<JoinHandle<()>>,
    /// Flipped false before `stop_tx` is ever sent — lets the worker thread
    /// tell a hung-then-detached copy of itself (see `safe_join_thread`)
    /// apart from the live one, so a zombie stops touching `atomics`/the
    /// ring instead of corrupting whatever new stream replaced it.
    active: Arc<std::sync::atomic::AtomicBool>,
    pub sample_rate: u32,
    pub channels: u16,
    pub format_label: String,
    pub device_name: String,
}

impl WasapiSharedStream {
    pub fn new(
        consumer: Consumer<f32>,
        pre_consumer: Consumer<f32>,
        atomics: Arc<PlaybackAtomics>,
        device_name: Option<&str>,
    ) -> Result<Self, String> {
        let (ready_tx, ready_rx) = bounded::<Result<(u32, u16, String, String), String>>(1);
        let (stop_tx, stop_rx) = bounded::<()>(1);
        let dev_name = device_name.map(|s| s.to_string());
        let atomics_clone = atomics.clone();
        let active = Arc::new(std::sync::atomic::AtomicBool::new(true));
        let active_clone = active.clone();

        let thread_handle = thread::Builder::new()
            .name("wavedrift-wasapi-shared".to_string())
            .spawn(move || {
                run_shared_worker(
                    dev_name,
                    consumer,
                    pre_consumer,
                    atomics_clone,
                    ready_tx,
                    stop_rx,
                    active_clone,
                );
            })
            .map_err(|e| format!("Failed to spawn WASAPI shared pump thread: {e}"))?;

        match ready_rx.recv_timeout(Duration::from_millis(3000)) {
            Ok(Ok((sample_rate, channels, format_label, dev_resolved))) => {
                Ok(Self {
                    stop_tx,
                    thread_handle: Some(thread_handle),
                    active,
                    sample_rate,
                    channels,
                    format_label,
                    device_name: dev_resolved,
                })
            }
            Ok(Err(e)) => {
                active.store(false, Ordering::Release);
                let _ = stop_tx.send(());
                safe_join_thread(thread_handle, "wavedrift-wasapi-shared");
                Err(e)
            }
            Err(e) => {
                active.store(false, Ordering::Release);
                let _ = stop_tx.send(());
                safe_join_thread(thread_handle, "wavedrift-wasapi-shared");
                Err(format!("WASAPI shared initialization timed out: {e}"))
            }
        }
    }
}

pub(crate) fn safe_join_thread(h: JoinHandle<()>, thread_name: &str) {
    let (done_tx, done_rx) = crossbeam_channel::bounded::<()>(1);
    let name = format!("{thread_name}-joiner");
    let joiner = thread::Builder::new()
        .name(name)
        .spawn(move || {
            let _ = h.join();
            let _ = done_tx.send(());
        });
    match joiner {
        Ok(j) => {
            if done_rx.recv_timeout(Duration::from_millis(600)).is_err() {
                log::error!("{thread_name} worker thread failed to exit within 600ms; detaching to prevent engine hang");
            } else {
                let _ = j.join();
            }
        }
        Err(e) => {
            log::error!("Failed to spawn joiner thread for {thread_name}: {e}");
        }
    }
}

impl Drop for WasapiSharedStream {
    fn drop(&mut self) {
        self.active.store(false, Ordering::Release);
        let _ = self.stop_tx.send(());
        if let Some(h) = self.thread_handle.take() {
            safe_join_thread(h, "wavedrift-wasapi-shared");
        }
    }
}

#[inline]
fn drain_ring(consumer: &mut Consumer<f32>) {
    while consumer.pop().is_ok() {}
}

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

fn run_shared_worker(
    device_name: Option<String>,
    mut consumer: Consumer<f32>,
    mut pre_consumer: Consumer<f32>,
    atomics: Arc<PlaybackAtomics>,
    ready_tx: Sender<Result<(u32, u16, String, String), String>>,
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

    let mix_format = match client.get_mixformat() {
        Ok(f) => f,
        Err(e) => {
            let _ = ready_tx.send(Err(format!("Failed to query mix format: {e}")));
            return;
        }
    };

    let sample_rate = mix_format.get_samplespersec();
    let channels = mix_format.get_nchannels();
    let bits = mix_format.get_bitspersample();
    let subformat = mix_format.get_subformat();

    let (format_kind, bytes_per_sample) = match subformat {
        Ok(SampleType::Float) => (ExclusiveFormatKind::Float32, 4),
        Ok(SampleType::Int) => {
            if bits == 16 {
                (ExclusiveFormatKind::Int16, 2)
            } else if bits == 24 {
                (ExclusiveFormatKind::Int24In32, 4)
            } else {
                (ExclusiveFormatKind::Int32, 4)
            }
        }
        _ => {
            if bits == 32 {
                (ExclusiveFormatKind::Float32, 4)
            } else if bits == 16 {
                (ExclusiveFormatKind::Int16, 2)
            } else {
                (ExclusiveFormatKind::Float32, 4)
            }
        }
    };

    let buffer_ms = atomics.buffer_ms.load(Ordering::Relaxed).clamp(200, 5000);
    let (def_period, _min_period) = client.get_device_period().unwrap_or((100_000, 100_000));
    // Keep hardware endpoint buffer small (~30-50ms) for instant volume/mute response,
    // while the large anti-underrun safety cushion (e.g. 1000-2000ms) lives safely
    // in the software RingBuffer in RAM.
    let buffer_duration_hns = (def_period * 4).clamp(200_000, 500_000);

    let init_result = client.initialize_client(
        &mix_format,
        &Direction::Render,
        &StreamMode::EventsShared {
            autoconvert: false,
            buffer_duration_hns,
        },
    );

    let client_initialized = match init_result {
        Ok(()) => true,
        Err(err) => {
            log::warn!("WASAPI Shared initialize_client without autoconvert failed ({err}), retrying with autoconvert: true...");
            client.initialize_client(
                &mix_format,
                &Direction::Render,
                &StreamMode::EventsShared {
                    autoconvert: true,
                    buffer_duration_hns,
                },
            ).is_ok()
        }
    };

    if !client_initialized {
        let _ = ready_tx.send(Err("Failed to initialize WASAPI Shared client with requested format".to_string()));
        return;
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

    let (default_period_hns, _) = client.get_device_period().unwrap_or((100_000, 100_000));
    let period_frames = ((default_period_hns as f64 * sample_rate as f64) / 10_000_000.0).round().max(128.0) as usize;

    // Pre-fill initial buffer with minimal silence (1 period ~10ms, NOT 1000ms!)
    // Writing 10ms of silence satisfies Windows requirement for start_stream()
    // without introducing any audible 1-second delay for the user.
    let initial_fill = period_frames.min(buffer_frame_count);
    let silence_bytes = vec![0u8; initial_fill * channels as usize * bytes_per_sample];
    let _ = render_client.write_to_device(initial_fill, &silence_bytes, None);

    if let Err(e) = client.start_stream() {
        let _ = ready_tx.send(Err(format!("Failed to start shared stream: {e}")));
        return;
    }

    atomics.output_sample_rate.store(sample_rate, Ordering::Relaxed);
    atomics.is_exclusive_active.store(false, Ordering::Relaxed);
    atomics.exclusive_fallback.store(false, Ordering::Relaxed);

    let format_label = format!("{:?} ({} Hz / {} ch, buffer {} ms)", format_kind, sample_rate, channels, buffer_ms);
    log::info!("Initialized WASAPI Shared stream: {format_label} on '{resolved_device_name}'");
    let _ = ready_tx.send(Ok((sample_rate, channels, format_label, resolved_device_name)));

    let mut temp_samples = vec![0.0f32; buffer_frame_count * channels as usize];
    let mut byte_payload = vec![0u8; buffer_frame_count * channels as usize * bytes_per_sample];
    let mut dither_state = DitherState::new(0x12345678);
    let mut safety_limiter = OutputSafetyLimiter::new();
    let mut smoothed_volume = atomics.volume();
    // Starts silent, not faded-in: nothing has played yet at stream creation,
    // so there's no real audio to ramp down against. Starting this at 1.0
    // meant the idle-silence shortcut below (which requires fade_gain to
    // have already decayed to ~0) was never reachable before the first
    // track ever loaded — every ~20ms tick fell through to the "truly
    // underrun" branch instead, spamming `underrun_count` and a WARN-level
    // log line for as long as the app sat idle (measured: 11k+ false
    // underruns in one session with no track ever loaded).
    let mut fade_gain: f32 = 0.0;
    let mut consecutive_errors = 0u32;
    let mut smoothed_rms_l = 0.0f32;
    let mut smoothed_rms_r = 0.0f32;
    let mut smoothed_rms_pre = 0.0f32;

    // Visualizer delay FIFO: compensates for the hardware buffer latency so that
    // the spectrum visualizer and peak meters react in exact 1:1 sync with what
    // the user hears from the speakers.
    let mut viz_delay_queue: VecDeque<DelayedVizQuantum> = VecDeque::with_capacity(256);
    let mut total_viz_delay_frames: usize = 0;
    // Free-list for `viz_post`/`viz_pre` buffers: without this, every single
    // audio quantum (~every 10-20ms) allocates two fresh `Vec<f32>`s on this
    // realtime thread and frees two more when the delay queue drains them a
    // few quanta later — hundreds of alloc+free pairs per second on the one
    // thread with a hard deadline. Reused instead: pulled from the pool
    // before filling, returned to it right after draining.
    let mut viz_buf_pool: Vec<Vec<f32>> = Vec::with_capacity(64);

    // MMCSS "Pro Audio" with CRITICAL sub-priority on the audio output callback thread
    let _mmcss_handle = super::apply_realtime_audio_priority();
    super::enable_denormals_flush();

    loop {
        // `active` goes false the instant `Drop`/a failed `new()` gives up
        // waiting on this thread and detaches it (see `safe_join_thread`'s
        // 600ms timeout) — a detached-but-still-running worker must never
        // touch `atomics` again: it's sharing them with whatever NEW stream
        // (and NEW ring) replaced it, and every store below would otherwise
        // corrupt that new stream's state out from under it (most visibly,
        // `frames_consumed.fetch_add` from a stale ring reads as the track
        // spontaneously skipping forward).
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
        }

        if stop_rx.try_recv().is_ok() {
            break;
        }

        // 1. Instant Flush / Seek Handling (IAudioClient::Reset) with 20ms Anti-Click Ramp
        // Whenever seek or track change bumps flush_gen:
        // Perform an imperceptible 20ms fade-out of any playing audio to eliminate DC step clicks,
        // wipe the hardware buffer via IAudioClient::Reset, and ramp back up over 20ms.
        let current_gen = atomics.flush_gen.load(Ordering::Acquire);
        let acknowledged_gen = atomics.flush_ack.load(Ordering::Relaxed);
        if current_gen != acknowledged_gen {
            let ch_count = channels as usize;
            let fade_out_frames = (sample_rate as usize * 20 / 1000).min(consumer.slots() / 2);
            if fade_out_frames > 0 && fade_gain > 0.0 {
                let padding = client.get_current_padding().unwrap_or(0) as usize;
                let available_space = buffer_frame_count.saturating_sub(padding);
                let write_frames = fade_out_frames.min(available_space);
                if write_frames > 0 {
                    let mut fade_samples = vec![0.0f32; write_frames * ch_count];
                    for i in 0..write_frames {
                        let gain = (write_frames - 1 - i) as f32 / write_frames as f32;
                        let l = consumer.pop().unwrap_or(0.0) * smoothed_volume * gain * fade_gain;
                        let r = consumer.pop().unwrap_or(0.0) * smoothed_volume * gain * fade_gain;
                        let base = i * ch_count;
                        if ch_count == 1 {
                            fade_samples[base] = (l + r) * 0.5;
                        } else {
                            fade_samples[base] = l;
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
                    let _ = render_client.write_to_device(write_frames, &fade_bytes, None);
                }
            }

            drain_ring(&mut consumer);
            drain_ring(&mut pre_consumer);
            viz_delay_queue.clear();
            total_viz_delay_frames = 0;
            atomics.peak_l_bits.store(0, Ordering::Relaxed);
            atomics.peak_r_bits.store(0, Ordering::Relaxed);
            atomics.pre_peak_bits.store(0, Ordering::Relaxed);
            atomics.rms_l_bits.store(0, Ordering::Relaxed);
            atomics.rms_r_bits.store(0, Ordering::Relaxed);
            atomics.pre_rms_bits.store(0, Ordering::Relaxed);
            smoothed_rms_l = 0.0;
            smoothed_rms_r = 0.0;
            smoothed_rms_pre = 0.0;
            smoothed_volume = atomics.volume();
            fade_gain = 0.0; // fade-in ramp below will smoothly restore this at the new position
            safety_limiter.reset();
            // Re-check: the write/padding calls just above are COM calls that
            // can stall long enough for the owning stream to have already
            // been dropped and this thread detached as a zombie (see the
            // loop-top comment) — don't ack a flush epoch a NEW stream never
            // requested.
            if !active.load(Ordering::Acquire) {
                return;
            }
            atomics.flush_ack.store(current_gen, Ordering::Release);
            continue;
        }

        // 2. Pause / Resume — a real bidirectional ramp honouring the
        // user's `fade_ms` setting, not an instant stop_stream(). Stopping
        // the WASAPI clock mid-waveform truncates at a non-zero sample
        // value — a DC step, i.e. an audible click on every single pause —
        // and "Мягкое затухание" previously did nothing at all in this
        // (default) backend because this whole path ignored fade_gain/fade_ms.
        // The stream itself is never stopped for a mere pause (only for an
        // actual flush/reset above); once the ramp reaches 0 we just keep
        // writing silence, mirroring wasapi_exclusive.rs's already-correct
        // handling of this exact case.
        let is_playing = atomics.playing.load(Ordering::Relaxed);
        let target_gain: f32 = if is_playing { 1.0 } else { 0.0 };
        let fade_ms = atomics.fade_ms.load(Ordering::Relaxed) as f32;
        let fade_frames = (sample_rate as f32 * (fade_ms / 1000.0)).max(1.0);
        let gain_step = 1.0 / fade_frames;

        if !is_playing && fade_gain <= 0.0001 {
            fade_gain = 0.0;
            // Stop's deferred flush: only now, once the fade-out ramp has
            // actually run against real audio, is it safe to drop the rest
            // of the ring — doing it immediately on Stop (the old `flush`
            // bool's behaviour) would fade silence and still click.
            if atomics.flush_after_fade.swap(false, Ordering::Acquire) {
                drain_ring(&mut consumer);
                drain_ring(&mut pre_consumer);
            }
            atomics.peak_l_bits.store(0, Ordering::Relaxed);
            atomics.peak_r_bits.store(0, Ordering::Relaxed);
            atomics.pre_peak_bits.store(0, Ordering::Relaxed);
            atomics.rms_l_bits.store(0, Ordering::Relaxed);
            atomics.rms_r_bits.store(0, Ordering::Relaxed);
            atomics.pre_rms_bits.store(0, Ordering::Relaxed);
            smoothed_rms_l = 0.0;
            smoothed_rms_r = 0.0;
            smoothed_rms_pre = 0.0;
            let padding = client.get_current_padding().unwrap_or(0) as usize;
            let silence_frames = period_frames.min(buffer_frame_count.saturating_sub(padding));
            if silence_frames > 0 {
                let silence_len = silence_frames * channels as usize * bytes_per_sample;
                byte_payload[..silence_len].fill(0);
                let _ = render_client.write_to_device(silence_frames, &byte_payload[..silence_len], None);
            }
            continue;
        }

        // 3. Query Padding & Available Hardware Space
        let padding = match client.get_current_padding() {
            Ok(p) => p,
            Err(e) => {
                if stop_rx.try_recv().is_ok() {
                    break;
                }
                consecutive_errors += 1;
                if consecutive_errors >= 5 {
                    log::error!("WASAPI Shared get_current_padding failed 5 times consecutively ({e}). Signalling device invalidation...");
                    atomics.device_invalidated.store(true, Ordering::Relaxed);
                    break;
                }
                continue;
            }
        };
        consecutive_errors = 0;

        // `get_current_padding()` just above is a COM call and can stall
        // long enough to have been detached as a zombie meanwhile.
        if !active.load(Ordering::Acquire) {
            return;
        }
        atomics.hardware_padding_frames.store(padding, Ordering::Relaxed);
        let available_space = buffer_frame_count.saturating_sub(padding as usize);
        if available_space == 0 {
            continue;
        }

        let mut available_in_ring = consumer.slots() / 2;
        if available_in_ring == 0 {
            if padding > 0 {
                // The hardware buffer still has audio playing. Let it play; don't inject silence!
                continue;
            }
            // Hardware buffer is completely dry (startup or underrun).
            // Give the decoder thread a brief chance (up to 15ms) to push the first chunk:
            let wait_start = std::time::Instant::now();
            while consumer.slots() < 2 && wait_start.elapsed() < Duration::from_millis(15) {
                if stop_rx.try_recv().is_ok() {
                    break;
                }
                std::thread::sleep(Duration::from_millis(1));
            }
            if stop_rx.try_recv().is_ok() {
                break;
            }
            available_in_ring = consumer.slots() / 2;
            if available_in_ring == 0 {
                // Truly underrun or stopped: write at most 1 device period (~10ms) of silence to keep stream active
                let underrun_frames = period_frames.min(available_space);
                atomics.underrun_count.fetch_add(1, Ordering::Relaxed);
                // Reuse the preallocated `byte_payload` (already sized for a
                // full quantum, so always >= this) instead of allocating a
                // fresh `Vec` — this path runs precisely when the system is
                // already running late, the worst possible moment to add an
                // allocation on the realtime thread.
                let silence_len = underrun_frames * channels as usize * bytes_per_sample;
                byte_payload[..silence_len].fill(0);
                if render_client.write_to_device(underrun_frames, &byte_payload[..silence_len], None).is_err() {
                    consecutive_errors += 1;
                    if consecutive_errors >= 5 {
                        log::error!("WASAPI Shared silence write failed 5 consecutive times. Signalling device invalidation...");
                        atomics.device_invalidated.store(true, Ordering::Relaxed);
                        break;
                    }
                } else {
                    consecutive_errors = 0;
                }
                continue;
            }
        }

        // 4. Fill Audio Quantum from Ring Buffer
        // HYBRID PREFILL:
        // Write as much real audio as available in the ring up to available_space.
        // If ring has 2000 frames right now, write 2000 frames (instant sound!).
        // Over the next few ticks, subsequent writes ramp the hardware buffer up to the full 1000ms.
        let frames_to_write = available_in_ring.min(available_space);

        // 4. Fill Audio Quantum from Ring Buffer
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
        viz_post_chunk.reserve(frames_to_write); // no-op if already big enough
        let mut viz_pre_chunk = viz_buf_pool.pop().unwrap_or_default();
        viz_pre_chunk.clear();
        viz_pre_chunk.reserve(frames_to_write);

        let ch_count = channels as usize;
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

            // Write into multi-channel output frame: stereo on ch 0/1, silence on remaining (e.g. 5.1/7.1)
            let base = frame_idx * ch_count;
            if ch_count == 1 {
                temp_samples[base] = (l + r) * 0.5 * effective_gain;
            } else {
                temp_samples[base] = l * effective_gain;
                temp_samples[base + 1] = r * effective_gain;
                for ch in 2..ch_count {
                    temp_samples[base + ch] = 0.0;
                }
            }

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
        // `consumed_frames` already left the ring in the per-frame loop
        // above regardless of whether the hardware write below succeeds, so
        // keep both position atomics updated together instead of storing
        // padding only on write success: leaving `hardware_padding_frames`
        // stale on failure (its previous behavior) meant `position_ms()`
        // over-read by up to one quantum until the next successful write —
        // self-corrects next iteration's fresh `get_current_padding()` read
        // either way, so there's no accuracy cost to updating it eagerly.
        atomics.hardware_padding_frames.store(padding + frames_to_write as u32, Ordering::Relaxed);
        // Only add this quantum's frames if a new flush/seek didn't land
        // mid-iteration (`current_gen` was snapshotted before this quantum
        // was popped from the ring) — otherwise this is pre-seek audio the
        // engine just reset `frames_consumed` for, and adding to it here
        // would land a stray up-to-one-quantum forward nudge on top of the
        // engine's fresh post-seek position.
        if atomics.flush_gen.load(Ordering::Acquire) == current_gen {
            atomics.frames_consumed.fetch_add(consumed_frames, Ordering::Relaxed);
        }

        // Apply optional post-volume output safety ceiling (0 = Off, 1 = SoftClip, 2 = Limiter)
        let total_samples = frames_to_write * ch_count;
        safety_limiter.process_mode(
            &mut temp_samples[..total_samples],
            ch_count,
            sample_rate,
            atomics.output_limiter_mode.load(Ordering::Relaxed),
        );

        // Convert f32 samples to device native PCM bytes
        let total_bytes = total_samples * bytes_per_sample;
        convert_samples_to_bytes(
            &temp_samples[..total_samples],
            format_kind,
            ch_count,
            &mut dither_state,
            &mut byte_payload[..total_bytes],
        );

        if render_client.write_to_device(frames_to_write, &byte_payload[..total_bytes], None).is_err() {
            consecutive_errors += 1;
            if consecutive_errors >= 5 {
                log::error!("WASAPI Shared write_to_device failed 5 consecutive times. Signalling device invalidation...");
                atomics.device_invalidated.store(true, Ordering::Relaxed);
                break;
            }
        } else {
            consecutive_errors = 0;
        }

        // 5. Visualizer & Peak Meter Delay Compensation
        // Push rendered quantum to delay queue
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

        // Drain the quantum that has advanced past the current hardware padding
        // (i.e. the audio reaching the DAC / speakers RIGHT NOW).
        let current_padding = padding as usize;
        while total_viz_delay_frames > current_padding && !viz_delay_queue.is_empty() {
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
                // Return the buffers to the pool instead of letting them
                // deallocate — capped so a rare huge backlog (e.g. after a
                // flush) can't let the pool grow unbounded.
                if viz_buf_pool.len() < 64 {
                    quantum.viz_post.clear();
                    viz_buf_pool.push(quantum.viz_post);
                }
                if viz_buf_pool.len() < 64 {
                    quantum.viz_pre.clear();
                    viz_buf_pool.push(quantum.viz_pre);
                }
            }
        }
    }

    if !atomics.device_invalidated.load(Ordering::Relaxed) {
        let _ = client.stop_stream();
    }
}
