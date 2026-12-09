pub mod atomics;
pub mod decode;
pub mod dsp;
pub mod ffmpeg;
pub mod loudness;
mod engine;
pub mod output;
mod resample;
pub mod render;
pub mod types;
pub mod viz;
#[cfg(target_os = "windows")]
pub mod wasapi_exclusive;
#[cfg(target_os = "windows")]
pub mod wasapi_shared;

use std::path::PathBuf;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread;

use crossbeam_channel::{unbounded, Receiver, Sender};
use serde::Serialize;

use atomics::PlaybackAtomics;
pub use types::{EngineEvent, PlayerCommand, RepeatMode};

/// Sends `Shutdown` exactly once, when the *last* `PlayerHandle` clone is
/// dropped — not on every clone. `PlayerHandle` is cloned into short-lived
/// closures throughout `commands/` (e.g. `ensure_track_loudness`'s
/// `spawn_blocking` task); each of those clones drops within milliseconds of
/// being created. A plain `impl Drop for PlayerHandle` fired on *every one*
/// of those, silently ending the engine thread's command loop (it just
/// `return`s on `Shutdown`, see `engine.rs`) the moment any such closure
/// finished — the exact, 100%-reproducible cause of "enable ReplayGain, next
/// track never starts, nothing recovers, must kill the process": every path
/// that starts a track calls `ensure_track_loudness`, which only clones the
/// handle (and therefore only existed to trigger this) when ReplayGain is
/// enabled. Wrapping the send in its own `Arc` makes `Drop` run once, on the
/// clone that was actually last — regardless of how many short-lived clones
/// came and went before it.
struct ShutdownOnDrop(Sender<PlayerCommand>);
impl Drop for ShutdownOnDrop {
    fn drop(&mut self) {
        log::info!("PlayerHandle: last clone dropped, sending Shutdown to audio engine");
        let _ = self.0.send(PlayerCommand::Shutdown);
    }
}

#[derive(Clone)]
pub struct PlayerHandle {
    cmd_tx: Sender<PlayerCommand>,
    atomics: Arc<PlaybackAtomics>,
    _shutdown: Arc<ShutdownOnDrop>,
}

#[derive(Serialize, Clone)]
pub struct PlayerSnapshot {
    pub playing: bool,
    pub position_ms: u64,
    pub duration_ms: u64,
    pub current_track_id: Option<i64>,
    pub volume: f32,
    /// Actual output device sample rate — the frontend spectrum analyzer
    /// needs this to label its frequency axis with real Hz values (see
    /// `viz::compute_spectrum`'s log-band split, mirrored in JS).
    pub output_sample_rate: u32,
    pub is_exclusive: bool,
    pub exclusive_status: String,
}

