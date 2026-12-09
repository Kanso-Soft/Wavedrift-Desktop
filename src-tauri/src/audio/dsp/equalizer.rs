//! Parametric and Graphic Equalizer processors.

use super::biquad::{BiquadCoeffs, FilterType, StereoBiquad};
use serde::{Deserialize, Serialize};

pub const EQ31_FREQUENCIES_HZ: [f32; 31] = [
    20.0, 25.0, 31.5, 40.0, 50.0, 63.0, 80.0, 100.0, 125.0, 160.0, 200.0,
    250.0, 315.0, 400.0, 500.0, 630.0, 800.0, 1000.0, 1250.0, 1600.0, 2000.0,
    2500.0, 3150.0, 4000.0, 5000.0, 6300.0, 8000.0, 10000.0, 12500.0, 16000.0, 20000.0,
];

pub const EQ18_FREQUENCIES_HZ: [f32; 18] = [
    55.0, 77.0, 110.0, 156.0, 220.0, 311.0, 440.0, 622.0, 880.0,
    1200.0, 1800.0, 2500.0, 3500.0, 5000.0, 7000.0, 10000.0, 14000.0, 20000.0,
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParametricBandConfig {
    pub id: String,
    pub enabled: bool,
    #[serde(rename = "type")]
    pub filter_type: String, // "PK", "LS", "HS", "LP", "HP", "NO", "AP"
    pub freq: f32,
    pub gain: f32,
    pub q: f32,
}

impl ParametricBandConfig {
    pub fn parsed_filter_type(&self) -> FilterType {
        match self.filter_type.to_uppercase().as_str() {
            "LS" | "LSC" | "LOWSHELF" => FilterType::LS,
            "HS" | "HSC" | "HIGHSHELF" => FilterType::HS,
            "LP" | "LPQ" | "LOWPASS" => FilterType::LP,
            "HP" | "HPQ" | "HIGHPASS" => FilterType::HP,
            "BP" | "BPQ" | "BANDPASS" => FilterType::BP,
            "NO" | "NOTCH" => FilterType::NO,
            "AP" | "ALLPASS" => FilterType::AP,
            _ => FilterType::PK,
        }
    }
}

pub struct ParametricEqualizer {
    preamp_linear: f32,
    bands: Vec<(ParametricBandConfig, StereoBiquad)>,
    sample_rate: u32,
}

impl ParametricEqualizer {
    #[inline]
    fn is_flat_band(ft: FilterType, gain: f32) -> bool {
        matches!(ft, FilterType::PK | FilterType::LS | FilterType::HS) && gain.abs() < 0.001
    }

    pub fn new(preamp_db: f32, configs: Vec<ParametricBandConfig>, sample_rate: u32) -> Self {
        let preamp_linear = 10.0f32.powf(preamp_db / 20.0);
        let bands = configs
            .into_iter()
            .map(|cfg| {
                let ft = cfg.parsed_filter_type();
                let coeffs = if cfg.enabled && !Self::is_flat_band(ft, cfg.gain) {
                    BiquadCoeffs::compute(ft, cfg.freq, cfg.gain, cfg.q, sample_rate)
                } else {
                    BiquadCoeffs::identity()
                };
                (cfg, StereoBiquad::new(coeffs))
            })
            .collect();

        Self {
            preamp_linear,
            bands,
            sample_rate,
        }
    }

    pub fn update_sample_rate(&mut self, sample_rate: u32) {
        if self.sample_rate == sample_rate {
            return;
        }
        self.sample_rate = sample_rate;
        for (cfg, biquad) in &mut self.bands {
            let ft = cfg.parsed_filter_type();
            if cfg.enabled && !Self::is_flat_band(ft, cfg.gain) {
                biquad.coeffs = BiquadCoeffs::compute(ft, cfg.freq, cfg.gain, cfg.q, sample_rate);
            } else {
                biquad.coeffs = BiquadCoeffs::identity();
            }
        }
    }

    #[inline(always)]
    pub fn process_sample(&mut self, mut l: f32, mut r: f32) -> (f32, f32) {
        l *= self.preamp_linear;
        r *= self.preamp_linear;

        for (cfg, biquad) in &mut self.bands {
            let ft = cfg.parsed_filter_type();
            if cfg.enabled && !Self::is_flat_band(ft, cfg.gain) {
                let (nl, nr) = biquad.process_sample(l, r);
                l = nl;
                r = nr;
            }
        }

        (l, r)
    }

    pub fn reset_state(&mut self) {
        for (_, biquad) in &mut self.bands {
            biquad.reset_state();
        }
    }
}

pub struct GraphicEqualizer {
    preamp_linear: f32,
    filters: Vec<(f32, StereoBiquad)>, // (gain_db, biquad)
    frequencies: Vec<f32>,
    q: f32,
    sample_rate: u32,
}

impl GraphicEqualizer {
    pub fn new_31_band(preamp_db: f32, gains_db: &[f32], sample_rate: u32) -> Self {
        Self::create(preamp_db, &EQ31_FREQUENCIES_HZ, gains_db, 4.318, sample_rate)
    }

    /// Creates a graphic EQ from arbitrary frequency/gain pairs.
    /// Used when importing GraphicEQ profiles with non-standard band counts.
    pub fn new_custom(preamp_db: f32, freqs: &[f32], gains_db: &[f32], sample_rate: u32) -> Self {
        // Auto-compute Q from band spacing for ⅓-octave-ish overlap
        let q = if freqs.len() >= 2 {
            let f_first = freqs.first().copied().unwrap_or(20.0);
            let f_last = freqs.last().copied().unwrap_or(20000.0);
            if f_first > 0.0 && f_last > f_first {
                let octaves = (f_last / f_first).log2();
                if octaves > 1e-4 {
                    let bands_per_oct = (freqs.len() as f32 - 1.0) / octaves;
                    (1.41 * bands_per_oct / 3.0).max(0.5).min(10.0)
                } else {
                    4.318
                }
            } else {
                4.318
            }
        } else {
            4.318
        };
        Self::create(preamp_db, freqs, gains_db, q, sample_rate)
    }

    pub fn new_18_band(preamp_db: f32, gains_db: &[f32], sample_rate: u32) -> Self {
        Self::create(preamp_db, &EQ18_FREQUENCIES_HZ, gains_db, 1.41, sample_rate)
    }

    fn create(preamp_db: f32, freqs: &[f32], gains_db: &[f32], q: f32, sample_rate: u32) -> Self {
        let preamp_linear = 10.0f32.powf(preamp_db / 20.0);
        let mut filters = Vec::with_capacity(freqs.len());

        for (i, &freq) in freqs.iter().enumerate() {
            let gain = gains_db.get(i).copied().unwrap_or(0.0);
            let coeffs = if gain.abs() > 0.05 {
                BiquadCoeffs::compute(FilterType::PK, freq, gain, q, sample_rate)
            } else {
                BiquadCoeffs::identity()
            };
            filters.push((gain, StereoBiquad::new(coeffs)));
        }

        Self {
            preamp_linear,
            filters,
            frequencies: freqs.to_vec(),
            q,
            sample_rate,
        }
    }

    pub fn update_sample_rate(&mut self, sample_rate: u32) {
        if self.sample_rate == sample_rate {
            return;
        }
        self.sample_rate = sample_rate;
        for (i, (gain, biquad)) in self.filters.iter_mut().enumerate() {
            if gain.abs() > 0.05 {
                let freq = self.frequencies[i];
                biquad.coeffs = BiquadCoeffs::compute(FilterType::PK, freq, *gain, self.q, sample_rate);
            } else {
                biquad.coeffs = BiquadCoeffs::identity();
            }
        }
    }

    #[inline(always)]
    pub fn process_sample(&mut self, mut l: f32, mut r: f32) -> (f32, f32) {
        l *= self.preamp_linear;
        r *= self.preamp_linear;

        for (gain, biquad) in &mut self.filters {
            if gain.abs() > 0.05 {
                let (nl, nr) = biquad.process_sample(l, r);
                l = nl;
                r = nr;
            }
        }

        (l, r)
    }

    pub fn reset_state(&mut self) {
        for (_, biquad) in &mut self.filters {
            biquad.reset_state();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parametric_filter_type_parsing() {
        let band_lpq = ParametricBandConfig {
            id: "1".into(),
            enabled: true,
            filter_type: "LPQ".into(),
            freq: 1000.0,
            gain: 0.0,
            q: 0.707,
        };
        assert_eq!(band_lpq.parsed_filter_type(), FilterType::LP);

        let band_hpq = ParametricBandConfig {
            id: "2".into(),
            enabled: true,
            filter_type: "HPQ".into(),
            freq: 100.0,
            gain: 0.0,
            q: 0.707,
        };
        assert_eq!(band_hpq.parsed_filter_type(), FilterType::HP);
    }

    #[test]
    fn test_parametric_eq_flat_bypass() {
        let bands = vec![
            ParametricBandConfig {
                id: "1".into(),
                enabled: true,
                filter_type: "PK".into(),
                freq: 1000.0,
                gain: 0.0,
                q: 1.0,
            },
            ParametricBandConfig {
                id: "2".into(),
                enabled: false,
                filter_type: "PK".into(),
                freq: 2000.0,
                gain: 5.0,
                q: 1.0,
            },
        ];

        let mut eq = ParametricEqualizer::new(0.0, bands, 48000);
        let (out_l, out_r) = eq.process_sample(0.5, -0.5);
        assert!((out_l - 0.5).abs() < 1e-6);
        assert!((out_r - -0.5).abs() < 1e-6);
    }

    #[test]
    fn test_autoeq_truthear_gate_parametric_response() {
        let bands = vec![
            ParametricBandConfig { id: "1".into(), enabled: true, filter_type: "LSC".into(), freq: 105.0, gain: 0.1, q: 0.70 },
            ParametricBandConfig { id: "2".into(), enabled: true, filter_type: "PK".into(), freq: 9538.0, gain: 4.7, q: 0.99 },
            ParametricBandConfig { id: "3".into(), enabled: true, filter_type: "PK".into(), freq: 2074.0, gain: -1.3, q: 0.65 },
            ParametricBandConfig { id: "4".into(), enabled: true, filter_type: "PK".into(), freq: 196.0, gain: -1.1, q: 1.34 },
            ParametricBandConfig { id: "5".into(), enabled: true, filter_type: "PK".into(), freq: 698.0, gain: 1.2, q: 1.31 },
            ParametricBandConfig { id: "6".into(), enabled: true, filter_type: "HSC".into(), freq: 10000.0, gain: -2.1, q: 0.70 },
            ParametricBandConfig { id: "7".into(), enabled: true, filter_type: "PK".into(), freq: 72.0, gain: 0.8, q: 1.77 },
            ParametricBandConfig { id: "8".into(), enabled: true, filter_type: "PK".into(), freq: 4992.0, gain: 0.3, q: 2.04 },
            ParametricBandConfig { id: "9".into(), enabled: true, filter_type: "PK".into(), freq: 126.0, gain: -0.4, q: 2.34 },
            ParametricBandConfig { id: "10".into(), enabled: true, filter_type: "PK".into(), freq: 8647.0, gain: 1.3, q: 5.95 },
        ];

        let sample_rate = 48000;
        let preamp_db = -4.9;
        let mut eq = ParametricEqualizer::new(preamp_db, bands, sample_rate);

        // Compute impulse response for 4096 samples
        let n_samples = 4096;
        let mut ir = Vec::with_capacity(n_samples);
        for i in 0..n_samples {
            let input = if i == 0 { 1.0 } else { 0.0 };
            let (out_l, _) = eq.process_sample(input, input);
            ir.push(out_l);
        }

        // Discrete Fourier Transform helper at frequency f
        let dft_gain_db = |f: f32| -> f32 {
            let mut re = 0.0f64;
            let mut im = 0.0f64;
            let omega = 2.0 * std::f64::consts::PI * (f as f64) / (sample_rate as f64);
            for (n, &val) in ir.iter().enumerate() {
                let angle = omega * (n as f64);
                re += (val as f64) * angle.cos();
                im -= (val as f64) * angle.sin();
            }
            let mag = (re * re + im * im).sqrt();
            (20.0 * mag.log10()) as f32
        };

        // 1. Verify 1000 Hz reference: target is preamp (-4.9) + ~0.02 dB = -4.88 dB
        let gain_1k = dft_gain_db(1000.0);
        assert!((gain_1k - (-4.88)).abs() < 0.15, "Gain at 1kHz expected ~-4.88 dB, got {gain_1k} dB");

        // 2. Verify peak at 9538 Hz: filter boost is +4.05 dB, net gain = -4.9 + 4.05 = -0.85 dB
        let gain_peak = dft_gain_db(9538.0);
        assert!((gain_peak - (-0.85)).abs() < 0.2, "Gain at peak 9538 Hz expected ~-0.85 dB, got {gain_peak} dB");

        // 3. Verify maximum total gain never exceeds 0 dBFS (full headroom protection)
        assert!(gain_peak < 0.0, "AutoEq preamp must prevent clipping above 0 dBFS");

        // 4. Test sine wave processing at peak frequency (9538 Hz, 0 dBFS input)
        eq.reset_state();
        let mut max_peak = 0.0f32;
        for i in 0..1000 {
            let sine = (2.0 * std::f32::consts::PI * 9538.0 * (i as f32) / (sample_rate as f32)).sin();
            let (out_l, _) = eq.process_sample(sine, sine);
            if i > 200 { // after filter settles
                max_peak = max_peak.max(out_l.abs());
            }
        }
        // At -0.85 dBFS net gain, peak amplitude should be ~10^(-0.85/20) = 0.907 < 1.0 (no clipping!)
        assert!(max_peak < 0.98, "Output peak with full-scale sine must not clip: peak was {max_peak}");
        assert!(max_peak > 0.85, "Output peak must match expected boost: peak was {max_peak}");
    }

    #[test]
    fn test_parametric_zero_db_ls_hs_pk_strictly_unity() {
        let bands = vec![
            ParametricBandConfig { id: "1".into(), enabled: true, filter_type: "LS".into(), freq: 80.0, gain: 0.0, q: 0.71 },
            ParametricBandConfig { id: "2".into(), enabled: true, filter_type: "PK".into(), freq: 1000.0, gain: 0.0, q: 1.41 },
            ParametricBandConfig { id: "3".into(), enabled: true, filter_type: "HS".into(), freq: 10000.0, gain: 0.0, q: 0.71 },
        ];
        let mut eq = ParametricEqualizer::new(0.0, bands, 48000);
        for i in 0..256 {
            let sample = ((i as f32) * 0.13).sin() * 0.7;
            let (out_l, out_r) = eq.process_sample(sample, -sample);
            assert!((out_l - sample).abs() < 1e-6);
            assert!((out_r - (-sample)).abs() < 1e-6);
        }
    }
}

