use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::Duration;

/// Serializes `Command::spawn()` calls across threads. On Windows, `std`
/// spawns child processes with handle inheritance enabled by default; if two
/// threads call `CreateProcess` at the same moment (now a real possibility —
/// the realtime engine and a parallel ReplayGain scan can each be spawning
/// `ffmpeg.exe` at once), one child can inherit the *other* spawn's pipe
/// write handle. That handle staying open from a process that never closes
/// it means the legitimate reader's `read()` loop (`next_samples`) never
/// observes EOF from its own child — a second, harder-to-diagnose hang
/// class than anything fixed earlier this session. Holding this for the
/// brief `spawn()` call only (not the decode that follows) costs nothing
/// once concurrent spawns are rare, and closes the hole when they aren't.
static SPAWN_LOCK: Mutex<()> = Mutex::new(());

/// Spawns `cmd` under `SPAWN_LOCK` — any code in this codebase that spawns an
/// `ffmpeg.exe` child (or anything else that could race the handle-inheritance
/// hazard described above) should go through this rather than calling
/// `cmd.spawn()` directly, so every spawn site shares the same guard.
pub fn spawn_guarded(cmd: &mut Command) -> std::io::Result<Child> {
    let _guard = SPAWN_LOCK.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let child = cmd.spawn()?;
    #[cfg(windows)]
    assign_to_kill_on_close_job(&child);
    Ok(child)
}

/// A single process-wide Windows Job Object with
/// `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` set. Every `ffmpeg.exe` child this
/// process ever spawns (audio decode, Cinema remux/transcode/thumbnail,
/// converter) is assigned to it. Windows closes the job handle automatically
/// when this process exits for ANY reason, including a crash or being killed
/// from Task Manager — which forcibly terminates every assigned child too.
/// Before this, an abandoned transcode (e.g. app crashes mid-conversion)
/// would orphan an `ffmpeg.exe` burning a full CPU core / the GPU encoder
/// forever, since `Drop`/`kill()` calls that never run obviously never fire.
#[cfg(windows)]
static KILL_ON_CLOSE_JOB: OnceLock<isize> = OnceLock::new();

#[cfg(windows)]
fn kill_on_close_job() -> isize {
    *KILL_ON_CLOSE_JOB.get_or_init(|| {
        use windows_sys::Win32::System::JobObjects::{
            CreateJobObjectW, SetInformationJobObject, JobObjectExtendedLimitInformation,
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
        };
        unsafe {
            let handle = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if handle.is_null() {
                return 0;
            }
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let ok = SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const std::ffi::c_void,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            );
            if ok == 0 {
                return 0;
            }
            handle as isize
        }
    })
}

#[cfg(windows)]
fn assign_to_kill_on_close_job(child: &Child) {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::System::JobObjects::AssignProcessToJobObject;
    let job = kill_on_close_job();
    if job == 0 {
        return;
    }
    let process_handle = child.as_raw_handle() as *mut std::ffi::c_void;
    unsafe {
        // Best-effort: fails harmlessly for a process already in another job
        // without `JOB_OBJECT_LIMIT_SILENT_BREAKAWAY_OK` (rare on this box),
        // or if the child already exited between spawn() and here.
        AssignProcessToJobObject(job as *mut std::ffi::c_void, process_handle);
    }
}

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x08000000;
#[cfg(windows)]
const IDLE_PRIORITY_CLASS: u32 = 0x00000040;
#[cfg(windows)]
const ABOVE_NORMAL_PRIORITY_CLASS: u32 = 0x00008000;

#[derive(Debug, Clone, Default)]
pub struct FfmpegAudioInfo {
    pub sample_rate: u32,
    pub channels: usize,
    pub duration_ms: u64,
    pub codec: Option<String>,
    pub bitrate_kbps: Option<i64>,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub genre: Option<String>,
    pub year: Option<i64>,
}

