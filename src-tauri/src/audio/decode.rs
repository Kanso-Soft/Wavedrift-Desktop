use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::Duration;

use symphonia::core::audio::SampleBuffer;
use symphonia::core::codecs::{Decoder, DecoderOptions, CODEC_TYPE_NULL};
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{FormatOptions, FormatReader, SeekMode, SeekTo};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::probe::Hint;
use symphonia::core::units::Time;

use super::ffmpeg::FfmpegStream;

pub enum DecoderBackend {
    Symphonia {
        format: Box<dyn FormatReader>,
        decoder: Box<dyn Decoder>,
        track_id: u32,
    },
    Ffmpeg(FfmpegStream),
    /// The realtime playback path for every symphonia-decodable format —
    /// see `PrefetchStream`. Whether the underlying source is a plain `File`
    /// or a `ProgressiveSource` racing a background RAM-fill is an
    /// implementation detail of how `open_preloaded` constructed it.
    Prefetch(PrefetchStream),
}

pub struct OpenedTrack {
    pub backend: DecoderBackend,
    pub sample_rate: u32,
    pub channels: usize,
    pub duration_ms: u64,
}

/// Extensions this build's symphonia is *guaranteed* to fail on — not "often
/// fails", guaranteed: `Cargo.toml`'s `symphonia` dependency enables the
/// `ogg` container feature but not the `opus` codec feature, so symphonia
/// can find and demux an Opus-in-Ogg stream (it'll even log picking an
/// "opus mapper") but can never actually decode a single sample of it. Worse
/// than just failing cleanly: on some real-world `.opus` files, symphonia's
/// OGG demuxer gets stuck repeatedly growing its internal packet buffer
/// (observed climbing in a tight loop, no upper bound) before it ever
/// reaches the "unsupported codec" error — and if that happens on the
/// engine's own realtime decode thread (which always tries symphonia
/// first), the *entire* command loop stalls with it: no pause, no seek, no
/// skip, nothing works until the process is killed. Since success is
/// impossible for these extensions anyway, skip the symphonia attempt
/// entirely rather than risk that stall.
fn skip_symphonia_for(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            e.eq_ignore_ascii_case("opus")
                || e.eq_ignore_ascii_case("webm")
                || e.eq_ignore_ascii_case("mka")
        })
        .unwrap_or(false)
}

pub fn open(path: &Path) -> Result<OpenedTrack, String> {
    open_internal(path, false, false)
}

pub fn open_low_priority(path: &Path) -> Result<OpenedTrack, String> {
    open_internal(path, true, false)
}

/// Realtime counterpart of `open` — identical streaming behavior, but can
/// request the ffmpeg reader-thread priority boost (see `open_preloaded`'s
/// doc comment). Used only by `open_preloaded`'s `skip_symphonia_for`
/// branch (opus/webm/mka on the realtime playback path); every other caller
/// of `open` (rendering/export in `render.rs`, waveform/spectrum analysis in
/// `viz.rs`/`compute_waveform`) isn't on that path and shouldn't get it.
fn open_realtime(path: &Path, high_priority: bool) -> Result<OpenedTrack, String> {
    open_internal(path, false, high_priority)
}

/// Above this, `open_preloaded` doesn't even attempt to RAM-cache the file
/// in the background — protects against an accidentally huge or mislabeled
/// file (a very long lossless rip, or a video file that happens to have an
/// audio-looking extension) committing unbounded memory. No longer a
/// latency-sensitive number now that playback start isn't gated on the
/// cache filling (see `open_preloaded`'s doc comment) — it only controls
/// how much RAM a single track is allowed to commit.
const PRELOAD_MAX_BYTES: u64 = 200 * 1024 * 1024; // 200 MiB

/// Like `open`, but for the realtime playback engine specifically: every
/// symphonia-decodable format is decoded on a dedicated `PrefetchStream`
/// worker thread (`spawn_prefetch_worker`) several seconds ahead of
/// playback, so a slow/contended disk read can never block the engine's own
/// command-processing thread — same property `ffmpeg.rs`'s
/// `spawn_stdout_reader` already gives opus/webm/mka.
///
/// Files under `PRELOAD_MAX_BYTES` additionally get a background `audio-fill`
/// thread (`ProgressiveSource`, see its doc comment) that reads the whole
/// file into RAM while decoding is already underway — playback starts as
/// soon as the first chunk decodes (not gated on the full read), and once
/// the fill catches up the track behaves exactly like the old full-preload
/// cache: zero further disk I/O, immune to the file being deleted/moved,
/// instant seeks anywhere. The only window where a seek can still touch
/// disk is the first few seconds, before the background fill has caught up
/// to wherever the seek lands.
///
/// Opt-in and used ONLY by the engine's `LoadAndPlay` handler, which itself
/// runs this on a dedicated loader thread rather than inline (see
/// `engine.rs`) — every other caller (`open_low_priority` for ReplayGain
/// analysis, `compute_waveform`) keeps using the plain streaming path:
/// those already read the file start-to-end exactly once with no seeking,
/// so none of this buys them anything and would only add memory pressure
/// across many parallel background workers.
///
/// Opus/webm/mka (always ffmpeg-backed, see `skip_symphonia_for`) fall back
/// to the regular streaming `open` unchanged — this never touches how the
/// ffmpeg fallback reads its source file (ffmpeg opens the path itself;
/// piping pre-read bytes into its stdin instead was considered and
/// rejected — it trades today's O(1) `-ss`-based seek for re-pumping the
/// whole prefix through a pipe on every seek, and doubles the SPAWN_LOCK
/// handle-inheritance hazard onto stdin).
///
/// `high_priority` mirrors `PlaybackAtomics::high_priority` — passed through
/// to whichever realtime decode-ahead worker thread ends up handling this
/// track (the ffmpeg reader thread for opus/webm/mka, or the prefetch/fill
/// worker threads otherwise) so it can request the same `ABOVE_NORMAL` OS
/// thread-priority bump `apply_high_priority` gives the `audio-engine`
/// thread.
pub fn open_preloaded(path: &Path, high_priority: bool) -> Result<OpenedTrack, String> {
    if skip_symphonia_for(path) {
        return open_realtime(path, high_priority);
    }
    let len = std::fs::metadata(path).map(|m| m.len()).unwrap_or(u64::MAX);

    let (symph_result, progressive_fill) = if len <= PRELOAD_MAX_BYTES {
        match open_symphonia_progressive(path, len, high_priority) {
            Ok((opened, fill)) => (Ok(opened), Some(fill)),
            Err(e) => {
                log::debug!(
                    "background RAM-fill unavailable for {}: {e}; falling back to plain streaming probe",
                    path.display()
                );
                (open_symphonia(path), None)
            }
        }
    } else {
        (open_symphonia(path), None)
    };

    match symph_result {
        Ok(opened) => {
            let (format, decoder, track_id) = match opened.backend {
                DecoderBackend::Symphonia { format, decoder, track_id } => (format, decoder, track_id),
                _ => unreachable!("open_symphonia/open_symphonia_progressive always return a Symphonia backend"),
            };
            log::info!(
                "opened {} via prefetch worker ({} Hz, {} ch, {} ms){}",
                path.display(), opened.sample_rate, opened.channels, opened.duration_ms,
                if progressive_fill.is_some() { " — caching to RAM in background" } else { " — streaming (too large for RAM cache)" }
            );
            let stream = spawn_prefetch_worker(format, decoder, track_id, opened.sample_rate, opened.channels, high_priority, progressive_fill);
            Ok(OpenedTrack {
                backend: DecoderBackend::Prefetch(stream),
                sample_rate: opened.sample_rate,
                channels: opened.channels,
                duration_ms: opened.duration_ms,
            })
        }
        Err(symph_err) => {
            log::debug!("symphonia probe failed for {}: {symph_err}; attempting ffmpeg streaming fallback", path.display());
            match FfmpegStream::open(path, high_priority) {
                Ok(stream) => {
                    let sample_rate = stream.sample_rate;
                    let channels = stream.channels;
                    let duration_ms = stream.duration_ms;
                    log::info!("opened {} via ffmpeg streaming decoder ({} Hz, {} ch, {} ms)", path.display(), sample_rate, channels, duration_ms);
                    Ok(OpenedTrack {
                        backend: DecoderBackend::Ffmpeg(stream),
                        sample_rate,
                        channels,
                        duration_ms,
                    })
                }
                Err(ffmpeg_err) => Err(format!("symphonia: {symph_err}; ffmpeg: {ffmpeg_err}")),
            }
        }
    }
}

