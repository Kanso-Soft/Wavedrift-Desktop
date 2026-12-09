use std::sync::atomic::{AtomicBool, AtomicUsize};
use std::sync::{Arc, Mutex, MutexGuard};

use crate::audio::PlayerHandle;
use crate::library::db::Pool;
use crate::playback::Queue;
use crate::watcher::Watcher;

pub struct AppState {
    pub player: PlayerHandle,
    pub db: Pool,
    pub watcher: Arc<Watcher>,
    pub queue: Mutex<Queue>,
    pub minimize_to_tray: AtomicBool,
    pub trim_ram_in_tray: AtomicBool,
    /// Rust-side mirror of the frontend's "Cinema (Beta)" toggle, persisted
    /// in `ui_state` the same way as `minimize_to_tray`. Exists so the tray
    /// menu and cold-start/single-instance file-association routing (both
    /// pure Rust, no access to the frontend's localStorage) can honor the
    /// same disabled-by-default Beta gate the frontend enforces, instead of
    /// silently ignoring it like the original Cinema implementation did.
    pub cinema_enabled: AtomicBool,
    /// Whether Cinema gets its OWN separate tray icon (distinct from
    /// Studio's), persisted the same way as `minimize_to_tray`. Off by
    /// default — opt-in, not everyone wants a second tray icon; Studio's
    /// own tray already has a menu item to open Cinema regardless.
    pub cinema_separate_tray: AtomicBool,
    /// When true, opening a video file from Explorer / tray always creates a
    /// NEW independent Cinema window (labeled `video-<timestamp>`) instead of
    /// reusing / switching the existing one. Off by default.
    pub cinema_allow_multi_windows: AtomicBool,
    /// When true, trimming WebView2 RAM is scheduled when Cinema is minimized/hidden
    /// in tray (subject to the global invariant that no window is visible on screen).
    pub cinema_trim_ram_in_tray: AtomicBool,
    pub spectrum_bars: AtomicUsize,
    /// FFT window length (in samples) the spectrum analyzer uses — same
    /// "read fresh by the spectrum ticker every tick" shape as `spectrum_bars`,
    /// just controlling frequency resolution instead of bar count.
    pub spectrum_fft_len: AtomicUsize,
    /// Mirrors the setting read once at startup to decide the audio-engine
    /// and WASAPI-exclusive-pump threads' OS priority (see `audio::PlayerHandle::spawn`
    /// and `audio::wasapi_exclusive`) — stored here only so the setting can be
    /// persisted/read back the same way `minimize_to_tray` is; changing it live
    /// does not retroactively reprioritize already-spawned threads.
    pub high_priority_audio: AtomicBool,
    /// Whether the currently active DSP chain has an enabled "replaygain"
    /// item — set from `player_set_dsp_chain`, read by
    /// `commands::player::ensure_track_loudness` so a background loudness
    /// analysis (a full decode of the track) is only ever kicked off when
    /// the feature is actually in use, not on every single track switch
    /// regardless of whether anything reads the result.
    pub replaygain_enabled: AtomicBool,
    /// When `true`, background opportunistic library scanning for ReplayGain (EBU R128)
    /// automatically runs on startup, watcher events, and track switches.
    /// When `false` (default), background auto-scan is completely disabled and ReplayGain
    /// is calculated only when explicitly launched by the user via manual buttons.
    pub auto_scan_replaygain: AtomicBool,
    /// When `true`, background opportunistic library scanning for track waveforms
    /// automatically pre-computes waveform peaks for all tracks in the library.
    /// When `false` (default), library-wide scan is disabled, and waveform pre-scan
    /// is confined only to the active playback queue lookahead (upcoming 10 tracks).
    pub auto_scan_waveforms: AtomicBool,
    /// When `true` the spectrum ticker reads `viz_pre_dsp` (pre-DSP signal)
    /// instead of the post-DSP `viz` ring — toggled live via
    /// `player_set_spectrum_source`.
    pub spectrum_pre_dsp: AtomicBool,
    /// When `false`, the spectrum ticker is paused: no FFT calculation and no IPC events.
    pub spectrum_enabled: AtomicBool,
}

/// Recovers from a poisoned mutex instead of propagating the panic to every
/// future caller — one panicking command shouldn't brick the rest of the
/// session for every command after it. The panic itself is already logged
/// wherever it originally happened; this just stops it from cascading.
pub fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    match m.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}
