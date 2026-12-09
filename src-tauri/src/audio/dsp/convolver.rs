//! Partitioned Overlap-Save FFT Convolver for Wavedrift.
//!
//! Features:
//! - Uniform Partitioned Overlap-Save (FDL) with zero allocations during steady-state processing.
//! - Equalizer APO `GraphicEQ` synthesis: transforms arbitrary (freq, gain) points into a
//!   mathematically exact Minimum-Phase FIR filter via real cepstral analysis (IFFT -> window -> FFT -> exp -> IFFT).
//! - Equalizer APO `Convolution: "path.wav"` impulse response file loading (16/24/32-bit PCM & Float32).
//! - Automatic sample rate conversion via Rubato when impulse file sample rate != engine sample rate.
//! - Peak Stabilization (Auto-Gain Headroom mode, like MConvolutionEZ): analyzes peak frequency response
//!   and automatically drops overall gain by -(peak + 0.1 dB) if boost > 0 dBFS to guarantee zero clipping.

use std::fs::File;
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::Arc;

use rubato::{Resampler, SincFixedIn, SincInterpolationParameters, SincInterpolationType, WindowFunction};
use rustfft::{num_complex::Complex32, Fft, FftPlanner};

pub const BLOCK_SIZE: usize = 512;
pub const FFT_SIZE: usize = BLOCK_SIZE * 2; // 1024

/// A high-performance stereo partitioned FFT convolver.
pub struct Convolver {
    // Impulse partitions in frequency domain: K partitions, each of size FFT_SIZE
    h_freq_l: Vec<Vec<Complex32>>,
    h_freq_r: Vec<Vec<Complex32>>,
    k_partitions: usize,

    // Cyclic history of past K input frequency blocks
    x_hist_l: Vec<Vec<Complex32>>,
    x_hist_r: Vec<Vec<Complex32>>,
    hist_cursor: usize,

    // Overlap-save input memory (previous block of size BLOCK_SIZE)
    prev_in_l: Vec<f32>,
    prev_in_r: Vec<f32>,

    // Reusable FFT & IFFT executors
    fft: Arc<dyn Fft<f32>>,
    ifft: Arc<dyn Fft<f32>>,

    // Scratch buffers for zero-allocation processing
    fft_scratch_fwd: Vec<Complex32>,
    fft_scratch_inv: Vec<Complex32>,
    time_scratch_l: Vec<Complex32>,
    time_scratch_r: Vec<Complex32>,
    accum_freq_l: Vec<Complex32>,
    accum_freq_r: Vec<Complex32>,

    // Interleaved sample FIFO to handle arbitrary chunk sizes in process_interleaved
    in_fifo_l: Vec<f32>,
    in_fifo_r: Vec<f32>,
    out_fifo_l: Vec<f32>,
    out_fifo_r: Vec<f32>,

    // Configuration parameters
    dry_wet: f32, // 0.0 (all dry) to 1.0 (all wet / pure EQ)
    #[allow(dead_code)]
    measured_peak_db: f32,
    #[allow(dead_code)]
    stabilization_gain_db: f32,
}

