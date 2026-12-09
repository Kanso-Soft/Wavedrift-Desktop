use rubato::{FftFixedIn, Resampler};

/// Converts interleaved f32 audio at `in_rate`/`in_channels` into interleaved
/// f32 stereo at `out_rate`. Mono input is duplicated to both output
/// channels; anything beyond stereo is downmixed by averaging.
pub struct StreamResampler {
    inner: Option<FftFixedIn<f32>>,
    in_channels: usize,
    chunk_size: usize,
    input_buf: Vec<Vec<f32>>, // per-channel planar scratch, len == chunk_size
    fill: usize,
}

impl StreamResampler {
    pub fn new(in_rate: u32, out_rate: u32, in_channels: usize) -> Self {
        let chunk_size = 1024;
        let inner = if in_rate == out_rate {
            None
        } else {
            Some(
                FftFixedIn::<f32>::new(in_rate as usize, out_rate as usize, chunk_size, 2, 2)
                    .expect("resampler init"),
            )
        };
        Self {
            inner,
            in_channels: in_channels.max(1),
            chunk_size,
            input_buf: vec![Vec::with_capacity(chunk_size); 2],
            fill: 0,
        }
    }

    fn to_stereo_planar(&self, interleaved: &[f32]) -> (Vec<f32>, Vec<f32>) {
        let ch = self.in_channels;
        let frames = interleaved.len() / ch;
        let mut l = Vec::with_capacity(frames);
        let mut r = Vec::with_capacity(frames);
        for f in 0..frames {
            let base = f * ch;
            match ch {
                1 => {
                    let v = interleaved[base];
                    l.push(v);
                    r.push(v);
                }
                2 => {
                    l.push(interleaved[base]);
                    r.push(interleaved[base + 1]);
                }
                6.. => {
                    // 5.1 / 7.1 Surround downmix (ITU-R BS.775-1):
                    // FL=0, FR=1, FC=2, LFE=3, BL=4, BR=5 (+ optional SL=6, SR=7)
                    let fl = interleaved[base];
                    let fr = interleaved[base + 1];
                    let fc = interleaved[base + 2];
                    let lfe = interleaved[base + 3];
                    let bl = interleaved[base + 4];
                    let br = interleaved[base + 5];
                    let sl = if ch >= 8 { interleaved[base + 6] * 0.5 } else { 0.0 };
                    let sr = if ch >= 8 { interleaved[base + 7] * 0.5 } else { 0.0 };
                    let c_mix = fc * 0.7071;
                    let sur_l = bl * 0.7071 + sl;
                    let sur_r = br * 0.7071 + sr;
                    l.push((fl + c_mix + sur_l + lfe * 0.5) * 0.7071);
                    r.push((fr + c_mix + sur_r + lfe * 0.5) * 0.7071);
                }
                _ => {
                    l.push(interleaved[base]);
                    r.push(interleaved[base + 1]);
                }
            }
        }
        (l, r)
    }

    /// Feed interleaved input samples, get back interleaved stereo output at
    /// the target rate. Buffers partial chunks internally when resampling.
    pub fn process(&mut self, interleaved_in: &[f32]) -> Vec<f32> {
        let (l, r) = self.to_stereo_planar(interleaved_in);

        let Some(resampler) = self.inner.as_mut() else {
            // no resampling needed — just re-interleave to stereo
            let mut out = Vec::with_capacity(l.len() * 2);
            for i in 0..l.len() {
                out.push(l[i]);
                out.push(r[i]);
            }
            return out;
        };

        self.input_buf[0].extend_from_slice(&l);
        self.input_buf[1].extend_from_slice(&r);

        let mut out_interleaved = Vec::new();
        while self.input_buf[0].len() >= self.chunk_size {
            let chunk: Vec<Vec<f32>> = self
                .input_buf
                .iter()
                .map(|c| c[..self.chunk_size].to_vec())
                .collect();
            self.input_buf[0].drain(..self.chunk_size);
            self.input_buf[1].drain(..self.chunk_size);

            match resampler.process(&chunk, None) {
                Ok(out) => {
                    let frames = out[0].len();
                    for i in 0..frames {
                        out_interleaved.push(out[0][i]);
                        out_interleaved.push(out[1][i]);
                    }
                }
                Err(e) => log::warn!("resample error: {e}"),
            }
        }
        self.fill = self.input_buf[0].len();
        out_interleaved
    }

