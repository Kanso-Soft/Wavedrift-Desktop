use serde::Serialize;
use tauri::{AppHandle, Emitter};

pub const MAIN_WINDOW: &str = "main";
pub const VIDEO_WINDOW: &str = "video";

pub const PLAYER_STATE: &str = "player:state";
pub const PLAYER_PROGRESS: &str = "player:progress";
pub const PLAYER_SPECTRUM: &str = "player:spectrum";
pub const PLAYER_TRACK_CHANGED: &str = "player:track_changed";
pub const PLAYER_ERROR: &str = "player:error";
pub const LIBRARY_CHANGED: &str = "library:changed";
pub const LIBRARY_PLAY_STATS: &str = "library:play_stats";
pub const LIBRARY_SCAN_PROGRESS: &str = "library:scan_progress";
pub const LIBRARY_SCAN_CANCELLED: &str = "library:scan_cancelled";
pub const CONVERTER_PROGRESS: &str = "converter:progress";
pub const FFMPEG_UPDATE_PROGRESS: &str = "ffmpeg:update_progress";
pub const VST_STATE_CHANGED: &str = "vst:state_changed";
pub const PLAYER_DEVICE_CHANGED: &str = "player:device_changed";
pub const REPLAYGAIN_PROGRESS: &str = "replaygain:progress";
pub const REPLAYGAIN_COMPLETE: &str = "replaygain:complete";
pub const WAVEFORM_SCAN_PROGRESS: &str = "waveform:scan_progress";
pub const WAVEFORM_SCAN_COMPLETE: &str = "waveform:scan_complete";
pub const APP_SAFE_MODE_TRIGGERED: &str = "app:safe_mode_triggered";
pub const WINDOW_VISIBILITY: &str = "window:visibility";

#[derive(Clone, Serialize)]
pub struct WaveformScanProgressPayload {
    pub current: usize,
    pub total: usize,
    pub track_title: String,
}

#[derive(Clone, Serialize)]
pub struct ReplayGainProgressPayload {
    pub current: usize,
    pub total: usize,
    pub track_title: String,
}

#[derive(Clone, Serialize)]
pub struct DeviceChangedPayload {
    pub device_name: String,
}

#[derive(Clone, Serialize)]
pub struct VstStateChangedPayload {
    pub instance_id: String,
    pub state_base64: Option<String>,
}

#[derive(Clone, Serialize)]
pub struct FfmpegUpdatePayload {
    pub status: String,
    pub percent: f32,
    pub message: String,
}

#[derive(Clone, Serialize)]
pub struct ProgressPayload {
    pub position_ms: u64,
    pub duration_ms: u64,
}

#[derive(Clone, Serialize)]
pub struct PlayerErrorPayload {
    pub track_id: Option<i64>,
    pub message: String,
}

#[derive(Clone, Serialize)]
pub struct LibraryChangedPayload {
    pub added: u32,
    pub updated: u32,
    pub removed: u32,
}

#[derive(Clone, Serialize)]
pub struct ScanProgressPayload {
    pub root: String,
    pub done: u32,
    pub total: u32,
    pub phase: &'static str,
}

#[derive(Clone, Serialize)]
pub struct TrackPlayStatsPayload {
    pub track_id: i64,
    pub play_count: i64,
    pub last_played_at: i64,
}

#[derive(Clone, Serialize)]
pub struct ConverterProgressPayload {
    pub index: usize,
    pub total: usize,
    pub current_track: String,
    pub output_path: String,
    pub percent: f32,
    pub status: String,
    pub error: Option<String>,
    pub completed: bool,
    pub cancelled: bool,
}

/// Every emit funnels through here so a bad window label is a single fix,
/// not a scattered one — `emit_to` (not broadcast `emit`) since there is
/// only ever one window worth talking to.
pub fn emit<S: Serialize + Clone>(app: &AppHandle, event: &str, payload: S) {
    if let Err(e) = app.emit_to(MAIN_WINDOW, event, payload) {
        log::warn!("emit {event} failed: {e}");
    }
}