impl Convolver {
    /// Creates a Convolver from raw stereo impulse response slices.
    pub fn new(
        ir_left: &[f32],
        ir_right: &[f32],
        dry_wet: f32,
        gain_db: f32,
        normalize_peaks: bool,
        sample_rate: u32,
    ) -> Self {
        let mut planner = FftPlanner::<f32>::new();
        let fft = planner.plan_fft_forward(FFT_SIZE);
        let ifft = planner.plan_fft_inverse(FFT_SIZE);

        let ir_len = ir_left.len().max(ir_right.len()).max(1);
        let k_partitions = ((ir_len + BLOCK_SIZE - 1) / BLOCK_SIZE).max(1);

        // Analyze peak response across spectrum if peak stabilization is enabled
        let (measured_peak_db, stabilization_gain_db, peak_scale) = if normalize_peaks {
            let peak_l = measure_peak_response_db(ir_left, sample_rate);
            let peak_r = measure_peak_response_db(ir_right, sample_rate);
            let max_peak = peak_l.max(peak_r);
            if max_peak > 0.0 {
                let stab_db = -(max_peak + 0.1);
                (max_peak, stab_db, 10.0f32.powf(stab_db / 20.0))
            } else {
                (max_peak, 0.0, 1.0)
            }
        } else {
            (0.0, 0.0, 1.0)
        };

        let gain_linear = 10.0f32.powf(gain_db / 20.0) * peak_scale;

        // Partition the impulse responses into K blocks of size BLOCK_SIZE, zero-padded to FFT_SIZE
        let mut h_freq_l = Vec::with_capacity(k_partitions);
        let mut h_freq_r = Vec::with_capacity(k_partitions);

        let mut temp_buf = vec![Complex32::default(); FFT_SIZE];
        let fwd_scratch_len = fft.get_inplace_scratch_len();
        let inv_scratch_len = ifft.get_inplace_scratch_len();
        let mut fwd_scratch = vec![Complex32::default(); fwd_scratch_len];

        for k in 0..k_partitions {
            // Left partition
            temp_buf.fill(Complex32::default());
            let start = k * BLOCK_SIZE;
            let end = (start + BLOCK_SIZE).min(ir_left.len());
            if start < ir_left.len() {
                for (i, &s) in ir_left[start..end].iter().enumerate() {
                    temp_buf[i] = Complex32::new(s * gain_linear, 0.0);
                }
            }
            fft.process_with_scratch(&mut temp_buf, &mut fwd_scratch);
            h_freq_l.push(temp_buf.clone());

            // Right partition
            temp_buf.fill(Complex32::default());
            let end_r = (start + BLOCK_SIZE).min(ir_right.len());
            if start < ir_right.len() {
                for (i, &s) in ir_right[start..end_r].iter().enumerate() {
                    temp_buf[i] = Complex32::new(s * gain_linear, 0.0);
                }
            }
            fft.process_with_scratch(&mut temp_buf, &mut fwd_scratch);
            h_freq_r.push(temp_buf.clone());
        }

        // Initialize cyclic history of K frequency blocks with zeros
        let x_hist_l = vec![vec![Complex32::default(); FFT_SIZE]; k_partitions];
        let x_hist_r = vec![vec![Complex32::default(); FFT_SIZE]; k_partitions];

        Self {
            h_freq_l,
            h_freq_r,
            k_partitions,
            x_hist_l,
            x_hist_r,
            hist_cursor: 0,
            prev_in_l: vec![0.0; BLOCK_SIZE],
            prev_in_r: vec![0.0; BLOCK_SIZE],
            fft,
            ifft,
            fft_scratch_fwd: vec![Complex32::default(); fwd_scratch_len],
            fft_scratch_inv: vec![Complex32::default(); inv_scratch_len],
            time_scratch_l: vec![Complex32::default(); FFT_SIZE],
            time_scratch_r: vec![Complex32::default(); FFT_SIZE],
            accum_freq_l: vec![Complex32::default(); FFT_SIZE],
            accum_freq_r: vec![Complex32::default(); FFT_SIZE],
            in_fifo_l: Vec::with_capacity(BLOCK_SIZE * 4),
            in_fifo_r: Vec::with_capacity(BLOCK_SIZE * 4),
            out_fifo_l: Vec::with_capacity(BLOCK_SIZE * 4),
            out_fifo_r: Vec::with_capacity(BLOCK_SIZE * 4),
            dry_wet: dry_wet.clamp(0.0, 1.0),
            measured_peak_db,
            stabilization_gain_db,
        }
    }