pub fn get_appdata_bin_dir() -> Option<PathBuf> {
    std::env::var_os("APPDATA").map(|app_data| {
        let new_dir = PathBuf::from(&app_data).join("wavedrift").join("bin");
        if new_dir.exists() {
            new_dir
        } else {
            let old_dir = PathBuf::from(&app_data).join("com.wavedrift.audioplayer").join("bin");
            if old_dir.exists() {
                old_dir
            } else {
                new_dir
            }
        }
    })
}

fn find_in_path(binary_name: &str) -> Option<PathBuf> {
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            #[cfg(windows)]
            {
                let candidate_exe = dir.join(format!("{}.exe", binary_name));
                if candidate_exe.is_file() {
                    return dunce::canonicalize(&candidate_exe).ok().or(Some(candidate_exe));
                }
            }
            let candidate = dir.join(binary_name);
            if candidate.is_file() {
                return dunce::canonicalize(&candidate).ok().or(Some(candidate));
            }
        }
    }
    None
}

pub fn resolve_ffmpeg_with_origin() -> (Option<PathBuf>, String) {
    // 1. Check AppData folder (user-updated binaries)
    if let Some(bin_dir) = get_appdata_bin_dir() {
        let p = bin_dir.join("ffmpeg.exe");
        if p.exists() {
            return (dunce::canonicalize(&p).ok().or(Some(p)), "app_data".to_string());
        }
    }

    // 2. Check relative to current exe / resources (bundled binaries)
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let candidates = [
                exe_dir.join("resources").join("bin").join("ffmpeg.exe"),
                exe_dir.join("bin").join("ffmpeg.exe"),
                exe_dir.join("ffmpeg.exe"),
                exe_dir.join("..").join("..").join("resources").join("bin").join("ffmpeg.exe"),
                exe_dir.join("..").join("..").join("src-tauri").join("resources").join("bin").join("ffmpeg.exe"),
            ];
            for p in candidates {
                if p.exists() {
                    return (dunce::canonicalize(&p).ok().or(Some(p)), "bundled".to_string());
                }
            }
        }
    }

    // Also check relative to current working directory during development
    let dev_candidates = [
        PathBuf::from("resources").join("bin").join("ffmpeg.exe"),
        PathBuf::from("src-tauri").join("resources").join("bin").join("ffmpeg.exe"),
    ];
    for p in dev_candidates {
        if p.exists() {
            return (dunce::canonicalize(&p).ok().or(Some(p)), "bundled".to_string());
        }
    }

    // 3. Check system PATH
    if let Some(abs_path) = find_in_path("ffmpeg") {
        let mut cmd = Command::new(&abs_path);
        cmd.arg("-version");
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                return (Some(abs_path), "system".to_string());
            }
        }
    }

    (None, "not_found".to_string())
}

/// `resolve_ffmpeg_with_origin` re-probes the filesystem (and, for a
/// system-PATH install, spawns `ffmpeg -version` and blocks on its output)
/// on every call — fine for the settings UI, which calls it rarely, but this
/// function is called from the realtime decode path on every seek and every
/// ffmpeg-backed track load/rebuild. The resolved binary can't change over
/// the life of the process (nothing in this app updates it while running),
/// so cache it after the first real resolution instead of repeating a
/// filesystem walk plus a blocking child-process spawn each time.
static FFMPEG_PATH_CACHE: OnceLock<Option<PathBuf>> = OnceLock::new();

pub fn resolve_ffmpeg() -> Option<PathBuf> {
    FFMPEG_PATH_CACHE.get_or_init(|| resolve_ffmpeg_with_origin().0).clone()
}

