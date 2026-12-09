use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use super::video::{probe_duration_secs, spawn_video_ffmpeg_pipe, RAM_VIDEO_BUDGET_CAP};

const FRAGMENT_DURATION_US: u32 = 2_000_000; // 2s fMP4 fragments
const MAX_BOX_BYTES: usize = 128 * 1024 * 1024;
const MAX_ACTIVE_SESSIONS: usize = 6;
const INIT_WAIT_TIMEOUT: Duration = Duration::from_secs(20);
const SEG_WAIT_TIMEOUT: Duration = Duration::from_secs(10);

static NEXT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RamMseSessionInfo {
    pub session_id: u64,
    pub epoch: u64,
    pub mime_candidates: Vec<String>,
    pub duration_secs: f64,
}

struct RamFragment {
    seq: u64,
    data: Vec<u8>,
}

struct SessionInner {
    epoch: u64,
    closed: bool,
    init_ready: bool,
    init_failed: bool,
    init_error: Option<String>,
    init_segment: Vec<u8>,
    mime_candidates: Vec<String>,
    fragments: VecDeque<RamFragment>,
    next_write_seq: u64,
    eof: bool,
    active_child: Option<Arc<Mutex<Option<std::process::Child>>>>,
    max_ahead_fragments: usize,
    max_bytes: usize,
    last_activity: std::time::Instant,
}

pub struct RamMseSession {
    pub id: u64,
    source: PathBuf,
    audio_track_idx: u32,
    audio_codec_hint: String,
    is_transcode: bool,
    allow_hw: bool,
    duration_secs: f64,
    inner: Mutex<SessionInner>,
    cv: Condvar,
}

static SESSIONS: std::sync::LazyLock<Mutex<HashMap<u64, Arc<RamMseSession>>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

fn kill_child_handle(handle: &Arc<Mutex<Option<std::process::Child>>>) {
    if let Ok(mut guard) = handle.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn close_session_inner(session: &Arc<RamMseSession>) {
    let old_child = {
        let mut inner = session.inner.lock().unwrap_or_else(|p| p.into_inner());
        inner.closed = true;
        inner.epoch = inner.epoch.wrapping_add(1);
        inner.fragments.clear();
        inner.active_child.take()
    };
    session.cv.notify_all();
    if let Some(h) = old_child {
        std::thread::spawn(move || kill_child_handle(&h));
    }
}

/// Reads a single ISO BMFF (MP4) top-level box from `reader`.
/// Returns `Ok(None)` on clean EOF at box start.
pub(crate) fn read_mp4_box<R: Read>(reader: &mut R) -> std::io::Result<Option<(String, Vec<u8>)>> {
    let mut header = [0u8; 8];
    let mut read_hdr = 0;
    while read_hdr < 8 {
        match reader.read(&mut header[read_hdr..]) {
            Ok(0) => {
                if read_hdr == 0 {
                    return Ok(None);
                }
                return Err(std::io::Error::new(
                    std::io::ErrorKind::UnexpectedEof,
                    "truncated mp4 box header",
                ));
            }
            Ok(n) => read_hdr += n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }

    let size32 = u32::from_be_bytes([header[0], header[1], header[2], header[3]]);
    let box_type = String::from_utf8_lossy(&header[4..8]).to_string();

    let (total_size, ext_hdr_len): (usize, usize) = if size32 == 1 {
        let mut ext = [0u8; 8];
        reader.read_exact(&mut ext)?;
        let size64 = u64::from_be_bytes(ext);
        if size64 < 16 || size64 > MAX_BOX_BYTES as u64 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidData,
                format!("invalid extended mp4 box size: {size64}"),
            ));
        }
        (size64 as usize, 8)
    } else if size32 < 8 || size32 as usize > MAX_BOX_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("invalid mp4 box size: {size32}"),
        ));
    } else {
        (size32 as usize, 0)
    };

    let mut buf = vec![0u8; total_size];
    buf[..8].copy_from_slice(&header);
    let hdr_total = 8 + ext_hdr_len;
    if total_size > hdr_total {
        reader.read_exact(&mut buf[hdr_total..])?;
    }
    if ext_hdr_len == 8 {
        // Store the 64-bit size bytes right after standard 8-byte header
        // so the emitted box remains byte-accurate.
        let size64 = (total_size as u64).to_be_bytes();
        buf[8..16].copy_from_slice(&size64);
    }

    Ok(Some((box_type, buf)))
}