    /// Creates a Convolver by synthesizing a Minimum-Phase FIR filter from Equalizer APO GraphicEQ points.
    pub fn from_graphic_eq_curve(
        preamp_db: f32,
        freqs: &[f32],
        gains_db: &[f32],
        normalize_peaks: bool,
        sample_rate: u32,
    ) -> Result<Self, String> {
        if freqs.is_empty() || gains_db.is_empty() {
            return Err("GraphicEQ frequencies or gains list is empty".into());
        }

        let fir = synthesize_min_phase_fir(freqs, gains_db, preamp_db, sample_rate, 8192)?;
        // For EQ, dry_wet is 1.0 (100% wet)
        Ok(Self::new(&fir, &fir, 1.0, 0.0, normalize_peaks, sample_rate))
    }

    /// Creates a Convolver by loading an impulse response WAV/FLAC/audio file from disk.
    pub fn from_wav_path(
        path: &Path,
        dry_wet: f32,
        gain_db: f32,
        normalize_peaks: bool,
        sample_rate: u32,
    ) -> Result<Self, String> {
        let (raw_l, raw_r, file_sr, _peak_db) = decode_impulse_audio(path)?;

        let (ir_l, ir_r) = if file_sr != sample_rate {
            log::info!("Resampling IR from {file_sr} Hz to engine rate {sample_rate} Hz");
            let resampled_l = resample_audio(&raw_l, file_sr, sample_rate)?;
            let resampled_r = resample_audio(&raw_r, file_sr, sample_rate)?;
            (resampled_l, resampled_r)
        } else {
            (raw_l, raw_r)
        };

        Ok(Self::new(&ir_l, &ir_r, dry_wet, gain_db, normalize_peaks, sample_rate))
    }

    /// Peak gain in dB detected in the impulse response curve.
    #[allow(dead_code)]
    pub fn measured_peak_db(&self) -> f32 {
        self.measured_peak_db
    }

    /// Stabilization attenuation in dB applied if peak > 0 dBFS.
    #[allow(dead_code)]
    pub fn stabilization_gain_db(&self) -> f32 {
        self.stabilization_gain_db
    }

    /// Resets filter history and FIFOs to clean state without reallocating.
    pub fn reset_state(&mut self) {
        for p in &mut self.x_hist_l {
            p.fill(Complex32::default());
        }
        for p in &mut self.x_hist_r {
            p.fill(Complex32::default());
        }
        self.hist_cursor = 0;
        self.prev_in_l.fill(0.0);
        self.prev_in_r.fill(0.0);
        self.in_fifo_l.clear();
        self.in_fifo_r.clear();
        self.out_fifo_l.clear();
        self.out_fifo_r.clear();
    }

    /// Processes stereo interleaved audio samples in-place.
    /// Zero allocations in steady-state loop.
    #[inline]
    pub fn process_interleaved(&mut self, samples: &mut [f32]) {
        let n_frames = samples.len() / 2;
        if n_frames == 0 {
            return;
        }

        // 1. Push incoming frames to input FIFO
        for chunk in samples.chunks_exact(2) {
            self.in_fifo_l.push(chunk[0]);
            self.in_fifo_r.push(chunk[1]);
        }

        // 2. Process complete BLOCK_SIZE blocks while available
        while self.in_fifo_l.len() >= BLOCK_SIZE {
            self.process_one_block();
        }

        // 3. Pull required number of processed frames from output FIFO
        let available = self.out_fifo_l.len();
        if available >= n_frames {
            for (i, chunk) in samples.chunks_exact_mut(2).enumerate() {
                chunk[0] = self.out_fifo_l[i];
                chunk[1] = self.out_fifo_r[i];
            }
            self.out_fifo_l.drain(0..n_frames);
            self.out_fifo_r.drain(0..n_frames);
        } else {
            // Warm-up transient (first block delay): fill available and zero remainder
            for i in 0..available {
                samples[i * 2] = self.out_fifo_l[i];
                samples[i * 2 + 1] = self.out_fifo_r[i];
            }
            for i in available..n_frames {
                samples[i * 2] = 0.0;
                samples[i * 2 + 1] = 0.0;
            }
            self.out_fifo_l.clear();
            self.out_fifo_r.clear();
        }
    }

