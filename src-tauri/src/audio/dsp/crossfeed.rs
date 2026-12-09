//! Bauer stereophonic headphone crossfeed processor.

pub struct Crossfeed {
    cutoff_hz: f32,
    feed_level_db: f32,
    alpha: f32,
    direct_gain: f32,
    cross_gain: f32,
    lp_l: f32,
    lp_r: f32,
    sample_rate: u32,
}

impl Crossfeed {
    pub fn new(cutoff_hz: f32, feed_level_db: f32, sample_rate: u32) -> Self {
        let mut cf = Self {
            cutoff_hz,
            feed_level_db,
            alpha: 0.0,
            direct_gain: 1.0,
            cross_gain: 0.0,
            lp_l: 0.0,
            lp_r: 0.0,
            sample_rate: 0,
        };
        cf.update_sample_rate(sample_rate);
        cf
    }

    pub fn update_sample_rate(&mut self, sample_rate: u32) {
        self.sample_rate = sample_rate.max(8000);
        let sr = self.sample_rate as f64;
        let fc = (self.cutoff_hz as f64).clamp(200.0, 2000.0);
        // Matched-Z one-pole lowpass gives an exact -3.01 dB corner at fc
        let rc = 1.0 / (2.0 * std::f64::consts::PI * fc);
        self.alpha = (1.0 - (-1.0 / (rc * sr)).exp()) as f32;

        // Preserve unity mono DC sum (direct + cross = 1.0) while honoring
        // exact cross/direct attenuation = 10^(feed_level_db / 20).
        let cross_linear = 10.0f32.powf(self.feed_level_db.clamp(-24.0, 0.0) / 20.0);
        self.direct_gain = 1.0 / (1.0 + cross_linear);
        self.cross_gain = cross_linear * self.direct_gain;
    }

    pub fn reset_state(&mut self) {
        self.lp_l = 0.0;
        self.lp_r = 0.0;
    }

    #[inline(always)]
    pub fn process_sample(&mut self, l: f32, r: f32) -> (f32, f32) {
        self.lp_l += self.alpha * (l - self.lp_l);
        self.lp_r += self.alpha * (r - self.lp_r);

        if self.lp_l.abs() < 1e-25 { self.lp_l = 0.0; }
        if self.lp_r.abs() < 1e-25 { self.lp_r = 0.0; }

        let out_l = self.direct_gain * l + self.cross_gain * self.lp_r;
        let out_r = self.direct_gain * r + self.cross_gain * self.lp_l;

        (out_l, out_r)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_crossfeed_unity_mono_dc_and_exact_feed_ratio() {
        let mut cf = Crossfeed::new(700.0, -4.5, 48000);
        // Mono DC signal (L=R=1.0) must never exceed 1.0 (0.00 dB unity)
        let mut out_l = 0.0f32;
        let mut out_r = 0.0f32;
        for _ in 0..2000 {
            (out_l, out_r) = cf.process_sample(1.0, 1.0);
        }
        assert!((out_l - 1.0).abs() < 1e-4, "Mono DC gain must be unity (1.0), got {out_l}");
        assert!((out_r - 1.0).abs() < 1e-4, "Mono DC gain must be unity (1.0), got {out_r}");

        // Hard-panned left signal (L=1.0, R=0.0): cross/direct DC ratio must be exact -4.5 dB
        cf.reset_state();
        for _ in 0..2000 {
            (out_l, out_r) = cf.process_sample(1.0, 0.0);
        }
        let ratio_db = 20.0 * (out_r / out_l).log10();
        assert!((ratio_db - (-4.5)).abs() < 0.05, "Cross/Direct ratio expected -4.5 dB, got {ratio_db}");
    }
}