fn open_internal(path: &Path, low_priority: bool, boost_reader_thread: bool) -> Result<OpenedTrack, String> {
    let symph_result = if skip_symphonia_for(path) {
        Err("skipped: extension never decodable by this build's symphonia".to_string())
    } else {
        open_symphonia(path)
    };
    match symph_result {
        Ok(opened) => Ok(opened),
        Err(symph_err) => {
            log::debug!("symphonia probe failed for {}: {symph_err}; attempting ffmpeg streaming fallback", path.display());
            let stream_res = if low_priority {
                FfmpegStream::open_low_priority(path)
            } else {
                FfmpegStream::open(path, boost_reader_thread)
            };
            match stream_res {
                Ok(stream) => {
                    let sample_rate = stream.sample_rate;
                    let channels = stream.channels;
                    let duration_ms = stream.duration_ms;
                    log::info!("opened {} via ffmpeg streaming decoder ({} Hz, {} ch, {} ms)", path.display(), sample_rate, channels, duration_ms);
                    Ok(OpenedTrack {
                        backend: DecoderBackend::Ffmpeg(stream),
                        sample_rate,
                        channels,
                        duration_ms,
                    })
                }
                Err(ffmpeg_err) => {
                    Err(format!("symphonia: {symph_err}; ffmpeg: {ffmpeg_err}"))
                }
            }
        }
    }
}


/// Opens `path` for reading the way `File::open` does, except on Windows it
/// additionally requests `FILE_SHARE_DELETE` (std's `File::open` only asks
/// for `FILE_SHARE_READ | FILE_SHARE_WRITE`). Without it, Explorer (or any
/// other app) can't rename/move/delete a file for as long as this handle
/// stays open — which for `open_symphonia` (the streaming fallback for
/// anything too large to preload) is the entire time that track is
/// loaded/playing/paused, not just a brief moment. Values are the raw `CreateFileW` share-mode flags — hardcoded
/// rather than pulling in windows-sys's `Win32_Storage_FileSystem` feature
/// for three unchanging constants, matching this codebase's existing
/// convention (see `ffmpeg.rs`'s `CREATE_NO_WINDOW`/priority-class consts).
fn open_file_shared(path: &Path) -> std::io::Result<File> {
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        const FILE_SHARE_READ: u32 = 0x00000001;
        const FILE_SHARE_WRITE: u32 = 0x00000002;
        const FILE_SHARE_DELETE: u32 = 0x00000004;
        std::fs::OpenOptions::new()
            .read(true)
            .share_mode(FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE)
            .open(path)
    }
    #[cfg(not(windows))]
    {
        File::open(path)
    }
}

fn open_symphonia(path: &Path) -> Result<OpenedTrack, String> {
    let path_owned = path.to_path_buf();
    open_symphonia_with_source(path, move || -> std::io::Result<Box<dyn MediaSource>> {
        Ok(Box::new(open_file_shared(&path_owned)?))
    })
}

/// Probes and opens `path` via a `MediaSource` obtained from `make_source`,
/// shared by both the plain `File`-backed path (`open_symphonia`) and the
/// `ProgressiveSource`-backed one (`open_symphonia_progressive`) — the ID3v2
/// "empty/malformed tag, resync on the next MP3 frame sync word" repair
/// heuristic only needs to be written once. `make_source` is called once for
/// the initial probe attempt, and — only on probe failure — a second time to
/// get a fresh, unconsumed source positioned at 0 for the repair attempt
/// (mirrors what a `file.try_clone()` used to do when this only handled
/// `File`; for `ProgressiveSource` it constructs a second lightweight view
/// over the same shared RAM-fill buffer rather than starting a redundant
/// second background read).
fn open_symphonia_with_source(
    path: &Path,
    make_source: impl Fn() -> std::io::Result<Box<dyn MediaSource>>,
) -> Result<OpenedTrack, String> {
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }

    let source = make_source().map_err(|e| format!("open {}: {e}", path.display()))?;
    let mss = MediaSourceStream::new(source, Default::default());

    let probe_res = symphonia::default::get_probe()
        .format(&hint, mss, &FormatOptions::default(), &MetadataOptions::default());

    let format = match probe_res {
        Ok(probed) => probed.format,
        Err(err) => {
            let mut repair_source = make_source().map_err(|e| format!("open {}: {e}", path.display()))?;

            // Check for empty or malformed ID3v2 tag (e.g. tag_size == 0 or unexpected EOF)
            let mut header = [0u8; 10];
            let is_id3 = repair_source.seek(SeekFrom::Start(0)).is_ok()
                && repair_source.read_exact(&mut header).is_ok()
                && &header[0..3] == b"ID3";

            if is_id3 {
                let flags = header[5];
                let tag_size = ((header[6] as u64 & 0x7F) << 21)
                    | ((header[7] as u64 & 0x7F) << 14)
                    | ((header[8] as u64 & 0x7F) << 7)
                    | (header[9] as u64 & 0x7F);
                let has_footer = (flags & 0x10) != 0;
                let tag_total = 10 + tag_size + if has_footer { 10 } else { 0 };

                let search_offset = if tag_size == 0 { 10 } else { tag_total };
                let mut audio_offset = search_offset;

                let mut buf = [0u8; 4096];
                if repair_source.seek(SeekFrom::Start(search_offset)).is_ok() {
                    if let Ok(n) = repair_source.read(&mut buf) {
                        for i in 0..n.saturating_sub(1) {
                            if buf[i] == 0xFF && (buf[i + 1] & 0xE0) == 0xE0 {
                                audio_offset = search_offset + i as u64;
                                break;
                            }
                        }
                    }
                }

                if repair_source.seek(SeekFrom::Start(audio_offset)).is_ok() {
                    let mut mp3_hint = Hint::new();
                    mp3_hint.with_extension("mp3");
                    let mss_fallback = MediaSourceStream::new(repair_source, Default::default());
                    match symphonia::default::get_probe().format(
                        &mp3_hint,
                        mss_fallback,
                        &FormatOptions::default(),
                        &MetadataOptions::default(),
                    ) {
                        Ok(probed) => probed.format,
                        Err(_) => return Err(format!("probe: {err}")),
                    }
                } else {
                    return Err(format!("probe: {err}"));
                }
            } else {
                return Err(format!("probe: {err}"));
            }
        }
    };

    finish_symphonia_open(format)
}

