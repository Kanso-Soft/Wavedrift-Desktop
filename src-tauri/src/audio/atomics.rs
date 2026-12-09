use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, AtomicU64, AtomicU8, Ordering};

use super::viz::VizRing;

/// Shared, lock-free state between the realtime cpal callback, the decoder
/// thread, and Tauri command handlers. Nothing here may ever be read via a
/// mutex from the audio callback — that's the one hard rule of this file.
pub struct PlaybackAtomics {
    pub playing: AtomicBool,
    pub frames_consumed: AtomicU64,
    pub output_sample_rate: AtomicU32,
    pub duration_ms: AtomicU64,
    pub current_track_id: AtomicI64, // -1 == nothing loaded
    pub volume_bits: AtomicU32,      // f32 volume via to_bits/from_bits
    pub underrun_count: AtomicU64,
    /// Bumped once per decode tick where the ring ran out of room before the
    /// decoder ran out of samples. Not an error (the leftover is carried over
    /// to the next tick, never dropped) — purely an observability counter for
    /// high resample ratios, e.g. 44.1k -> 192k.
    pub overrun_count: AtomicU64,
    /// Failed `IAudioRenderClient::write_to_device` calls in the WASAPI
    /// exclusive pump. That pump is a realtime thread, so it must not
    /// `log::warn!` (formatting allocates and can block on the logger's
    /// sink); it bumps this counter instead and non-realtime code reports it.
    pub exclusive_write_errors: AtomicU64,
    pub peak_l_bits: AtomicU32,
    pub peak_r_bits: AtomicU32,
    pub pre_peak_bits: AtomicU32,
    pub rms_l_bits: AtomicU32,
    pub rms_r_bits: AtomicU32,
    pub pre_rms_bits: AtomicU32,
    /// Flush epoch, bumped by the decoder (`Seek`/`LoadAndPlay`) *before* it
    /// pushes a single sample of the new session. The realtime callback drops
    /// whatever's still buffered and then publishes the generation it drained
    /// into `flush_ack`; the decoder refuses to push until the two match.
    ///
    /// A plain `AtomicBool` used to live here and was subtly wrong: the
    /// decoder set it and then, in the same tick, topped the ring up with
    /// fresh samples. The next callback drained *everything* — including the
    /// new track's first 0..557ms — and, because `rtrb` publishes its tail one
    /// sample at a time, `consumer.slots()` could be observed odd, which
    /// permanently shifted the L/R pair boundary (swapped channels) until the
    /// next flush. The epoch handshake removes both by construction.
    pub flush_gen: AtomicU32,
    pub flush_ack: AtomicU32,
    /// Set by `Stop`: the ring must be drained only *after* the fade-out ramp
    /// has actually run against real audio. Draining immediately (what the old
    /// `flush` bool did) meant the ramp faded silence and Stop still clicked.
    pub flush_after_fade: AtomicBool,
    /// Set by cpal stream error callback if WASAPI device was invalidated
    /// (e.g. headphones unplugged, default output device changed).
    pub device_invalidated: AtomicBool,
    /// Indicates whether the user has explicitly selected a specific output device
    /// rather than following the system default audio device.
    pub has_explicit_device: AtomicBool,
    /// Pause/stop/resume fade length in ms — `SettingsModal`'s "Мягкое
    /// затухание" toggle, wired live rather than baked into `fill_output`.
    pub fade_ms: AtomicU32,
    pub wasapi_exclusive_requested: AtomicBool,
    /// Post-volume output safety ceiling mode:
    /// 0 = Off (foobar2000 default), 1 = SoftClip (peak rounding only), 2 = Lookahead Limiter.
    pub output_limiter_mode: AtomicU8,
    pub is_exclusive_active: AtomicBool,
    pub exclusive_fallback: AtomicBool,
    /// Target ring-buffer depth in milliseconds — `SettingsModal`'s "Размер
    /// буфера" (ms of decoded-ahead audio the ring holds before the decoder
    /// has to catch up again). Bigger = more slack against the decoder
    /// thread missing a tick under background CPU load, at the cost of
    /// latency on pause/seek (draining/refilling a bigger ring takes
    /// longer). Read by `engine::rebuild_output` whenever a ring is
    /// (re)created — same "takes effect on next stream rebuild, not
    /// mid-stream" shape as `wasapi_exclusive_requested`, not a live resize
    /// of the ring that's currently playing.
    /// 1500ms — default (optimal balance between glitch-free stability and low DSP/EQ latency).
    /// Frontend's own default (`bufferSizeMs` in `lib/settings.ts`) is kept in sync with this —
    /// `App.tsx` pushes that value to the backend via `setBufferMs`
    /// on every launch.
    pub buffer_ms: AtomicU32,
    /// Unplayed frames currently queued in the hardware endpoint buffer (IAudioClient).
    /// Subtracted from `frames_consumed` in `position_ms()` so the UI seekbar tracks
    /// the exact timestamp currently sounding through the DAC / speakers.
    pub hardware_padding_frames: AtomicU32,
    /// Mirrors the "Высокий приоритет аудио" setting — set once at
    /// `PlayerHandle::spawn` (same "next launch, not live" shape as the
    /// `audio-engine` thread's own priority bump it's read from) and never
    /// mutated afterward, so a plain `bool` rather than an atomic. Read by
    /// `engine.rs`'s `LoadAndPlay` handler to decide whether the per-track
    /// decode-ahead worker threads it spawns (`decode::open_preloaded`'s
    /// prefetch worker, and the realtime ffmpeg stdout-reader thread) should
    /// also get `apply_high_priority`'s `ABOVE_NORMAL` bump.
    pub high_priority: bool,
    pub viz: VizRing,
    /// Pre-DSP viz ring — written by the engine thread *before* `dsp_chain.process_interleaved`
    /// so the spectrum ticker can show either the raw (pre-DSP) or processed (post-DSP) signal.
    pub viz_pre_dsp: VizRing,
}