fn find_subbox<'a>(data: &'a [u8], target: &[u8; 4]) -> Option<&'a [u8]> {
    let mut pos = 0usize;
    while pos + 8 <= data.len() {
        let size32 = u32::from_be_bytes([data[pos], data[pos + 1], data[pos + 2], data[pos + 3]]);
        let kind = &data[pos + 4..pos + 8];
        let (size, hdr) = if size32 == 1 && pos + 16 <= data.len() {
            let s64 = u64::from_be_bytes(data[pos + 8..pos + 16].try_into().ok()?);
            (s64 as usize, 16usize)
        } else {
            (size32 as usize, 8usize)
        };
        if size < hdr || pos + size > data.len() {
            break;
        }
        if kind == target {
            return Some(&data[pos + hdr..pos + size]);
        }
        if matches!(kind, b"moov" | b"trak" | b"mdia" | b"minf" | b"stbl" | b"avc1" | b"avc3" | b"hvc1" | b"hev1" | b"vp09" | b"av01" | b"mp4a") {
            let child_offset = match kind {
                b"avc1" | b"avc3" | b"hvc1" | b"hev1" | b"vp09" | b"av01" => 78, // VisualSampleEntry header
                b"mp4a" => 28, // AudioSampleEntry header
                _ => 0,
            };
            if hdr + child_offset < size {
                if let Some(found) = find_subbox(&data[pos + hdr + child_offset..pos + size], target) {
                    return Some(found);
                }
            }
        } else if kind == b"stsd" && hdr + 8 < size {
            if let Some(found) = find_subbox(&data[pos + hdr + 8..pos + size], target) {
                return Some(found);
            }
        }
        pos += size;
    }
    None
}