    /// Discards every sample still held inside the resampler and clears the
    /// FFT overlap state. Required on `Seek`: the engine's ring flush only
    /// drops what the *output* has buffered, so without this the up-to-1024
    /// pre-seek frames sitting in `input_buf` (plus `FftFixedIn`'s internal
    /// overlap history) get spliced onto the front of the post-seek audio.
    pub fn reset(&mut self) {
        self.input_buf[0].clear();
        self.input_buf[1].clear();
        self.fill = 0;
        if let Some(r) = self.inner.as_mut() {
            r.reset();
        }
    }

    /// Flushes any remaining partial chunk at the end of a track so no
    /// tail samples are left stuck in the resampler buffer.
    pub fn flush(&mut self) -> Vec<f32> {
        let Some(resampler) = self.inner.as_mut() else {
            return Vec::new();
        };
        if self.input_buf[0].is_empty() {
            return Vec::new();
        }
        let orig_len = self.input_buf[0].len();
        self.input_buf[0].resize(self.chunk_size, 0.0);
        self.input_buf[1].resize(self.chunk_size, 0.0);
        let chunk: Vec<Vec<f32>> = self
            .input_buf
            .iter()
            .map(|c| c[..self.chunk_size].to_vec())
            .collect();
        self.input_buf[0].clear();
        self.input_buf[1].clear();
        self.fill = 0;

        let mut out_interleaved = Vec::new();
        if let Ok(out) = resampler.process(&chunk, None) {
            // Only take proportional frames from the zero-padded output
            let total_out_frames = out[0].len();
            let valid_frames = (total_out_frames * orig_len) / self.chunk_size;
            for i in 0..valid_frames {
                out_interleaved.push(out[0][i]);
                out_interleaved.push(out[1][i]);
            }
        }
        out_interleaved
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_stream_resampler_identity() {
        let mut resampler = StreamResampler::new(48000, 48000, 2);
        let input = vec![0.5f32, -0.5f32, 0.25f32, -0.25f32];
        let out = resampler.process(&input);
        assert_eq!(out, input);
    }

    #[test]
    fn test_stream_resampler_441_to_48k_ratio() {
        let mut resampler = StreamResampler::new(44100, 48000, 2);
        // Feed 44100 stereo frames (1 second of audio)
        let frames = 44100;
        let mut input = Vec::with_capacity(frames * 2);
        for i in 0..frames {
            let t = (i as f32) / 44100.0;
            let val = (2.0 * std::f32::consts::PI * 1000.0 * t).sin();
            input.push(val);
            input.push(val);
        }

        let mut out = resampler.process(&input);
        let tail = resampler.flush();
        out.extend_from_slice(&tail);

        let out_frames = out.len() / 2;
        // Output should be ~48000 frames (within FFT filter delay margin of ~555 frames)
        let diff = (out_frames as i32 - 48000).abs();
        assert!(diff < 600, "Expected ~48000 frames, got {out_frames}");

        // Verify signal energy
        let energy: f32 = out.iter().map(|s| s * s).sum::<f32>() / (out.len() as f32);
        assert!(energy > 0.40 && energy < 0.60, "RMS energy preserved: {energy}");
    }

    #[test]
    fn test_stream_resampler_5_1_surround_downmix() {
        let mut resampler = StreamResampler::new(48000, 48000, 6);
        // 6 channels: FL=1.0, FR=0.0, FC=0.0, LFE=0.0, BL=0.0, BR=0.0
        let input = vec![1.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let out = resampler.process(&input);
        assert_eq!(out.len(), 2);
        assert!(out[0] > 0.65 && out[0] < 0.75, "FL downmix gain ~0.7071: got {}", out[0]);
        assert_eq!(out[1], 0.0);
    }
}