impl Default for PlaybackAtomics {
    fn default() -> Self {
        Self {
            playing: AtomicBool::new(false),
            frames_consumed: AtomicU64::new(0),
            output_sample_rate: AtomicU32::new(44100),
            duration_ms: AtomicU64::new(0),
            current_track_id: AtomicI64::new(-1),
            volume_bits: AtomicU32::new(1.0f32.to_bits()),
            underrun_count: AtomicU64::new(0),
            overrun_count: AtomicU64::new(0),
            exclusive_write_errors: AtomicU64::new(0),
            peak_l_bits: AtomicU32::new(0f32.to_bits()),
            peak_r_bits: AtomicU32::new(0f32.to_bits()),
            pre_peak_bits: AtomicU32::new(0f32.to_bits()),
            rms_l_bits: AtomicU32::new(0f32.to_bits()),
            rms_r_bits: AtomicU32::new(0f32.to_bits()),
            pre_rms_bits: AtomicU32::new(0f32.to_bits()),
            flush_gen: AtomicU32::new(0),
            flush_ack: AtomicU32::new(0),
            flush_after_fade: AtomicBool::new(false),
            device_invalidated: AtomicBool::new(false),
            has_explicit_device: AtomicBool::new(false),
            fade_ms: AtomicU32::new(75),
            wasapi_exclusive_requested: AtomicBool::new(false),
            // foobar2000-style default: transparent float / bit-perfect passthrough;
            // optional SoftClip (1) or Lookahead Limiter (2) can be toggled live.
            output_limiter_mode: AtomicU8::new(0),
            is_exclusive_active: AtomicBool::new(false),
            exclusive_fallback: AtomicBool::new(false),
            buffer_ms: AtomicU32::new(1500),
            hardware_padding_frames: AtomicU32::new(0),
            high_priority: false,
            viz: VizRing::new(),
            viz_pre_dsp: VizRing::new(),
        }
    }
}