    /// Runs one uniform Overlap-Save partitioned block step of size BLOCK_SIZE.
    fn process_one_block(&mut self) {
        // A. Form FFT_SIZE input for left: [prev_in_l (BLOCK_SIZE), curr_in_l (BLOCK_SIZE)]
        for i in 0..BLOCK_SIZE {
            self.time_scratch_l[i] = Complex32::new(self.prev_in_l[i], 0.0);
            self.time_scratch_l[BLOCK_SIZE + i] = Complex32::new(self.in_fifo_l[i], 0.0);

            self.time_scratch_r[i] = Complex32::new(self.prev_in_r[i], 0.0);
            self.time_scratch_r[BLOCK_SIZE + i] = Complex32::new(self.in_fifo_r[i], 0.0);
        }

        // Update previous block memory
        self.prev_in_l.copy_from_slice(&self.in_fifo_l[0..BLOCK_SIZE]);
        self.prev_in_r.copy_from_slice(&self.in_fifo_r[0..BLOCK_SIZE]);
        self.in_fifo_l.drain(0..BLOCK_SIZE);
        self.in_fifo_r.drain(0..BLOCK_SIZE);

        // B. Forward FFT of input blocks
        self.fft.process_with_scratch(&mut self.time_scratch_l, &mut self.fft_scratch_fwd);
        self.fft.process_with_scratch(&mut self.time_scratch_r, &mut self.fft_scratch_fwd);

        // C. Store into cyclic input frequency history
        self.hist_cursor = (self.hist_cursor + self.k_partitions - 1) % self.k_partitions;
        self.x_hist_l[self.hist_cursor].copy_from_slice(&self.time_scratch_l);
        self.x_hist_r[self.hist_cursor].copy_from_slice(&self.time_scratch_r);

        // D. Frequency-domain multiply-accumulate across K partitions:
        // Y = sum_{k=0}^{K-1} X[(cursor + k) % K] * H[k]
        self.accum_freq_l.fill(Complex32::default());
        self.accum_freq_r.fill(Complex32::default());

        for k in 0..self.k_partitions {
            let x_idx = (self.hist_cursor + k) % self.k_partitions;
            let xl = &self.x_hist_l[x_idx];
            let xr = &self.x_hist_r[x_idx];
            let hl = &self.h_freq_l[k];
            let hr = &self.h_freq_r[k];

            for i in 0..FFT_SIZE {
                self.accum_freq_l[i] += xl[i] * hl[i];
                self.accum_freq_r[i] += xr[i] * hr[i];
            }
        }

        // E. Inverse FFT to time domain
        self.ifft.process_with_scratch(&mut self.accum_freq_l, &mut self.fft_scratch_inv);
        self.ifft.process_with_scratch(&mut self.accum_freq_r, &mut self.fft_scratch_inv);

        let norm = 1.0 / (FFT_SIZE as f32);
        let dry = 1.0 - self.dry_wet;
        let wet = self.dry_wet;

        // F. In Overlap-Save, the second half (indices BLOCK_SIZE..FFT_SIZE) is the exact linear convolution!
        for i in 0..BLOCK_SIZE {
            let conv_l = self.accum_freq_l[BLOCK_SIZE + i].re * norm;
            let conv_r = self.accum_freq_r[BLOCK_SIZE + i].re * norm;

            let in_l = self.prev_in_l[i];
            let in_r = self.prev_in_r[i];

            let out_l = in_l * dry + conv_l * wet;
            let out_r = in_r * dry + conv_r * wet;

            self.out_fifo_l.push(out_l);
            self.out_fifo_r.push(out_r);
        }
    }
}