/// Extracts candidate RFC-6381 MIME type strings from a `ftyp + moov` init segment.
pub(crate) fn detect_mime_candidates(moov_box: &[u8]) -> Vec<String> {
    let mut video_codecs: Vec<String> = Vec::new();
    let mut audio_codecs: Vec<String> = Vec::new();

    if let Some(avcc) = find_subbox(moov_box, b"avcC") {
        if avcc.len() >= 4 {
            video_codecs.push(format!("avc1.{:02x}{:02x}{:02x}", avcc[1], avcc[2], avcc[3]));
        }
    }
    if video_codecs.is_empty() {
        if let Some(hvcc) = find_subbox(moov_box, b"hvcC") {
            if hvcc.len() >= 13 {
                let b1 = hvcc[1];
                let profile_space = (b1 >> 6) & 0x03;
                let tier = if (b1 & 0x20) != 0 { 'H' } else { 'L' };
                let profile_idc = b1 & 0x1F;
                let level_idc = hvcc[12];
                let space_str = match profile_space {
                    1 => "A",
                    2 => "B",
                    3 => "C",
                    _ => "",
                };
                let compat = u32::from_be_bytes([hvcc[2], hvcc[3], hvcc[4], hvcc[5]]);
                let compat_rev = compat.reverse_bits();
                let tag = if find_subbox(moov_box, b"hev1").is_some() { "hev1" } else { "hvc1" };
                video_codecs.push(format!("{tag}.{space_str}{profile_idc}.{compat_rev:x}.{tier}{level_idc}.B0"));
                let alt_tag = if tag == "hvc1" { "hev1" } else { "hvc1" };
                video_codecs.push(format!("{alt_tag}.{space_str}{profile_idc}.{compat_rev:x}.{tier}{level_idc}.B0"));
            } else {
                video_codecs.push("hvc1.1.6.L93.B0".to_string());
                video_codecs.push("hev1.1.6.L93.B0".to_string());
            }
        }
    }
    if video_codecs.is_empty() {
        if find_subbox(moov_box, b"vp09").is_some() {
            video_codecs.push("vp09.00.41.08".to_string());
        } else if let Some(av1c) = find_subbox(moov_box, b"av1C") {
            if av1c.len() >= 4 {
                let seq_profile = (av1c[1] >> 5) & 0x07;
                let seq_level_idx = av1c[1] & 0x1F;
                let seq_tier = if (av1c[2] & 0x80) != 0 { 'H' } else { 'M' };
                let high_bit = (av1c[2] & 0x40) != 0;
                let twelve_bit = (av1c[2] & 0x20) != 0;
                let bit_depth = if twelve_bit { 12 } else if high_bit { 10 } else { 8 };
                video_codecs.push(format!("av01.{seq_profile}.{seq_level_idx:02}{seq_tier}.{bit_depth:02}"));
            } else {
                video_codecs.push("av01.0.04M.08".to_string());
            }
        }
    }
    if video_codecs.is_empty() {
        video_codecs.push("avc1.640028".to_string());
        video_codecs.push("avc1.42E01E".to_string());
    }

    if find_subbox(moov_box, b"mp4a").is_some() {
        audio_codecs.push("mp4a.40.2".to_string());
    }

    let mut mimes = Vec::new();
    for vc in &video_codecs {
        if audio_codecs.is_empty() {
            mimes.push(format!("video/mp4; codecs=\"{vc}\""));
        } else {
            for ac in &audio_codecs {
                mimes.push(format!("video/mp4; codecs=\"{vc}, {ac}\""));
            }
        }
    }
    mimes
}

fn start_epoch(session: &Arc<RamMseSession>, start_secs: f64) -> Result<u64, String> {
    let old_child = {
        let mut inner = session.inner.lock().unwrap_or_else(|p| p.into_inner());
        if inner.closed {
            return Err("RAM session is closed".to_string());
        }
        inner.epoch = inner.epoch.wrapping_add(1);
        inner.init_ready = false;
        inner.init_failed = false;
        inner.init_error = None;
        inner.init_segment.clear();
        inner.mime_candidates.clear();
        inner.fragments.clear();
        inner.next_write_seq = 0;
        inner.eof = false;
        inner.last_activity = std::time::Instant::now();
        inner.active_child.take()
    };
    session.cv.notify_all();
    if let Some(h) = old_child {
        kill_child_handle(&h);
    }

    let my_epoch = session.inner.lock().unwrap_or_else(|p| p.into_inner()).epoch;
    let mut child = spawn_video_ffmpeg_pipe(
        &session.source,
        session.audio_track_idx,
        &session.audio_codec_hint,
        session.is_transcode,
        session.allow_hw,
        None,
        Some(start_secs),
        Some(FRAGMENT_DURATION_US),
    )
    .map_err(|e| format!("Failed to start FFmpeg RAM stream: {e}"))?;

    let stdout = child.stdout.take().ok_or_else(|| "FFmpeg stdout unavailable".to_string())?;
    let child_arc = Arc::new(Mutex::new(Some(child)));
    {
        let mut inner = session.inner.lock().unwrap_or_else(|p| p.into_inner());
        if inner.closed || inner.epoch != my_epoch {
            drop(inner);
            kill_child_handle(&child_arc);
            return Err("Session superseded before reader launch".to_string());
        }
        inner.active_child = Some(child_arc.clone());
    }

    let sess_clone = session.clone();
    std::thread::Builder::new()
        .name(format!("wavedrift-ram-mse-{}-e{}", session.id, my_epoch))
        .spawn(move || {
            run_reader_loop(sess_clone, my_epoch, stdout, child_arc);
        })
        .map_err(|e| format!("Failed to spawn RAM reader thread: {e}"))?;

    // Wait for `ftyp + moov` init segment so MIME candidates are known before returning.
    let mut inner = session.inner.lock().unwrap_or_else(|p| p.into_inner());
    let deadline = std::time::Instant::now() + INIT_WAIT_TIMEOUT;
    while !inner.init_ready && !inner.init_failed && !inner.closed && inner.epoch == my_epoch {
        let now = std::time::Instant::now();
        if now >= deadline {
            let timed_out_child = if inner.epoch == my_epoch {
                inner.init_failed = true;
                inner.init_error = Some("Timed out waiting for fMP4 init segment".to_string());
                inner.active_child.take()
            } else {
                None
            };
            drop(inner);
            if let Some(h) = timed_out_child {
                kill_child_handle(&h);
            }
            session.cv.notify_all();
            return Err("Timed out waiting for fMP4 init segment".to_string());
        }
        let (guard, _) = session.cv.wait_timeout(inner, deadline - now).unwrap_or_else(|p| p.into_inner());
        inner = guard;
    }

    if inner.closed || inner.epoch != my_epoch {
        return Err("RAM stream interrupted".to_string());
    }
    if inner.init_failed {
        return Err(inner.init_error.clone().unwrap_or_else(|| "Failed to initialize fMP4 stream".to_string()));
    }
    Ok(my_epoch)
}