impl PlaybackAtomics {
    pub fn volume(&self) -> f32 {
        f32::from_bits(self.volume_bits.load(std::sync::atomic::Ordering::Relaxed))
    }
    pub fn set_volume(&self, v: f32) {
        self.volume_bits
            .store(v.clamp(0.0, 1.0).to_bits(), std::sync::atomic::Ordering::Relaxed);
    }
    pub fn peaks(&self) -> (f32, f32) {
        let l = f32::from_bits(self.peak_l_bits.load(std::sync::atomic::Ordering::Relaxed));
        let r = f32::from_bits(self.peak_r_bits.load(std::sync::atomic::Ordering::Relaxed));
        (l, r)
    }
    pub fn pre_peaks(&self) -> (f32, f32) {
        let p = f32::from_bits(self.pre_peak_bits.load(std::sync::atomic::Ordering::Relaxed));
        (p, p)
    }
    pub fn rms(&self) -> (f32, f32) {
        let l = f32::from_bits(self.rms_l_bits.load(std::sync::atomic::Ordering::Relaxed));
        let r = f32::from_bits(self.rms_r_bits.load(std::sync::atomic::Ordering::Relaxed));
        (l, r)
    }
    pub fn pre_rms(&self) -> (f32, f32) {
        let p = f32::from_bits(self.pre_rms_bits.load(std::sync::atomic::Ordering::Relaxed));
        (p, p)
    }
    pub fn position_ms(&self) -> u64 {
        let rate = self.output_sample_rate.load(std::sync::atomic::Ordering::Relaxed).max(1) as u64;
        let frames = self.frames_consumed.load(std::sync::atomic::Ordering::Relaxed);
        let padding = self.hardware_padding_frames.load(std::sync::atomic::Ordering::Relaxed) as u64;
        let audible_frames = frames.saturating_sub(padding);
        audible_frames.saturating_mul(1000) / rate
    }

    /// Decoder side: open a new flush epoch. MUST be called before any sample
    /// of the new session is pushed, and the decoder must then withhold pushes
    /// until `flush_settled()` reports true.
    pub fn request_flush(&self) {
        self.flush_gen.fetch_add(1, Ordering::AcqRel);
    }

    /// Decoder side: has the realtime callback drained the ring for the
    /// current epoch yet?
    pub fn flush_settled(&self) -> bool {
        self.flush_ack.load(Ordering::Acquire) == self.flush_gen.load(Ordering::Acquire)
    }

    /// Used after a fresh ring buffer is handed to a rebuilt output stream:
    /// the new ring is empty by construction, so any epoch the (now dropped)
    /// old callback never acked would otherwise wedge the decoder forever —
    /// a dead cpal stream never runs its callback again.
    pub fn settle_flush(&self) {
        self.flush_ack.store(self.flush_gen.load(Ordering::Acquire), Ordering::Release);
    }

    /// Rescales the played-frame counter when the output device's sample rate
    /// changes under us. `position_ms()` divides by the *current* rate, so
    /// without this a 44.1k -> 48k device switch makes the position jump ~9%.
    pub fn rescale_frames_consumed(&self, old_rate: u32, new_rate: u32) {
        if old_rate == 0 || new_rate == 0 || old_rate == new_rate {
            return;
        }
        let frames = self.frames_consumed.load(Ordering::Relaxed) as u128;
        let scaled = frames * new_rate as u128 / old_rate as u128;
        self.frames_consumed.store(scaled.min(u64::MAX as u128) as u64, Ordering::Relaxed);
        // `position_ms()` subtracts this from `frames_consumed` before
        // converting to ms — left at the old stream's rate, it's a stale
        // value from a different clock being subtracted from a
        // freshly-rescaled one, biasing every position read until the new
        // stream's own pump overwrites it (its first `get_current_padding()`
        // read, up to one tick away).
        let pad = self.hardware_padding_frames.load(Ordering::Relaxed) as u128;
        let pad_scaled = (pad * new_rate as u128 / old_rate as u128).min(u32::MAX as u128) as u32;
        self.hardware_padding_frames.store(pad_scaled, Ordering::Relaxed);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_flush_handshake_and_settle() {
        let atomics = PlaybackAtomics::default();
        assert!(atomics.flush_settled());

        atomics.request_flush();
        assert!(!atomics.flush_settled());

        atomics.settle_flush();
        assert!(atomics.flush_settled());
    }

    #[test]
    fn test_rescale_frames_consumed() {
        let atomics = PlaybackAtomics::default();
        atomics.output_sample_rate.store(44100, Ordering::Relaxed);
        atomics.frames_consumed.store(44100, Ordering::Relaxed); // 1.0 second played
        assert_eq!(atomics.position_ms(), 1000);

        // Switch output device to 96000 Hz
        atomics.rescale_frames_consumed(44100, 96000);
        atomics.output_sample_rate.store(96000, Ordering::Relaxed);
        assert_eq!(atomics.position_ms(), 1000); // position remains exact 1000 ms!
    }

    #[test]
    fn test_rtrb_producer_slots_empty() {
        let (producer, _consumer) = rtrb::RingBuffer::<f32>::new(65536);
        assert_eq!(producer.slots(), 65536);
    }
}