/// Measures the maximum frequency-response gain in dB of an impulse response.
pub fn measure_peak_response_db(ir: &[f32], _sample_rate: u32) -> f32 {
    if ir.is_empty() {
        return 0.0;
    }
    let n_fft = ir.len().clamp(8192, 131072).next_power_of_two();
    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(n_fft);

    let mut buf = vec![Complex32::default(); n_fft];
    let copy_len = ir.len().min(n_fft);
    for i in 0..copy_len {
        buf[i] = Complex32::new(ir[i], 0.0);
    }

    fft.process(&mut buf);

    let mut max_mag_sq = 0.0f32;
    for c in &buf[0..n_fft / 2 + 1] {
        let mag_sq = c.norm_sqr();
        if mag_sq > max_mag_sq {
            max_mag_sq = mag_sq;
        }
    }

    if max_mag_sq > 0.0 {
        10.0 * max_mag_sq.log10()
    } else {
        0.0
    }
}

/// Synthesizes a Minimum-Phase FIR filter matching Equalizer APO GraphicEQ specification.
pub fn synthesize_min_phase_fir(
    freqs: &[f32],
    gains_db: &[f32],
    preamp_db: f32,
    sample_rate: u32,
    n_fft: usize,
) -> Result<Vec<f32>, String> {
    if freqs.len() < 2 || gains_db.len() < freqs.len() {
        return Err("At least 2 frequency points required for GraphicEQ".into());
    }

    // Ensure strictly ascending, finite, deduplicated frequency/gain pairs
    let mut pairs: Vec<(f32, f32)> = freqs
        .iter()
        .zip(gains_db.iter())
        .filter(|(&f, &g)| f.is_finite() && f > 0.0 && g.is_finite())
        .map(|(&f, &g)| (f, g))
        .collect();
    if pairs.len() < 2 {
        return Err("At least 2 valid positive GraphicEQ frequency points required".into());
    }
    pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut sorted_freqs: Vec<f32> = Vec::with_capacity(pairs.len());
    let mut sorted_gains: Vec<f32> = Vec::with_capacity(pairs.len());
    for (f, g) in pairs {
        if let Some(&last_f) = sorted_freqs.last() {
            if (f - last_f).abs() < 1e-4 {
                if let Some(last_g) = sorted_gains.last_mut() {
                    *last_g = g;
                }
                continue;
            }
        }
        sorted_freqs.push(f);
        sorted_gains.push(g);
    }
    if sorted_freqs.len() < 2 {
        return Err("At least 2 distinct GraphicEQ frequency points required".into());
    }

    let mut planner = FftPlanner::<f32>::new();
    let fft = planner.plan_fft_forward(n_fft);
    let ifft = planner.plan_fft_inverse(n_fft);

    let nyquist = sample_rate as f32 * 0.5;
    let n_half = n_fft / 2;

    let log_user_f: Vec<f32> = sorted_freqs.iter().map(|&f| f.max(1.0).ln()).collect();

    // 1. Interpolate magnitude curve at FFT frequency bins
    let mut full_log_mag = vec![Complex32::default(); n_fft];

    for k in 0..=n_half {
        let f = (k as f32) * (sample_rate as f32) / (n_fft as f32);
        let gain_db = if f <= sorted_freqs[0] {
            sorted_gains[0]
        } else if f >= sorted_freqs[sorted_freqs.len() - 1] || f >= nyquist {
            sorted_gains[sorted_gains.len() - 1]
        } else {
            let log_f = f.ln();
            let mut idx = 0;
            while idx + 1 < sorted_freqs.len() && sorted_freqs[idx + 1] < f {
                idx += 1;
            }
            let denom = (log_user_f[idx + 1] - log_user_f[idx]).max(1e-6);
            let t = (log_f - log_user_f[idx]) / denom;
            (1.0 - t) * sorted_gains[idx] + t * sorted_gains[idx + 1]
        };

        let total_gain_db = gain_db + preamp_db;
        let mag_linear = 10.0f32.powf(total_gain_db / 20.0).max(1e-12);
        let log_val = mag_linear.ln();

        full_log_mag[k] = Complex32::new(log_val, 0.0);
        if k > 0 && k < n_half {
            full_log_mag[n_fft - k] = Complex32::new(log_val, 0.0);
        }
    }

    // 2. IFFT to real cepstrum
    ifft.process(&mut full_log_mag);
    let inv_norm = 1.0 / (n_fft as f32);
    for c in &mut full_log_mag {
        *c *= inv_norm;
    }

    // 3. Minimum-phase causal folding window:
    // w[0] = 1, w[n] = 2 for 0 < n < N/2, w[N/2] = 1, w[n] = 0 for n > N/2
    for n in 1..n_half {
        full_log_mag[n] *= 2.0;
    }
    for n in (n_half + 1)..n_fft {
        full_log_mag[n] = Complex32::default();
    }

    // 4. FFT of causal cepstrum -> analytic complex cepstrum
    fft.process(&mut full_log_mag);

    // 5. Exponentiate: exp(re + j*im) = exp(re) * (cos(im) + j*sin(im))
    for c in &mut full_log_mag {
        let exp_r = c.re.exp();
        c.re = exp_r * c.im.cos();
        c.im = exp_r * c.im.sin();
    }

    // 6. IFFT back to time-domain minimum-phase impulse response
    ifft.process(&mut full_log_mag);

    let mut impulse: Vec<f32> = full_log_mag.iter().map(|c| c.re * inv_norm).collect();

    // 7. Window impulse tail (last 5%) to eliminate circular convolution edge artifacts
    let tail_len = n_fft / 20;
    let tail_start = n_fft - tail_len;
    for (i, s) in impulse[tail_start..n_fft].iter_mut().enumerate() {
        let t = (i as f32) / (tail_len as f32) * std::f32::consts::PI;
        let fade = 0.5 * (1.0 + t.cos());
        *s *= fade;
    }

    Ok(impulse)
}

