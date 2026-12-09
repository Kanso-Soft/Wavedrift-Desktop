use std::cell::RefCell;
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::Arc;

use rustfft::{num_complex::Complex, Fft, FftPlanner};

// `compute_spectrum` runs on one dedicated ticker thread (see
// app::bridge::spawn_spectrum_ticker) at up to ~125Hz. Planning an 8192-point
// FFT (building the algorithm tree + twiddle table) costs more than actually
// running it, so re-planning from scratch every tick — as a fresh
// `FftPlanner` did — was the single biggest avoidable cost in this path.
// `thread_local!` is enough (no cross-thread sharing needed) and avoids a
// mutex on a path that's already trying to be cheap.
thread_local! {
    static FFT_CACHE: RefCell<Option<(usize, Arc<dyn Fft<f32>>)>> = const { RefCell::new(None) };
}

fn cached_fft(fft_len: usize) -> Arc<dyn Fft<f32>> {
    FFT_CACHE.with(|cell| {
        let mut cache = cell.borrow_mut();
        if let Some((len, fft)) = cache.as_ref() {
            if *len == fft_len {
                return fft.clone();
            }
        }
        let fft = FftPlanner::<f32>::new().plan_fft_forward(fft_len);
        *cache = Some((fft_len, fft.clone()));
        fft
    })
}

const CAP: usize = 8192;

/// A lock-free rolling window of recently-played mono samples, written one
/// atomic store per frame from the realtime cpal callback (no allocation,
/// no lock — the one hard rule of that callback, see output.rs). Reads are
/// deliberately not linearized against writes: `snapshot()` can catch the
/// ring mid-write and return a torn mix of old/new samples. That's fine
/// here — this feeds a cosmetic spectrum visualizer, not anything
/// correctness-sensitive, and a torn read is visually indistinguishable
/// from a slightly-earlier snapshot.
pub struct VizRing {
    buf: Vec<AtomicU32>,
    cursor: AtomicUsize,
}

impl VizRing {
    pub fn new() -> Self {
        Self { buf: (0..CAP).map(|_| AtomicU32::new(0)).collect(), cursor: AtomicUsize::new(0) }
    }

    #[inline]
    pub fn write(&self, sample: f32) {
        let idx = self.cursor.fetch_add(1, Ordering::Relaxed) % CAP;
        self.buf[idx].store(sample.to_bits(), Ordering::Relaxed);
    }

    /// Most-recent-last snapshot of the full ring, reordered from the
    /// current write cursor so callers don't need to know about wraparound.
    pub fn snapshot(&self) -> Vec<f32> {
        let cursor = self.cursor.load(Ordering::Relaxed) % CAP;
        let mut out = Vec::with_capacity(CAP);
        out.extend(self.buf[cursor..].iter().map(|a| f32::from_bits(a.load(Ordering::Relaxed))));
        out.extend(self.buf[..cursor].iter().map(|a| f32::from_bits(a.load(Ordering::Relaxed))));
        out
    }
}

impl Default for VizRing {
    fn default() -> Self {
        Self::new()
    }
}

