//! Channel manipulation and routing DSP stages for Wavedrift.

/// Converts a mono signal into a duo-channel (stereo 2.0) stream
/// with adjustable panning, level gain, and optional psychoacoustic
/// Haas widening for natural stereo perception of mono recordings.
pub struct MonoToStereo {
    pub pan: f32,          // -1.0 (Left) to +1.0 (Right), 0.0 = Center
    pub width: f32,        // 0.0 = clean dual mono, 1.0 = Haas stereo spread
    pub gain_linear: f32,  // linear gain
    delay_buffer: Vec<f32>,
    delay_idx: usize,
    delay_len: usize,
}

impl MonoToStereo {
    pub fn new(pan: f32, width: f32, gain_db: f32, sample_rate: u32) -> Self {
        // ~12 ms delay for Haas psychoacoustic effect
        let delay_ms = 12.0f32;
        let delay_len = ((sample_rate as f32 * (delay_ms / 1000.0)) as usize).max(64);
        let gain_linear = 10.0f32.powf(gain_db / 20.0);

        Self {
            pan: pan.clamp(-1.0, 1.0),
            width: width.clamp(0.0, 1.5),
            gain_linear,
            delay_buffer: vec![0.0; delay_len],
            delay_idx: 0,
            delay_len,
        }
    }

    #[inline(always)]
    pub fn process_sample(&mut self, l: f32, r: f32) -> (f32, f32) {
        // Compute the mono core: average of incoming channels
        let mono = (l + r) * 0.5;

        // Equal-power/linear panning
        let p = self.pan;
        let left_pan = if p <= 0.0 { 1.0 } else { 1.0 - p };
        let right_pan = if p >= 0.0 { 1.0 } else { 1.0 + p };

        let base_l = mono * left_pan * self.gain_linear;
        let base_r = mono * right_pan * self.gain_linear;

        if self.width > 0.01 {
            let delayed = self.delay_buffer[self.delay_idx];
            self.delay_buffer[self.delay_idx] = mono;
            self.delay_idx = (self.delay_idx + 1) % self.delay_len;

            // Haas stereo spread: difference component between direct and delayed
            let spread = (mono - delayed) * 0.5 * self.width * self.gain_linear;
            (base_l + spread, base_r - spread)
        } else {
            (base_l, base_r)
        }
    }

    pub fn reset_state(&mut self) {
        self.delay_buffer.fill(0.0);
        self.delay_idx = 0;
    }

    pub fn update_sample_rate(&mut self, sample_rate: u32) {
        let delay_len = ((sample_rate as f32 * (12.0 / 1000.0)) as usize).max(64);
        if self.delay_len != delay_len {
            self.delay_len = delay_len;
            self.delay_buffer = vec![0.0; delay_len];
            self.delay_idx = 0;
        }
    }
}

/// Collapses multi-channel or stereo audio into a balanced mono signal.
pub struct DownmixMono {
    pub mode: String,      // "sum" (L+R), "left", "right", "diff" (L-R)
    pub gain_linear: f32,  // linear attenuation (e.g. -3 dB = 0.7071)
}

impl DownmixMono {
    pub fn new(mode: &str, sum_gain_db: f32) -> Self {
        let gain_linear = 10.0f32.powf(sum_gain_db / 20.0);
        Self {
            mode: mode.to_string(),
            gain_linear,
        }
    }

    #[inline(always)]
    pub fn process_sample(&mut self, l: f32, r: f32) -> (f32, f32) {
        let m = match self.mode.as_str() {
            "left" => l * self.gain_linear,
            "right" => r * self.gain_linear,
            "diff" => (l - r) * 0.5 * self.gain_linear,
            _ => (l + r) * 0.5 * self.gain_linear, // default "sum"
        };
        // Output as duo-channel (identical on both speakers)
        (m, m)
    }

    pub fn reset_state(&mut self) {}
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_mono_to_stereo_clean_duplication() {
        let mut m2s = MonoToStereo::new(0.0, 0.0, 0.0, 48000);
        let (l, r) = m2s.process_sample(0.8, 0.8);
        assert!((l - 0.8).abs() < 1e-4);
        assert!((r - 0.8).abs() < 1e-4);
    }

    #[test]
    fn test_mono_to_stereo_panning() {
        let mut m2s = MonoToStereo::new(-1.0, 0.0, 0.0, 48000); // Full left
        let (l, r) = m2s.process_sample(1.0, 1.0);
        assert!((l - 1.0).abs() < 1e-4);
        assert!(r.abs() < 1e-4);

        let mut m2s_right = MonoToStereo::new(1.0, 0.0, 0.0, 48000); // Full right
        let (l2, r2) = m2s_right.process_sample(1.0, 1.0);
        assert!(l2.abs() < 1e-4);
        assert!((r2 - 1.0).abs() < 1e-4);
    }

    #[test]
    fn test_downmix_mono_sum() {
        let mut dm = DownmixMono::new("sum", 0.0);
        let (l, r) = dm.process_sample(1.0, 0.5);
        assert!((l - 0.75).abs() < 1e-4);
        assert!((r - 0.75).abs() < 1e-4);
    }

    #[test]
    fn test_downmix_mono_left_right() {
        let mut dm_l = DownmixMono::new("left", 0.0);
        let (l, r) = dm_l.process_sample(0.9, 0.1);
        assert!((l - 0.9).abs() < 1e-4);
        assert!((r - 0.9).abs() < 1e-4);
    }
}