pub fn resolve_ffprobe_with_origin() -> (Option<PathBuf>, String) {
    // 1. Check AppData folder (user-updated binaries)
    if let Some(bin_dir) = get_appdata_bin_dir() {
        let p = bin_dir.join("ffprobe.exe");
        if p.exists() {
            return (dunce::canonicalize(&p).ok().or(Some(p)), "app_data".to_string());
        }
    }

    // 2. Check relative to current exe / resources (bundled binaries)
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            let candidates = [
                exe_dir.join("resources").join("bin").join("ffprobe.exe"),
                exe_dir.join("bin").join("ffprobe.exe"),
                exe_dir.join("ffprobe.exe"),
                exe_dir.join("..").join("..").join("resources").join("bin").join("ffprobe.exe"),
                exe_dir.join("..").join("..").join("src-tauri").join("resources").join("bin").join("ffprobe.exe"),
            ];
            for p in candidates {
                if p.exists() {
                    return (dunce::canonicalize(&p).ok().or(Some(p)), "bundled".to_string());
                }
            }
        }
    }

    // Also check relative to current working directory during development
    let dev_candidates = [
        PathBuf::from("resources").join("bin").join("ffprobe.exe"),
        PathBuf::from("src-tauri").join("resources").join("bin").join("ffprobe.exe"),
    ];
    for p in dev_candidates {
        if p.exists() {
            return (dunce::canonicalize(&p).ok().or(Some(p)), "bundled".to_string());
        }
    }

    // 3. Check system PATH
    if let Some(abs_path) = find_in_path("ffprobe") {
        let mut cmd = Command::new(&abs_path);
        cmd.arg("-version");
        #[cfg(windows)]
        cmd.creation_flags(CREATE_NO_WINDOW);
        if let Ok(out) = cmd.output() {
            if out.status.success() {
                return (Some(abs_path), "system".to_string());
            }
        }
    }

    (None, "not_found".to_string())
}

pub fn resolve_ffprobe() -> Option<PathBuf> {
    resolve_ffprobe_with_origin().0
}

pub fn probe_audio_info(path: &Path) -> Result<FfmpegAudioInfo, String> {
    let probe_bin = resolve_ffprobe().ok_or_else(|| "ffprobe binary not found".to_string())?;
    let mut cmd = Command::new(probe_bin);
    cmd.arg("-v").arg("error")
        .arg("-select_streams").arg("a:0")
        .arg("-show_entries")
        .arg("stream=codec_name,sample_rate,channels,duration,bit_rate:format=duration,bit_rate:format_tags=title,artist,album,genre,date")
        .arg("-of").arg("json")
        .arg(path);

    #[cfg(windows)]
    cmd.creation_flags(CREATE_NO_WINDOW);

    let output = cmd.output().map_err(|e| format!("ffprobe exec failed: {e}"))?;
    if !output.status.success() {
        return Err(format!("ffprobe failed with exit code {:?}", output.status.code()));
    }

    let json_val: serde_json::Value = serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("ffprobe invalid json: {e}"))?;

    let mut info = FfmpegAudioInfo::default();
    info.sample_rate = 44100;
    info.channels = 2;

    let parse_num = |v: Option<&serde_json::Value>| -> Option<f64> {
        let val = v?;
        if let Some(s) = val.as_str() {
            s.parse::<f64>().ok()
        } else {
            val.as_f64()
        }
    };

    if let Some(stream) = json_val.get("streams").and_then(|s| s.as_array()).and_then(|a| a.first()) {
        if let Some(sr) = parse_num(stream.get("sample_rate")) {
            info.sample_rate = sr as u32;
        }
        if let Some(ch) = stream.get("channels").and_then(|c| c.as_u64()) {
            info.channels = (ch as usize).max(1);
        }
        if let Some(codec) = stream.get("codec_name").and_then(|c| c.as_str()) {
            info.codec = Some(codec.to_string());
        }
        if let Some(dur_sec) = parse_num(stream.get("duration")) {
            info.duration_ms = (dur_sec * 1000.0).round() as u64;
        }
    }

    if let Some(fmt) = json_val.get("format") {
        if info.duration_ms == 0 {
            if let Some(dur_sec) = parse_num(fmt.get("duration")) {
                info.duration_ms = (dur_sec * 1000.0).round() as u64;
            }
        }
        if let Some(br) = parse_num(fmt.get("bit_rate")) {
            info.bitrate_kbps = Some((br / 1000.0).round() as i64);
        }
        if let Some(tags) = fmt.get("tags") {
            let get_tag = |key: &str| -> Option<String> {
                tags.get(key)
                    .or_else(|| tags.get(key.to_lowercase()))
                    .or_else(|| tags.get(key.to_uppercase()))
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
            };
            info.title = get_tag("title");
            info.artist = get_tag("artist");
            info.album = get_tag("album");
            info.genre = get_tag("genre");
            if let Some(date_str) = get_tag("date").or_else(|| get_tag("year")) {
                if let Some(year_part) = date_str.split('-').next().and_then(|s| s.parse::<i64>().ok()) {
                    info.year = Some(year_part);
                }
            }
        }
    }

    Ok(info)
}