/// Progressive-RAM-cache counterpart of `open_symphonia` — probes and opens
/// `path` via a `ProgressiveSource` instead of a plain `File`, so the
/// resulting `FormatReader`/`Decoder` (handed to `spawn_prefetch_worker` by
/// the caller) transparently ends up fully RAM-cached a few seconds into
/// playback. Returns the `Arc<FillBuf>` alongside so the caller can thread
/// it into `spawn_prefetch_worker`/`PrefetchStream`, which cancels the
/// background fill early if the track changes before it finishes. On any
/// failure here (budget exhausted, spawn failure, probe failure), the fill
/// is cancelled before returning `Err` — the caller falls back to the plain
/// `open_symphonia` streaming path.
fn open_symphonia_progressive(path: &Path, len: u64, high_priority: bool) -> Result<(OpenedTrack, Arc<FillBuf>), String> {
    let shared = spawn_progressive_fill(path, len, high_priority).map_err(|e| format!("open {}: {e}", path.display()))?;
    let path_owned = path.to_path_buf();
    let shared_for_source = shared.clone();
    let result = open_symphonia_with_source(path, move || -> std::io::Result<Box<dyn MediaSource>> {
        let fallback = open_file_shared(&path_owned)?;
        Ok(Box::new(ProgressiveSource::new(shared_for_source.clone(), fallback, len)))
    });
    match result {
        Ok(opened) => Ok((opened, shared)),
        Err(e) => {
            shared.cancel.store(true, Ordering::Relaxed);
            Err(e)
        }
    }
}

/// Number of seconds of decoded-ahead audio `spawn_prefetch_worker` tries to
/// stay buffered — the streaming-fallback analogue of `ffmpeg.rs`'s
/// `stdout_chunk_capacity`. Bound in samples (not a fixed chunk count):
/// symphonia packet sizes are codec-dependent (MP3 ~1152 frames, FLAC
/// typically 4096 but legal up to 65535), so a fixed chunk-count cap would
/// swing wildly in actual memory held. At 96kHz stereo this is ~7.7MB —
/// trivial next to the 200MB (`PRELOAD_MAX_BYTES`) these files would have
/// used had they been small enough for the full RAM cache.
const PREFETCH_TARGET_SECS: usize = 8;
/// Generous upper bound on in-flight decoded chunks — the real backpressure
/// is `PREFETCH_TARGET_SECS` via `queued_samples`; this just caps how many
/// packets can sit in the channel before the worker's `send` itself blocks
/// as a secondary safety net.
const PREFETCH_CHANNEL_CAPACITY: usize = 256;
/// How often the worker re-checks for a pending seek (or consumer
/// disconnect) while paused for backpressure. Small enough that a seek
/// issued mid-wait is picked up promptly, large enough not to spin the CPU.
const PREFETCH_WAIT_POLL: Duration = Duration::from_millis(5);
/// How long `PrefetchStream::next_step` waits for the worker before
/// reporting `DecodeStep::NotReady` back to the engine tick — short, since
/// `NotReady` just means "try again next tick" rather than an error.
const PREFETCH_STEP_POLL: Duration = Duration::from_millis(20);

enum PrefetchMsg {
    Chunk { gen: u64, samples: Vec<f32> },
    Eof { gen: u64 },
}

struct SeekCmd {
    gen: u64,
    position_ms: u64,
}

/// Converts a Symphonia `SeekedTo::actual_ts` (a timestamp in the track's
/// own tick units) back to milliseconds — shared between `decode::seek`'s
/// Symphonia backend arm and `apply_prefetch_seek` below, both of which need
/// to report where a `SeekMode::Coarse` seek actually landed rather than
/// trusting the requested position.
fn seeked_ts_to_ms(format: &dyn FormatReader, track_id: u32, ts: u64, fallback_ms: u64) -> u64 {
    format
        .tracks()
        .iter()
        .find(|t| t.id == track_id)
        .and_then(|t| t.codec_params.time_base)
        .map(|tb| {
            let t = tb.calc_time(ts);
            (t.seconds as u64) * 1000 + (t.frac * 1000.0) as u64
        })
        .unwrap_or(fallback_ms)
}

/// Reports where the prefetch worker's background seek actually landed
/// (or that it failed) once it's known — see `PrefetchStream::ack_rx`'s
/// doc comment for why this can't be synchronous.
struct SeekAck {
    gen: u64,
    requested_ms: u64,
    result: Result<u64, String>,
}

/// Realtime playback's decode path for every symphonia-decodable format.
/// Decoding runs on a dedicated worker thread (`spawn_prefetch_worker`)
/// `PREFETCH_TARGET_SECS` seconds ahead into a bounded channel, so a disk
/// stall on this file (e.g. contention on a slow/external drive) blocks
/// that worker, not the engine's own command-processing thread — mirrors
/// the stall-tolerance `ffmpeg.rs`'s `spawn_stdout_reader` already gives
/// opus/webm/mka. The worker's underlying `FormatReader` may be backed by a
/// plain `File` (large files, or the RAM-fill budget was unavailable) or a
/// `ProgressiveSource` (small enough for `PRELOAD_MAX_BYTES` — ends up fully
/// RAM-cached a few seconds in) — opaque to everything below this point.
///
/// Seeks are handled by generation number, the same discard-stale-work idea
/// `engine.rs`'s `load_generation` uses for `LoadAndPlay`: `seek()` just
/// bumps `gen` and sends a `Seek` command, without blocking. The worker
/// applies the seek and starts tagging chunks with the new generation; the
/// consumer (`next_step`) drops any chunk whose generation doesn't match the
/// seek it most recently issued. `request_seek` does drain `chunk_rx` and
/// reset `queued_samples` to 0 up front — every send still increments it and
/// every receive still decrements it after that regardless of whether a
/// chunk turns out to be stale, so it stays an accurate (if briefly
/// under-counting right after a seek, until the worker's own in-flight
/// `fetch_add`s land) reflection of real channel occupancy; it cannot
/// underflow (`saturating_sub`) even if a worker `fetch_add` lands between
/// the drain and the reset. A worker parked in backpressure when a seek
/// arrives unblocks naturally: the consumer keeps calling `recv` (discarding
/// stale chunks, each one decrementing the counter) rather than bailing out,
/// which drains the channel and frees the worker to notice the seek command
/// on its next backpressure poll.
///
/// No `Drop` impl beyond cancelling a `progressive_fill`, if any (see its
/// field doc) — otherwise, dropping `PrefetchStream` drops both `chunk_rx`
/// and `cmd_tx`, which the worker discovers as a `send` failure or a
/// `Disconnected` recv — already handled at every blocking point below —
/// within at most one more packet's worth of work. Never joined: the worker
/// may be parked in a blocking `File::read` on a stalled drive, and joining
/// here would block whichever thread drops this (the engine thread) inside
/// `Drop` — reintroducing the exact hazard this type exists to avoid, just
/// moved to track-teardown instead of steady-state decode.
pub struct PrefetchStream {
    chunk_rx: mpsc::Receiver<PrefetchMsg>,
    cmd_tx: mpsc::Sender<SeekCmd>,
    /// Reports of where a background seek actually landed, or that it
    /// failed — deliberately a SEPARATE unbounded channel from `chunk_rx`
    /// (which is bounded to `PREFETCH_CHANNEL_CAPACITY` and can hold up to
    /// that many stale audio chunks ahead of an ack): putting acks on the
    /// same channel would let them queue up behind chunks the consumer
    /// hasn't drained yet, delaying a seek-failure report by however long
    /// that takes. `decode::seek()`'s `Ok(position_ms)` for this backend is
    /// therefore only ever an optimistic assumption — the caller (`engine.rs`'s
    /// per-tick poll via `poll_seek_correction`) is expected to apply
    /// whatever arrives here as a correction once it's known, not treat the
    /// original `Ok` as ground truth.
    ack_rx: mpsc::Receiver<SeekAck>,
    queued_samples: Arc<AtomicUsize>,
    gen: u64,
    eof: bool,
    /// `Some` only when this track's source is a `ProgressiveSource` racing
    /// a background `audio-fill` thread to read the whole file into RAM —
    /// see `spawn_progressive_fill`. Signals that thread to stop early on
    /// track-change/skip instead of letting it run to completion for data
    /// nobody needs anymore (rapid track-skipping would otherwise strand
    /// multiple abandoned fill threads/buffers, each holding up to
    /// `PRELOAD_MAX_BYTES` of RAM).
    progressive_fill: Option<Arc<FillBuf>>,
}

