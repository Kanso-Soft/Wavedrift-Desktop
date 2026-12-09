//! Direct Form II Transposed Biquad IIR filter implementation.
//!
//! Formulas follow Robert Bristow-Johnson (RBJ) Audio EQ Cookbook, exactly
//! matching the transfer functions computed by the frontend visualization.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum FilterType {
    /// Peaking / Bell
    PK,
    /// Low Shelf
    LS,
    /// High Shelf
    HS,
    /// Low Pass
    LP,
    /// High Pass
    HP,
    /// Notch (Band Stop)
    NO,
    /// Band Pass
    BP,
    /// All Pass
    AP,
}

#[derive(Clone, Copy, Debug)]
pub struct BiquadCoeffs {
    pub b0: f64,
    pub b1: f64,
    pub b2: f64,
    pub a1: f64,
    pub a2: f64,
}

impl Default for BiquadCoeffs {
    fn default() -> Self {
        Self {
            b0: 1.0,
            b1: 0.0,
            b2: 0.0,
            a1: 0.0,
            a2: 0.0,
        }
    }
}

impl BiquadCoeffs {
    pub fn identity() -> Self {
        Self::default()
    }

    pub fn compute(filter_type: FilterType, freq: f32, gain_db: f32, q: f32, sample_rate: u32) -> Self {
        let sr = sample_rate as f64;
        let f0 = (freq as f64).clamp(10.0, sr * 0.499);
        let q = (q as f64).clamp(0.05, 25.0);
        let omega0 = 2.0 * std::f64::consts::PI * f0 / sr;
        let cos_omega0 = omega0.cos();
        let sin_omega0 = omega0.sin();
        let alpha = sin_omega0 / (2.0 * q);
        let a = 10.0f64.powf((gain_db as f64) / 40.0);

        let (b0, b1, b2, a0, a1, a2) = match filter_type {
            FilterType::PK => {
                let b0 = 1.0 + alpha * a;
                let b1 = -2.0 * cos_omega0;
                let b2 = 1.0 - alpha * a;
                let a0 = 1.0 + alpha / a;
                let a1 = -2.0 * cos_omega0;
                let a2 = 1.0 - alpha / a;
                (b0, b1, b2, a0, a1, a2)
            }
            FilterType::LS => {
                // Equalizer APO BiQuad.cpp (LSC / LS with Q): alpha = sin(w0) / (2 * Q)
                let sqrt_a = a.sqrt();
                let b0 = a * (a + 1.0 - (a - 1.0) * cos_omega0 + 2.0 * sqrt_a * alpha);
                let b1 = 2.0 * a * (a - 1.0 - (a + 1.0) * cos_omega0);
                let b2 = a * (a + 1.0 - (a - 1.0) * cos_omega0 - 2.0 * sqrt_a * alpha);
                let a0 = a + 1.0 + (a - 1.0) * cos_omega0 + 2.0 * sqrt_a * alpha;
                let a1 = -2.0 * (a - 1.0 + (a + 1.0) * cos_omega0);
                let a2 = a + 1.0 + (a - 1.0) * cos_omega0 - 2.0 * sqrt_a * alpha;
                (b0, b1, b2, a0, a1, a2)
            }
            FilterType::HS => {
                // Equalizer APO BiQuad.cpp (HSC / HS with Q): alpha = sin(w0) / (2 * Q)
                let sqrt_a = a.sqrt();
                let b0 = a * (a + 1.0 + (a - 1.0) * cos_omega0 + 2.0 * sqrt_a * alpha);
                let b1 = -2.0 * a * (a - 1.0 + (a + 1.0) * cos_omega0);
                let b2 = a * (a + 1.0 + (a - 1.0) * cos_omega0 - 2.0 * sqrt_a * alpha);
                let a0 = a + 1.0 - (a - 1.0) * cos_omega0 + 2.0 * sqrt_a * alpha;
                let a1 = 2.0 * (a - 1.0 - (a + 1.0) * cos_omega0);
                let a2 = a + 1.0 - (a - 1.0) * cos_omega0 - 2.0 * sqrt_a * alpha;
                (b0, b1, b2, a0, a1, a2)
            }
            FilterType::LP => {
                let b0 = (1.0 - cos_omega0) / 2.0;
                let b1 = 1.0 - cos_omega0;
                let b2 = (1.0 - cos_omega0) / 2.0;
                let a0 = 1.0 + alpha;
                let a1 = -2.0 * cos_omega0;
                let a2 = 1.0 - alpha;
                (b0, b1, b2, a0, a1, a2)
            }
            FilterType::HP => {
                let b0 = (1.0 + cos_omega0) / 2.0;
                let b1 = -(1.0 + cos_omega0);
                let b2 = (1.0 + cos_omega0) / 2.0;
                let a0 = 1.0 + alpha;
                let a1 = -2.0 * cos_omega0;
                let a2 = 1.0 - alpha;
                (b0, b1, b2, a0, a1, a2)
            }
            FilterType::NO => {
                let b0 = 1.0;
                let b1 = -2.0 * cos_omega0;
                let b2 = 1.0;
                let a0 = 1.0 + alpha;
                let a1 = -2.0 * cos_omega0;
                let a2 = 1.0 - alpha;
                (b0, b1, b2, a0, a1, a2)
            }
            FilterType::BP => {
                // Constant 0 dB peak gain RBJ bandpass
                let b0 = alpha;
                let b1 = 0.0;
                let b2 = -alpha;
                let a0 = 1.0 + alpha;
                let a1 = -2.0 * cos_omega0;
                let a2 = 1.0 - alpha;
                (b0, b1, b2, a0, a1, a2)
            }
            FilterType::AP => {
                let b0 = 1.0 - alpha;
                let b1 = -2.0 * cos_omega0;
                let b2 = 1.0 + alpha;
                let a0 = 1.0 + alpha;
                let a1 = -2.0 * cos_omega0;
                let a2 = 1.0 - alpha;
                (b0, b1, b2, a0, a1, a2)
            }
        };

        if a0.abs() < 1e-12 {
            return Self::identity();
        }

        Self {
            b0: b0 / a0,
            b1: b1 / a0,
            b2: b2 / a0,
            a1: a1 / a0,
            a2: a2 / a0,
        }
    }
}

