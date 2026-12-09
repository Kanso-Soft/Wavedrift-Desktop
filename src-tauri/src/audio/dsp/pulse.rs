//! "Pulse" — subharmonic bass enhancer. Synthesizes a genuine octave-down
//! tone from the signal's bass content and mixes it back in, rather than the
//! full-wave-rectification "missing fundamental" trick (which generates the
//! 2nd *harmonic*, an octave *up* — the opposite of what "subharmonic"
//! promises here).
//!
//! Signal path (mono, since bass below ~150Hz carries no useful stereo
//! image and generating it in mono halves the cost and avoids phase
//! cancellation): isolate bass with a low-pass -> track its envelope ->
//! divide its frequency by 2 with a zero-crossing flip-flop divider,
//! amplitude-driven by that envelope -> clean up the divider's square wave
//! with its own low-pass/high-pass -> mix back into both channels.

use super::biquad::{BiquadCoeffs, FilterType, StereoBiquad};

pub struct Pulse {
    freq_hz: f32,
    boost_linear: f32,
    isolate_lp: StereoBiquad,
    out_lp: StereoBiquad,
    out_hp: StereoBiquad,
    env: f32,
    env_attack_coeff: f32,
    env_release_coeff: f32,
    last_sample: f32,
    divider_state: f32,
}

fn env_coeff(time_ms: f32, sample_rate: u32) -> f32 {
    let sr = sample_rate.max(8000) as f32;
    (-1.0 / (time_ms.max(0.1) / 1000.0 * sr)).exp()
}

impl Pulse {
    pub fn new(freq_hz: f32, boost_db: f32, sample_rate: u32) -> Self {
        let freq_hz = freq_hz.clamp(20.0, 200.0);
        let mut p = Self {
            freq_hz,
            boost_linear: 10.0f32.powf(boost_db.clamp(-24.0, 24.0) / 20.0),
            isolate_lp: StereoBiquad::new(BiquadCoeffs::identity()),
            out_lp: StereoBiquad::new(BiquadCoeffs::identity()),
            out_hp: StereoBiquad::new(BiquadCoeffs::identity()),
            env: 0.0,
            env_attack_coeff: env_coeff(5.0, sample_rate),
            env_release_coeff: env_coeff(120.0, sample_rate),
            last_sample: 0.0,
            divider_state: 1.0,
        };
        p.rebuild_filters(sample_rate);
        p
    }

    fn rebuild_filters(&mut self, sample_rate: u32) {
        self.isolate_lp = StereoBiquad::new(BiquadCoeffs::compute(FilterType::LP, self.freq_hz, 0.0, 0.707, sample_rate));
        // Divider output is a square-ish wave at freq_hz/2 — low-pass just
        // above that to round it toward a sine (kills the divider's odd
        // harmonics that would otherwise add buzz, not weight).
        self.out_lp = StereoBiquad::new(BiquadCoeffs::compute(FilterType::LP, self.freq_hz * 1.3, 0.0, 0.707, sample_rate));
        self.out_hp = StereoBiquad::new(BiquadCoeffs::compute(FilterType::HP, 25.0, 0.0, 0.707, sample_rate));
        self.env_attack_coeff = env_coeff(5.0, sample_rate);
        self.env_release_coeff = env_coeff(120.0, sample_rate);
    }

    pub fn update_sample_rate(&mut self, sample_rate: u32) {
        self.rebuild_filters(sample_rate);
    }

    pub fn reset_state(&mut self) {
        self.isolate_lp.reset_state();
        self.out_lp.reset_state();
        self.out_hp.reset_state();
        self.env = 0.0;
        self.last_sample = 0.0;
        self.divider_state = 1.0;
    }

    #[inline(always)]
    pub fn process_sample(&mut self, l: f32, r: f32) -> (f32, f32) {
        let mono = (l + r) * 0.5;
        let (bass, _) = self.isolate_lp.process_sample(mono, mono);

        let level = bass.abs();
        let coeff = if level > self.env { self.env_attack_coeff } else { self.env_release_coeff };
        self.env = coeff * self.env + (1.0 - coeff) * level;

        // Flip-flop frequency divider: one flip per positive-going zero
        // crossing halves the frequency (two flips = one full divider
        // cycle = one input period doubled in length).
        if self.last_sample <= 0.0 && bass > 0.0 {
            self.divider_state = -self.divider_state;
        }
        self.last_sample = bass;

        let sub_raw = self.divider_state * self.env;
        let (sub, _) = self.out_lp.process_sample(sub_raw, sub_raw);
        let (sub, _) = self.out_hp.process_sample(sub, sub);
        let sub = sub * self.boost_linear;

        (l + sub, r + sub)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn silence_stays_silent() {
        let mut p = Pulse::new(60.0, 3.5, 48000);
        for _ in 0..2000 {
            let (l, r) = p.process_sample(0.0, 0.0);
            assert!(l.abs() < 1e-6 && r.abs() < 1e-6);
        }
    }

    #[test]
    fn a_60hz_tone_produces_a_stable_bounded_output() {
        let mut p = Pulse::new(60.0, 6.0, 48000);
        let sr = 48000.0f32;
        let mut max_out = 0.0f32;
        for i in 0..(sr as usize * 2) {
            let t = i as f32 / sr;
            let v = 0.4 * (2.0 * std::f32::consts::PI * 60.0 * t).sin();
            let (l, r) = p.process_sample(v, v);
            assert!(!l.is_nan() && !r.is_nan());
            max_out = max_out.max(l.abs()).max(r.abs());
        }
        // The generated sub should meaningfully add energy (not be a no-op)
        // while staying well clear of full-scale on a moderate 0.4-amplitude
        // input with a sane boost.
        assert!(max_out > 0.4, "expected added sub energy above the dry 0.4 input, got {max_out}");
        assert!(max_out < 1.0, "output should stay under full scale for this input, got {max_out}");
    }

    #[test]
    fn zero_boost_still_stable_and_near_dry() {
        let mut p = Pulse::new(60.0, -24.0, 48000); // effectively near-silent sub contribution
        let sr = 48000.0f32;
        for i in 0..(sr as usize) {
            let t = i as f32 / sr;
            let v = 0.5 * (2.0 * std::f32::consts::PI * 60.0 * t).sin();
            let (l, _r) = p.process_sample(v, v);
            assert!((l - v).abs() < 0.15, "near-min boost should stay close to dry signal, diff {}", (l - v).abs());
        }
    }
}
