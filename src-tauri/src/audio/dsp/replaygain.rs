//! ReplayGain 2.0 playback stage — applies a fixed linear gain computed from
//! a track's (or its album's) pre-analyzed BS.1770 integrated loudness (see
//! `audio::loudness::analyze`), ramped smoothly rather than stepped so a
//! live param change or mid-track chain rebuild never clicks.

use super::limiter::{LimiterConfig, PeakLimiter};

/// What `audio::loudness::analyze` produced for the currently playing track
/// (and, when available, its album) — handed to the engine by the command
/// layer once analysis completes; see `PlayerCommand::SetTrackLoudness`.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct TrackLoudness {
    pub track_lufs: f32,
    pub album_lufs: Option<f32>,
    pub peak: f32,
}

pub struct ReplayGainStage {
    mode_album: bool,
    target_lufs: f32,
    preamp_db: f32,
    prevent_clipping: bool,
    loudness: Option<TrackLoudness>,
    target_gain: f32,
    current_gain: f32,
    ramp_coeff: f32,
    limiter: PeakLimiter,
}

/// ~20ms one-pole ramp time constant, independent of sample rate.
fn ramp_coeff_for(sample_rate: u32) -> f32 {
    let sr = sample_rate.max(8000) as f32;
    (-1.0 / (0.020 * sr)).exp()
}

impl ReplayGainStage {
    pub fn new(mode_album: bool, target_lufs: f32, preamp_db: f32, prevent_clipping: bool, sample_rate: u32) -> Self {
        let limiter_cfg = LimiterConfig {
            enabled: prevent_clipping,
            threshold_db: -0.2,
            release_ms: 80.0,
            hard_clip: false,
        };
        let mut stage = Self {
            mode_album,
            target_lufs,
            preamp_db,
            prevent_clipping,
            loudness: None,
            target_gain: 1.0,
            current_gain: 1.0,
            ramp_coeff: ramp_coeff_for(sample_rate),
            limiter: PeakLimiter::new(limiter_cfg, sample_rate),
        };
        stage.recompute_target();
        stage
    }

    /// Called once per track (including "no data yet" as `None`, which
    /// resolves to a neutral `preamp_db`-only gain rather than silence).
    pub fn set_loudness(&mut self, loudness: Option<TrackLoudness>) {
        let had_loudness = self.loudness.is_some();
        self.loudness = loudness;
        self.recompute_target();
        if !had_loudness && loudness.is_some() {
            // First time loudness is provided for this track: snap immediately so
            // playback doesn't ramp slowly from preamp/old track gain.
            self.current_gain = self.target_gain;
        }
    }

    fn recompute_target(&mut self) {
        let gain_db = match self.loudness {
            None => self.preamp_db,
            Some(l) => {
                let lufs = if self.mode_album {
                    l.album_lufs.unwrap_or(l.track_lufs)
                } else {
                    l.track_lufs
                };
                if !lufs.is_finite() {
                    self.preamp_db
                } else {
                    let gain_db = (self.target_lufs - lufs) as f32 + self.preamp_db;
                    // When `prevent_clipping` is enabled, `self.limiter` (2.5ms lookahead,
                    // -0.2 dBFS threshold with soft-knee saturation) handles peak protection
                    // dynamically without flat-pinning upward Target LUFS / +Preamp changes
                    // to `headroom_db` across entire peak-normalized tracks.
                    let _ = &l.peak;
                    gain_db
                }
            }
        };
        let gain_db = if gain_db.is_finite() {
            gain_db.clamp(-30.0, 15.0)
        } else {
            0.0
        };
        self.target_gain = 10.0f32.powf(gain_db / 20.0);
    }

    pub fn update_sample_rate(&mut self, sample_rate: u32) {
        self.ramp_coeff = ramp_coeff_for(sample_rate);
        self.limiter.update_sample_rate(sample_rate);
    }

    /// Snaps straight to the target gain (no audible ramp-in) — called on
    /// track change so the very first sample of a new track already has the
    /// right level instead of ramping up from the previous track's gain.
    pub fn reset_state(&mut self) {
        self.current_gain = self.target_gain;
        self.limiter.reset_state();
    }

