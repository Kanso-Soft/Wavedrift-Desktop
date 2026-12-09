//! Freeverb-style algorithmic reverb for the "Convolver" catalog entry's
//! named hall presets. Deliberately NOT true convolution against a sampled
//! impulse response: a 2-4 second hall tail is 100k-400k taps at typical
//! rates, which is real-time-expensive to convolve, ships no IR assets, and
//! has no licensing question. This is O(1) per sample and zero-latency.

/// Lowpass-feedback comb filter — the resonant "size" of the room.
struct Comb {
    buffer: Vec<f32>,
    idx: usize,
    filter_store: f32,
    feedback: f32,
    damp1: f32,
    damp2: f32,
}

impl Comb {
    fn new(delay_samples: usize) -> Self {
        Self {
            buffer: vec![0.0; delay_samples.max(1)],
            idx: 0,
            filter_store: 0.0,
            feedback: 0.5,
            damp1: 0.5,
            damp2: 0.5,
        }
    }

    fn set_params(&mut self, feedback: f32, damping: f32) {
        self.feedback = feedback;
        self.damp1 = damping;
        self.damp2 = 1.0 - damping;
    }

    #[inline(always)]
    fn process(&mut self, input: f32) -> f32 {
        let output = self.buffer[self.idx];
        let mut fs = output * self.damp2 + self.filter_store * self.damp1;
        if fs.abs() < 1.0e-25 || !fs.is_finite() {
            fs = 0.0;
        }
        self.filter_store = fs;
        let next = input + fs * self.feedback;
        self.buffer[self.idx] = if next.abs() < 1.0e-25 || !next.is_finite() { 0.0 } else { next };
        self.idx = (self.idx + 1) % self.buffer.len();
        output
    }

    fn reset(&mut self) {
        self.buffer.iter_mut().for_each(|s| *s = 0.0);
        self.filter_store = 0.0;
    }
}

/// Diffusing allpass filter — smears the comb output into a smooth tail
/// instead of an audibly metallic set of discrete echoes.
struct Allpass {
    buffer: Vec<f32>,
    idx: usize,
}

impl Allpass {
    const FEEDBACK: f32 = 0.5;

    fn new(delay_samples: usize) -> Self {
        Self { buffer: vec![0.0; delay_samples.max(1)], idx: 0 }
    }

    #[inline(always)]
    fn process(&mut self, input: f32) -> f32 {
        let buffered = self.buffer[self.idx];
        let output = buffered - input;
        self.buffer[self.idx] = input + buffered * Self::FEEDBACK;
        self.idx = (self.idx + 1) % self.buffer.len();
        output
    }

    fn reset(&mut self) {
        self.buffer.iter_mut().for_each(|s| *s = 0.0);
    }
}

const COMB_DELAYS_MS: [f32; 8] = [
    1116.0 / 44100.0 * 1000.0,
    1188.0 / 44100.0 * 1000.0,
    1277.0 / 44100.0 * 1000.0,
    1356.0 / 44100.0 * 1000.0,
    1422.0 / 44100.0 * 1000.0,
    1491.0 / 44100.0 * 1000.0,
    1557.0 / 44100.0 * 1000.0,
    1617.0 / 44100.0 * 1000.0,
];
const ALLPASS_DELAYS_MS: [f32; 4] = [
    556.0 / 44100.0 * 1000.0,
    441.0 / 44100.0 * 1000.0,
    341.0 / 44100.0 * 1000.0,
    225.0 / 44100.0 * 1000.0,
];
/// Right channel's combs are offset a couple dozen samples (@44.1kHz) from
/// the left's so the two channels' tails decorrelate into a stereo spread
/// instead of a mono reverb duplicated on both speakers.
const STEREO_SPREAD_MS: f32 = 23.0 / 44100.0 * 1000.0;

struct Channel {
    combs: Vec<Comb>,
    allpasses: Vec<Allpass>,
}

impl Channel {
    fn new(sample_rate: u32, spread_ms: f32) -> Self {
        let combs = COMB_DELAYS_MS
            .iter()
            .map(|&ms| Comb::new(ms_to_samples(ms + spread_ms, sample_rate)))
            .collect();
        let allpasses = ALLPASS_DELAYS_MS
            .iter()
            .map(|&ms| Allpass::new(ms_to_samples(ms + spread_ms, sample_rate)))
            .collect();
        Self { combs, allpasses }
    }

    fn set_params(&mut self, feedback: f32, damping: f32) {
        for c in &mut self.combs {
            c.set_params(feedback, damping);
        }
    }

    #[inline(always)]
    fn process(&mut self, input: f32) -> f32 {
        let mut out = 0.0;
        for c in &mut self.combs {
            out += c.process(input);
        }
        for a in &mut self.allpasses {
            out = a.process(out);
        }
        out
    }

    fn reset(&mut self) {
        self.combs.iter_mut().for_each(Comb::reset);
        self.allpasses.iter_mut().for_each(Allpass::reset);
    }
}

fn ms_to_samples(ms: f32, sample_rate: u32) -> usize {
    ((ms / 1000.0) * sample_rate as f32).round().max(1.0) as usize
}

pub struct Reverb {
    left: Channel,
    right: Channel,
    dry: f32,
    wet: f32,
    width: f32,
}

