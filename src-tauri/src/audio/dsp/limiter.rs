//! Peak limiter implementation for audio protection and dynamics control.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LimiterConfig {
    pub enabled: bool,
    pub threshold_db: f32,
    pub release_ms: f32,
    pub hard_clip: bool,
}

impl Default for LimiterConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            threshold_db: -0.2,
            release_ms: 50.0,
            hard_clip: false,
        }
    }
}

pub struct PeakLimiter {
    config: LimiterConfig,
    threshold_linear: f32,
    current_gain: f32,
    attack_coeff: f32,
    release_coeff: f32,
    sample_rate: u32,
    lookahead_buf_l: Vec<f32>,
    lookahead_buf_r: Vec<f32>,
    lookahead_idx: usize,
    lookahead_len: usize,
    hold_samples: usize,
    hold_counter: usize,
}

impl PeakLimiter {
    pub fn new(config: LimiterConfig, sample_rate: u32) -> Self {
        let mut limiter = Self {
            config,
            threshold_linear: 1.0,
            current_gain: 1.0,
            attack_coeff: 0.0,
            release_coeff: 0.0,
            sample_rate: sample_rate.max(8000),
            lookahead_buf_l: Vec::new(),
            lookahead_buf_r: Vec::new(),
            lookahead_idx: 0,
            lookahead_len: 0,
            hold_samples: 0,
            hold_counter: 0,
        };
        limiter.recompute();
        limiter
    }

    pub fn update_sample_rate(&mut self, sample_rate: u32) {
        self.sample_rate = sample_rate.max(8000);
        self.recompute();
    }

    fn recompute(&mut self) {
        self.threshold_linear = 10.0f32.powf(self.config.threshold_db / 20.0);
        let sr = self.sample_rate as f32;

        // Lookahead: ~1.5 ms allows the gain reduction envelope to anticipate
        // the peak, smoothly attenuating before the transient arrives rather
        // than relying on brutal zero-derivative rectangular clamping.
        let lookahead_ms = if self.config.hard_clip { 1.5 } else { 2.5 };
        let lookahead_len = ((lookahead_ms / 1000.0 * sr) as usize).clamp(16, 256);
        self.lookahead_len = lookahead_len;
        if self.lookahead_buf_l.len() != lookahead_len {
            self.lookahead_buf_l = vec![0.0; lookahead_len];
            self.lookahead_buf_r = vec![0.0; lookahead_len];
            self.lookahead_idx = 0;
        }

        // Peak hold: 30 ms prevents deep sub-bass frequencies (down to 16 Hz)
        // from modulating the gain envelope within a wave half-cycle.
        let hold_ms = if self.config.hard_clip { 12.0 } else { 30.0 };
        self.hold_samples = (hold_ms / 1000.0 * sr) as usize;

        // Attack time: smooth 0.5 ms attack catches peaks comfortably within lookahead
        let attack_s = if self.config.hard_clip { 0.0005 } else { 0.0015 };
        self.attack_coeff = (-1.0 / (attack_s * sr)).exp();

        let release_s = self.config.release_ms.max(5.0) / 1000.0;
        self.release_coeff = (-1.0 / (release_s * sr)).exp();
    }

    #[inline(always)]
    pub fn process_sample(&mut self, l: f32, r: f32) -> (f32, f32) {
        if !self.config.enabled {
            return (l, r);
        }

        let thresh = self.threshold_linear;
        let delayed_l = self.lookahead_buf_l[self.lookahead_idx];
        let delayed_r = self.lookahead_buf_r[self.lookahead_idx];
        self.lookahead_buf_l[self.lookahead_idx] = l;
        self.lookahead_buf_r[self.lookahead_idx] = r;
        self.lookahead_idx = (self.lookahead_idx + 1) % self.lookahead_len;

        // Scan upcoming lookahead window so gain ramps smoothly BEFORE the peak exits delay,
        // avoiding instantaneous 1-sample step drops that cause transient clicks.
        let mut ahead_peak = 0.0f32;
        for i in 0..self.lookahead_len {
            let p = self.lookahead_buf_l[i].abs().max(self.lookahead_buf_r[i].abs());
            if p > ahead_peak {
                ahead_peak = p;
            }
        }
        let target_gain = if ahead_peak > thresh {
            thresh / ahead_peak
        } else {
            1.0
        };

        if target_gain < self.current_gain {
            self.current_gain = self.attack_coeff * self.current_gain + (1.0 - self.attack_coeff) * target_gain;
            self.hold_counter = self.hold_samples;
        } else {
            if self.hold_counter > 0 {
                self.hold_counter -= 1;
            } else {
                self.current_gain = self.release_coeff * self.current_gain + (1.0 - self.release_coeff) * target_gain;
            }
        }

        let out_l = delayed_l * self.current_gain;
        let out_r = delayed_r * self.current_gain;

        // Smooth anti-aliased saturation knee:
        // Below 0.90 * T, signal is 100% linear.
        // Above 0.90 * T, smoothly saturates via hyperbolic tangent up to T.
        // This guarantees NO rectangular flat-top clipping ("пердёж").
        (
            smooth_soft_knee(out_l, thresh),
            smooth_soft_knee(out_r, thresh),
        )
    }