    #[inline(always)]
    pub fn process_sample(&mut self, mut l: f32, mut r: f32) -> (f32, f32) {
        if self.loudness.is_none() {
            return (l, r);
        }
        self.current_gain = self.ramp_coeff * self.current_gain + (1.0 - self.ramp_coeff) * self.target_gain;
        l *= self.current_gain;
        r *= self.current_gain;
        if self.prevent_clipping {
            self.limiter.process_sample(l, r)
        } else {
            (l, r)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_loudness_data_bypasses_replaygain() {
        let mut stage = ReplayGainStage::new(false, -18.0, 6.0, false, 48000);
        stage.reset_state();
        let (l, r) = stage.process_sample(0.1, -0.2);
        assert!((l - 0.1).abs() < 1e-6);
        assert!((r - -0.2).abs() < 1e-6);
    }

    #[test]
    fn loud_track_is_turned_down_toward_target() {
        let mut stage = ReplayGainStage::new(false, -18.0, 0.0, false, 48000);
        stage.set_loudness(Some(TrackLoudness { track_lufs: -9.0, album_lufs: None, peak: 0.98 }));
        stage.reset_state();
        let (l, _r) = stage.process_sample(1.0, 1.0);
        // -18 - (-9) = -9 dB of gain reduction
        let expected = 10f32.powf(-9.0 / 20.0);
        assert!((l - expected).abs() < 1e-3, "expected ~{expected}, got {l}");
    }

    #[test]
    fn prevent_clipping_never_exceeds_unity() {
        let mut stage = ReplayGainStage::new(false, -8.0, 0.0, true, 48000);
        // A quiet track being boosted a lot toward a loud target, at a very
        // hot peak — clipping prevention must still hold the output <= ~1.0.
        stage.set_loudness(Some(TrackLoudness { track_lufs: -30.0, album_lufs: None, peak: 0.99 }));
        stage.reset_state();
        let mut max_out = 0.0f32;
        for _ in 0..2000 {
            let (l, r) = stage.process_sample(0.99, -0.99);
            max_out = max_out.max(l.abs()).max(r.abs());
        }
        assert!(max_out <= 1.01, "max output {max_out} exceeded safe ceiling");
    }

    #[test]
    fn target_lufs_and_preamp_remain_effective_with_true_peak_guard() {
        let loudness = TrackLoudness {
            track_lufs: -20.0,
            album_lufs: Some(-16.0),
            peak: 0.99,
        };
        let mut s23 = ReplayGainStage::new(false, -23.0, 0.0, true, 48000);
        s23.set_loudness(Some(loudness));
        let mut s14 = ReplayGainStage::new(false, -14.0, 0.0, true, 48000);
        s14.set_loudness(Some(loudness));
        let mut s14_boost = ReplayGainStage::new(false, -14.0, 6.0, true, 48000);
        s14_boost.set_loudness(Some(loudness));

        // Feed a modest RMS sample so the limiter isn't engaged — target LUFS &
        // preamp differences must remain cleanly audible despite peak = 0.99.
        let mut out23 = 0.0f32;
        let mut out14 = 0.0f32;
        let mut out14_boost = 0.0f32;
        for _ in 0..256 {
            out23 = s23.process_sample(0.05, 0.05).0;
            out14 = s14.process_sample(0.05, 0.05).0;
            out14_boost = s14_boost.process_sample(0.05, 0.05).0;
        }
        assert!(out14 > out23 * 2.5, "expected -14 LUFS ({out14}) >> -23 LUFS ({out23})");
        assert!(out14_boost > out14 * 1.8, "expected +6 dB preamp ({out14_boost}) > flat ({out14})");
    }

    #[test]
    fn album_mode_uses_album_lufs_when_available() {
        let mut album_stage = ReplayGainStage::new(true, -18.0, 0.0, false, 48000);
        album_stage.set_loudness(Some(TrackLoudness {
            track_lufs: -12.0,
            album_lufs: Some(-18.0),
            peak: 0.8,
        }));
        let (l, _) = album_stage.process_sample(0.5, 0.5);
        assert!((l - 0.5).abs() < 1e-4, "album -18 LUFS at -18 target should yield unity gain, got {l}");
    }
}