fn run_reader_loop(
    session: Arc<RamMseSession>,
    my_epoch: u64,
    mut stdout: std::process::ChildStdout,
    child_arc: Arc<Mutex<Option<std::process::Child>>>,
) {
    let mut ftyp_bytes: Option<Vec<u8>> = None;
    let mut pending_moof: Option<Vec<u8>> = None;

    loop {
        {
            let inner = session.inner.lock().unwrap_or_else(|p| p.into_inner());
            if inner.closed || inner.epoch != my_epoch {
                break;
            }
        }

        let next_box = match read_mp4_box(&mut stdout) {
            Ok(Some(b)) => b,
            Ok(None) => {
                let mut inner = session.inner.lock().unwrap_or_else(|p| p.into_inner());
                if !inner.closed && inner.epoch == my_epoch {
                    if !inner.init_ready {
                        inner.init_failed = true;
                        inner.init_error = Some("EOF before moov init segment".to_string());
                    }
                    inner.eof = true;
                    session.cv.notify_all();
                }
                break;
            }
            Err(e) => {
                let mut inner = session.inner.lock().unwrap_or_else(|p| p.into_inner());
                if !inner.closed && inner.epoch == my_epoch {
                    if !inner.init_ready {
                        inner.init_failed = true;
                        inner.init_error = Some(e.to_string());
                    }
                    inner.eof = true;
                    session.cv.notify_all();
                }
                break;
            }
        };

        let (kind, bytes) = next_box;
        match kind.as_str() {
            "ftyp" => {
                ftyp_bytes = Some(bytes);
            }
            "moov" => {
                let mimes = detect_mime_candidates(&bytes);
                let mut init = ftyp_bytes.take().unwrap_or_default();
                init.extend_from_slice(&bytes);
                let mut inner = session.inner.lock().unwrap_or_else(|p| p.into_inner());
                if !inner.closed && inner.epoch == my_epoch {
                    inner.init_segment = init;
                    inner.mime_candidates = mimes;
                    inner.init_ready = true;
                    session.cv.notify_all();
                }
            }
            "moof" => {
                pending_moof = Some(bytes);
            }
            "mdat" => {
                if let Some(mut moof) = pending_moof.take() {
                    moof.extend_from_slice(&bytes);
                    let mut inner = session.inner.lock().unwrap_or_else(|p| p.into_inner());
                    loop {
                        if inner.closed || inner.epoch != my_epoch {
                            drop(inner);
                            kill_child_handle(&child_arc);
                            return;
                        }
                        let cur_bytes: usize = inner.fragments.iter().map(|f| f.data.len()).sum();
                        let allow = inner.fragments.is_empty()
                            || (inner.fragments.len() < inner.max_ahead_fragments && cur_bytes + moof.len() <= inner.max_bytes);
                        if allow {
                            let seq = inner.next_write_seq;
                            inner.next_write_seq += 1;
                            inner.fragments.push_back(RamFragment { seq, data: moof });
                            session.cv.notify_all();
                            break;
                        }
                        let (guard, _) = session
                            .cv
                            .wait_timeout(inner, Duration::from_millis(250))
                            .unwrap_or_else(|p| p.into_inner());
                        inner = guard;
                    }
                }
            }
            _ => {
                // Skip styp, sidx, free, skip, mfra, etc.
            }
        }
    }

    kill_child_handle(&child_arc);
}