/// Helper to load standard WAV files (16/24/32-bit PCM and 32-bit Float).
pub fn load_wav_file(path: &Path) -> Result<(Vec<f32>, Vec<f32>, u32), String> {
    let file = File::open(path).map_err(|e| format!("Cannot open WAV file: {e}"))?;
    let mut reader = BufReader::new(file);

    let mut riff_header = [0u8; 12];
    reader.read_exact(&mut riff_header).map_err(|e| format!("Invalid RIFF header: {e}"))?;

    if &riff_header[0..4] != b"RIFF" || &riff_header[8..12] != b"WAVE" {
        return Err("File is not a valid RIFF/WAVE file".into());
    }

    let mut channels = 0u16;
    let mut sample_rate = 0u32;
    let mut bits_per_sample = 0u16;
    let mut audio_format = 0u16;
    let mut raw_data: Option<Vec<u8>> = None;

    loop {
        let mut chunk_header = [0u8; 8];
        if reader.read_exact(&mut chunk_header).is_err() {
            break;
        }
        let chunk_id = &chunk_header[0..4];
        let chunk_size = u32::from_le_bytes([chunk_header[4], chunk_header[5], chunk_header[6], chunk_header[7]]) as usize;

        if chunk_id == b"fmt " {
            let mut fmt_buf = vec![0u8; chunk_size];
            reader.read_exact(&mut fmt_buf).map_err(|e| format!("Failed to read fmt chunk: {e}"))?;
            if fmt_buf.len() >= 16 {
                audio_format = u16::from_le_bytes([fmt_buf[0], fmt_buf[1]]);
                if audio_format == 0xFFFE && fmt_buf.len() >= 26 {
                    // WAVE_FORMAT_EXTENSIBLE: actual subformat tag lives at bytes 24..26
                    audio_format = u16::from_le_bytes([fmt_buf[24], fmt_buf[25]]);
                }
                channels = u16::from_le_bytes([fmt_buf[2], fmt_buf[3]]);
                sample_rate = u32::from_le_bytes([fmt_buf[4], fmt_buf[5], fmt_buf[6], fmt_buf[7]]);
                bits_per_sample = u16::from_le_bytes([fmt_buf[14], fmt_buf[15]]);
            }
        } else if chunk_id == b"data" {
            let mut data = vec![0u8; chunk_size];
            reader.read_exact(&mut data).map_err(|e| format!("Failed to read data chunk: {e}"))?;
            raw_data = Some(data);
            break;
        } else {
            // Skip unknown chunk (align to 2 bytes)
            let skip = (chunk_size + 1) & !1;
            reader.seek(SeekFrom::Current(skip as i64)).map_err(|e| format!("Failed to seek: {e}"))?;
        }
    }

    let data = raw_data.ok_or_else(|| "No 'data' chunk found in WAV file".to_string())?;
    if channels == 0 || sample_rate == 0 {
        return Err("Invalid WAV fmt chunk parameters".into());
    }

    let bytes_per_sample = (bits_per_sample / 8) as usize;
    if bytes_per_sample == 0 {
        return Err(format!("Unsupported bits per sample: {bits_per_sample}"));
    }

    let n_channels = channels as usize;
    let block_align = n_channels * bytes_per_sample;
    let num_frames = data.len() / block_align;

    let mut left = Vec::with_capacity(num_frames);
    let mut right = Vec::with_capacity(num_frames);

    let parse_sample = |bytes: &[u8]| -> f32 {
        match (audio_format, bits_per_sample) {
            (1, 16) => {
                let val = i16::from_le_bytes([bytes[0], bytes[1]]);
                val as f32 / 32768.0
            }
            (1, 24) => {
                let sign_ext = if (bytes[2] & 0x80) != 0 { 0xFF } else { 0x00 };
                let val = i32::from_le_bytes([bytes[0], bytes[1], bytes[2], sign_ext]);
                val as f32 / 8388608.0
            }
            (1, 32) => {
                let val = i32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
                val as f32 / 2147483648.0
            }
            (3, 32) => f32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]),
            _ => 0.0,
        }
    };

    for f in 0..num_frames {
        let frame_offset = f * block_align;
        let l_sample = parse_sample(&data[frame_offset..frame_offset + bytes_per_sample]);
        let r_sample = if n_channels > 1 {
            parse_sample(&data[frame_offset + bytes_per_sample..frame_offset + 2 * bytes_per_sample])
        } else {
            l_sample
        };
        left.push(l_sample);
        right.push(r_sample);
    }

    Ok((left, right, sample_rate))
}