#[inline(always)]
fn sanitize_float(v: f32) -> f32 {
    if v.abs() < 1.0e-25 || v.is_nan() || v.is_infinite() {
        0.0
    } else {
        v
    }
}

#[inline(always)]
fn sanitize_f64(v: f64) -> f64 {
    if v.abs() < 1.0e-30 || v.is_nan() || v.is_infinite() {
        0.0
    } else {
        v
    }
}

/// Stereo state for Direct Form II Transposed filter.
/// Internal state variables are maintained in 64-bit double precision (f64)
/// to completely eliminate limit cycles, coefficient quantization error, and
/// sub-bass numerical drift on Hi-Res sample rates (96/192 kHz).
#[derive(Clone, Copy, Debug, Default)]
pub struct StereoBiquad {
    pub coeffs: BiquadCoeffs,
    // Left channel state (64-bit double precision)
    s1_l: f64,
    s2_l: f64,
    // Right channel state (64-bit double precision)
    s1_r: f64,
    s2_r: f64,
}

impl StereoBiquad {
    pub fn new(coeffs: BiquadCoeffs) -> Self {
        Self {
            coeffs,
            s1_l: 0.0,
            s2_l: 0.0,
            s1_r: 0.0,
            s2_r: 0.0,
        }
    }

    pub fn reset_state(&mut self) {
        self.s1_l = 0.0;
        self.s2_l = 0.0;
        self.s1_r = 0.0;
        self.s2_r = 0.0;
    }