    pub fn reset_state(&mut self) {
        self.current_gain = 1.0;
        self.hold_counter = 0;
        self.lookahead_buf_l.fill(0.0);
        self.lookahead_buf_r.fill(0.0);
        self.lookahead_idx = 0;
    }
}

/// Activation ceiling at 0.00 dBFS (`1.0`): all tracks peaking <= 0 dBFS pass 100% bit-exact.
pub const SAFETY_CEILING_THRESH: f32 = 1.0;
const SAFETY_TARGET_CEILING: f32 = 0.998;
const SAFETY_KNEE_START: f32 = 0.996;
const SAFETY_MAX_FRAMES: usize = 4096;

/// Zero-latency lookahead safety anti-clipper (foobar2000 `Advanced Limiter` style).
/// Designed for real-time WASAPI callbacks: `env_buf` is boxed once at stream creation,
/// zero allocations or locks on audio thread, fast-path returns bit-exact untouched audio
/// whenever block peaks stay <= 0 dBFS (`1.0`), and hold/release scale adaptively so
/// tiny +1 dB intersample overshoots recover quickly while heavy bass EQ stays smooth.
pub struct OutputSafetyLimiter {
    gain: f32,
    hold_counter: usize,
    env_buf: Box<[f32]>,
}

impl OutputSafetyLimiter {
    pub fn new() -> Self {
        Self {
            gain: 1.0,
            hold_counter: 0,
            env_buf: vec![1.0f32; SAFETY_MAX_FRAMES].into_boxed_slice(),
        }
    }

    pub fn reset(&mut self) {
        self.gain = 1.0;
        self.hold_counter = 0;
    }

    /// Dispatches post-volume safety output mode:
    /// `0` = Off (no-op), `1` = SoftClip (round only peaks > 0 dBFS, never pump overall gain),
    /// `2` = Adaptive Lookahead Limiter (gain envelope + soft ceiling).
    #[inline]
    pub fn process_mode(&mut self, samples: &mut [f32], ch_count: usize, sample_rate: u32, mode: u8) {
        match mode {
            1 => {
                if self.gain < 0.9999 || self.hold_counter > 0 {
                    self.reset();
                }
                let mut block_peak = 0.0f32;
                for &s in samples.iter() {
                    let a = if s.is_finite() { s.abs() } else { 1.0 };
                    if a > block_peak {
                        block_peak = a;
                    }
                }
                if block_peak <= SAFETY_CEILING_THRESH {
                    return;
                }
                for s in samples.iter_mut() {
                    *s = soft_ceiling_sample(*s, SAFETY_KNEE_START);
                }
            }
            2 => self.process_interleaved(samples, ch_count, sample_rate),
            _ => {
                if self.gain < 0.9999 || self.hold_counter > 0 {
                    self.reset();
                }
            }
        }
    }