impl PlayerHandle {
    /// Spawns the decoder thread and hands back a receiver for engine
    /// events — app setup wires that into a bridge thread that forwards
    /// each one to a Tauri `emit` (see app/events.rs). Keeping that bridge
    /// outside this module is deliberate: the engine must never hold an
    /// `AppHandle`, or the realtime path ends up coupled to the UI layer.
    ///
    /// `high_priority` raises this thread's OS scheduling priority one step
    /// (`ABOVE_NORMAL`, not `TIME_CRITICAL`/realtime — high enough that a
    /// background CPU hog like shader compilation stops starving it long
    /// enough to underrun the ring buffer and crackle, not so high it can
    /// itself starve the rest of the system). It's a decode/resample/DSP
    /// thread, not the realtime audio callback itself — that one gets the
    /// actual MMCSS "Pro Audio" treatment instead, via
    /// `apply_realtime_audio_priority` applied at `output.rs`'s stream-build
    /// site (shared mode) and `wasapi_exclusive.rs`'s pump (exclusive mode).
    /// (Earlier revisions of this comment claimed cpal applies MMCSS to its
    /// own WASAPI callback thread automatically — verified false: cpal
    /// 0.15.3's own boost attempt passes a thread ID where a thread HANDLE
    /// is required, so it always silently fails, and it never touches MMCSS
    /// at all. Don't rely on cpal for this.)
    pub fn spawn(high_priority: bool) -> (Self, Receiver<EngineEvent>) {
        let (cmd_tx, cmd_rx) = unbounded::<PlayerCommand>();
        let (evt_tx, evt_rx) = unbounded::<EngineEvent>();
        let atomics = Arc::new(PlaybackAtomics {
            high_priority,
            ..PlaybackAtomics::default()
        });
        crate::audio::dsp::vst_host::register_playback_atomics(atomics.clone());
        let atomics_thread = atomics.clone();
        let cmd_tx_thread = cmd_tx.clone();
        thread::Builder::new()
            .name("audio-engine".into())
            .spawn(move || {
                if high_priority {
                    apply_high_priority();
                }
                // A panic on this thread's default hook writes to stderr,
                // which is invisible in a windowed (non-console) release
                // build — from the outside it looks identical to any other
                // silent engine-thread death. Catch and log it explicitly so
                // it always lands in `Wavedrift.log`.
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    engine::run(cmd_rx, cmd_tx_thread, evt_tx, atomics_thread)
                }));
                if let Err(e) = result {
                    let msg = e.downcast_ref::<&str>().map(|s| s.to_string())
                        .or_else(|| e.downcast_ref::<String>().cloned())
                        .unwrap_or_else(|| "non-string panic payload".to_string());
                    log::error!("audio engine thread panicked and exited: {msg}");
                }
            })
            .expect("spawn audio engine thread");
        let shutdown = Arc::new(ShutdownOnDrop(cmd_tx.clone()));
        (Self { cmd_tx, atomics, _shutdown: shutdown }, evt_rx)
    }

    fn send(&self, cmd: PlayerCommand) {
        if let Err(e) = self.cmd_tx.send(cmd) {
            log::error!("audio engine command channel closed, command dropped: {e}");
        }
    }

    pub fn play(&self, path: PathBuf, track_id: i64) {
        self.send(PlayerCommand::LoadAndPlay { path, track_id, start_paused: false });
    }
    /// Loads a track at `track_id` without ever making it audible — the
    /// caller is expected to `seek()` afterwards and leave it paused until
    /// the user explicitly resumes. See `PlayerCommand::LoadAndPlay`'s doc
    /// comment for why "play then immediately pause" isn't equivalent.
    pub fn play_paused(&self, path: PathBuf, track_id: i64) {
        self.send(PlayerCommand::LoadAndPlay { path, track_id, start_paused: true });
    }
    /// Preloads next track for sample-accurate gapless playback
    pub fn preload_next(&self, path: PathBuf, track_id: i64) {
        self.send(PlayerCommand::PreloadNext { path, track_id });
    }
    /// Cancels any preloaded next track
    pub fn cancel_preload(&self) {
        self.send(PlayerCommand::CancelPreload);
    }
    pub fn toggle_pause(&self) {
        self.send(PlayerCommand::TogglePause);
    }
    pub fn stop(&self) {
        self.send(PlayerCommand::Stop);
    }
    pub fn seek(&self, position_ms: u64) {
        self.send(PlayerCommand::Seek(position_ms));
    }
    pub fn set_volume(&self, v: f32) {
        self.send(PlayerCommand::SetVolume(v));
    }
    pub fn set_output_device(&self, device_name: Option<String>) {
        self.send(PlayerCommand::SetOutputDevice(device_name));
    }
    /// Pause/stop/resume fade length — a plain atomic write is enough
    /// here (no command-channel round trip needed) since `fill_output`
    /// re-reads it every callback anyway.
    pub fn set_fade_ms(&self, ms: u32) {
        self.atomics.fade_ms.store(ms, Ordering::Relaxed);
    }

    /// Sets the ring-buffer depth in ms and applies it live to the engine stream.
    pub fn set_buffer_ms(&self, ms: u32) {
        let clamped = ms.clamp(200, 5000);
        // Deliberately NOT stored into `atomics.buffer_ms` here — the engine
        // thread's own "value unchanged, skip the rebuild" guard compares
        // against that atomic, and a pre-store from this (UI/command) thread
        // made the comparison always see its own new value already in place,
        // permanently defeating the guard. The engine command handler stores
        // it once it actually processes `SetBufferMs`.
        self.send(PlayerCommand::SetBufferMs(clamped));
    }

    /// `n_bars` FFT-derived magnitude bars from whatever's actually been
    /// played most recently — flat zeros while paused/stopped, both
    /// because there's nothing meaningful to show and to skip the FFT work
    /// entirely when it'd just be silence.
    #[allow(dead_code)]
    pub fn spectrum(&self, n_bars: usize, fft_len: usize) -> Vec<f32> {
        if !self.atomics.playing.load(Ordering::Relaxed) {
            return vec![0.0; n_bars];
        }
        let rate = self.atomics.output_sample_rate.load(Ordering::Relaxed);
        viz::compute_spectrum(&self.atomics.viz.snapshot(), n_bars, rate, fft_len)
    }

    pub fn spectrum_and_peaks(&self, n_bars: usize, fft_len: usize, pre_dsp: bool) -> (Vec<f32>, f32, f32, f32, f32) {
        if !self.atomics.playing.load(Ordering::Relaxed) {
            return (vec![0.0; n_bars], 0.0, 0.0, 0.0, 0.0);
        }
        let rate = self.atomics.output_sample_rate.load(Ordering::Relaxed);
        let snapshot = if pre_dsp {
            self.atomics.viz_pre_dsp.snapshot()
        } else {
            self.atomics.viz.snapshot()
        };
        let bars = viz::compute_spectrum(&snapshot, n_bars, rate, fft_len);
        let (rms_l, rms_r) = if pre_dsp {
            self.atomics.pre_rms()
        } else {
            self.atomics.rms()
        };
        let (peak_l, peak_r) = if pre_dsp {
            self.atomics.pre_peaks()
        } else {
            self.atomics.peaks()
        };
        (bars, rms_l, rms_r, peak_l, peak_r)
    }

    pub fn set_wasapi_exclusive(&self, enabled: bool) {
        // Same reasoning as `set_buffer_ms`: no pre-store here, so the
        // engine's "unchanged, skip the rebuild" guard can actually compare
        // against what it last processed instead of always seeing itself.
        self.send(PlayerCommand::SetWasapiExclusive(enabled));
    }

    pub fn set_output_limiter_mode(&self, mode: u8) {
        self.atomics
            .output_limiter_mode
            .store(mode.min(2), Ordering::Relaxed);
    }

    pub fn set_dsp_chain(&self, chain: Vec<dsp::DspItemConfig>, flush: bool) {
        self.send(PlayerCommand::SetDspChain { chain, flush });
    }

    pub fn set_dsp_routing(&self, routing: dsp::DspRoutingConfig, flush: bool) {
        self.send(PlayerCommand::SetDspRouting { routing, flush });
    }

    /// Delivers a background loudness analysis result for the ReplayGain
    /// stage — see `PlayerCommand::SetTrackLoudness`'s doc comment for the
    /// "still the current track?" guard applied on the engine side.
    pub fn set_track_loudness(&self, track_id: i64, loudness: dsp::replaygain::TrackLoudness) {
        self.send(PlayerCommand::SetTrackLoudness { track_id, loudness });
    }

    pub fn atomics(&self) -> Arc<PlaybackAtomics> {
        self.atomics.clone()
    }

    pub fn snapshot(&self) -> PlayerSnapshot {
        let id = self.atomics.current_track_id.load(Ordering::Relaxed);
        let is_exclusive = self.atomics.is_exclusive_active.load(Ordering::Relaxed);
        let requested = self.atomics.wasapi_exclusive_requested.load(Ordering::Relaxed);
        let fallback = self.atomics.exclusive_fallback.load(Ordering::Relaxed);

        let exclusive_status = if is_exclusive {
            "exclusive_active".to_string()
        } else if requested && fallback {
            "exclusive_fallback".to_string()
        } else {
            "shared".to_string()
        };

        PlayerSnapshot {
            playing: self.atomics.playing.load(Ordering::Relaxed),
            position_ms: self.atomics.position_ms(),
            duration_ms: self.atomics.duration_ms.load(Ordering::Relaxed),
            current_track_id: if id < 0 { None } else { Some(id) },
            volume: self.atomics.volume(),
            output_sample_rate: self.atomics.output_sample_rate.load(Ordering::Relaxed),
            is_exclusive,
            exclusive_status,
        }
    }
}