impl Drop for PrefetchStream {
    fn drop(&mut self) {
        if let Some(fill) = &self.progressive_fill {
            fill.cancel.store(true, Ordering::Relaxed);
        }
    }
}

impl PrefetchStream {
    fn next_step(&mut self) -> Result<DecodeStep, String> {
        if self.eof {
            return Ok(DecodeStep::Eof);
        }
        loop {
            match self.chunk_rx.recv_timeout(PREFETCH_STEP_POLL) {
                Ok(PrefetchMsg::Chunk { gen, samples }) => {
                    let _ = self.queued_samples.fetch_update(Ordering::Relaxed, Ordering::Relaxed, |v| Some(v.saturating_sub(samples.len())));
                    if gen != self.gen {
                        continue; // stale — from before the last seek, keep draining
                    }
                    return Ok(DecodeStep::Samples(samples));
                }
                Ok(PrefetchMsg::Eof { gen }) => {
                    if gen != self.gen {
                        continue;
                    }
                    self.eof = true;
                    return Ok(DecodeStep::Eof);
                }
                Err(mpsc::RecvTimeoutError::Timeout) => return Ok(DecodeStep::NotReady),
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err("prefetch worker thread ended unexpectedly".to_string());
                }
            }
        }
    }

    fn request_seek(&mut self, position_ms: u64) {
        self.gen += 1;
        self.eof = false;
        while self.chunk_rx.try_recv().is_ok() {}
        self.queued_samples.store(0, Ordering::Relaxed);
        let _ = self.cmd_tx.send(SeekCmd { gen: self.gen, position_ms });
    }

    /// Drains every pending ack, keeping only the last one that still
    /// matches the current generation (an ack for a seek a later one has
    /// already superseded is simply stale — nothing to correct). Returns
    /// `Ok((requested_ms, actual_ms))` on success so the caller can apply
    /// the delta between them, or `Err` if the worker's seek itself failed.
    fn take_seek_correction(&mut self) -> Option<Result<(u64, u64), String>> {
        let mut last = None;
        while let Ok(ack) = self.ack_rx.try_recv() {
            if ack.gen != self.gen {
                continue;
            }
            last = Some(ack.result.map(|actual_ms| (ack.requested_ms, actual_ms)));
        }
        last
    }
}

fn apply_prefetch_seek(
    format: &mut dyn FormatReader,
    decoder: &mut dyn Decoder,
    track_id: u32,
    position_ms: u64,
    gen: u64,
    ack_tx: &mpsc::Sender<SeekAck>,
) {
    let pos_sec = position_ms / 1000;
    let pos_frac = (position_ms % 1000) as f64 / 1000.0;
    let result = match format.seek(
        SeekMode::Coarse,
        SeekTo::Time { time: Time::new(pos_sec, pos_frac), track_id: Some(track_id) },
    ) {
        Ok(seeked) => Ok(seeked_ts_to_ms(format, track_id, seeked.actual_ts, position_ms)),
        Err(e) => {
            log::warn!("prefetch worker seek failed: {e}");
            Err(e.to_string())
        }
    };
    decoder.reset();
    let _ = ack_tx.send(SeekAck { gen, requested_ms: position_ms, result });
}

/// After EOF or an unrecoverable decode error, idles waiting for a seek (to
/// resume decoding from a new position). Returns `false` if the consumer
/// has gone away and the worker should exit.
fn prefetch_wait_for_seek(
    cmd_rx: &mpsc::Receiver<SeekCmd>,
    format: &mut dyn FormatReader,
    decoder: &mut dyn Decoder,
    track_id: u32,
    gen: &mut u64,
    ack_tx: &mpsc::Sender<SeekAck>,
) -> bool {
    match cmd_rx.recv() {
        Ok(SeekCmd { gen: g, position_ms }) => {
            apply_prefetch_seek(format, decoder, track_id, position_ms, g, ack_tx);
            *gen = g;
            true
        }
        Err(mpsc::RecvError) => false,
    }
}

fn spawn_prefetch_worker(
    mut format: Box<dyn FormatReader>,
    mut decoder: Box<dyn Decoder>,
    track_id: u32,
    sample_rate: u32,
    channels: usize,
    high_priority: bool,
    progressive_fill: Option<Arc<FillBuf>>,
) -> PrefetchStream {
    let (chunk_tx, chunk_rx) = mpsc::sync_channel::<PrefetchMsg>(PREFETCH_CHANNEL_CAPACITY);
    let (cmd_tx, cmd_rx) = mpsc::channel::<SeekCmd>();
    let (ack_tx, ack_rx) = mpsc::channel::<SeekAck>();
    let queued_samples = Arc::new(AtomicUsize::new(0));
    let target_samples = sample_rate as usize * channels * PREFETCH_TARGET_SECS;

    let worker_queued = queued_samples.clone();
    let spawned = std::thread::Builder::new().name("audio-prefetch".into()).spawn(move || {
        if high_priority {
            super::apply_high_priority();
        }
        let mut gen: u64 = 0;
        let mut consecutive_errors = 0u32;
        'decode: loop {
            // Apply every pending seek before decoding the next packet —
            // several can pile up while this thread was busy decoding, only
            // the last one's generation matters, but each one still has to
            // be applied in order so the reader ends up positioned correctly.
            while let Ok(SeekCmd { gen: g, position_ms }) = cmd_rx.try_recv() {
                apply_prefetch_seek(format.as_mut(), decoder.as_mut(), track_id, position_ms, g, &ack_tx);
                gen = g;
            }
            // Backpressure: stay this far ahead of playback, no further —
            // sleep-poll rather than block so a seek arriving mid-wait is
            // noticed within one poll interval instead of only once the
            // consumer has drained the whole channel.
            while worker_queued.load(Ordering::Relaxed) >= target_samples {
                match cmd_rx.recv_timeout(PREFETCH_WAIT_POLL) {
                    Ok(SeekCmd { gen: g, position_ms }) => {
                        apply_prefetch_seek(format.as_mut(), decoder.as_mut(), track_id, position_ms, g, &ack_tx);
                        gen = g;
                    }
                    Err(mpsc::RecvTimeoutError::Timeout) => {}
                    Err(mpsc::RecvTimeoutError::Disconnected) => return,
                }
            }

            let packet = match format.next_packet() {
                Ok(p) => p,
                Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                    let _ = chunk_tx.send(PrefetchMsg::Eof { gen });
                    if !prefetch_wait_for_seek(&cmd_rx, format.as_mut(), decoder.as_mut(), track_id, &mut gen, &ack_tx) {
                        return;
                    }
                    continue 'decode;
                }
                Err(SymphoniaError::ResetRequired) => {
                    let _ = chunk_tx.send(PrefetchMsg::Eof { gen });
                    if !prefetch_wait_for_seek(&cmd_rx, format.as_mut(), decoder.as_mut(), track_id, &mut gen, &ack_tx) {
                        return;
                    }
                    continue 'decode;
                }
                Err(SymphoniaError::DecodeError(e)) => {
                    consecutive_errors += 1;
                    if consecutive_errors > 50 {
                        log::warn!("prefetch worker: aborting after 50 consecutive packet read errors: {e}");
                        let _ = chunk_tx.send(PrefetchMsg::Eof { gen });
                        if !prefetch_wait_for_seek(&cmd_rx, format.as_mut(), decoder.as_mut(), track_id, &mut gen, &ack_tx) {
                            return;
                        }
                    }
                    continue 'decode;
                }
                Err(e) => {
                    log::warn!("prefetch worker: next_packet error: {e}");
                    let _ = chunk_tx.send(PrefetchMsg::Eof { gen });
                    if !prefetch_wait_for_seek(&cmd_rx, format.as_mut(), decoder.as_mut(), track_id, &mut gen, &ack_tx) {
                        return;
                    }
                    continue 'decode;
                }
            };
            if packet.track_id() != track_id {
                continue;
            }
            match decoder.decode(&packet) {
                Ok(decoded) => {
                    consecutive_errors = 0;
                    let spec = *decoded.spec();
                    let mut buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
                    buf.copy_interleaved_ref(decoded);
                    let samples = buf.samples().to_vec();
                    worker_queued.fetch_add(samples.len(), Ordering::Relaxed);
                    if chunk_tx.send(PrefetchMsg::Chunk { gen, samples }).is_err() {
                        return; // consumer (PrefetchStream) dropped
                    }
                }
                Err(SymphoniaError::DecodeError(_)) => {
                    consecutive_errors += 1;
                    if consecutive_errors > 50 {
                        log::warn!("prefetch worker: aborting after 50 consecutive packet errors");
                        let _ = chunk_tx.send(PrefetchMsg::Eof { gen });
                        if !prefetch_wait_for_seek(&cmd_rx, format.as_mut(), decoder.as_mut(), track_id, &mut gen, &ack_tx) {
                            return;
                        }
                    }
                }
                Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                    let _ = chunk_tx.send(PrefetchMsg::Eof { gen });
                    if !prefetch_wait_for_seek(&cmd_rx, format.as_mut(), decoder.as_mut(), track_id, &mut gen, &ack_tx) {
                        return;
                    }
                }
                Err(e) => {
                    log::warn!("prefetch worker: decode error: {e}");
                    let _ = chunk_tx.send(PrefetchMsg::Eof { gen });
                    if !prefetch_wait_for_seek(&cmd_rx, format.as_mut(), decoder.as_mut(), track_id, &mut gen, &ack_tx) {
                        return;
                    }
                }
            }
        }
    });
    spawned.expect("failed to spawn audio-prefetch thread");

    PrefetchStream {
        chunk_rx,
        cmd_tx,
        ack_rx,
        queued_samples,
        gen: 0,
        eof: false,
        progressive_fill,
    }
}