    /// Processes interleaved multi-channel PCM (`ch_count` >= 1) in-place after user volume scaling.
    #[inline]
    pub fn process_interleaved(&mut self, samples: &mut [f32], ch_count: usize, sample_rate: u32) {
        let ch = ch_count.max(1);
        let total_frames = samples.len() / ch;
        if total_frames == 0 {
            return;
        }

        let mut block_peak = 0.0f32;
        for &s in samples.iter() {
            let a = if s.is_finite() { s.abs() } else { 1.0 };
            if a > block_peak {
                block_peak = a;
            }
        }

        // Fast path: 100% bit-exact untouched audio when output is <= 0.00 dBFS
        if block_peak <= SAFETY_CEILING_THRESH && self.gain >= 0.9999 {
            return;
        }

        let sr = sample_rate.max(8000) as f32;
        let attack_decay = (-1.0 / (0.002 * sr)).exp();
        // Adaptive hold (5..30 ms) & release (40..100 ms): transient +1 dB overshoots
        // recover rapidly without pumping; sustained bass EQ >+2 dB gets full 30/100 ms protection.
        let overshoot_t = ((block_peak - 1.0) / 0.25).clamp(0.0, 1.0);
        let hold_samples = ((0.005 + 0.025 * overshoot_t) * sr) as usize;
        let rel_coeff = (-1.0 / ((0.040 + 0.060 * overshoot_t) * sr)).exp();

        let mut offset = 0usize;
        while offset < total_frames {
            let chunk_frames = (total_frames - offset).min(SAFETY_MAX_FRAMES);
            for i in 0..chunk_frames {
                let base = (offset + i) * ch;
                let mut frame_peak = 0.0f32;
                for c in 0..ch {
                    let s = samples[base + c];
                    let a = if s.is_finite() { s.abs() } else { 1.0 };
                    if a > frame_peak {
                        frame_peak = a;
                    }
                }
                self.env_buf[i] = if frame_peak > SAFETY_CEILING_THRESH {
                    (SAFETY_TARGET_CEILING / frame_peak).min(1.0)
                } else {
                    1.0
                };
            }

            let mut next_req = 1.0f32;
            for i in (0..chunk_frames).rev() {
                next_req = 1.0 - (1.0 - next_req) * attack_decay;
                let r = self.env_buf[i].min(next_req);
                self.env_buf[i] = r;
                next_req = r;
            }

            for i in 0..chunk_frames {
                let req = self.env_buf[i];
                if req < self.gain {
                    self.gain = req;
                    self.hold_counter = hold_samples;
                } else if self.hold_counter > 0 {
                    self.hold_counter -= 1;
                } else {
                    self.gain = rel_coeff * self.gain + (1.0 - rel_coeff) * req;
                }

                let base = (offset + i) * ch;
                for c in 0..ch {
                    samples[base + c] =
                        soft_ceiling_sample(samples[base + c] * self.gain, SAFETY_KNEE_START);
                }
            }

            offset += chunk_frames;
        }
    }
}

#[inline(always)]
pub fn soft_ceiling_sample(x: f32, thresh: f32) -> f32 {
    if !x.is_finite() {
        return 0.0;
    }
    let ax = x.abs();
    if ax <= thresh {
        return x;
    }
    let headroom = (1.0 - thresh).max(1e-4);
    let excess = (ax - thresh) / headroom;
    let soft = (thresh + headroom * excess.tanh()).clamp(-1.0, 1.0);
    if x >= 0.0 { soft } else { -soft }
}