#[cfg(windows)]
pub(crate) struct MmcssGuard(windows_sys::Win32::Foundation::HANDLE);

// The AVRT handle is an opaque OS-tracked registration keyed by thread ID,
// not a pointer into thread-local memory — safe to move the handle value
// itself between threads. Needed because `output.rs` constructs this inside
// a `Send`-bounded cpal callback closure (created on the engine thread,
// populated when the closure first runs on cpal's own callback thread, and
// dropped whenever that closure's captured state is torn down, possibly
// from yet another thread when the stream is rebuilt) — `AvRevertMmThreadCharacteristics`
// just needs the handle value, not a call from the original registering thread.
#[cfg(windows)]
unsafe impl Send for MmcssGuard {}

#[cfg(windows)]
impl Drop for MmcssGuard {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe {
                let _ = windows_sys::Win32::System::Threading::AvRevertMmThreadCharacteristics(self.0);
            }
        }
    }
}

/// Raises the CALLING thread's own OS priority one step above normal.
/// Deliberately `ABOVE_NORMAL`, not `HIGHEST`/`TIME_CRITICAL` — a thread at
/// those levels can starve input/compositor threads on a loaded system,
/// trading one glitch for a worse one. `ABOVE_NORMAL` is enough to stop a
/// background CPU hog (shader compilation, a virus scan, another app's
/// background build) from delaying this thread past the point the ring
/// buffer underruns, without materially affecting anything else.
///
/// This is for the decode/resample/DSP/prefetch/file-read worker threads —
/// bulk or I/O-bound work with seconds of buffer slack, not a hard deadline.
/// It is deliberately NOT MMCSS: MMCSS "Pro Audio" is a shared CPU budget
/// (`SystemResponsiveness`), and registering bulk workers into the same
/// class as the actual realtime audio callback lets them burn that budget
/// and risks MMCSS throttling the class — the opposite of the intended
/// effect. MMCSS belongs only on the actual output callback thread, see
/// `apply_realtime_audio_priority` below.
///
/// Must be called from inside the thread being adjusted — `SetThreadPriority`
/// takes a handle, and `GetCurrentThread()` is a pseudo-handle valid only
/// for the calling thread.
#[cfg(windows)]
pub(crate) fn apply_high_priority() {
    use windows_sys::Win32::System::Threading::{GetCurrentThread, SetThreadPriority, THREAD_PRIORITY_ABOVE_NORMAL};
    unsafe {
        if SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_ABOVE_NORMAL) == 0 {
            log::warn!("failed to raise thread priority for {:?}", std::thread::current().name());
        }
    }
}

