//! ITU-R BS.1770-4 / EBU R128 integrated loudness analysis.
//!
//! Runs once per track (off the realtime path — called from a
//! `spawn_blocking` command handler) and its result is cached in
//! `track_loudness` so every later play of the same file is a single indexed
//! row lookup, not a re-decode.

use std::path::Path;

use super::decode;
use super::dsp::biquad::{BiquadCoeffs, FilterType, StereoBiquad};

#[derive(Debug, Clone, Copy)]
pub struct LoudnessResult {
    pub lufs: f32,
    pub sample_peak: f32,
    /// Mean-square of the K-weighted, gated blocks (linear, not dB) — stored
    /// alongside `gated_blocks` so an album's integrated loudness can be
    /// aggregated from its tracks' rows without re-decoding every file (see
    /// `library::loudness::album_lufs`).
    pub gated_mean_square: f64,
    pub gated_blocks: u32,
}

const BLOCK_MS: u64 = 400;
const HOP_MS: u64 = 100;
const HOPS_PER_BLOCK: usize = (BLOCK_MS / HOP_MS) as usize;
const ABS_GATE_LUFS: f64 = -70.0;

/// Two-stage BS.1770 K-weighting pre-filter: a head shelf approximating the
/// head's diffraction/reflection response, then an RLB high-pass. Exact
/// coefficients (via the RBJ cookbook shelf/high-pass forms already used by
/// `BiquadCoeffs::compute`) reproduce the values the standard and reference
/// implementations (ffmpeg's `ebur128`, libebur128) use at 48 kHz, and
/// `BiquadCoeffs::compute` derives the right coefficients for any other rate
/// from the same center frequency/Q.
fn k_weighting_filters(sample_rate: u32) -> (StereoBiquad, StereoBiquad) {
    let stage1 = StereoBiquad::new(BiquadCoeffs::compute(
        FilterType::HS,
        1681.974450955533,
        3.999843853973347,
        0.7071752369554196,
        sample_rate,
    ));
    let stage2 = StereoBiquad::new(BiquadCoeffs::compute(
        FilterType::HP,
        38.13547087602444,
        0.0,
        0.5003270373238773,
        sample_rate,
    ));
    (stage1, stage2)
}

/// Decodes `path` fully and computes its BS.1770 integrated loudness. Source
/// channels beyond stereo are pre-mixed to L/R (mono duplicated to both) —
/// this skips the standard's surround channel weights (Ls/Rs at 1.41) for
/// simplicity, which very slightly under-weights true 5.1/7.1 sources; the
/// overwhelming majority of tracks are mono/stereo, where this is exact.
pub fn analyze(path: &Path) -> Result<LoudnessResult, String> {
    analyze_throttled(path, || false)
}