/// Fast audio metadata probe without spawning external ffprobe processes.
/// For Opus (95% of streamed files) or files readable by lofty in-memory,
/// this returns in <1ms without any process creation overhead.
pub fn fast_audio_info(path: &Path) -> Option<FfmpegAudioInfo> {
    use lofty::file::AudioFile;
    use lofty::probe::Probe;

    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        if ext.eq_ignore_ascii_case("opus") {
            if let Ok(tagged) = Probe::open(path).and_then(|p| p.read()) {
                let props = tagged.properties();
                return Some(FfmpegAudioInfo {
                    sample_rate: props.sample_rate().unwrap_or(48000),
                    channels: props.channels().unwrap_or(2) as usize,
                    duration_ms: props.duration().as_millis() as u64,
                    codec: Some("opus".to_string()),
                    bitrate_kbps: props.audio_bitrate().map(|b| b as i64),
                    title: None,
                    artist: None,
                    album: None,
                    genre: None,
                    year: None,
                });
            }
            return Some(FfmpegAudioInfo {
                sample_rate: 48000,
                channels: 2,
                duration_ms: 0,
                codec: Some("opus".to_string()),
                bitrate_kbps: None,
                title: None,
                artist: None,
                album: None,
                genre: None,
                year: None,
            });
        }
    }

    if let Ok(tagged) = Probe::open(path).and_then(|p| p.read()) {
        let props = tagged.properties();
        if let Some(sr) = props.sample_rate() {
            return Some(FfmpegAudioInfo {
                sample_rate: sr,
                channels: props.channels().unwrap_or(2) as usize,
                duration_ms: props.duration().as_millis() as u64,
                codec: None,
                bitrate_kbps: props.audio_bitrate().map(|b| b as i64),
                title: None,
                artist: None,
                album: None,
                genre: None,
                year: None,
            });
        }
    }

    // Never spawn external ffprobe.exe on the stream opening path —
    // default to 44.1 kHz stereo if in-memory probing fails. FFmpeg's
    // pipe stream seamlessly resamples/remixes any input format to this target.
    Some(FfmpegAudioInfo {
        sample_rate: 44100,
        channels: 2,
        duration_ms: 0,
        codec: None,
        bitrate_kbps: None,
        title: None,
        artist: None,
        album: None,
        genre: None,
        year: None,
    })
}

/// One chunk of the child's stdout, or the outcome of the read loop ending —
/// produced by a dedicated reader thread (see `spawn_stdout_reader`) so
/// `next_samples` can wait on it with a timeout instead of blocking directly
/// on a pipe read that has no such option in std.
enum StreamChunk {
    Data(Vec<u8>),
    Eof,
    Err(String),
}

