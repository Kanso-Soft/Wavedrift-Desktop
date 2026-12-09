use std::sync::atomic::Ordering;
use std::sync::Arc;

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use cpal::{SampleFormat, StreamConfig};
use rtrb::Consumer;

use super::atomics::PlaybackAtomics;
use super::dsp::OutputSafetyLimiter;

#[allow(dead_code)]
pub enum OutputBackend {
    #[cfg(target_os = "windows")]
    WasapiShared(super::wasapi_shared::WasapiSharedStream),
    Shared(cpal::Stream),
    #[cfg(target_os = "windows")]
    Exclusive(super::wasapi_exclusive::WasapiExclusiveStream),
}

#[allow(dead_code)]
pub struct OutputStream {
    pub backend: OutputBackend,
    pub device_name: String,
    pub sample_rate: u32,
    pub channels: u16,
    pub is_exclusive: bool,
    pub mode_label: String,
}
// Deliberately NOT Send: cpal::Stream is thread-affine on some backends
// (WASAPI COM cleanup expects to run on the thread that created it). It
// must be created, held, and dropped entirely within the engine thread's
// own stack frame — never stored in the shared Arc<PlaybackAtomics>/
// PlayerHandle that crosses into Tauri's command-handler threads. See
// engine.rs, where it lives as a local variable in `run()`.

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct AudioDeviceInfo {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

pub fn get_default_device_name() -> Option<String> {
    let host = cpal::default_host();
    host.default_output_device().and_then(|d| d.name().ok())
}

pub fn list_output_devices() -> Result<Vec<AudioDeviceInfo>, String> {
    let host = cpal::default_host();
    let default_name = host.default_output_device().and_then(|d| d.name().ok());
    let mut result = Vec::new();
    if let Ok(devices) = host.output_devices() {
        for device in devices {
            if let Ok(name) = device.name() {
                let is_default = default_name.as_ref().map(|d| d == &name).unwrap_or(false);
                result.push(AudioDeviceInfo {
                    id: name.clone(),
                    name,
                    is_default,
                });
            }
        }
    }
    Ok(result)
}

#[cfg(target_os = "windows")]
pub fn build_output_stream(
    consumer: Consumer<f32>,
    pre_consumer: Consumer<f32>,
    atomics: Arc<PlaybackAtomics>,
    device_name: Option<&str>,
) -> Result<OutputStream, String> {
    let shared = super::wasapi_shared::WasapiSharedStream::new(consumer, pre_consumer, atomics, device_name)?;
    let sample_rate = shared.sample_rate;
    let channels = shared.channels;
    let mode_label = format!("WASAPI Shared ({})", shared.format_label);
    let dev_name = shared.device_name.clone();
    Ok(OutputStream {
        backend: OutputBackend::WasapiShared(shared),
        device_name: dev_name,
        sample_rate,
        channels,
        is_exclusive: false,
        mode_label,
    })
}

#[cfg(not(target_os = "windows"))]
pub fn build_output_stream(
    consumer: Consumer<f32>,
    pre_consumer: Consumer<f32>,
    atomics: Arc<PlaybackAtomics>,
    device_name: Option<&str>,
) -> Result<OutputStream, String> {
    build_cpal_output_stream(consumer, pre_consumer, atomics, device_name)
}

#[allow(dead_code)]
pub fn build_cpal_output_stream(
    mut consumer: Consumer<f32>,
    mut pre_consumer: Consumer<f32>,
    atomics: Arc<PlaybackAtomics>,
    device_name: Option<&str>,
) -> Result<OutputStream, String> {
    let host = cpal::default_host();
    let (device, dev_name) = if let Some(target_name) = device_name {
        let mut found = None;
        if let Ok(devices) = host.output_devices() {
            for d in devices {
                if let Ok(name) = d.name() {
                    if name == target_name {
                        found = Some((d, name));
                        break;
                    }
                }
            }
        }
        if let Some(pair) = found {
            pair
        } else if let Some(def) = host.default_output_device() {
            let name = def.name().unwrap_or_else(|_| "Default Device".to_string());
            (def, name)
        } else {
            return Err("no output device available".to_string());
        }
    } else if let Some(def) = host.default_output_device() {
        let name = def.name().unwrap_or_else(|_| "Default Device".to_string());
        (def, name)
    } else {
        return Err("no output device available".to_string());
    };

    let config = device.default_output_config().map_err(|e| e.to_string())?;
    let sample_format = config.sample_format();
    let buffer_range = *config.buffer_size();
    let mut stream_config: StreamConfig = config.into();
    let channels = stream_config.channels;
    let sample_rate = stream_config.sample_rate.0;
    atomics.output_sample_rate.store(sample_rate, Ordering::Relaxed);
    // `fill_output` below never writes this (it counts frames handed to
    // cpal, not hardware padding) — left alone, whatever the previous
    // WASAPI stream last stored persists indefinitely, permanently biasing
    // every `position_ms()` read and resync anchor computed against this
    // fallback stream.
    atomics.hardware_padding_frames.store(0, Ordering::Relaxed);

    // WASAPI shared mode's default period is ~10ms — cpal's `BufferSize::Default`
    // maps to `hnsBufferDuration = 0`, which WASAPI resolves to the device's
    // minimum period. That's far too thin to survive real scheduling jitter
    // under heavy background CPU load: a >10ms gap on this callback thread
    // crackles even with the internal decode ring sitting nearly full, since
    // the ring only protects the *decoder* from being late, not this
    // hardware callback itself — no thread-priority tuning substitutes for
    // this. foobar2000's WASAPI output has an explicit buffer-length control
    // that defaults to 1000ms for exactly this reason; we go with a more
    // moderate default to bound the added latency (see below).
    //
    // Trade-off, and it's real: pause/seek/volume changes are already
    // "handed to the hardware" once written into a callback, so they become
    // audible up to `SHARED_OUTPUT_BUFFER_MS` later than before, stacking
    // with the existing fade. `atomics.position_ms()` (frames *submitted*,
    // not frames actually sounding) also runs this far ahead of what's
    // audible — left as-is rather than adding a rough constant-subtraction
    // heuristic that could introduce its own seekbar glitches.
    const SHARED_OUTPUT_BUFFER_MS: u32 = 40;
    let desired_frames = sample_rate / 1000 * SHARED_OUTPUT_BUFFER_MS;
    match buffer_range {
        cpal::SupportedBufferSize::Range { min, max } => {
            stream_config.buffer_size = cpal::BufferSize::Fixed(desired_frames.clamp(min.max(1), max));
        }
        cpal::SupportedBufferSize::Unknown => {
            log::warn!("device didn't report a supported buffer-size range; keeping cpal's default (~10ms) WASAPI period");
        }
    }

    let atomics_err = atomics.clone();
    let err_fn = move |e| {
        log::error!("cpal stream error: {e}");
        atomics_err.device_invalidated.store(true, Ordering::Relaxed);
    };

    let mut fade_gain: f32 = 0.0;
    let mut smoothed_volume: f32 = atomics.volume();
    let mut safety_limiter = OutputSafetyLimiter::new();

    // Applied on this callback's first invocation (must run from the thread
    // being boosted) rather than as a one-time global `Once` — cpal spawns a
    // fresh callback thread for every rebuilt stream (device switch, buffer
    // size change, exclusive<->shared toggle), so a process-wide `Once`
    // would only ever prime the very first stream and silently do nothing
    // for every stream after that. The guard lives in this closure's own
    // captured state and is dropped (reverting the MMCSS registration) when
    // this stream is torn down, and reapplied fresh for the next one.
    let want_priority = atomics.high_priority;
    let mut priority_applied = false;
    #[cfg(windows)]
    let mut _priority_guard: Option<super::MmcssGuard> = None;

    let stream = match sample_format {
        SampleFormat::F32 => {
            let atomics = atomics.clone();
            device.build_output_stream(
                &stream_config,
                move |data: &mut [f32], _: &cpal::OutputCallbackInfo| {
                    if !priority_applied {
                        priority_applied = true;
                        super::enable_denormals_flush();
                        if want_priority {
                            #[cfg(windows)]
                            {
                                _priority_guard = super::apply_realtime_audio_priority();
                            }
                        }
                    }
                    fill_output(data, channels, &mut consumer, &mut pre_consumer, &atomics, &mut fade_gain, &mut smoothed_volume, &mut safety_limiter, sample_rate);
                },
                err_fn,
                None,
            )
        }
        other => return Err(format!("unsupported output sample format: {other:?}")),
    }
    .map_err(|e| e.to_string())?;

    stream.play().map_err(|e| e.to_string())?;
    Ok(OutputStream {
        backend: OutputBackend::Shared(stream),
        device_name: dev_name,
        sample_rate,
        channels,
        is_exclusive: false,
        mode_label: "WASAPI Shared".to_string(),
    })
}

#[cfg(target_os = "windows")]
pub fn build_exclusive_stream(
    consumer: Consumer<f32>,
    pre_consumer: Consumer<f32>,
    atomics: Arc<PlaybackAtomics>,
    device_name: Option<&str>,
    desired_rate: Option<u32>,
) -> Result<OutputStream, String> {
    let exclusive = super::wasapi_exclusive::WasapiExclusiveStream::new(consumer, pre_consumer, atomics, device_name, desired_rate)?;
    let sample_rate = exclusive.sample_rate;
    let channels = exclusive.channels;
    let mode_label = format!("WASAPI Exclusive ({})", exclusive.format_label);
    let dev_name = exclusive.device_name.clone();
    Ok(OutputStream {
        backend: OutputBackend::Exclusive(exclusive),
        device_name: dev_name,
        sample_rate,
        channels,
        is_exclusive: true,
        mode_label,
    })
}

/// Drops everything currently readable in the ring. Always commits an *even*
/// count: the ring carries interleaved L/R pairs, and committing an odd number
/// would shift the pair boundary for the rest of the stream — audibly, swapped
/// channels until the next flush. (`rtrb` publishes its tail one sample at a
/// time, so an odd `slots()` is observable whenever a producer is mid-pair.)
#[inline]
fn drain_ring(consumer: &mut Consumer<f32>) {
    while consumer.pop().is_ok() {}
}

/// The realtime callback. Hard rule: no allocation, no locking, no IO, no
/// panics, no logging on the happy path — anything here that blocks or
/// allocates turns into audible crackle, and it's the class of bug that's
/// miserable to chase down after the fact.
fn fill_output(
    data: &mut [f32],
    channels: u16,
    consumer: &mut Consumer<f32>,
    pre_consumer: &mut Consumer<f32>,
    atomics: &PlaybackAtomics,
    fade_gain: &mut f32,
    smoothed_volume: &mut f32,
    safety_limiter: &mut OutputSafetyLimiter,
    sample_rate: u32,
) {
    // O(1) flush, epoch-handshake flavour (see PlaybackAtomics::flush_gen):
    // Seek/LoadAndPlay bump the generation instead of rebuilding the whole
    // output stream just to drop stale buffered audio. The decoder pushes
    // nothing for the new session until it sees our ack below, so everything
    // in the ring right now is guaranteed to be pre-flush material — dropping
    // it can no longer eat the head of the new track.
    let flush_gen = atomics.flush_gen.load(Ordering::Acquire);
    if atomics.flush_ack.load(Ordering::Relaxed) != flush_gen {
        drain_ring(consumer);
        drain_ring(pre_consumer);
        *fade_gain = 0.0;
        *smoothed_volume = atomics.volume();
        safety_limiter.reset();
        atomics.flush_ack.store(flush_gen, Ordering::Release);
    }

    let is_playing = atomics.playing.load(Ordering::Relaxed);
    let target_gain: f32 = if is_playing { 1.0 } else { 0.0 };

    // Soft fade ramp (length from settings, default 75ms): avoids pop/click
    // on pause/resume/stop. A 0ms setting collapses to an instant 1-frame
    // step (still divide-by-zero-safe via the `.max(1.0)` below).
    let fade_ms = atomics.fade_ms.load(Ordering::Relaxed) as f32;
    let fade_frames = (sample_rate as f32 * (fade_ms / 1000.0)).max(1.0);
    let gain_step = 1.0 / fade_frames;

    if !is_playing && *fade_gain <= 0.0001 {
        *fade_gain = 0.0;
        // Stop's deferred flush: the ramp has now finished playing out against
        // real audio, so the rest of the ring can finally go. Stop used to
        // flush immediately, which meant the ramp faded silence and playback
        // still cut off with a click.
        if atomics.flush_after_fade.swap(false, Ordering::Relaxed) {
            drain_ring(consumer);
            drain_ring(pre_consumer);
        }
        data.fill(0.0);
        atomics.peak_l_bits.store(0f32.to_bits(), Ordering::Relaxed);
        atomics.peak_r_bits.store(0f32.to_bits(), Ordering::Relaxed);
        atomics.pre_peak_bits.store(0f32.to_bits(), Ordering::Relaxed);
        atomics.rms_l_bits.store(0f32.to_bits(), Ordering::Relaxed);
        atomics.rms_r_bits.store(0f32.to_bits(), Ordering::Relaxed);
        atomics.pre_rms_bits.store(0f32.to_bits(), Ordering::Relaxed);
        return;
    }

    let target_volume = atomics.volume();
    // Smooth volume transitions over ~20 ms (anti-zipper fader, eliminates micro-clicks and harmonic splatter)
    let vol_step = (1.0 / (sample_rate as f32 * 0.02)).max(0.0001);
    let mut consumed_frames = 0u64;
    let mut max_l: f32 = 0.0;
    let mut max_r: f32 = 0.0;
    let mut max_pre: f32 = 0.0;
    let mut sum_sq_l: f32 = 0.0;
    let mut sum_sq_r: f32 = 0.0;
    let mut sum_sq_pre: f32 = 0.0;
    let frame_count = data.len() / channels as usize;

    for frame in data.chunks_mut(channels as usize) {
        if *smoothed_volume < target_volume {
            *smoothed_volume = (*smoothed_volume + vol_step).min(target_volume);
        } else if *smoothed_volume > target_volume {
            *smoothed_volume = (*smoothed_volume - vol_step).max(target_volume);
        }

        if *fade_gain < target_gain {
            *fade_gain = (*fade_gain + gain_step).min(target_gain);
        } else if *fade_gain > target_gain {
            *fade_gain = (*fade_gain - gain_step).max(target_gain);
        }

        let effective_gain = *smoothed_volume * *fade_gain;

        let (l, r, popped) = if consumer.slots() >= 2 {
            let l = consumer.pop().unwrap_or(0.0);
            let r = consumer.pop().unwrap_or(0.0);
            (l, r, true)
        } else {
            // Only a real underrun while we're supposed to be playing —
            // counting the pause/stop fade-out ramp (and idle silence) as
            // underruns just buries the metric in noise.
            if is_playing {
                atomics.underrun_count.fetch_add(1, Ordering::Relaxed);
            }
            (0.0, 0.0, false)
        };
        // Peak meters are pre-volume (native audio track level), so they reflect
        // the track's true mastering level/dynamics independent of the volume slider.
        let al = l.abs();
        let ar = r.abs();
        if al > max_l { max_l = al; }
        if ar > max_r { max_r = ar; }
        sum_sq_l += l * l;
        sum_sq_r += r * r;

        // Only channels 0/1 (L/R) carry audio — writing L,R,L,R,... across
        // every channel misroutes a 5.1/7.1 device (music comes out of the
        // center/LFE/rears instead of the front pair), so anything beyond
        // stereo gets silence rather than a repeated L/R pattern.
        for (i, s) in frame.iter_mut().enumerate() {
            *s = if channels == 1 {
                (l + r) * 0.5 * effective_gain
            } else if i == 0 {
                l * effective_gain
            } else if i == 1 {
                r * effective_gain
            } else {
                0.0
            };
        }
        // pre-volume, so the visualizer stays lively regardless of the
        // user's volume setting — it's showing the track's own dynamics,
        // not how loud it's currently playing
        atomics.viz.write((l + r) * 0.5);
        if popped {
            let pre = pre_consumer.pop().unwrap_or((l + r) * 0.5);
            atomics.viz_pre_dsp.write(pre);
            let apre = pre.abs();
            if apre > max_pre { max_pre = apre; }
            sum_sq_pre += pre * pre;
            consumed_frames += 1;
        }
    }

    // Apply optional post-volume output safety ceiling (0 = Off, 1 = SoftClip, 2 = Limiter)
    safety_limiter.process_mode(
        data,
        channels as usize,
        sample_rate,
        atomics.output_limiter_mode.load(Ordering::Relaxed),
    );

    let frames_f = frame_count.max(1) as f32;
    let chunk_rms_l = (sum_sq_l / frames_f).sqrt();
    let chunk_rms_r = (sum_sq_r / frames_f).sqrt();
    let chunk_rms_pre = (sum_sq_pre / frames_f).sqrt();

    let prev_rms_l = f32::from_bits(atomics.rms_l_bits.load(Ordering::Relaxed));
    let prev_rms_r = f32::from_bits(atomics.rms_r_bits.load(Ordering::Relaxed));
    let prev_rms_pre = f32::from_bits(atomics.pre_rms_bits.load(Ordering::Relaxed));

    let dt = frame_count as f32 / atomics.output_sample_rate.load(Ordering::Relaxed).max(1) as f32;
    let alpha = (1.0 - (-dt / 0.300).exp()).clamp(0.01, 1.0);

    let new_rms_l = prev_rms_l + alpha * (chunk_rms_l - prev_rms_l);
    let new_rms_r = prev_rms_r + alpha * (chunk_rms_r - prev_rms_r);
    let new_rms_pre = prev_rms_pre + alpha * (chunk_rms_pre - prev_rms_pre);

    atomics.rms_l_bits.store(new_rms_l.min(1.0).to_bits(), Ordering::Relaxed);
    atomics.rms_r_bits.store(new_rms_r.min(1.0).to_bits(), Ordering::Relaxed);
    atomics.pre_rms_bits.store(new_rms_pre.min(1.0).to_bits(), Ordering::Relaxed);
    atomics.peak_l_bits.store(max_l.min(1.0).to_bits(), Ordering::Relaxed);
    atomics.peak_r_bits.store(max_r.min(1.0).to_bits(), Ordering::Relaxed);
    atomics.pre_peak_bits.store(max_pre.min(1.0).to_bits(), Ordering::Relaxed);
    atomics.frames_consumed.fetch_add(consumed_frames, Ordering::Relaxed);
}