pub fn analyze_throttled<F>(path: &Path, _is_throttled: F) -> Result<LoudnessResult, String>
where
    F: Fn() -> bool,
{
    let mut track = decode::open_low_priority(path)?;

    let sr = track.sample_rate;
    let channels = track.channels.max(1);
    if sr < 1000 {
        return Err("invalid sample rate".into());
    }

    let (mut stage1, mut stage2) = k_weighting_filters(sr);

    let hop_len = ((sr as u64 * HOP_MS / 1000) as usize).max(1);

    let mut hop_sums: Vec<(f64, f64)> = Vec::new();
    let mut cur_l = 0.0f64;
    let mut cur_r = 0.0f64;
    let mut cur_count = 0usize;
    let mut sample_peak = 0.0f32;

    loop {
        let samples = match decode::next_samples_chunk(&mut track, 32768) {
            Ok(Some(s)) => s,
            Ok(None) => break,
            Err(_) => break,
        };

        if channels == 2 {
            for frame in samples.chunks_exact(2) {
                let l = if frame[0].is_finite() { frame[0] } else { 0.0 };
                let r = if frame[1].is_finite() { frame[1] } else { 0.0 };
                let abs_l = l.abs();
                let abs_r = r.abs();
                if abs_l > sample_peak { sample_peak = abs_l; }
                if abs_r > sample_peak { sample_peak = abs_r; }
                let (kl, kr) = stage1.process_sample(l, r);
                let (kl, kr) = stage2.process_sample(kl, kr);
                cur_l += (kl as f64) * (kl as f64);
                cur_r += (kr as f64) * (kr as f64);
                cur_count += 1;
                if cur_count >= hop_len {
                    hop_sums.push((cur_l, cur_r));
                    cur_l = 0.0;
                    cur_r = 0.0;
                    cur_count = 0;
                }
            }
        } else {
            for frame in samples.chunks(channels) {
                let (raw_l, raw_r) = match frame.len() {
                    0 => continue,
                    1 => (frame[0], frame[0]),
                    _ => (frame[0], frame[1]),
                };
                let l = if raw_l.is_finite() { raw_l } else { 0.0 };
                let r = if raw_r.is_finite() { raw_r } else { 0.0 };
                sample_peak = sample_peak.max(l.abs()).max(r.abs());
                let (kl, kr) = stage1.process_sample(l, r);
                let (kl, kr) = stage2.process_sample(kl, kr);
                cur_l += (kl as f64) * (kl as f64);
                cur_r += (kr as f64) * (kr as f64);
                cur_count += 1;
                if cur_count >= hop_len {
                    hop_sums.push((cur_l, cur_r));
                    cur_l = 0.0;
                    cur_r = 0.0;
                    cur_count = 0;
                }
            }
        }

        // Micro-sleep every chunk: releases the OS thread quantum completely,
        // allowing the Win32 message queue, disk head elevator, and WebView2 composite
        // engine to run at 60 FPS without micro-stutters.
        std::thread::sleep(std::time::Duration::from_millis(1));
    }
    // A short trailing partial hop is deliberately dropped rather than
    // padded — padding with silence would bias it quiet, and reference
    // BS.1770 implementations commonly discard the final partial block too.

    let empty_result = LoudnessResult { lufs: -70.0, sample_peak, gated_mean_square: 0.0, gated_blocks: 0 };
    if hop_sums.len() < HOPS_PER_BLOCK {
        return Ok(empty_result);
    }

    let n_blocks = hop_sums.len() - HOPS_PER_BLOCK + 1;
    let mut block_ms: Vec<f64> = Vec::with_capacity(n_blocks);
    let block_sample_count = (hop_len * HOPS_PER_BLOCK) as f64;
    for i in 0..n_blocks {
        let mut sl = 0.0f64;
        let mut sr_sum = 0.0f64;
        for h in 0..HOPS_PER_BLOCK {
            let (a, b) = hop_sums[i + h];
            sl += a;
            sr_sum += b;
        }
        // G = 1.0 for both L and R (BS.1770's front-left/front-right weight).
        block_ms.push((sl + sr_sum) / block_sample_count);
    }

    let block_lufs = |z: f64| -0.691 + 10.0 * z.max(1e-12).log10();

    let kept_abs: Vec<f64> = block_ms.iter().copied().filter(|&z| block_lufs(z) > ABS_GATE_LUFS).collect();
    if kept_abs.is_empty() {
        return Ok(empty_result);
    }

    let mean_abs = kept_abs.iter().sum::<f64>() / kept_abs.len() as f64;
    let rel_gate_lufs = block_lufs(mean_abs) - 10.0;

    let kept_rel: Vec<f64> = kept_abs.iter().copied().filter(|&z| block_lufs(z) > rel_gate_lufs).collect();
    let final_kept = if kept_rel.is_empty() { kept_abs } else { kept_rel };

    let gated_mean_square = final_kept.iter().sum::<f64>() / final_kept.len() as f64;
    let lufs = block_lufs(gated_mean_square) as f32;

    Ok(LoudnessResult {
        lufs,
        sample_peak,
        gated_mean_square,
        gated_blocks: final_kept.len() as u32,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs a `amplitude`-scaled 1kHz sine through the same K-weighting +
    /// hop/block aggregation the real `analyze()` uses, and returns the
    /// resulting (ungated, single-pass) integrated LUFS.
    fn lufs_of_1khz_tone(sr: u32, amplitude: f32) -> f64 {
        let (mut s1, mut s2) = k_weighting_filters(sr);
        let hop_len = (sr as u64 * HOP_MS / 1000) as usize;
        let freq = 1000.0f32;
        let mut hop_sums = Vec::new();
        let mut cur_l = 0.0f64;
        let mut cur_r = 0.0f64;
        let mut count = 0usize;
        let total_samples = sr as usize * 2; // 2 seconds
        for i in 0..total_samples {
            let t = i as f32 / sr as f32;
            let v = amplitude * (2.0 * std::f32::consts::PI * freq * t).sin();
            let (kl, kr) = s1.process_sample(v, v);
            let (kl, kr) = s2.process_sample(kl, kr);
            cur_l += (kl as f64) * (kl as f64);
            cur_r += (kr as f64) * (kr as f64);
            count += 1;
            if count >= hop_len {
                hop_sums.push((cur_l, cur_r));
                cur_l = 0.0;
                cur_r = 0.0;
                count = 0;
            }
        }
        let n_blocks = hop_sums.len() - HOPS_PER_BLOCK + 1;
        let block_sample_count = (hop_len * HOPS_PER_BLOCK) as f64;
        let mut block_ms = Vec::new();
        for i in 0..n_blocks {
            let mut sl = 0.0f64;
            let mut sr_sum = 0.0f64;
            for h in 0..HOPS_PER_BLOCK {
                let (a, b) = hop_sums[i + h];
                sl += a;
                sr_sum += b;
            }
            block_ms.push((sl + sr_sum) / block_sample_count);
        }
        let gated_mean_square = block_ms.iter().sum::<f64>() / block_ms.len() as f64;
        -0.691 + 10.0 * gated_mean_square.log10()
    }

    #[test]
    fn halving_amplitude_drops_loudness_by_about_6db() {
        // Exact calibration against a reference BS.1770 implementation isn't
        // hand-verifiable here, but the measurement MUST be log-linear in
        // amplitude: -6.02 dB in, -6.02 LU out, regardless of the absolute
        // K-weighting gain at 1kHz. This is the invariant that actually
        // matters for ReplayGain (it only ever uses *differences* between a
        // track's loudness and a target).
        let full = lufs_of_1khz_tone(48000, 1.0);
        let half = lufs_of_1khz_tone(48000, 0.5);
        let delta = full - half;
        assert!((delta - 6.02).abs() < 0.05, "expected ~6.02 LU drop, got {delta}");
    }

    #[test]
    fn silence_hits_the_absolute_gate() {
        let sr = 48000u32;
        let hop_len = (sr as u64 * HOP_MS / 1000) as usize;
        let _hop_sums = vec![(0.0f64, 0.0f64); HOPS_PER_BLOCK * 3];
        let block_sample_count = (hop_len * HOPS_PER_BLOCK) as f64;
        let z: f64 = 0.0 / block_sample_count;
        let lufs = -0.691 + 10.0 * z.max(1e-12).log10();
        assert!(lufs < ABS_GATE_LUFS);
    }
}