/// Process-wide cap on how much RAM `spawn_progressive_fill` will commit
/// across all tracks at once — a single track is already bounded by
/// `PRELOAD_MAX_BYTES`, but rapid track-skipping before old fills finish
/// (each cancelled promptly via `PrefetchStream`'s `Drop`, but not
/// necessarily deallocated *instantly* — a cancelled fill thread still has
/// to notice the flag and unwind) could otherwise pile up several of them
/// briefly. Deliberately generous relative to one track's own cap so it
/// essentially never triggers in normal use; it only exists as a backstop.
const PROGRESSIVE_BUDGET_CAP: usize = 512 * 1024 * 1024; // 512 MiB
static PROGRESSIVE_BUDGET_USED: AtomicUsize = AtomicUsize::new(0);

/// Bytes read per `audio-fill` iteration — large enough that the
/// lock-per-chunk overhead in `ProgressiveSource::read` is negligible next
/// to the disk read itself, small enough that `cancel` (checked once per
/// chunk) is noticed promptly after a track change.
const PROGRESSIVE_FILL_CHUNK_BYTES: usize = 1024 * 1024;

fn try_reserve_progressive_budget(len: usize) -> bool {
    let mut current = PROGRESSIVE_BUDGET_USED.load(Ordering::Relaxed);
    loop {
        let new_total = match current.checked_add(len) {
            Some(v) if v <= PROGRESSIVE_BUDGET_CAP => v,
            _ => return false,
        };
        match PROGRESSIVE_BUDGET_USED.compare_exchange_weak(current, new_total, Ordering::Relaxed, Ordering::Relaxed) {
            Ok(_) => return true,
            Err(actual) => current = actual,
        }
    }
}

fn release_progressive_budget(len: usize) {
    PROGRESSIVE_BUDGET_USED.fetch_sub(len, Ordering::Relaxed);
}

/// Shared state between `ProgressiveSource` (the reader, symphonia-side) and
/// the `audio-fill` thread (the writer, spawned by `spawn_progressive_fill`).
/// `data` is preallocated to the file's full length up front so the writer
/// never has to reallocate/move it mid-fill; `filled` publishes how much of
/// it is valid so far (`Release` on write, `Acquire` on read — the standard
/// "everything below this index is safely readable" handshake), and `done`
/// marks the fill as finished (successfully or not — either way, no more
/// bytes are coming and `ProgressiveSource` can stop consulting the
/// fallback file). `cancel` is checked by the fill thread once per chunk so
/// `PrefetchStream::drop` can stop it early on track-change without ever
/// joining it.
struct FillBuf {
    data: Mutex<Box<[u8]>>,
    filled: AtomicUsize,
    done: AtomicBool,
    cancel: AtomicBool,
    len: usize,
}

impl Drop for FillBuf {
    fn drop(&mut self) {
        release_progressive_budget(self.len);
    }
}

/// Spawns the `audio-fill` background thread that reads `path` sequentially
/// into a preallocated RAM buffer, and returns the shared handle
/// `ProgressiveSource` instances read from. Reserves `len` bytes against
/// `PROGRESSIVE_BUDGET_CAP` first — on exhaustion (or an allocation
/// failure), returns `Err` without spawning anything, so the caller
/// (`open_symphonia_progressive`) can fall back to the plain `File`-backed
/// streaming path instead of failing the track entirely.
fn spawn_progressive_fill(path: &Path, len: u64, high_priority: bool) -> std::io::Result<Arc<FillBuf>> {
    let len_usize = len as usize;
    if !try_reserve_progressive_budget(len_usize) {
        return Err(std::io::Error::new(std::io::ErrorKind::OutOfMemory, "progressive RAM-fill budget exhausted"));
    }
    let mut data = Vec::new();
    if data.try_reserve_exact(len_usize).is_err() {
        release_progressive_budget(len_usize);
        return Err(std::io::Error::new(std::io::ErrorKind::OutOfMemory, "failed to allocate progressive fill buffer"));
    }
    data.resize(len_usize, 0u8);

    let shared = Arc::new(FillBuf {
        data: Mutex::new(data.into_boxed_slice()),
        filled: AtomicUsize::new(0),
        done: AtomicBool::new(false),
        cancel: AtomicBool::new(false),
        len: len_usize,
    });

    let mut fill_file = open_file_shared(path)?;
    let worker_shared = shared.clone();
    std::thread::Builder::new()
        .name("audio-fill".into())
        .spawn(move || {
            if high_priority {
                super::apply_high_priority();
            }
            let mut buf = vec![0u8; PROGRESSIVE_FILL_CHUNK_BYTES];
            let mut total = 0usize;
            loop {
                if worker_shared.cancel.load(Ordering::Relaxed) {
                    return;
                }
                let n = match fill_file.read(&mut buf) {
                    Ok(0) => break,
                    // Clamp to what's actually left in `data`: the file can
                    // grow between the `metadata()` call that sized `data`
                    // and this read (still being written/downloaded to),
                    // and without this a longer read here would panic on
                    // the slice-copy below instead of just stopping early.
                    Ok(n) => n.min(worker_shared.len.saturating_sub(total)),
                    Err(e) => {
                        log::warn!("audio-fill read error: {e}");
                        break;
                    }
                };
                if n == 0 {
                    break;
                }
                {
                    let mut data = worker_shared.data.lock().unwrap_or_else(|p| p.into_inner());
                    data[total..total + n].copy_from_slice(&buf[..n]);
                }
                total += n;
                worker_shared.filled.store(total, Ordering::Release);
            }
            worker_shared.done.store(true, Ordering::Release);
        })
        .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, format!("failed to spawn audio-fill thread: {e}")))?;

    Ok(shared)
}