/// Decodes an impulse response file (WAV, FLAC, AIFF, etc.) into stereo f32 slices + peak response dB.
pub fn decode_impulse_audio(path: &Path) -> Result<(Vec<f32>, Vec<f32>, u32, f32), String> {
    let (left, right, sr) = match load_wav_file(path) {
        Ok(res) if !res.0.is_empty() => res,
        _ => {
            let mut opened = crate::audio::decode::open_low_priority(path)?;
            let sr = opened.sample_rate.max(8000);
            let ch = opened.channels.max(1);
            // Bound IR memory to <= 30s so an accidentally picked track cannot OOM IPC
            let max_frames = (sr as usize).saturating_mul(30);
            let mut left = Vec::new();
            let mut right = Vec::new();
            while left.len() < max_frames {
                let Some(chunk) = crate::audio::decode::next_samples_chunk(&mut opened, 32768)? else {
                    break;
                };
                for frame in chunk.chunks(ch) {
                    if frame.is_empty() {
                        continue;
                    }
                    let l = frame[0];
                    let r = if ch > 1 && frame.len() > 1 { frame[1] } else { l };
                    left.push(l);
                    right.push(r);
                    if left.len() >= max_frames {
                        break;
                    }
                }
            }
            if left.is_empty() {
                return Err(crate::i18n::tr3(
                    "Impulse file contains no audio samples",
                    "Файл імпульсу не містить аудіосемплів",
                    "Файл импульса не содержит аудиосэмплов",
                )
                .into());
            }
            (left, right, sr)
        }
    };
    let peak_db = measure_peak_response_db(&left, sr).max(measure_peak_response_db(&right, sr));
    Ok((left, right, sr, peak_db))
}