    #[inline(always)]
    pub fn process_sample(&mut self, left: f32, right: f32) -> (f32, f32) {
        let b0 = self.coeffs.b0;
        let b1 = self.coeffs.b1;
        let b2 = self.coeffs.b2;
        let a1 = self.coeffs.a1;
        let a2 = self.coeffs.a2;

        let xl = left as f64;
        let y_l = b0 * xl + self.s1_l;
        self.s1_l = b1 * xl - a1 * y_l + self.s2_l;
        self.s2_l = b2 * xl - a2 * y_l;

        let xr = right as f64;
        let y_r = b0 * xr + self.s1_r;
        self.s1_r = b1 * xr - a1 * y_r + self.s2_r;
        self.s2_r = b2 * xr - a2 * y_r;

        self.s1_l = sanitize_f64(self.s1_l);
        self.s2_l = sanitize_f64(self.s2_l);
        self.s1_r = sanitize_f64(self.s1_r);
        self.s2_r = sanitize_f64(self.s2_r);

        (sanitize_float(y_l as f32), sanitize_float(y_r as f32))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_identity_biquad() {
        let mut biquad = StereoBiquad::new(BiquadCoeffs::identity());
        let (out_l, out_r) = biquad.process_sample(0.5, -0.5);
        assert!((out_l - 0.5).abs() < 1e-6);
        assert!((out_r - -0.5).abs() < 1e-6);
    }

    #[test]
    fn test_peaking_filter_stability() {
        let coeffs = BiquadCoeffs::compute(FilterType::PK, 1000.0, 6.0, 1.41, 48000);
        let mut biquad = StereoBiquad::new(coeffs);
        let mut max_val = 0.0f32;
        // Feed an impulse followed by zeroes
        let (y_l, _y_r) = biquad.process_sample(1.0, 1.0);
        max_val = max_val.max(y_l.abs());
        for _ in 0..1000 {
            let (out_l, _) = biquad.process_sample(0.0, 0.0);
            max_val = max_val.max(out_l.abs());
        }
        // Impulse response must decay and remain stable
        let (tail_l, tail_r) = biquad.process_sample(0.0, 0.0);
        assert!(tail_l.abs() < 1e-4);
        assert!(tail_r.abs() < 1e-4);
    }

    #[test]
    fn test_sub_bass_filter_precision_192khz() {
        // 20 Hz low shelf on a 192 kHz audiophile stream (omega0 ~ 0.000654)
        let coeffs = BiquadCoeffs::compute(FilterType::LS, 20.0, 6.0, 0.707, 192000);
        assert!(!coeffs.b0.is_nan() && !coeffs.b0.is_infinite());
        assert!(!coeffs.a1.is_nan() && !coeffs.a1.is_infinite());

        let mut biquad = StereoBiquad::new(coeffs);
        let mut max_val = 0.0f32;
        for i in 0..19200 {
            let s = (2.0 * std::f32::consts::PI * 20.0 * (i as f32) / 192000.0).sin() * 0.1;
            let (ol, _) = biquad.process_sample(s, s);
            max_val = max_val.max(ol.abs());
        }
        assert!(max_val > 0.1, "Sub-bass 20Hz filter must remain stable and amplify at 192kHz");
        assert!(max_val < 0.5, "Filter output must remain bounded");
    }

    #[test]
    fn test_high_q_subbass_192khz_accuracy() {
        // High-Q sub-bass peaking filter at 192 kHz previously suffered ~7.8 dB
        // magnitude error when BiquadCoeffs truncated double precision to f32.
        let sr = 192000;
        let coeffs = BiquadCoeffs::compute(FilterType::PK, 20.0, 12.0, 10.0, sr);
        let mut biquad = StereoBiquad::new(coeffs);
        let mut max_val = 0.0f32;
        // Run enough cycles for Q=10 at 20 Hz to reach steady state (~1.5 s)
        for i in 0..(sr as usize * 2) {
            let s = 0.1 * (2.0 * std::f32::consts::PI * 20.0 * (i as f32) / (sr as f32)).sin();
            let (ol, _) = biquad.process_sample(s, s);
            if i > sr as usize {
                max_val = max_val.max(ol.abs());
            }
        }
        let expected_peak = 0.1 * 10.0f32.powf(12.0 / 20.0); // ~0.3981
        let gain_err_db = (20.0 * (max_val / expected_peak).log10()).abs();
        assert!(
            gain_err_db < 0.05,
            "20 Hz Q=10 @ 192 kHz gain error too large: {gain_err_db:.4} dB (peak={max_val:.4})"
        );
    }
}