/// `MediaSource` that serves reads from a `FillBuf` still being populated in
/// the background by `spawn_progressive_fill`'s `audio-fill` thread, falling
/// back to a direct positioned read from `fallback` for any byte range the
/// fill hasn't reached yet. This is what lets playback start as soon as the
/// first few packets decode instead of waiting for the whole file to load —
/// symphonia (via the owning `PrefetchStream`'s worker thread) just reads
/// through this like any other seekable source, unaware that part of it is
/// still arriving from disk.
///
/// The non-blocking fallback read is the load-bearing detail: symphonia's
/// probe/duration logic can seek to the *end* of the file during a normal
/// open (e.g. an MP3 without a Xing header does exactly this to estimate
/// duration), which would otherwise force a wait for the *entire* fill to
/// reach that point — re-serializing the whole read back to the front of
/// playback and defeating the point of this type. Reading directly from
/// `fallback` for not-yet-filled ranges avoids that: whichever of the fill
/// thread or a direct read gets there first, `read()` always returns
/// promptly.
///
/// Once `done` is observed, `fallback` is dropped (`None`) — the file is
/// fully in RAM and the OS handle is no longer needed, matching the
/// immunity-to-deletion property the old whole-file-up-front preload cache
/// gave (see `open_preloaded`'s doc comment).
struct ProgressiveSource {
    shared: Arc<FillBuf>,
    fallback: Option<File>,
    pos: u64,
    len: u64,
}

impl ProgressiveSource {
    fn new(shared: Arc<FillBuf>, fallback: File, len: u64) -> Self {
        Self { shared, fallback: Some(fallback), pos: 0, len }
    }
}

impl Read for ProgressiveSource {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        let filled = self.shared.filled.load(Ordering::Acquire);
        let pos_usize = self.pos as usize;

        if pos_usize < filled {
            let data = self.shared.data.lock().unwrap_or_else(|p| p.into_inner());
            let avail = filled - pos_usize;
            let n = buf.len().min(avail);
            buf[..n].copy_from_slice(&data[pos_usize..pos_usize + n]);
            drop(data);
            self.pos += n as u64;
            if self.shared.done.load(Ordering::Acquire) {
                self.fallback = None;
            }
            return Ok(n);
        }

        if self.shared.done.load(Ordering::Acquire) {
            // Fill thread finished (whether at `len` or, in the unlikely
            // case the file shrank under us, short of it) and `pos` has
            // caught up to everything it ever produced — clean EOF.
            return Ok(0);
        }

        let file = self.fallback.as_mut().ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "progressive source has no fallback handle and the background fill hasn't caught up",
            )
        })?;
        file.seek(SeekFrom::Start(self.pos))?;
        let n = file.read(buf)?;
        self.pos += n as u64;
        Ok(n)
    }
}

impl Seek for ProgressiveSource {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        let new_pos: i64 = match pos {
            SeekFrom::Start(p) => p as i64,
            SeekFrom::End(p) => self.len as i64 + p,
            SeekFrom::Current(p) => self.pos as i64 + p,
        };
        if new_pos < 0 {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "seek to negative position"));
        }
        self.pos = new_pos as u64;
        Ok(self.pos)
    }
}

impl MediaSource for ProgressiveSource {
    fn is_seekable(&self) -> bool {
        true
    }
    fn byte_len(&self) -> Option<u64> {
        Some(self.len)
    }
}

/// Shared tail of `open_symphonia`/`open_symphonia_progressive` — everything
/// after a `FormatReader` has already been successfully probed, independent
/// of whether it was backed by a live `File` or a `ProgressiveSource`.
fn finish_symphonia_open(format: Box<dyn FormatReader>) -> Result<OpenedTrack, String> {
    let track = format
        .tracks()
        .iter()
        .find(|t| t.codec_params.codec != CODEC_TYPE_NULL)
        .ok_or_else(|| "no playable track in file".to_string())?
        .clone();

    let decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(|e| format!("decoder: {e}"))?;

    let sample_rate = track.codec_params.sample_rate.ok_or("unknown sample rate")?;
    let channels = track
        .codec_params
        .channels
        .map(|c| c.count())
        .unwrap_or(2)
        .max(1);
    let duration_ms = match (track.codec_params.n_frames, track.codec_params.time_base) {
        (Some(frames), Some(tb)) => {
            let t = tb.calc_time(frames);
            (t.seconds as u64) * 1000 + (t.frac * 1000.0) as u64
        }
        _ => 0,
    };

    Ok(OpenedTrack {
        backend: DecoderBackend::Symphonia {
            format,
            decoder,
            track_id: track.id,
        },
        sample_rate,
        channels,
        duration_ms,
    })
}

/// Decodes the next packet/chunk into interleaved f32 samples.
/// Returns `Ok(None)` on clean end-of-stream, `Err` on decode failure.
pub fn next_samples(opened: &mut OpenedTrack) -> Result<Option<Vec<f32>>, String> {
    next_samples_chunk(opened, 2048)
}

/// Allows high-throughput readers (like loudness analysis and waveform generation)
/// to request larger frame buffers (e.g. 32768), vastly reducing context-switch and channel overhead.
pub fn next_samples_chunk(opened: &mut OpenedTrack, chunk_frames: usize) -> Result<Option<Vec<f32>>, String> {
    match &mut opened.backend {
        DecoderBackend::Symphonia { format, decoder, track_id } => {
            let mut consecutive_errors = 0;
            loop {
                let packet = match format.next_packet() {
                    Ok(p) => p,
                    Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                        return Ok(None)
                    }
                    Err(SymphoniaError::ResetRequired) => return Ok(None),
                    Err(e) => return Err(e.to_string()),
                };
                if packet.track_id() != *track_id {
                    continue;
                }
                match decoder.decode(&packet) {
                    Ok(decoded) => {
                        let spec = *decoded.spec();
                        let mut buf = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
                        buf.copy_interleaved_ref(decoded);
                        return Ok(Some(buf.samples().to_vec()));
                    }
                    Err(SymphoniaError::DecodeError(_)) => {
                        consecutive_errors += 1;
                        if consecutive_errors > 50 {
                            log::warn!("aborting decode after 50 consecutive packet errors");
                            return Ok(None);
                        }
                        continue;
                    }
                    Err(SymphoniaError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                        return Ok(None)
                    }
                    Err(e) => return Err(e.to_string()),
                }
            }
        }
        DecoderBackend::Ffmpeg(stream) => {
            stream.next_samples(chunk_frames)
        }
        DecoderBackend::Prefetch(stream) => {
            // Only the realtime engine tick constructs a `Prefetch` backend
            // (via `open_preloaded`) and it calls `next_decode_step`
            // instead, which surfaces `NotReady` without blocking. Any
            // other caller landing here (there currently is none) just
            // blocks until the worker has an answer, for correctness.
            loop {
                match stream.next_step()? {
                    DecodeStep::Samples(s) => return Ok(Some(s)),
                    DecodeStep::Eof => return Ok(None),
                    DecodeStep::NotReady => continue,
                }
            }
        }
    }
}