/// Resamples mono audio using Rubato Sinc interpolation.
pub fn resample_audio(samples: &[f32], from_sr: u32, to_sr: u32) -> Result<Vec<f32>, String> {
    if from_sr == to_sr || samples.is_empty() {
        return Ok(samples.to_vec());
    }

    let params = SincInterpolationParameters {
        sinc_len: 256,
        f_cutoff: 0.95,
        interpolation: SincInterpolationType::Linear,
        oversampling_factor: 256,
        window: WindowFunction::BlackmanHarris2,
    };

    let mut resampler = SincFixedIn::<f32>::new(
        to_sr as f64 / from_sr as f64,
        2.0,
        params,
        samples.len(),
        1,
    ).map_err(|e| format!("Failed to create resampler: {e}"))?;

    let in_waves = vec![samples.to_vec()];
    let resampled = resampler.process(&in_waves, None).map_err(|e| format!("Resampling error: {e}"))?;

    Ok(resampled.into_iter().next().unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fir_graphic_eq_synthesis_accuracy() {
        // Truthear Gate GraphicEQ points
        let freqs = vec![20.0, 50.0, 100.0, 200.0, 1000.0, 5000.0, 9538.0, 15000.0];
        let gains = vec![-5.4, -4.4, -4.85, -5.71, -4.78, -3.92, 4.05, -5.08];
        let sr = 48000;

        let mut conv = Convolver::from_graphic_eq_curve(0.0, &freqs, &gains, false, sr).unwrap();

        // Feed impulse: frame 0 is 1.0, frames 1..4095 are 0.0
        let n_samples = 4096;
        let mut ir = vec![0.0f32; n_samples * 2];
        ir[0] = 1.0;
        ir[1] = 1.0;

        conv.process_interleaved(&mut ir);

        // Compute discrete Fourier transform at check frequencies
        let dft_gain_db = |f: f32| -> f32 {
            let mut re = 0.0f64;
            let mut im = 0.0f64;
            let omega = 2.0 * std::f64::consts::PI * (f as f64) / (sr as f64);
            for n in 0..n_samples {
                let val = ir[n * 2] as f64;
                let angle = omega * (n as f64);
                re += val * angle.cos();
                im -= val * angle.sin();
            }
            let mag = (re * re + im * im).sqrt();
            (20.0 * mag.log10()) as f32
        };

        // Check key frequencies: FIR error must be < 0.35 dB (compared to -20.4 dB bug before!)
        for (i, &f) in freqs.iter().enumerate() {
            let actual = dft_gain_db(f);
            let expected = gains[i];
            assert!(
                (actual - expected).abs() < 0.35,
                "Frequency {f} Hz error too large: expected {expected} dB, got {actual} dB"
            );
        }
    }

    #[test]
    fn test_peak_stabilization_headroom() {
        // Curve with +12 dB boost at 1 kHz
        let freqs = vec![100.0, 1000.0, 10000.0];
        let gains = vec![0.0, 12.0, 0.0];
        let sr = 48000;

        // With peak stabilization enabled
        let mut conv_stabilized = Convolver::from_graphic_eq_curve(0.0, &freqs, &gains, true, sr).unwrap();
        assert!(conv_stabilized.measured_peak_db() > 11.5, "Peak detection failed");
        assert!(conv_stabilized.stabilization_gain_db() < -11.5, "Stabilization attenuation not applied");

        // Feed full-scale sine wave at 1 kHz (0 dBFS input)
        let mut sine_buf = vec![0.0f32; 2048 * 2];
        for i in 0..2048 {
            let val = (2.0 * std::f32::consts::PI * 1000.0 * (i as f32) / (sr as f32)).sin();
            sine_buf[i * 2] = val;
            sine_buf[i * 2 + 1] = val;
        }

        conv_stabilized.process_interleaved(&mut sine_buf);

        // Peak output MUST NOT exceed 1.0 (no digital clipping!)
        let mut max_out = 0.0f32;
        for &s in &sine_buf[512 * 2..] {
            max_out = max_out.max(s.abs());
        }

        assert!(
            max_out <= 0.99,
            "Stabilized output must not exceed 0 dBFS, max was {max_out}"
        );
    }
}
