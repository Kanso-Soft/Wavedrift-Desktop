use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Instant;
use tauri::{AppHandle, Emitter};

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;
#[cfg(windows)]
const BELOW_NORMAL_PRIORITY_CLASS: u32 = 0x00004000;

static CANCEL_REQUESTED: AtomicBool = AtomicBool::new(false);
static IS_RUNNING: AtomicBool = AtomicBool::new(false);
static CURRENT_PID: Mutex<Option<u32>> = Mutex::new(None);

/// Guarantees `IS_RUNNING` is cleared even if the conversion loop panics
/// partway through (a single malformed file/param combo used to brick the
/// converter permanently until app restart, since the plain `store(false)`
/// at the end of the loop never ran).
struct RunningGuard;
impl Drop for RunningGuard {
    fn drop(&mut self) {
        IS_RUNNING.store(false, Ordering::SeqCst);
    }
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct VideoFormatConfig {
    /// Container or audio-extract format: "mp4" | "mkv" | "webm" | "mov" | "avi" | "mp3" | "flac" | "wav" | "opus" | "aac"
    pub container: String,
    /// Video codec: "h264" | "hevc" | "vp9" | "copy" | "none" (none = audio extraction only)
    pub video_codec: String,
    /// Resolution: "original" | "4k" | "1080p" | "720p" | "480p"
    pub resolution: String,
    /// FPS: "original" | "60" | "30" | "24"
    pub fps: String,
    /// CRF quality factor: 16 (high quality) to 28 (small file)
    pub crf: Option<u32>,
    /// Video bitrate override e.g. "8000k", "4000k"
    pub video_bitrate: Option<String>,
    /// Audio codec: "aac" | "mp3" | "flac" | "opus" | "copy"
    pub audio_codec: String,
    /// Audio bitrate: "320k", "256k", "192k", "128k"
    pub audio_bitrate: Option<String>,
    /// Downmix audio to stereo 2.0 (recommended for web/phone)
    pub downmix_stereo: bool,
    /// Selected audio stream index (None = 0, default track)
    pub audio_stream_index: Option<u32>,
    /// Hardware acceleration: "auto" | "nvenc" | "qsv" | "amf" | "none"
    pub hwaccel: Option<String>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct VideoDestinationConfig {
    /// "source_dir" | "custom_dir"
    pub mode: String,
    pub custom_path: Option<String>,
    /// Overwrite behavior: "rename" | "overwrite" | "skip"
    pub overwrite_mode: String,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct VideoConvertParams {
    pub files: Vec<String>,
    pub format: VideoFormatConfig,
    pub destination: VideoDestinationConfig,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct VideoProgressPayload {
    pub current_index: usize,
    pub total_count: usize,
    pub current_file: String,
    pub output_file: String,
    pub percent: f64,
    pub speed_str: String,
    pub fps: f64,
    pub elapsed_secs: u64,
    pub eta_secs: u64,
    pub status: String, // "converting" | "completed" | "error" | "cancelled"
    pub error_message: Option<String>,
}

/// Helper to kill active conversion process safely
fn kill_current_process() {
    let pid_opt = {
        let mut guard = CURRENT_PID.lock().unwrap_or_else(|p| p.into_inner());
        guard.take()
    };

    if let Some(pid) = pid_opt {
        #[cfg(windows)]
        {
            let mut cmd = Command::new("taskkill");
            cmd.arg("/F").arg("/T").arg("/PID").arg(pid.to_string());
            cmd.creation_flags(CREATE_NO_WINDOW);
            let _ = cmd.output();
        }
        #[cfg(not(windows))]
        {
            let _ = Command::new("kill").arg("-9").arg(pid.to_string()).output();
        }
    }
}

/// Computes destination output path for a converted video or extracted audio file
fn compute_output_path(
    source_path: &Path,
    dest_config: &VideoDestinationConfig,
    container: &str,
) -> PathBuf {
    let parent_dir = if dest_config.mode == "custom_dir" {
        dest_config
            .custom_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| source_path.parent().unwrap_or_else(|| Path::new(".")).to_path_buf())
    } else {
        source_path.parent().unwrap_or_else(|| Path::new(".")).to_path_buf()
    };

    let stem = source_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("video");

    let ext = container.trim_start_matches('.').to_lowercase();
    let mut candidate = parent_dir.join(format!("{stem}_converted.{ext}"));
    if candidate == source_path {
        candidate = parent_dir.join(format!("{stem}_converted_out.{ext}"));
    }

    if dest_config.overwrite_mode == "overwrite" {
        return candidate;
    }

    if dest_config.overwrite_mode == "rename" && (candidate.exists() || candidate == source_path) {
        let mut counter = 1;
        while candidate.exists() || candidate == source_path {
            candidate = parent_dir.join(format!("{stem}_converted ({counter}).{ext}"));
            counter += 1;
        }
    }

    candidate
}

/// Parse duration in seconds from ffprobe or ffmpeg
fn probe_duration_secs(probe_bin: &Path, file_path: &Path) -> Option<f64> {
    let mut cmd = Command::new(probe_bin);
    cmd.arg("-v")
        .arg("error")
        .arg("-show_entries")
        .arg("format=duration")
        .arg("-of")
        .arg("default=noprint_wrappers=1:nokey=1")
        .arg(file_path);

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd.output().ok()?;
    if output.status.success() {
        let s = String::from_utf8_lossy(&output.stdout);
        s.trim().parse::<f64>().ok()
    } else {
        None
    }
}

/// Converts timestamp string "00:01:23.45" to total seconds
fn parse_time_to_secs(time_str: &str) -> Option<f64> {
    let parts: Vec<&str> = time_str.split(':').collect();
    if parts.len() == 3 {
        let h: f64 = parts[0].parse().ok()?;
        let m: f64 = parts[1].parse().ok()?;
        let s: f64 = parts[2].parse().ok()?;
        Some(h * 3600.0 + m * 60.0 + s)
    } else {
        None
    }
}

#[tauri::command]
pub fn video_convert_is_running() -> bool {
    IS_RUNNING.load(Ordering::Relaxed)
}

#[tauri::command]
pub fn video_convert_cancel() -> Result<(), String> {
    log::info!("🛑 [video_convert_cancel] Cancel requested by user");
    CANCEL_REQUESTED.store(true, Ordering::SeqCst);
    kill_current_process();
    Ok(())
}

#[tauri::command]
pub async fn video_convert_start(app: AppHandle, params: VideoConvertParams) -> Result<(), String> {
    if IS_RUNNING
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("A video conversion is already running. Please cancel it first.".to_string());
    }
    let running_guard = RunningGuard;

    let ffmpeg_bin = crate::audio::ffmpeg::resolve_ffmpeg()
        .ok_or_else(|| "FFmpeg executable not found. Please verify resources/bin/ffmpeg.exe.".to_string())?;
    let ffprobe_bin = crate::audio::ffmpeg::resolve_ffprobe()
        .unwrap_or_else(|| ffmpeg_bin.clone());

    CANCEL_REQUESTED.store(false, Ordering::SeqCst);

    let app_clone = app.clone();

    tauri::async_runtime::spawn_blocking(move || {
        let _running_guard = running_guard;
        let total_files = params.files.len();
        let start_time = Instant::now();
        let mut terminal_emitted = false;

        for (idx, file_str) in params.files.iter().enumerate() {
            if CANCEL_REQUESTED.load(Ordering::SeqCst) {
                log::info!("Video convert cancelled before starting file index {idx}");
                break;
            }

            let source_path = PathBuf::from(file_str);
            if !source_path.exists() {
                log::warn!("Video convert file does not exist: {}", source_path.display());
                if idx + 1 == total_files {
                    terminal_emitted = true;
                }
                let _ = app_clone.emit(
                    "video:convert-progress",
                    VideoProgressPayload {
                        current_index: idx + 1,
                        total_count: total_files,
                        current_file: source_filename_from(&source_path),
                        output_file: String::new(),
                        percent: 0.0,
                        speed_str: "0x".to_string(),
                        fps: 0.0,
                        elapsed_secs: start_time.elapsed().as_secs(),
                        eta_secs: 0,
                        status: "error".to_string(),
                        error_message: Some(format!("{}: {}", crate::i18n::tr3("File not found", "Файл не знайдено", "Файл не найден"), source_path.display())),
                    },
                );
                continue;
            }

            let output_path = compute_output_path(&source_path, &params.destination, &params.format.container);
            let output_str = output_path.to_string_lossy().to_string();
            let source_filename = source_filename_from(&source_path);

            if params.destination.overwrite_mode == "skip" && output_path.exists() {
                log::info!("Skipping existing output file: {}", output_path.display());
                let is_last = idx + 1 == total_files;
                if is_last {
                    terminal_emitted = true;
                }
                let _ = app_clone.emit(
                    "video:convert-progress",
                    VideoProgressPayload {
                        current_index: idx + 1,
                        total_count: total_files,
                        current_file: source_filename,
                        output_file: output_str,
                        percent: 100.0,
                        speed_str: "—".to_string(),
                        fps: 0.0,
                        elapsed_secs: start_time.elapsed().as_secs(),
                        eta_secs: 0,
                        status: if is_last { "completed" } else { "converting" }.to_string(),
                        error_message: None,
                    },
                );
                continue;
            }

            // Create target directory if needed
            if let Some(parent) = output_path.parent() {
                let _ = std::fs::create_dir_all(parent);
            }

            let duration_secs = probe_duration_secs(&ffprobe_bin, &source_path).unwrap_or(0.0);

            // Build FFmpeg command
            let mut cmd = Command::new(&ffmpeg_bin);
            cmd.arg("-y"); // overwrite confirmed destination
            cmd.arg("-hide_banner");

            // Hardware acceleration: this flag only controls DECODE
            // (getting frames off the GPU for the encoder below to read) —
            // it does NOT select a hardware ENCODER on its own. That's a
            // separate `-c:v ..._nvenc/_qsv/_amf` choice made further down;
            // the previous implementation set this decode hint but always
            // encoded with plain libx264 regardless, silently ignoring
            // "nvenc"/"qsv"/"amf" as an encoder choice entirely.
            let hwaccel = params.format.hwaccel.as_deref().unwrap_or("none");
            match hwaccel {
                "nvenc" => { cmd.arg("-hwaccel").arg("cuda"); }
                "qsv" => { cmd.arg("-hwaccel").arg("qsv"); }
                "amf" => { cmd.arg("-hwaccel").arg("d3d11va"); }
                "auto" => { cmd.arg("-hwaccel").arg("auto"); }
                _ => {}
            }

            cmd.arg("-i").arg(&source_path);

            let is_audio_only = matches!(
                params.format.container.as_str(),
                "mp3" | "flac" | "wav" | "opus" | "aac"
            ) || params.format.video_codec == "none";

            if is_audio_only {
                // Audio Extraction Mode
                cmd.arg("-vn"); // strip video stream

                // Audio track selection
                if let Some(audio_idx) = params.format.audio_stream_index {
                    cmd.arg("-map").arg(format!("0:a:{audio_idx}"));
                } else {
                    cmd.arg("-map").arg("0:a:0?");
                }

                // Audio codec configuration
                match params.format.container.as_str() {
                    "mp3" => {
                        cmd.arg("-c:a").arg("libmp3lame");
                        let br = params.format.audio_bitrate.as_deref().unwrap_or("320k");
                        cmd.arg("-b:a").arg(br);
                    }
                    "flac" => {
                        cmd.arg("-c:a").arg("flac");
                    }
                    "wav" => {
                        cmd.arg("-c:a").arg("pcm_s16le");
                    }
                    "opus" => {
                        cmd.arg("-c:a").arg("libopus");
                        let br = params.format.audio_bitrate.as_deref().unwrap_or("128k");
                        cmd.arg("-b:a").arg(br);
                    }
                    "aac" => {
                        cmd.arg("-c:a").arg("aac");
                        let br = params.format.audio_bitrate.as_deref().unwrap_or("256k");
                        cmd.arg("-b:a").arg(br);
                    }
                    _ => {
                        cmd.arg("-c:a").arg("aac");
                    }
                }

                if params.format.downmix_stereo {
                    cmd.arg("-ac").arg("2");
                }
            } else {
                // Video Conversion Mode
                cmd.arg("-map").arg("0:v:0");
                if let Some(audio_idx) = params.format.audio_stream_index {
                    cmd.arg("-map").arg(format!("0:a:{audio_idx}?"));
                } else {
                    cmd.arg("-map").arg("0:a:0?");
                }

                let is_copy = params.format.video_codec == "copy";

                // Video Codec — hardware encoder chosen by (codec, hwaccel)
                // pair when available; falls back to the software encoder
                // for combinations no consumer GPU encoder supports (vp9
                // hardware encode is rare/unreliable, so always software).
                match (params.format.video_codec.as_str(), hwaccel) {
                    ("copy", _) => {
                        cmd.arg("-c:v").arg("copy");
                    }
                    ("h264", "nvenc") => {
                        cmd.arg("-c:v").arg("h264_nvenc").arg("-rc").arg("vbr").arg("-cq").arg((params.format.crf.unwrap_or(22)).to_string()).arg("-preset").arg("p5");
                    }
                    ("hevc", "nvenc") => {
                        cmd.arg("-c:v").arg("hevc_nvenc").arg("-rc").arg("vbr").arg("-cq").arg((params.format.crf.unwrap_or(24)).to_string()).arg("-preset").arg("p5");
                    }
                    ("h264", "qsv") => {
                        cmd.arg("-c:v").arg("h264_qsv").arg("-global_quality").arg((params.format.crf.unwrap_or(22)).to_string());
                    }
                    ("hevc", "qsv") => {
                        cmd.arg("-c:v").arg("hevc_qsv").arg("-global_quality").arg((params.format.crf.unwrap_or(24)).to_string());
                    }
                    ("h264", "amf") => {
                        cmd.arg("-c:v").arg("h264_amf").arg("-qp_i").arg((params.format.crf.unwrap_or(22)).to_string());
                    }
                    ("hevc", "amf") => {
                        cmd.arg("-c:v").arg("hevc_amf").arg("-qp_i").arg((params.format.crf.unwrap_or(24)).to_string());
                    }
                    ("hevc", _) => {
                        cmd.arg("-c:v").arg("libx265");
                        let crf = params.format.crf.unwrap_or(24);
                        cmd.arg("-crf").arg(crf.to_string());
                        cmd.arg("-preset").arg("fast");
                    }
                    ("vp9", _) => {
                        cmd.arg("-c:v").arg("libvpx-vp9");
                        let crf = params.format.crf.unwrap_or(30);
                        cmd.arg("-crf").arg(crf.to_string());
                        cmd.arg("-b:v").arg("0");
                    }
                    _ => {
                        // Default to libx264
                        cmd.arg("-c:v").arg("libx264");
                        let crf = params.format.crf.unwrap_or(22);
                        cmd.arg("-crf").arg(crf.to_string());
                        cmd.arg("-preset").arg("medium");
                    }
                }

                // Video bitrate override if specified — meaningless (and, for
                // some encoders, a hard error) combined with `-c:v copy`.
                if !is_copy {
                    if let Some(ref br) = params.format.video_bitrate {
                        cmd.arg("-b:v").arg(br);
                    }
                }

                // Resolution scaling / FPS limit: ffmpeg errors out combining
                // a filter with a copied (undecoded) stream — `-c:v copy`
                // means "don't touch these bytes", which is incompatible
                // with scaling/retiming frames that are never decoded.
                if !is_copy {
                    match params.format.resolution.as_str() {
                        "4k" => { cmd.arg("-vf").arg("scale=3840:-2"); }
                        "1080p" => { cmd.arg("-vf").arg("scale=1920:-2"); }
                        "720p" => { cmd.arg("-vf").arg("scale=1280:-2"); }
                        "480p" => { cmd.arg("-vf").arg("scale=854:-2"); }
                        _ => {} // original resolution
                    }

                    match params.format.fps.as_str() {
                        "60" => { cmd.arg("-r").arg("60"); }
                        "30" => { cmd.arg("-r").arg("30"); }
                        "24" => { cmd.arg("-r").arg("24"); }
                        _ => {} // original fps
                    }
                }

                // Audio Codec
                match params.format.audio_codec.as_str() {
                    "copy" => {
                        cmd.arg("-c:a").arg("copy");
                    }
                    "mp3" => {
                        cmd.arg("-c:a").arg("libmp3lame");
                        let br = params.format.audio_bitrate.as_deref().unwrap_or("256k");
                        cmd.arg("-b:a").arg(br);
                    }
                    "opus" => {
                        cmd.arg("-c:a").arg("libopus");
                        let br = params.format.audio_bitrate.as_deref().unwrap_or("128k");
                        cmd.arg("-b:a").arg(br);
                    }
                    "flac" => {
                        cmd.arg("-c:a").arg("flac");
                    }
                    _ => {
                        // AAC
                        cmd.arg("-c:a").arg("aac");
                        let br = params.format.audio_bitrate.as_deref().unwrap_or("256k");
                        cmd.arg("-b:a").arg(br);
                    }
                }

                if params.format.downmix_stereo {
                    cmd.arg("-ac").arg("2");
                }

                // Faststart for MP4 / MOV containers to allow instant web/seek streaming
                if params.format.container == "mp4" || params.format.container == "mov" {
                    cmd.arg("-movflags").arg("+faststart");
                }
            }

            cmd.arg(&output_path);

            // Stderr pipe for progress tracking
            cmd.stdout(Stdio::null());
            cmd.stderr(Stdio::piped());

            #[cfg(windows)]
            {
                cmd.creation_flags(CREATE_NO_WINDOW | BELOW_NORMAL_PRIORITY_CLASS);
            }

            let mut child: Child = match crate::audio::ffmpeg::spawn_guarded(&mut cmd) {
                Ok(c) => c,
                Err(e) => {
                    log::error!("Failed to spawn FFmpeg for video convert: {e}");
                    let _ = app_clone.emit(
                        "video:convert-progress",
                        VideoProgressPayload {
                            current_index: idx + 1,
                            total_count: total_files,
                            current_file: source_filename.clone(),
                            output_file: output_str.clone(),
                            percent: 0.0,
                            speed_str: "0x".to_string(),
                            fps: 0.0,
                            elapsed_secs: start_time.elapsed().as_secs(),
                            eta_secs: 0,
                            status: "error".to_string(),
                            error_message: Some(format!("{}: {e}", crate::i18n::tr3("Failed to start FFmpeg", "Помилка запуску FFmpeg", "Ошибка запуска FFmpeg"))),
                        },
                    );
                    continue;
                }
            };

            // Store child PID for cancellation
            {
                let mut guard = CURRENT_PID.lock().unwrap_or_else(|p| p.into_inner());
                *guard = Some(child.id());
            }

            let stderr_reader = child.stderr.take();
            let mut last_percent = 0.0;
            let mut current_speed = "1.0x".to_string();
            let mut current_fps = 0.0;
            let mut stderr_tail: std::collections::VecDeque<String> = std::collections::VecDeque::with_capacity(8);

            if let Some(mut stderr) = stderr_reader {
                use std::io::Read;
                let mut raw_buf = [0u8; 4096];
                let mut line_buf: Vec<u8> = Vec::with_capacity(512);
                let mut last_emit_at = Instant::now() - std::time::Duration::from_millis(200);

                let mut process_line = |line_bytes: &[u8]| {
                    if line_bytes.is_empty() {
                        return;
                    }
                    let line = String::from_utf8_lossy(line_bytes).trim().to_string();
                    if line.is_empty() {
                        return;
                    }

                    if line.contains("time=") {
                        let mut parsed_time = None;
                        for token in line.split_whitespace() {
                            if let Some(val) = token.strip_prefix("time=") {
                                parsed_time = parse_time_to_secs(val);
                            } else if let Some(fps_val) = token.strip_prefix("fps=") {
                                if let Ok(f) = fps_val.parse::<f64>() {
                                    current_fps = f;
                                }
                            } else if let Some(speed_val) = token.strip_prefix("speed=") {
                                current_speed = speed_val.to_string();
                            }
                        }

                        if let Some(cur_secs) = parsed_time {
                            if duration_secs > 0.0 {
                                let pct = (cur_secs / duration_secs * 100.0).clamp(0.0, 99.9);
                                last_percent = (pct * 10.0).round() / 10.0;

                                if last_emit_at.elapsed() >= std::time::Duration::from_millis(100) {
                                    last_emit_at = Instant::now();
                                    let elapsed = start_time.elapsed().as_secs();
                                    let eta = if last_percent > 1.0 {
                                        let remaining_pct = 100.0 - last_percent;
                                        let rate = last_percent / (elapsed.max(1) as f64);
                                        (remaining_pct / rate).round() as u64
                                    } else {
                                        0
                                    };

                                    let _ = app_clone.emit(
                                        "video:convert-progress",
                                        VideoProgressPayload {
                                            current_index: idx + 1,
                                            total_count: total_files,
                                            current_file: source_filename.clone(),
                                            output_file: output_str.clone(),
                                            percent: last_percent,
                                            speed_str: current_speed.clone(),
                                            fps: current_fps,
                                            elapsed_secs: elapsed,
                                            eta_secs: eta,
                                            status: "converting".to_string(),
                                            error_message: None,
                                        },
                                    );
                                }
                            }
                        }
                    } else {
                        if stderr_tail.len() >= 8 {
                            stderr_tail.pop_front();
                        }
                        stderr_tail.push_back(line);
                    }
                };

                loop {
                    if CANCEL_REQUESTED.load(Ordering::SeqCst) {
                        break;
                    }
                    match stderr.read(&mut raw_buf) {
                        Ok(0) => {
                            if !line_buf.is_empty() {
                                process_line(&line_buf);
                                line_buf.clear();
                            }
                            break;
                        }
                        Ok(n) => {
                            for &b in &raw_buf[..n] {
                                if b == b'\r' || b == b'\n' {
                                    process_line(&line_buf);
                                    line_buf.clear();
                                } else if line_buf.len() < 4096 {
                                    line_buf.push(b);
                                }
                            }
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                        Err(_) => break,
                    }
                }
            }

            let status = child.wait();
            {
                let mut guard = CURRENT_PID.lock().unwrap_or_else(|p| p.into_inner());
                *guard = None;
            }

            if CANCEL_REQUESTED.load(Ordering::SeqCst) {
                let _ = std::fs::remove_file(&output_path);
                log::info!("Conversion cancelled, deleted incomplete output: {}", output_path.display());
                terminal_emitted = true;
                let _ = app_clone.emit(
                    "video:convert-progress",
                    VideoProgressPayload {
                        current_index: idx + 1,
                        total_count: total_files,
                        current_file: source_filename,
                        output_file: output_str,
                        percent: last_percent,
                        speed_str: "0x".to_string(),
                        fps: 0.0,
                        elapsed_secs: start_time.elapsed().as_secs(),
                        eta_secs: 0,
                        status: "cancelled".to_string(),
                        error_message: None,
                    },
                );
                break;
            }

            let success = status.map(|s| s.success()).unwrap_or(false);
            if success {
                if idx + 1 == total_files {
                    terminal_emitted = true;
                }
                let _ = app_clone.emit(
                    "video:convert-progress",
                    VideoProgressPayload {
                        current_index: idx + 1,
                        total_count: total_files,
                        current_file: source_filename,
                        output_file: output_str,
                        percent: 100.0,
                        speed_str: current_speed,
                        fps: current_fps,
                        elapsed_secs: start_time.elapsed().as_secs(),
                        eta_secs: 0,
                        status: if idx + 1 == total_files { "completed".to_string() } else { "converting".to_string() },
                        error_message: None,
                    },
                );
            } else {
                let _ = std::fs::remove_file(&output_path);
                let tail_detail = stderr_tail
                    .iter()
                    .rev()
                    .find(|l| {
                        let lower = l.to_ascii_lowercase();
                        lower.contains("error") || lower.contains("invalid") || lower.contains("failed") || lower.contains("unable")
                    })
                    .or_else(|| stderr_tail.back())
                    .cloned();
                let err_msg = match tail_detail {
                    Some(detail) => format!("{}: {detail}", crate::i18n::tr3("FFmpeg error", "Помилка FFmpeg", "Ошибка FFmpeg")),
                    None => crate::i18n::tr3("FFmpeg process exited with an error", "Процес FFmpeg завершився з помилкою", "Процесс FFmpeg завершился с ошибкой").to_string(),
                };
                log::warn!("Video convert failed for {}: {}", source_path.display(), err_msg);
                if idx + 1 == total_files {
                    terminal_emitted = true;
                }
                let _ = app_clone.emit(
                    "video:convert-progress",
                    VideoProgressPayload {
                        current_index: idx + 1,
                        total_count: total_files,
                        current_file: source_filename,
                        output_file: output_str,
                        percent: last_percent,
                        speed_str: "0x".to_string(),
                        fps: 0.0,
                        elapsed_secs: start_time.elapsed().as_secs(),
                        eta_secs: 0,
                        status: "error".to_string(),
                        error_message: Some(err_msg),
                    },
                );
            }
        }

        if !terminal_emitted && !CANCEL_REQUESTED.load(Ordering::SeqCst) {
            let _ = app_clone.emit(
                "video:convert-progress",
                VideoProgressPayload {
                    current_index: total_files,
                    total_count: total_files,
                    current_file: String::new(),
                    output_file: String::new(),
                    percent: 100.0,
                    speed_str: "—".to_string(),
                    fps: 0.0,
                    elapsed_secs: start_time.elapsed().as_secs(),
                    eta_secs: 0,
                    status: "completed".to_string(),
                    error_message: None,
                },
            );
        }
    });

    Ok(())
}

fn source_filename_from(path: &Path) -> String {
    path.file_name().unwrap_or_default().to_string_lossy().to_string()
}