/// Reads `stdout` on its own thread and forwards chunks through `tx`. This
/// exists purely so the *consumer* (`next_samples`) can bound how long it
/// waits for data via `recv_timeout` — a raw `Read::read` on a child's stdout
/// pipe has no timeout in std, so a stalled/starved ffmpeg process (common
/// under `IDLE_PRIORITY_CLASS` during a background scan, or simply a
/// malformed file ffmpeg gets stuck on) previously blocked the caller
/// forever. The bounded channel (`capacity`, see `stdout_chunk_capacity`)
/// applies natural backpressure: this thread blocks on `send` once the
/// consumer falls behind, so it can't buffer unboundedly ahead of a slow
/// reader.
fn spawn_stdout_reader(mut stdout: std::process::ChildStdout, capacity: usize, boost_priority: bool) -> mpsc::Receiver<StreamChunk> {
    let (tx, rx) = mpsc::sync_channel::<StreamChunk>(capacity);
    std::thread::spawn(move || {
        if boost_priority {
            super::apply_high_priority();
        }
        let mut buf = vec![0u8; 65536];
        loop {
            match stdout.read(&mut buf) {
                Ok(0) => {
                    let _ = tx.send(StreamChunk::Eof);
                    break;
                }
                Ok(n) => {
                    if tx.send(StreamChunk::Data(buf[..n].to_vec())).is_err() {
                        break; // consumer dropped the stream — stop reading
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => {
                    let _ = tx.send(StreamChunk::Err(e.to_string()));
                    break;
                }
            }
        }
    });
    rx
}

/// How long `next_samples` waits for the next chunk before giving up on this
/// stream. Generous — a low-priority background-scan ffmpeg process can
/// legitimately go a couple of seconds between scheduler slices — but finite,
/// so a genuinely stuck/hung ffmpeg (the actual bug this replaces) surfaces
/// as a clean decode error instead of freezing whichever thread called in.
const STREAM_READ_TIMEOUT: Duration = Duration::from_secs(15);

/// Depth of the reader-thread's stdout channel, in 64 KiB chunks — the
/// actual decoded-ahead buffer for ffmpeg-backed formats (opus/webm/mka),
/// which never go through `decode::open_preloaded`'s RAM-preload cache
/// (ffmpeg reads the real file path itself; piping bytes into its stdin
/// instead was rejected — see `open_preloaded`'s doc comment — because it
/// breaks `-ss`-based O(1) seeking and doubles the SPAWN_LOCK stdin-hang
/// hazard). A fixed capacity of 4 (the old value) is under a second of
/// slack at typical rates — 0.67s at 48kHz stereo, ~0.04s at 192kHz/8ch —
/// leaving almost no tolerance for a slow/contended disk read inside
/// ffmpeg's own file access, which is exactly the class of micro-stutter
/// the RAM-preload cache fixes for symphonia-backed formats but can't
/// reach here. Sizing this to ~10s of decoded-ahead audio instead gets the
/// same stall-tolerance without touching how ffmpeg opens its input or
/// seeks — ffmpeg simply races ahead of playback and the extra decoded
/// PCM sits in this channel.
///
/// Only widened for the realtime playback stream (`low_priority == false`).
/// Background scanners (ReplayGain/waveform) run several of these in
/// parallel with no live deadline to protect, so giving each of them the
/// same depth would multiply memory use for no benefit — those keep the
/// original capacity of 4.
fn stdout_chunk_capacity(sample_rate: u32, channels: usize, low_priority: bool) -> usize {
    if low_priority {
        return 4;
    }
    const CHUNK_BYTES: usize = 65536;
    const TARGET_SECS: usize = 10;
    let bytes_per_sec = sample_rate as usize * channels * 4;
    (bytes_per_sec * TARGET_SECS / CHUNK_BYTES).clamp(4, 256)
}

pub struct FfmpegStream {
    child: Child,
    chunk_rx: mpsc::Receiver<StreamChunk>,
    stream_eof: bool,
    path: PathBuf,
    /// Bytes received but not yet consumed by `next_samples` (a channel
    /// chunk rarely lines up exactly with a requested sample count).
    leftover: Vec<u8>,
    byte_buf: Vec<u8>,
    /// Remembered so `seek()` can respawn at the same OS process priority
    /// the stream was originally opened with — without this, a stream a
    /// background scanner opened at `IDLE_PRIORITY_CLASS` would silently
    /// promote itself to `ABOVE_NORMAL` the moment anything seeked it.
    low_priority: bool,
    /// Remembered so `seek()`'s respawned reader thread gets the same OS
    /// *thread* priority boost as the original one — see `open`'s doc
    /// comment. Independent of `low_priority` (that's the ffmpeg.exe
    /// process's priority class; this is our own reader thread's).
    boost_reader_thread: bool,
    pub sample_rate: u32,
    pub channels: usize,
    pub duration_ms: u64,
}

impl FfmpegStream {
    /// `high_priority` mirrors the "Высокий приоритет аудио" setting
    /// (`PlaybackAtomics::high_priority`) — when on, the reader thread that
    /// pulls ffmpeg's stdout gets the same `ABOVE_NORMAL` OS thread-priority
    /// bump as the `audio-engine` thread (`apply_high_priority`), so a
    /// background CPU hog (shader compilation, a virus scan) is less likely
    /// to delay it past the point the realtime ring buffer underruns. Only
    /// meaningful for the realtime playback stream — background scanners go
    /// through `open_low_priority` instead, which never requests this.
    pub fn open(path: &Path, high_priority: bool) -> Result<Self, String> {
        Self::open_with_priority(path, false, high_priority)
    }

    pub fn open_low_priority(path: &Path) -> Result<Self, String> {
        Self::open_with_priority(path, true, false)
    }

    pub fn open_with_priority(path: &Path, low_priority: bool, boost_reader_thread: bool) -> Result<Self, String> {
        let info = fast_audio_info(path).unwrap_or_else(|| FfmpegAudioInfo {
            sample_rate: 44100,
            channels: 2,
            duration_ms: 0,
            codec: None,
            bitrate_kbps: None,
            title: None,
            artist: None,
            album: None,
            genre: None,
            year: None,
        });

        let (child, chunk_rx) = spawn_ffmpeg(path, None, info.channels, info.sample_rate, low_priority, boost_reader_thread)?;

        Ok(Self {
            child,
            chunk_rx,
            stream_eof: false,
            path: path.to_path_buf(),
            leftover: Vec::new(),
            byte_buf: Vec::new(),
            low_priority,
            boost_reader_thread,
            sample_rate: info.sample_rate,
            channels: info.channels,
            duration_ms: info.duration_ms,
        })
    }

    pub fn next_samples(&mut self, chunk_frames: usize) -> Result<Option<Vec<f32>>, String> {
        let frame_bytes = self.channels * 4;
        let total_bytes = chunk_frames * frame_bytes;

        // Top up `leftover` from the reader-thread channel, with a hard
        // deadline — this is the fix for the actual bug: previously this was
        // a direct blocking `Read::read` on the pipe with no way to give up
        // on a stalled ffmpeg process.
        while self.leftover.len() < total_bytes && !self.stream_eof {
            match self.chunk_rx.recv_timeout(STREAM_READ_TIMEOUT) {
                Ok(StreamChunk::Data(mut bytes)) => self.leftover.append(&mut bytes),
                Ok(StreamChunk::Eof) => self.stream_eof = true,
                Ok(StreamChunk::Err(e)) => return Err(format!("ffmpeg stream read error: {e}")),
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    return Err(format!(
                        "ffmpeg stream stalled (no data for {:?}) on {}",
                        STREAM_READ_TIMEOUT,
                        self.path.display()
                    ));
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    self.stream_eof = true;
                }
            }
        }

        let take = total_bytes.min(self.leftover.len());
        if take == 0 {
            return Ok(None);
        }

        // Align strictly to whole audio frames (channels * sizeof(f32)) to prevent channel swapping
        let full_floats_count = (take / frame_bytes) * self.channels;
        if full_floats_count == 0 {
            // A trailing partial frame at true EOF — not enough for even one
            // full sample; drop it rather than looping forever waiting for
            // bytes that will never arrive.
            self.leftover.clear();
            return Ok(None);
        }

        self.byte_buf.clear();
        self.byte_buf.extend(self.leftover.drain(..full_floats_count * 4));

        let mut samples = Vec::with_capacity(full_floats_count);
        for chunk in self.byte_buf.chunks_exact(4) {
            samples.push(f32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        }

        Ok(Some(samples))
    }

    pub fn seek(&mut self, position_ms: u64) -> Result<(), String> {
        let seek_sec = position_ms as f64 / 1000.0;
        let (child, chunk_rx) = spawn_ffmpeg(&self.path, Some(seek_sec), self.channels, self.sample_rate, self.low_priority, self.boost_reader_thread)?;
        // Kill the old process but don't `wait()` for it — this runs on the
        // engine thread inside `resync_streams_for_new_rate`/the `Seek`
        // handler, and reaping a killed child is a blocking syscall this
        // codebase otherwise goes out of its way to keep off that thread.
        // Safe to skip entirely on Windows: `Child` has no explicit `Drop`
        // impl in std, but its inner process/pipe handles do, and those run
        // regardless of whether `wait()` was ever called — there's no
        // zombie-process concept to worry about reaping here (that's a
        // POSIX-only concern). Spawn the replacement first, so a failed
        // respawn leaves the still-working old process in place instead of
        // leaving `self.child` pointing at an already-killed one.
        let _ = self.child.kill();
        self.child = child;
        self.chunk_rx = chunk_rx;
        self.stream_eof = false;
        self.leftover.clear();
        Ok(())
    }
}

impl Drop for FfmpegStream {
    fn drop(&mut self) {
        // See `seek()`'s comment on why skipping `wait()` here is fine.
        let _ = self.child.kill();
    }
}

fn spawn_ffmpeg(
    path: &Path,
    seek_sec: Option<f64>,
    channels: usize,
    sample_rate: u32,
    low_priority: bool,
    boost_reader_thread: bool,
) -> Result<(Child, mpsc::Receiver<StreamChunk>), String> {
    let ffmpeg_bin = resolve_ffmpeg().ok_or_else(|| "ffmpeg binary not found".to_string())?;

    let mut cmd = Command::new(ffmpeg_bin);
    cmd.arg("-v").arg("error");
    cmd.arg("-threads").arg("1");

    if let Some(sec) = seek_sec {
        // `-accurate_seek` has been FFmpeg's default for input seeking since
        // 2.1 (the opt-*out* is `-noaccurate_seek`), so `-ss` before `-i`
        // here already decodes-and-discards to the exact requested
        // timestamp rather than snapping to the nearest keyframe — passed
        // explicitly anyway as insurance against an unusual bundled build
        // that might ship different defaults.
        cmd.arg("-accurate_seek");
        cmd.arg("-ss").arg(format!("{:.3}", sec));
    }

    cmd.arg("-i").arg(path)
        .arg("-threads").arg("1")
        .arg("-f").arg("f32le")
        .arg("-ac").arg(channels.to_string())
        .arg("-ar").arg(sample_rate.to_string())
        .arg("-vn").arg("-sn").arg("-dn")
        .arg("pipe:1");

    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::null());
    cmd.stdin(Stdio::null());

    #[cfg(windows)]
    {
        let priority_flag = if low_priority {
            IDLE_PRIORITY_CLASS
        } else {
            ABOVE_NORMAL_PRIORITY_CLASS
        };
        cmd.creation_flags(CREATE_NO_WINDOW | priority_flag);
    }

    let mut child = spawn_guarded(&mut cmd).map_err(|e| format!("failed to spawn ffmpeg: {e}"))?;
    let stdout = child.stdout.take().ok_or_else(|| "failed to capture ffmpeg stdout".to_string())?;
    let capacity = stdout_chunk_capacity(sample_rate, channels, low_priority);
    let chunk_rx = spawn_stdout_reader(stdout, capacity, boost_reader_thread);

    Ok((child, chunk_rx))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_resolve_ffmpeg_and_ffprobe() {
        let (ffmpeg_opt, origin) = resolve_ffmpeg_with_origin();
        assert!(ffmpeg_opt.is_some(), "ffmpeg should be resolved in development or bundle");
        assert!(origin == "bundled" || origin == "app_data" || origin == "system");

        let (ffprobe_opt, probe_origin) = resolve_ffprobe_with_origin();
        assert!(ffprobe_opt.is_some(), "ffprobe should be resolved in development or bundle");
        assert!(probe_origin == "bundled" || probe_origin == "app_data" || probe_origin == "system");
    }
}