/// Outcome of asking a realtime-playback decoder for its next chunk.
/// `NotReady` only ever comes from `DecoderBackend::Prefetch` (its worker
/// hasn't produced the next chunk yet, e.g. still catching up right after a
/// seek) — every other backend either has a chunk ready synchronously or has
/// genuinely reached EOF, so the non-realtime callers (ReplayGain analysis,
/// waveform generation) keep using `next_samples`/`next_samples_chunk`'s
/// plain `Option`-based signature and never see this.
pub enum DecodeStep {
    Samples(Vec<f32>),
    Eof,
    NotReady,
}

/// Realtime-playback counterpart to `next_samples` — used by `engine.rs`'s
/// decode-refill tick instead, so a `Prefetch` backend's worker not yet
/// having produced the next chunk (`NotReady`) can be handled by simply
/// trying again next tick, rather than blocking the engine thread waiting
/// for it (which would defeat the entire point of `PrefetchStream`).
pub fn next_decode_step(opened: &mut OpenedTrack) -> Result<DecodeStep, String> {
    match &mut opened.backend {
        DecoderBackend::Prefetch(stream) => stream.next_step(),
        _ => match next_samples(opened) {
            Ok(Some(samples)) => Ok(DecodeStep::Samples(samples)),
            Ok(None) => Ok(DecodeStep::Eof),
            Err(e) => Err(e),
        },
    }
}

/// Polls for a background seek correction — only ever produces something
/// for `DecoderBackend::Prefetch` (the one backend whose `decode::seek()`
/// can't report the real landing position synchronously; see
/// `PrefetchStream::ack_rx`'s doc comment). `Ok((requested_ms, actual_ms))`
/// on a successful seek that landed somewhere other than assumed, `Err` if
/// the worker's seek itself failed, or `None` if there's nothing new (the
/// common case: the seek either hasn't been attempted yet, or landed
/// exactly where requested). The other two backends always return `None`
/// since they already report the true position synchronously from `seek()`
/// itself. Call this once per engine tick on the current session.
pub fn poll_seek_correction(opened: &mut OpenedTrack) -> Option<Result<(u64, u64), String>> {
    match &mut opened.backend {
        DecoderBackend::Prefetch(stream) => stream.take_seek_correction(),
        _ => None,
    }
}

/// Returns the position the decoder actually ended up at — not always the
/// same as the requested `position_ms`. `SeekMode::Coarse` jumps to the
/// nearest keyframe/index point, which on a VBR file without a proper
/// seek table (no Xing/LAME header) can land several seconds off; the
/// previous version of this function silently discarded that and callers
/// stored the *requested* position as truth regardless, so the reported
/// position and the actual audio could disagree after a seek.
///
/// `DecoderBackend::Prefetch` is the one backend that can't report this
/// synchronously — `request_seek` only queues the seek for a background
/// worker thread and returns immediately, before the worker has necessarily
/// even attempted it (and if that attempt itself fails, the worker only
/// logs a warning — see `apply_prefetch_seek`). Callers should treat the
/// returned value for that backend as a best-effort assumption, not a
/// confirmed fact.
pub fn seek(opened: &mut OpenedTrack, position_ms: u64) -> Result<u64, String> {
    match &mut opened.backend {
        DecoderBackend::Symphonia { format, decoder, track_id } => {
            let pos_sec = position_ms / 1000;
            let pos_frac = (position_ms % 1000) as f64 / 1000.0;
            let seeked = format
                .seek(
                    SeekMode::Coarse,
                    SeekTo::Time {
                        time: Time::new(pos_sec, pos_frac),
                        track_id: Some(*track_id),
                    },
                )
                .map_err(|e| format!("seek: {e}"))?;
            decoder.reset();
            Ok(seeked_ts_to_ms(format.as_ref(), *track_id, seeked.actual_ts, position_ms))
        }
        DecoderBackend::Prefetch(stream) => {
            stream.request_seek(position_ms);
            Ok(position_ms)
        }
        DecoderBackend::Ffmpeg(stream) => {
            stream.seek(position_ms)?;
            Ok(position_ms)
        }
    }
}