/// FFT the most recent `fft_len` samples (Blackman-Harris windowed) and map the magnitude
/// spectrum to `n_bars` logarithmically spaced frequency bands from 20 Hz to 20,000 Hz.
///
/// Features:
/// - High-resolution FFT (up to 8192 points, 5.38 Hz bin resolution) prevents low bass smeared walls.
/// - Blackman-Harris 4-term window eliminates spectral leakage side lobes (-92 dB rejection).
/// - Exact log/dB-space interpolation for sub-bin narrow bands.
/// - Linear RMS power band aggregation for multi-bin high frequency bands (matching reference RTA analyzers, avoiding peak-spike high-frequency inflation).
/// - Calibrated -70 dBFS to 0 dBFS dynamic range mapped exactly to 0.0..1.0, matching the 7
///   grid intervals in the visualizer UI (0, -10, -20, -30, -40, -50, -60, -70 dB/FL).
pub fn compute_spectrum(samples: &[f32], n_bars: usize, sample_rate: u32, max_fft_len: usize) -> Vec<f32> {
    if samples.len() < 64 || n_bars == 0 {
        return vec![0.0; n_bars];
    }
    // Clamped to at least 2048 points so low bass frequencies (20-80 Hz) always have
    // adequate bin resolution instead of cloning a single DC-adjacent bin across 15 bars.
    let max_fft_len = if max_fft_len.is_power_of_two() && (2048..=CAP).contains(&max_fft_len) {
        max_fft_len
    } else {
        CAP
    };
    let fft_len = max_fft_len.min(samples.len().next_power_of_two().max(64));
    let start_idx = samples.len().saturating_sub(fft_len);
    let slice = &samples[start_idx..];

    // Remove DC (the slice's mean) before windowing. Even a tiny DC bias —
    // a limiter's internal state, float rounding, a genuinely present
    // near-zero-Hz offset — leaks into the low bins once windowed: the
    // Blackman-Harris main lobe is wide (~±4 bins), so DC energy doesn't
    // stay in bin 0, it smears into bins 1-4 too. Those are exactly the
    // bins every low-frequency bar (20-50 Hz) reads, so unremoved DC shows
    // up as a uniformly pinned-high "brick wall" across the bass bars
    // regardless of the track's actual bass content, not real bass energy.
    let mean: f32 = slice.iter().sum::<f32>() / slice.len() as f32;

    // Blackman-Harris 4-term window for ultra-clean bin isolation (-92 dB stopband)
    const A0: f32 = 0.35875;
    const A1: f32 = 0.48829;
    const A2: f32 = 0.14128;
    const A3: f32 = 0.01168;
    let inv_n = 2.0 * std::f32::consts::PI / (fft_len - 1) as f32;

    let mut buf: Vec<Complex<f32>> = slice
        .iter()
        .enumerate()
        .map(|(i, &s)| {
            let theta = i as f32 * inv_n;
            let w = A0 - A1 * theta.cos() + A2 * (2.0 * theta).cos() - A3 * (3.0 * theta).cos();
            Complex { re: (s - mean) * w, im: 0.0 }
        })
        .collect();

    let fft = cached_fft(fft_len);
    fft.process(&mut buf);

    let half = fft_len / 2;
    let mags: Vec<f32> = buf[..half].iter().map(|c| c.norm()).collect();

    let mut bars = vec![0.0f32; n_bars];
    let f_min = 20.0f32;
    let f_max = 20000.0f32;
    // Guard against a not-yet-initialised/absurd rate rather than dividing by
    // ~0 and producing NaN bins.
    let rate = if sample_rate >= 8000 { sample_rate as f32 } else { 44100.0f32 };
    let bin_per_hz = fft_len as f32 / rate;

    let ratio_step = if n_bars > 1 {
        (f_max / f_min).powf(1.0 / (n_bars as f32 - 1.0))
    } else {
        1.0
    };
    let half_step = ratio_step.sqrt();

    // Blackman-Harris coherent gain is fft_len * A0 / 2.0
    let full_scale = (fft_len as f32 * A0) * 0.5;
    let db_bins: Vec<f32> = mags
        .iter()
        .map(|&m| {
            let norm = m / full_scale;
            (20.0 * (norm + 1e-5).log10()).max(-100.0)
        })
        .collect();

    for (k, item) in bars.iter_mut().enumerate() {
        let f_k = if n_bars > 1 {
            f_min * ratio_step.powi(k as i32)
        } else {
            1000.0
        };

        let f_lo = f_k / half_step;
        let f_hi = f_k * half_step;

        let b_k = (f_k * bin_per_hz).clamp(1.0, (half - 1) as f32);
        let b_lo = (f_lo * bin_per_hz).clamp(1.0, (half - 1) as f32);
        let b_hi = (f_hi * bin_per_hz).clamp(1.0, (half - 1) as f32);

        let raw_db = if (b_hi - b_lo) <= 1.2 {
            // Sub-bin log/dB-space interpolation for narrow low-frequency bands
            let i0 = (b_k.floor() as usize).max(1).min(half - 2);
            let i1 = i0 + 1;
            let frac = (b_k - i0 as f32).clamp(0.0, 1.0);
            db_bins[i0] * (1.0 - frac) + db_bins[i1] * frac
        } else {
            // Multi-bin bands: take the peak bin magnitude in the band (standard FFT spectrum analyzer behavior).
            // This ensures a 0 dBFS tone at 10 kHz has the exact same visual calibration as a 0 dBFS tone at 100 Hz,
            // eliminating the artificial +20..+25 dB high-frequency inflation caused by summing hundreds of bins.
            let lo = (b_lo.floor() as usize).max(1).min(half - 1);
            let hi = (b_hi.ceil() as usize).max(lo + 1).min(half);
            let slice = &mags[lo..hi];
            let peak_norm = slice.iter().cloned().fold(0.0f32, f32::max) / full_scale;
            (20.0 * (peak_norm + 1e-5).log10()).max(-100.0)
        };

        // Calibrated 70 dBFS dynamic range (0 dBFS down to -70 dBFS / FL).
        // Matches the 7 equal visual grid intervals in `Visualizer.tsx`
        // (0 dB, -10 dB, -20 dB, -30 dB, -40 dB, -50 dB, -60 dB, FL).
        let val = (raw_db + 70.0) / 70.0;
        *item = val.clamp(0.0, 1.0);
    }

    bars
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ring_snapshot_has_expected_length_and_wraps() {
        let ring = VizRing::new();
        for i in 0..CAP + 10 {
            ring.write(i as f32);
        }
        assert_eq!(ring.snapshot().len(), CAP);
    }

    #[test]
    fn spectrum_output_length_matches_requested_bars() {
        let samples: Vec<f32> = (0..4096).map(|i| (i as f32 * 0.1).sin()).collect();
        for &bands in &[10, 20, 40, 80, 160] {
            let bars = compute_spectrum(&samples, bands, 44100, 8192);
            assert_eq!(bars.len(), bands);
            assert!(bars.iter().all(|&b| (0.0..=1.0).contains(&b)));
        }
    }

    #[test]
    fn spectrum_on_silence_is_near_zero() {
        let samples = vec![0.0f32; 4096];
        let bars = compute_spectrum(&samples, 80, 44100, 8192);
        assert!(bars.iter().all(|&b| b < 0.01));
    }

    #[test]
    fn spectrum_handles_too_few_samples_without_panicking() {
        let bars = compute_spectrum(&[0.1, 0.2, 0.3], 80, 44100, 8192);
        assert_eq!(bars, vec![0.0; 80]);
    }

    #[test]
    fn spectrum_low_frequencies_are_not_flat_clones() {
        // 55 Hz sine wave at 44100 Hz
        let freq = 55.0f32;
        let samples: Vec<f32> = (0..4096)
            .map(|i| (2.0 * std::f32::consts::PI * freq * i as f32 / 44100.0).sin())
            .collect();
        let bars = compute_spectrum(&samples, 80, 44100, 8192);
        // The bars should vary across adjacent low bands, not be a flat step of identical numbers
        let diffs: Vec<f32> = bars[0..10].windows(2).map(|w| (w[1] - w[0]).abs()).collect();
        assert!(diffs.iter().any(|&d| d > 0.001), "Low frequency bars must not be identical clones");
    }

    #[test]
    fn test_analyze_selectah() {
        let path = std::path::Path::new(r"E:\Users\Ampere\Music\8Er$\Singles\8Er$ - Selectah.mp3");
        if !path.exists() {
            return;
        }
        let mut track = match crate::audio::decode::open(path) {
            Ok(t) => t,
            Err(e) => {
                println!("failed to open: {e}");
                return;
            }
        };
        let _ = crate::audio::decode::seek(&mut track, 58000);
        let mut mono_samples = Vec::new();
        while mono_samples.len() < 8192 {
            let samples = match crate::audio::decode::next_samples(&mut track) {
                Ok(Some(s)) => s,
                _ => break,
            };
            for frame in samples.chunks(track.channels) {
                let mono = if frame.len() >= 2 {
                    (frame[0] + frame[1]) * 0.5
                } else {
                    frame[0]
                };
                mono_samples.push(mono);
            }
        }
        println!("Decoded {} samples at 58s", mono_samples.len());
        let bars = compute_spectrum(&mono_samples[..8192], 80, track.sample_rate, 8192);
        for (i, &b) in bars.iter().enumerate() {
            let f = 20.0 * (20000.0 / 20.0f32).powf(i as f32 / 79.0);
            println!("bar {:2}: {:6.1} Hz -> val={:.3}", i, f, b);
        }
    }
}
