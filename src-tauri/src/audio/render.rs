//! Offline (non-realtime) rendering: decode a whole track through the same
//! decode -> resample -> DSP pipeline the live engine uses (`engine.rs`),
//! streaming the result out via a callback instead of feeding a cpal ring
//! buffer. Used by the converter's "apply DSP on export" path.
//!
//! Deliberately callback-based rather than returning a `Vec<f32>` of the
//! whole track — a 10-minute track at 96 kHz stereo f32 is ~460 MB, and the
//! caller (piping into an ffmpeg encoder's stdin) can consume each chunk as
//! it's produced.

use std::path::Path;

use super::decode;
use super::dsp::replaygain::TrackLoudness;
use super::dsp::{DspChainProcessor, DspItemConfig};
use super::resample::StreamResampler;

pub struct RenderOptions {
    /// Output sample rate — the caller resolves "native rate" vs an
    /// explicit target beforehand (e.g. via `ffmpeg::fast_audio_info`), since
    /// a downstream ffmpeg encoder consuming this as a raw PCM pipe needs to
    /// know the rate before the first byte arrives.
    pub target_rate: u32,
    pub chain: Vec<DspItemConfig>,
    pub loudness: Option<TrackLoudness>,
    /// Uses `decode::open_low_priority` (IDLE OS priority) — appropriate for
    /// a background batch export, same as the ReplayGain scanner.
    pub low_priority: bool,
}

/// Renders `path` through decode -> resample -> DSP, calling `on_pcm` with
/// each chunk of interleaved f32 STEREO samples at `opts.target_rate`.
/// Returning `Err` from `on_pcm` aborts the render immediately (used for
/// cancellation and downstream I/O errors) and is propagated back out.
pub fn render_track<F>(path: &Path, opts: &RenderOptions, mut on_pcm: F) -> Result<(), String>
where
    F: FnMut(&[f32]) -> Result<(), String>,
{
    let mut opened = if opts.low_priority {
        decode::open_low_priority(path)?
    } else {
        decode::open(path)?
    };

    let target_rate = opts.target_rate.max(8000);
    let mut resampler = StreamResampler::new(opened.sample_rate, target_rate, opened.channels);
    let mut dsp_chain = DspChainProcessor::new(target_rate);
    dsp_chain.set_chain(opts.chain.clone(), target_rate);
    dsp_chain.set_track_loudness(opts.loudness);

    loop {
        match decode::next_samples(&mut opened)? {
            Some(raw) => {
                let mut out = resampler.process(&raw);
                if !out.is_empty() {
                    dsp_chain.process_interleaved(&mut out, target_rate);
                    on_pcm(&out)?;
                }
            }
            None => break,
        }
    }

    // Flush the resampler's trailing partial chunk through the DSP chain too
    // — otherwise the last ~1024 input frames of every export are silently
    // dropped (or, for a limiter, left unprocessed) instead of just delayed.
    let mut tail = resampler.flush();
    if !tail.is_empty() {
        dsp_chain.process_interleaved(&mut tail, target_rate);
        on_pcm(&tail)?;
    }

    Ok(())
}