/// Computes an amplitude peak & RMS waveform for a track.
/// Returns an interleaved vector of [peak_0, rms_0, peak_1, rms_1, ...],
/// normalized to 0..255.
pub fn compute_waveform(path: &Path, num_points: usize) -> Result<Vec<u8>, String> {
    let mut opened = open(path)?;

    struct PacketStats {
        count: usize,
        sum_sq: f64,
        peak: f32,
    }

    let mut packets: Vec<PacketStats> = Vec::with_capacity(8192);
    let mut total_samples: usize = 0;

    while let Ok(Some(samples)) = next_samples_chunk(&mut opened, 32768) {
        if samples.is_empty() {
            continue;
        }
        let mut max_abs = 0.0f32;
        let mut sum_sq = 0.0f64;
        for &s in &samples {
            let a = s.abs();
            if a > max_abs {
                max_abs = a;
            }
            sum_sq += (s as f64) * (s as f64);
        }
        total_samples += samples.len();
        packets.push(PacketStats {
            count: samples.len(),
            sum_sq,
            peak: max_abs,
        });
    }

    if packets.is_empty() || total_samples == 0 {
        return Ok(vec![0u8; num_points * 2]);
    }

    let samples_per_point = (total_samples as f64) / (num_points as f64);
    let mut peaks = Vec::with_capacity(num_points);
    let mut rms_list = Vec::with_capacity(num_points);
    let mut max_rms: f64 = 0.0;

    let mut p_idx = 0;
    let mut p_offset = 0;

    for i in 0..num_points {
        let start_sample = (i as f64 * samples_per_point) as usize;
        let end_sample = if i == num_points - 1 {
            total_samples
        } else {
            (((i + 1) as f64 * samples_per_point) as usize).min(total_samples)
        };
        let needed = (end_sample - start_sample).max(1);

        let mut collected = 0;
        let mut bucket_sum_sq = 0.0f64;
        let mut bucket_peak = 0.0f32;

        while p_idx < packets.len() && collected < needed {
            let p = &packets[p_idx];
            let available = p.count - p_offset;
            let take = (needed - collected).min(available);

            let frac = (take as f64) / (p.count as f64);
            bucket_sum_sq += p.sum_sq * frac;
            if p.peak > bucket_peak {
                bucket_peak = p.peak;
            }

            collected += take;
            p_offset += take;
            if p_offset >= p.count {
                p_idx += 1;
                p_offset = 0;
            }
        }

        let rms = (bucket_sum_sq / (collected.max(1) as f64)).sqrt();
        if rms > max_rms {
            max_rms = rms;
        }

        peaks.push(bucket_peak);
        rms_list.push(rms);
    }

    let mut result = Vec::with_capacity(num_points * 2);
    for i in 0..num_points {
        let p_byte = (peaks[i].min(1.0) * 255.0).round() as u8;
        let r_norm = if max_rms > 1e-6 {
            (rms_list[i] / max_rms).min(1.0) as f32
        } else {
            0.0f32
        };
        let r_byte = (r_norm * 255.0).round() as u8;

        result.push(p_byte);
        result.push(r_byte);
    }

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_open_problematic_mp3() {
        let p = Path::new(r"E:\Users\Ampere\Music\Blackstripe\Singles\Blackstripe - Dopamine.mp3");
        if p.exists() {
            let res = open(p);
            assert!(res.is_ok(), "Failed to open problematic mp3: {:?}", res.err());
            let mut opened = res.unwrap();
            assert!(opened.sample_rate > 0);
            let samples = next_samples(&mut opened);
            assert!(samples.is_ok(), "Failed to decode first samples: {:?}", samples.err());
            assert!(samples.unwrap().is_some());
        }
    }

    #[test]
    fn test_compute_waveform() {
        let p = Path::new(r"E:\Users\Ampere\Music\8Er$\Singles\8Er$ - Selectah.mp3");
        if p.exists() {
            let wf = compute_waveform(p, 800);
            assert!(wf.is_ok(), "Failed to compute waveform: {:?}", wf.err());
            let data = wf.unwrap();
            assert_eq!(data.len(), 1600);
            let distinct_rms: std::collections::HashSet<_> = data.iter().skip(1).step_by(2).collect();
            assert!(distinct_rms.len() > 10, "RMS values should have dynamic variation");
        }
    }

    #[test]
    fn test_open_ape_and_mp4_files() {
        let ape_path = Path::new(r"E:\Users\Ampere\Music\Globus\Singles\Globus - EPICON.ape");
        if ape_path.exists() {
            let res = open(ape_path);
            assert!(res.is_ok(), "Failed to open APE file: {:?}", res.err());
            let mut opened = res.unwrap();
            assert!(opened.sample_rate > 0);
            let samples = next_samples(&mut opened);
            assert!(samples.is_ok(), "Failed to decode APE samples: {:?}", samples.err());
            assert!(samples.unwrap().is_some(), "Expected samples from APE");
        }

        let mp4_path = Path::new(r"E:\Users\Ampere\Music\GLWZBLL\Severe Consequences\M.O.O.N - Dust.mp4");
        if mp4_path.exists() {
            let res = open(mp4_path);
            assert!(res.is_ok(), "Failed to open MP4 file: {:?}", res.err());
            let mut opened = res.unwrap();
            assert!(opened.sample_rate > 0);
            let samples = next_samples(&mut opened);
            assert!(samples.is_ok(), "Failed to decode MP4 samples: {:?}", samples.err());
            assert!(samples.unwrap().is_some(), "Expected samples from MP4");
        }

        let opus_path = Path::new(r"E:\Users\Ampere\Music\Egoist\KABANERI OF THE IRON FORTRESS\01. chelly — KABANERI OF THE IRON FORTRESS.opus");
        if opus_path.exists() {
            let res = open(opus_path);
            assert!(res.is_ok(), "Failed to open Opus file: {:?}", res.err());
            let mut opened = res.unwrap();
            assert_eq!(opened.sample_rate, 48000);
            let samples = next_samples(&mut opened);
            assert!(samples.is_ok(), "Failed to decode Opus samples: {:?}", samples.err());
            assert!(samples.unwrap().is_some(), "Expected samples from Opus");
        }
    }

    /// `open_preloaded` (realtime path: `ProgressiveSource` + prefetch
    /// worker thread) must decode byte-for-byte identically to `open` (live
    /// `File`, background/analysis path, decoded inline) — same probe, same
    /// ID3-repair heuristic, just a different `MediaSource` and a worker
    /// thread in between. Covers the exact "problematic mp3" (broken/empty
    /// ID3v2 tag) that exercises the repair branch in both implementations,
    /// plus a clean APE file for the common path.
    #[test]
    fn test_open_preloaded_matches_streaming() {
        let cases = [
            r"E:\Users\Ampere\Music\Blackstripe\Singles\Blackstripe - Dopamine.mp3",
            r"E:\Users\Ampere\Music\Globus\Singles\Globus - EPICON.ape",
        ];
        for case in cases {
            let p = Path::new(case);
            if !p.exists() {
                continue;
            }
            let streamed = open(p);
            let preloaded = open_preloaded(p, false);
            assert!(streamed.is_ok(), "streaming open failed for {case}: {:?}", streamed.err());
            assert!(preloaded.is_ok(), "preloaded open failed for {case}: {:?}", preloaded.err());
            let mut streamed = streamed.unwrap();
            let mut preloaded = preloaded.unwrap();

            assert_eq!(streamed.sample_rate, preloaded.sample_rate, "sample_rate mismatch for {case}");
            assert_eq!(streamed.channels, preloaded.channels, "channels mismatch for {case}");

            let s_samples = next_samples(&mut streamed).unwrap().unwrap();
            let p_samples = next_samples(&mut preloaded).unwrap().unwrap();
            assert_eq!(s_samples, p_samples, "first decoded chunk differs between streaming and preloaded for {case}");
        }
    }

    #[test]
    fn test_open_preloaded_falls_back_for_opus() {
        // Opus is always ffmpeg-backed (`skip_symphonia_for`) — `open_preloaded`
        // must transparently fall back to the streaming path rather than
        // trying (and failing) to probe it as a symphonia-decodable format.
        let opus_path = Path::new(r"E:\Users\Ampere\Music\Egoist\KABANERI OF THE IRON FORTRESS\01. chelly — KABANERI OF THE IRON FORTRESS.opus");
        if opus_path.exists() {
            let res = open_preloaded(opus_path, false);
            assert!(res.is_ok(), "open_preloaded should fall back to ffmpeg streaming for opus: {:?}", res.err());
            assert_eq!(res.unwrap().sample_rate, 48000);
        }
    }

    #[test]
    fn test_seek_simulation() {
        let test_files = [
            r"E:\Users\Ampere\Music\NTE10AM - Whatever It Says (feat. Guriri).mp3",
            r"C:\Users\Ampere\AppData\Local\Temp\test_convert_plain.opus",
        ];
        for f in test_files {
            let p = Path::new(f);
            if !p.exists() {
                continue;
            }
            println!("Testing seek simulation on: {}", p.display());
            let mut opened = open_preloaded(p, false).expect("open failed");
            // Warm up by reading 2 seconds of audio
            let mut warmed_samples = 0;
            let target_warmup = opened.sample_rate as usize * opened.channels * 2;
            let warm_start = std::time::Instant::now();
            while warmed_samples < target_warmup {
                match next_decode_step(&mut opened).unwrap() {
                    DecodeStep::Samples(s) => warmed_samples += s.len(),
                    DecodeStep::NotReady => std::thread::sleep(std::time::Duration::from_millis(5)),
                    DecodeStep::Eof => break,
                }
                if warm_start.elapsed() > std::time::Duration::from_secs(5) {
                    break;
                }
            }
            println!("Warmed up with {} samples in {:?}", warmed_samples, warm_start.elapsed());

            // Now perform a seek to 10 seconds (10,000 ms)
            let seek_start = std::time::Instant::now();
            seek(&mut opened, 10000).expect("seek failed");
            let seek_call_duration = seek_start.elapsed();
            println!("seek() call took {:?}", seek_call_duration);

            // Now measure how long until next_decode_step produces the first new samples
            let first_sample_start = std::time::Instant::now();
            let mut not_ready_count = 0;
            let mut first_chunk_len = 0;
            while first_sample_start.elapsed() < std::time::Duration::from_secs(5) {
                match next_decode_step(&mut opened).unwrap() {
                    DecodeStep::Samples(s) => {
                        first_chunk_len = s.len();
                        break;
                    }
                    DecodeStep::NotReady => {
                        not_ready_count += 1;
                        std::thread::sleep(std::time::Duration::from_millis(5));
                    }
                    DecodeStep::Eof => {
                        println!("Got EOF unexpectedly");
                        break;
                    }
                }
            }
            let time_to_first_sample = first_sample_start.elapsed();
            println!(
                "Time to first sample after seek: {:?} (not_ready_count={}, chunk_len={})",
                time_to_first_sample, not_ready_count, first_chunk_len
            );
        }
    }
}