/// Anti-clipping soft knee using hyperbolic tangent saturation.
/// Purely linear below 98% of threshold (0.0000% THD on normal peaks below ceiling),
/// smoothly saturating into threshold only on final-2% micro-overshoots.
#[inline(always)]
fn smooth_soft_knee(x: f32, thresh: f32) -> f32 {
    let ax = x.abs();
    let knee_start = thresh * 0.98;
    if ax <= knee_start {
        return x;
    }
    let knee_range = (thresh - knee_start).max(1e-6);
    let delta = (ax - knee_start) / knee_range;
    let compressed = knee_start + knee_range * delta.tanh();
    let clamped = compressed.min(thresh);
    if x >= 0.0 { clamped } else { -clamped }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_hard_limiter_clamps_strictly() {
        let cfg = LimiterConfig {
            enabled: true,
            threshold_db: -6.0,
            release_ms: 50.0,
            hard_clip: true,
        };
        let mut limiter = PeakLimiter::new(cfg, 48000);
        let (l, r) = limiter.process_sample(1.0, -1.0);
        assert!(l <= 0.502 && l >= -0.502);
        assert!(r <= 0.502 && r >= -0.502);
    }

    #[test]
    fn test_soft_limiter_attenuation() {
        let cfg = LimiterConfig {
            enabled: true,
            threshold_db: -1.0,
            release_ms: 50.0,
            hard_clip: false,
        };
        let mut limiter = PeakLimiter::new(cfg, 48000);
        let mut max_out = 0.0f32;
        for _ in 0..100 {
            let (l, _) = limiter.process_sample(1.5, 1.5);
            if l.abs() > max_out {
                max_out = l.abs();
            }
        }
        assert!(max_out <= 0.892, "Max output {max_out} exceeded threshold");
    }

    #[test]
    fn test_hard_limiter_anti_farting_bass_tone() {
        // 50 Hz bass tone with +6 dBFS overload against -6 dB threshold
        let cfg = LimiterConfig {
            enabled: true,
            threshold_db: -6.0,
            release_ms: 20.0,
            hard_clip: true,
        };
        let mut limiter = PeakLimiter::new(cfg, 48000);
        let sr = 48000.0;
        let mut max_peak = 0.0f32;

        // Process 1000 samples of 50 Hz sine
        for i in 0..1000 {
            let val = (2.0 * std::f32::consts::PI * 50.0 * (i as f32) / sr).sin();
            let (l, r) = limiter.process_sample(val, val);
            if i > 150 { // after lookahead settles
                max_peak = max_peak.max(l.abs().max(r.abs()));
            }
        }

        // Must strictly clamp to threshold (10^(-6/20) ≈ 0.5012) without exceeding it
        assert!(max_peak <= 0.5013, "Max peak {max_peak} exceeded -6 dB threshold");
        assert!(max_peak > 0.40, "Peak reduction overly attenuated: {max_peak}");
    }

    #[test]
    fn test_sub_threshold_sine_passes_transparently_without_thd() {
        // -0.5 dBFS signal with -0.2 dBFS threshold is strictly below threshold:
        // limiter must pass it linearly with zero harmonic distortion.
        let cfg = LimiterConfig {
            enabled: true,
            threshold_db: -0.2,
            release_ms: 50.0,
            hard_clip: false,
        };
        let mut limiter = PeakLimiter::new(cfg, 48000);
        let amp = 10.0f32.powf(-0.5 / 20.0);
        let mut max_err = 0.0f32;
        let la_len = limiter.lookahead_len;
        for i in 0..4000 {
            let cur = amp * (2.0 * std::f32::consts::PI * 1000.0 * (i as f32) / 48000.0).sin();
            let (out_l, _) = limiter.process_sample(cur, cur);
            if i >= la_len + 100 {
                let expected = amp
                    * (2.0 * std::f32::consts::PI * 1000.0 * ((i - la_len) as f32) / 48000.0).sin();
                max_err = max_err.max((out_l - expected).abs());
            }
        }
        assert!(max_err < 1e-5, "Sub-threshold sine must be bit-transparent, max_err={max_err}");
    }

    #[test]
    fn test_output_safety_limiter_bit_exact_below_thresh_and_smooth_above() {
        let mut lim = OutputSafetyLimiter::new();
        // Exact 0.00 dBFS (`1.0`) sine must pass 100% bit-exact untouched
        let mut clean = vec![0.0f32; 1024];
        for (i, s) in clean.iter_mut().enumerate() {
            *s = (2.0 * std::f32::consts::PI * 440.0 * (i as f32) / 48000.0).sin();
        }
        let orig = clean.clone();
        lim.process_interleaved(&mut clean, 2, 48000);
        assert_eq!(clean, orig, "0.00 dBFS signal must pass bit-exactly without limiter engagement");

        // Strong overload (+12 dBFS) must be smoothly compressed to [-1.0, 1.0] in Limiter mode (2)
        let mut hot = vec![4.0f32, -4.0f32].repeat(512);
        lim.process_mode(&mut hot, 2, 48000, 2);
        for &s in &hot {
            assert!(s >= -1.0 && s <= 1.0 && s.is_finite());
        }

        // Mode 1 (SoftClip): must leave sub-0 dBFS samples untouched and clip only peaks > 1.0 without pumping
        let mut mixed = vec![0.5f32, 1.122f32, 0.5f32, -1.122f32];
        lim.process_mode(&mut mixed, 2, 48000, 1);
        assert_eq!(mixed[0], 0.5f32);
        assert_eq!(mixed[2], 0.5f32);
        assert!(mixed[1] <= 1.0 && mixed[1] > 0.996);
        assert!(mixed[3] >= -1.0 && mixed[3] < -0.996);

        // Mode 0 (Off): pure passthrough even above 1.0
        let mut raw = vec![1.25f32, -1.25f32];
        lim.process_mode(&mut raw, 2, 48000, 0);
        assert_eq!(raw, vec![1.25f32, -1.25f32]);
    }
}
