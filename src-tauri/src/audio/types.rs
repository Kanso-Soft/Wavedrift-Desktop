use std::path::PathBuf;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
pub enum RepeatMode {
    #[default]
    Off,
    All,
    One,
}

// Deliberately no `#[derive(Debug)]` here (and nothing in this codebase
// formats a `PlayerCommand` with `{:?}`) — `TrackLoaded` carries a
// `Result<OpenedTrack, String>`, and `OpenedTrack`'s `DecoderBackend` holds
// `Box<dyn FormatReader>`/`Box<dyn Decoder>` trait objects that don't
// implement `Debug`.
pub enum PlayerCommand {
    /// `start_paused`: when true, loads the track (and lets a follow-up
    /// `Seek` reposition it) without ever setting `atomics.playing` — used
    /// by session-restore-on-startup, where the whole point is to have the
    /// track ready at the right position without an audible start. A plain
    /// "play then immediately pause" from the caller doesn't achieve this:
    /// `playing` flips true the instant this command is processed, and the
    /// realtime output callback runs independently of how fast the
    /// follow-up `TogglePause` IPC round-trip lands — real audio would play
    /// in the gap.
    LoadAndPlay { path: PathBuf, track_id: i64, start_paused: bool },
    /// Delivered by a short-lived `audio-loader` thread once
    /// `decode::open_preloaded` finishes for a `LoadAndPlay` — the actual
    /// (possibly slow, disk-bound) file read never happens on this thread,
    /// see `LoadAndPlay`'s handler in `engine.rs`. `generation` is compared
    /// against the engine's own counter to discard a load a later
    /// `LoadAndPlay` has already superseded (a rapid track skip).
    TrackLoaded {
        generation: u64,
        track_id: i64,
        start_paused: bool,
        path: PathBuf,
        result: Result<super::decode::OpenedTrack, String>,
    },
    TogglePause,
    #[allow(dead_code)]
    Pause,
    #[allow(dead_code)]
    Resume,
    Stop,
    Seek(u64), // ms
    SetVolume(f32), // 0.0..=1.0
    SetOutputDevice(Option<String>),
    SetWasapiExclusive(bool),
    SetBufferMs(u32),
    SetDspChain { chain: Vec<crate::audio::dsp::DspItemConfig>, flush: bool },
    SetDspRouting { routing: crate::audio::dsp::DspRoutingConfig, flush: bool },
    /// Delivered once a background loudness analysis (or a cache hit)
    /// resolves for `track_id` — the engine applies it only if that's still
    /// the track actually playing (`atomics.current_track_id`), so a result
    /// for a track the user has since skipped past is silently dropped.
    SetTrackLoudness { track_id: i64, loudness: crate::audio::dsp::replaygain::TrackLoudness },
    /// Gapless Playback: Preload next track in the background so it can be stitched
    /// sample-accurately with 0ms gap when the current track finishes.
    PreloadNext { path: PathBuf, track_id: i64 },
    /// Cancels any preloaded next track so playback halts on track boundary.
    CancelPreload,
    /// Delivered by the background preload thread once `decode::open_preloaded` finishes.
    NextTrackLoaded {
        generation: u64,
        track_id: i64,
        #[allow(dead_code)]
        path: PathBuf,
        result: Result<super::decode::OpenedTrack, String>,
    },
    Shutdown,
}

#[derive(Debug, Clone)]
pub enum EngineEvent {
    TrackStarted { track_id: i64, duration_ms: u64 },
    TrackEnded { track_id: i64, is_gapless: bool },
    /// Emitted when current track is within ~5 seconds of finishing (or decoder hit EOF)
    /// and no next track is preloaded yet, prompting the event bridge to send `PreloadNext`.
    NeedsNextTrack { current_track_id: i64 },
    Error { track_id: Option<i64>, message: String },
    OutputDeviceChanged { device_name: String },
    Paused,
    Resumed,
    Stopped,
}