impl Reverb {
    /// `room_size`/`damping` in 0.0..=1.0, `dry_wet` in 0.0..=100.0 (%),
    /// `stereo_width` in 0.0..=1.0 (applied to the wet signal only, via
    /// mid/side scaling, so it never narrows the dry source image).
    pub fn new(room_size: f32, damping: f32, dry_wet: f32, stereo_width: f32, sample_rate: u32) -> Self {
        let mut r = Self {
            left: Channel::new(sample_rate, 0.0),
            right: Channel::new(sample_rate, STEREO_SPREAD_MS),
            dry: 1.0,
            wet: 0.0,
            width: stereo_width.clamp(0.0, 1.0),
        };
        r.set_room(room_size, damping);
        r.set_mix(dry_wet);
        r
    }

    pub fn set_room(&mut self, room_size: f32, damping: f32) {
        // Freeverb's original constants: feedback stays comfortably under 1
        // across the whole room_size range so the combs can never diverge.
        let feedback = (room_size.clamp(0.0, 1.0) * 0.28 + 0.7).min(0.98);
        let damp = damping.clamp(0.0, 1.0) * 0.4;
        self.left.set_params(feedback, damp);
        self.right.set_params(feedback, damp);
    }

    pub fn set_mix(&mut self, dry_wet_percent: f32) {
        let wet = (dry_wet_percent.clamp(0.0, 100.0)) / 100.0;
        self.wet = wet;
        self.dry = 1.0 - wet;
    }

    pub fn update_sample_rate(&mut self, sample_rate: u32) {
        let (feedback, damp) = {
            // Re-derive from whatever the first comb currently holds rather
            // than requiring the caller to re-pass room/damping — cheap and
            // keeps the public API to just `update_sample_rate`.
            let c = &self.left.combs[0];
            (c.feedback, c.damp1)
        };
        self.left = Channel::new(sample_rate, 0.0);
        self.right = Channel::new(sample_rate, STEREO_SPREAD_MS);
        self.left.set_params(feedback, damp);
        self.right.set_params(feedback, damp);
    }

    pub fn reset_state(&mut self) {
        self.left.reset();
        self.right.reset();
    }

    #[inline(always)]
    pub fn process_sample(&mut self, l: f32, r: f32) -> (f32, f32) {
        // A bank of 8 near-unity-feedback combs summed together has a
        // resonant gain of roughly 1/(1-feedback) — tens of times unity at
        // the room-size range this stage allows. `FIXED_GAIN` here and
        // `OUTPUT_SCALE` below are Freeverb's own constants for exactly this
        // reason: scale the combs' input down before they can ring up, then
        // scale the (already-attenuated) wet tail back up so a normal
        // transient-rich track still gets an audible reverb, while sustained
        // near-resonant content can't run away past the chain's safety clamp.
        const FIXED_GAIN: f32 = 0.015;
        const OUTPUT_SCALE: f32 = 3.0;

        let mono_in = (l + r) * 0.5 * FIXED_GAIN;
        let wet_l = self.left.process(mono_in);
        let wet_r = self.right.process(mono_in);

        // Mid/side width control on the wet signal only.
        let mid = (wet_l + wet_r) * 0.5;
        let side = (wet_l - wet_r) * 0.5 * self.width;
        let wet_l = (mid + side) * OUTPUT_SCALE;
        let wet_r = (mid - side) * OUTPUT_SCALE;

        (l * self.dry + wet_l * self.wet, r * self.dry + wet_r * self.wet)
    }
}

/// Named presets for the `"convolver"` catalog entry's `impulse` param.
pub fn preset_room_damping(name: &str) -> (f32, f32) {
    match name {
        "small_room" => (0.45, 0.6),
        "cathedral" => (0.92, 0.25),
        _ => (0.72, 0.4), // "studio_hall" and any unrecognized name
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dry_only_mix_passes_signal_through_unchanged() {
        let mut rv = Reverb::new(0.72, 0.4, 0.0, 1.0, 48000);
        let (l, r) = rv.process_sample(0.5, -0.3);
        assert!((l - 0.5).abs() < 1e-6);
        assert!((r - (-0.3)).abs() < 1e-6);
    }

    #[test]
    fn impulse_produces_a_decaying_tail_not_silence() {
        let mut rv = Reverb::new(0.72, 0.4, 100.0, 1.0, 48000);
        let (l0, _) = rv.process_sample(1.0, 1.0);
        let mut later_energy = 0.0f32;
        for _ in 0..4000 {
            let (l, r) = rv.process_sample(0.0, 0.0);
            later_energy += l.abs() + r.abs();
            assert!(l.is_finite() && r.is_finite());
        }
        assert!(later_energy > 0.01, "expected an audible decaying tail after the impulse, first sample was {l0}");
    }

    #[test]
    fn stays_stable_and_bounded_under_sustained_input() {
        let mut rv = Reverb::new(0.98, 0.1, 80.0, 1.0, 48000);
        let mut max_out = 0.0f32;
        for i in 0..48000 {
            let v = if i % 2 == 0 { 0.8 } else { -0.8 };
            let (l, r) = rv.process_sample(v, v);
            max_out = max_out.max(l.abs()).max(r.abs());
            assert!(l.is_finite() && r.is_finite());
        }
        // Deliberately adversarial input (an endless full-scale square wave,
        // not real program material) — the point of this test is "stays
        // finite and bounded", not "stays under unity"; the DSP chain's own
        // terminal `clamp(-1.0, 1.0)` in `process_interleaved` is what
        // actually protects the output for pathological sustained content.
        assert!(max_out < 6.0, "reverb tail should stay bounded even at max room size, got {max_out}");
    }
}