#[cfg(not(windows))]
pub(crate) fn apply_high_priority() {}

/// Registers the CALLING thread with MMCSS as "Pro Audio" and requests the
/// highest sub-priority within that class — the Windows-sanctioned way to
/// keep a genuinely realtime audio thread scheduled ahead of everything
/// else, including under 100% background CPU load. Unlike
/// `apply_high_priority`, this belongs ONLY on a thread with a real
/// millisecond-scale deadline: the actual output callback (cpal's WASAPI
/// callback, or the hand-rolled exclusive-mode pump) — never on bulk
/// decode/prefetch/file-read workers (see `apply_high_priority`'s doc
/// comment for why mixing them in is actively counterproductive).
///
/// Falls back to `THREAD_PRIORITY_HIGHEST` (NOT `TIME_CRITICAL` — see
/// `apply_high_priority`) if MMCSS registration itself fails (e.g. the
/// service is disabled), so there's still some protection on that rarer
/// path rather than none.
///
/// Returns a guard that reverts the MMCSS registration on drop — keep it
/// alive for as long as the thread should stay boosted (typically: the
/// lifetime of the output stream). `AvSetMmThreadPriority`'s constant `2`
/// is `AVRT_PRIORITY_CRITICAL`.
#[cfg(windows)]
pub(crate) fn apply_realtime_audio_priority() -> Option<MmcssGuard> {
    use windows_sys::Win32::System::Threading::{
        AvSetMmThreadCharacteristicsW, AvSetMmThreadPriority, GetCurrentThread, SetThreadPriority,
        THREAD_PRIORITY_HIGHEST,
    };
    // UTF-16 for "Pro Audio\0" — a `const` array instead of building a `Vec`
    // each call, since this can run on the first invocation of a realtime
    // audio callback where a heap allocation is itself a correctness
    // concern, not just a performance one.
    const PRO_AUDIO: [u16; 10] = [80, 114, 111, 32, 65, 117, 100, 105, 111, 0];
    unsafe {
        let mut task_index: u32 = 0;
        let handle = AvSetMmThreadCharacteristicsW(PRO_AUDIO.as_ptr(), &mut task_index);
        if handle.is_null() {
            log::warn!("MMCSS 'Pro Audio' registration failed for {:?}; falling back to THREAD_PRIORITY_HIGHEST", std::thread::current().name());
            if SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_HIGHEST) == 0 {
                log::warn!("failed to raise thread priority for {:?}", std::thread::current().name());
            }
            None
        } else {
            let _ = AvSetMmThreadPriority(handle, 2);
            Some(MmcssGuard(handle))
        }
    }
}