#[tauri::command]
pub async fn video_ram_open(
    video_path: String,
    audio_track_idx: u32,
    audio_codec_hint: String,
    is_transcode: bool,
    allow_hw: bool,
    start_secs: f64,
    buffer_secs: u32,
    max_ram_mb: u32,
    replace_session_id: Option<u64>,
) -> Result<RamMseSessionInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(old_id) = replace_session_id {
            let old = SESSIONS.lock().unwrap_or_else(|p| p.into_inner()).remove(&old_id);
            if let Some(s) = old {
                close_session_inner(&s);
            }
        }

        // Evict stale oldest sessions if exceeding concurrent cap
        {
            let mut map = SESSIONS.lock().unwrap_or_else(|p| p.into_inner());
            while map.len() >= MAX_ACTIVE_SESSIONS {
                if let Some(oldest_id) = map
                    .iter()
                    .min_by_key(|(_, s)| s.inner.lock().unwrap_or_else(|p| p.into_inner()).last_activity)
                    .map(|(k, _)| *k)
                {
                    if let Some(s) = map.remove(&oldest_id) {
                        close_session_inner(&s);
                    }
                } else {
                    break;
                }
            }
        }

        let source = PathBuf::from(&video_path);
        if !source.exists() || !source.is_file() {
            return Err("Video file not found".to_string());
        }

        let duration_secs = probe_duration_secs(&source).unwrap_or(0.0);
        let max_ahead_fragments = ((buffer_secs.clamp(5, 120) as usize) / 2).max(4);
        let max_bytes = ((max_ram_mb.clamp(64, 512) as usize) * 1024 * 1024).min(RAM_VIDEO_BUDGET_CAP);
        let session_id = NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed);

        let session = Arc::new(RamMseSession {
            id: session_id,
            source,
            audio_track_idx,
            audio_codec_hint,
            is_transcode,
            allow_hw,
            duration_secs,
            inner: Mutex::new(SessionInner {
                epoch: 0,
                closed: false,
                init_ready: false,
                init_failed: false,
                init_error: None,
                init_segment: Vec::new(),
                mime_candidates: Vec::new(),
                fragments: VecDeque::new(),
                next_write_seq: 0,
                eof: false,
                active_child: None,
                max_ahead_fragments,
                max_bytes,
                last_activity: std::time::Instant::now(),
            }),
            cv: Condvar::new(),
        });

        SESSIONS.lock().unwrap_or_else(|p| p.into_inner()).insert(session_id, session.clone());

        match start_epoch(&session, start_secs.max(0.0)) {
            Ok(epoch) => {
                let inner = session.inner.lock().unwrap_or_else(|p| p.into_inner());
                Ok(RamMseSessionInfo {
                    session_id,
                    epoch,
                    mime_candidates: inner.mime_candidates.clone(),
                    duration_secs,
                })
            }
            Err(e) => {
                SESSIONS.lock().unwrap_or_else(|p| p.into_inner()).remove(&session_id);
                close_session_inner(&session);
                Err(e)
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn video_ram_seek(session_id: u64, start_secs: f64) -> Result<RamMseSessionInfo, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let session = SESSIONS
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .get(&session_id)
            .cloned()
            .ok_or_else(|| "RAM session not found".to_string())?;
        let epoch = start_epoch(&session, start_secs.max(0.0))?;
        let inner = session.inner.lock().unwrap_or_else(|p| p.into_inner());
        Ok(RamMseSessionInfo {
            session_id,
            epoch,
            mime_candidates: inner.mime_candidates.clone(),
            duration_secs: session.duration_secs,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn video_ram_close(session_id: u64) -> Result<(), String> {
    let old = SESSIONS.lock().unwrap_or_else(|p| p.into_inner()).remove(&session_id);
    if let Some(s) = old {
        close_session_inner(&s);
    }
    Ok(())
}

pub fn clear_idle_ram_mse_sessions() -> usize {
    let mut map = SESSIONS.lock().unwrap_or_else(|p| p.into_inner());
    let mut freed = 0usize;
    let keys: Vec<u64> = map.keys().copied().collect();
    for id in keys {
        if let Some(s) = map.remove(&id) {
            let bytes: usize = {
                let inner = s.inner.lock().unwrap_or_else(|p| p.into_inner());
                inner.init_segment.len() + inner.fragments.iter().map(|f| f.data.len()).sum::<usize>()
            };
            freed += bytes;
            close_session_inner(&s);
        }
    }
    freed
}

fn cors_response(status: tauri::http::StatusCode, body: Vec<u8>) -> tauri::http::Response<Vec<u8>> {
    tauri::http::Response::builder()
        .status(status)
        .header("Access-Control-Allow-Origin", "*")
        .header("Access-Control-Expose-Headers", "X-Ram-Seq, X-Ram-Eof")
        .header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        .header("Content-Type", "application/octet-stream")
        .header("Content-Length", body.len().to_string())
        .body(body)
        .unwrap()
}

pub fn handle_ram_mse_request(request: &tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let query = request.uri().query().unwrap_or("");
    let mut session_id = 0u64;
    let mut epoch = 0u64;
    let mut kind = String::new();
    let mut seq = 0u64;

    for param in query.split('&') {
        if let Some(v) = param.strip_prefix("session=") {
            session_id = v.parse().unwrap_or(0);
        } else if let Some(v) = param.strip_prefix("epoch=") {
            epoch = v.parse().unwrap_or(0);
        } else if let Some(v) = param.strip_prefix("kind=") {
            kind = v.to_string();
        } else if let Some(v) = param.strip_prefix("seq=") {
            seq = v.parse().unwrap_or(0);
        }
    }

    let Some(session) = SESSIONS.lock().unwrap_or_else(|p| p.into_inner()).get(&session_id).cloned() else {
        return cors_response(tauri::http::StatusCode::GONE, Vec::new());
    };

    if kind == "init" {
        let inner = session.inner.lock().unwrap_or_else(|p| p.into_inner());
        if inner.closed || inner.epoch != epoch || !inner.init_ready {
            return cors_response(tauri::http::StatusCode::GONE, Vec::new());
        }
        return cors_response(tauri::http::StatusCode::OK, inner.init_segment.clone());
    }

    if kind == "seg" {
        let mut inner = session.inner.lock().unwrap_or_else(|p| p.into_inner());
        inner.last_activity = std::time::Instant::now();
        let deadline = std::time::Instant::now() + SEG_WAIT_TIMEOUT;
        loop {
            if inner.closed || inner.epoch != epoch {
                return cors_response(tauri::http::StatusCode::GONE, Vec::new());
            }
            if let Some(pos) = inner.fragments.iter().position(|f| f.seq == seq) {
                let data = inner.fragments[pos].data.clone();
                // Reclaim everything strictly older than `seq - 1` immediately!
                while inner.fragments.front().is_some_and(|f| f.seq + 1 < seq) {
                    inner.fragments.pop_front();
                }
                session.cv.notify_all();
                return tauri::http::Response::builder()
                    .status(tauri::http::StatusCode::OK)
                    .header("Access-Control-Allow-Origin", "*")
                    .header("Access-Control-Expose-Headers", "X-Ram-Seq, X-Ram-Eof")
                    .header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
                    .header("Content-Type", "application/octet-stream")
                    .header("Content-Length", data.len().to_string())
                    .header("X-Ram-Seq", seq.to_string())
                    .header("X-Ram-Eof", "0")
                    .body(data)
                    .unwrap();
            }
            if inner.eof && seq >= inner.next_write_seq {
                return tauri::http::Response::builder()
                    .status(tauri::http::StatusCode::NO_CONTENT)
                    .header("Access-Control-Allow-Origin", "*")
                    .header("Access-Control-Expose-Headers", "X-Ram-Seq, X-Ram-Eof")
                    .header("X-Ram-Seq", seq.to_string())
                    .header("X-Ram-Eof", "1")
                    .body(Vec::new())
                    .unwrap();
            }
            // Also evict any older segments below current request if seq skipped ahead
            if inner.fragments.front().is_some_and(|f| f.seq + 1 < seq) {
                while inner.fragments.front().is_some_and(|f| f.seq + 1 < seq) {
                    inner.fragments.pop_front();
                }
                session.cv.notify_all();
            }

            let now = std::time::Instant::now();
            if now >= deadline {
                return cors_response(tauri::http::StatusCode::GATEWAY_TIMEOUT, Vec::new());
            }
            let (guard, _) = session.cv.wait_timeout(inner, deadline - now).unwrap_or_else(|p| p.into_inner());
            inner = guard;
        }
    }

    cors_response(tauri::http::StatusCode::BAD_REQUEST, Vec::new())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn make_box(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let size = (8 + payload.len()) as u32;
        let mut out = Vec::with_capacity(size as usize);
        out.extend_from_slice(&size.to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(payload);
        out
    }

    #[test]
    fn read_mp4_box_and_detect_avc_aac_mime() {
        let avcc_payload = [1u8, 0x64, 0x00, 0x28, 0xff];
        let avcc = make_box(b"avcC", &avcc_payload);
        let mut avc1_payload = vec![0u8; 78];
        avc1_payload.extend_from_slice(&avcc);
        let avc1 = make_box(b"avc1", &avc1_payload);

        let mut stsd_payload = vec![0u8; 8];
        stsd_payload.extend_from_slice(&avc1);
        let mut mp4a_payload = vec![0u8; 28];
        mp4a_payload.extend_from_slice(&make_box(b"esds", &[0u8; 4]));
        stsd_payload.extend_from_slice(&make_box(b"mp4a", &mp4a_payload));

        let stsd = make_box(b"stsd", &stsd_payload);
        let stbl = make_box(b"stbl", &stsd);
        let minf = make_box(b"minf", &stbl);
        let mdia = make_box(b"mdia", &minf);
        let trak = make_box(b"trak", &mdia);
        let moov = make_box(b"moov", &trak);

        let ftyp = make_box(b"ftyp", b"isom\x00\x00\x02\x00isom");
        let mut stream = ftyp.clone();
        stream.extend_from_slice(&moov);

        let mut cursor = Cursor::new(stream);
        let (t1, b1) = read_mp4_box(&mut cursor).unwrap().unwrap();
        let (t2, b2) = read_mp4_box(&mut cursor).unwrap().unwrap();
        assert!(read_mp4_box(&mut cursor).unwrap().is_none());
        assert_eq!(t1, "ftyp");
        assert_eq!(t2, "moov");
        assert_eq!(b1, ftyp);
        assert_eq!(b2, moov);

        let mimes = detect_mime_candidates(&b2);
        assert_eq!(mimes, vec!["video/mp4; codecs=\"avc1.640028, mp4a.40.2\""]);
    }
}