#[cfg(not(windows))]
pub(crate) struct MmcssGuard;

#[cfg(not(windows))]
pub(crate) fn apply_realtime_audio_priority() -> Option<MmcssGuard> {
    None
}

/// Configures CPU SSE Flush-To-Zero (FTZ) and Denormals-Are-Zero (DAZ) modes
/// on the calling audio thread.
///
/// In digital signal processing (especially IIR biquad filters, reverb tails,
/// and decimation stages), signals decaying toward silence frequently produce
/// subnormal / denormal floating point numbers (e.g. 1e-38 in f32).
/// On x86/x86_64 CPUs, processing denormals in standard IEEE 754 mode traps
/// into CPU microcode, taking 100+ CPU cycles per operation instead of 1 cycle,
/// causing sudden CPU spikes, pipeline stalls, and audible buffer underruns.
/// Setting FTZ and DAZ in the MXCSR register instructs the hardware FPU to treat
/// denormals as exact zero in 1 CPU cycle, completely eliminating denormal stalls.
#[inline]
#[allow(deprecated)]
pub(crate) fn enable_denormals_flush() {
    #[cfg(target_arch = "x86_64")]
    unsafe {
        use std::arch::x86_64::{_mm_getcsr, _mm_setcsr};
        let mut mxcsr = _mm_getcsr();
        // Bit 15: FTZ (Flush-To-Zero)
        // Bit 6: DAZ (Denormals-Are-Zero)
        mxcsr |= 0x8000 | 0x0040;
        _mm_setcsr(mxcsr);
    }
}
