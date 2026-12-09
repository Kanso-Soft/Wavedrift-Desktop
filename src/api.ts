import { invoke } from "@tauri-apps/api/core";
import type { DspItemConfig } from "./lib/dsp";
import type {
  FacetKind,
  FacetValue,
  LibraryQuery,
  Page,
  PlaybackOrder,
  PlayerSnapshot,
  QueueSnapshot,
  RepeatMode,
  TagWriteResult,
  Track,
  TrackTagEdit,
} from "./types";

export interface DspProfileRule {
  id: string;
  targetDevice?: string | null;
  chain: DspItemConfig[];
}

export interface DspRoutingConfig {
  masterEnabled: boolean;
  rawChain: DspItemConfig[];
  profiles: DspProfileRule[];
  activeProfileId?: string | null;
  fallbackProfileId?: string | null;
  autoSwitchByDevice: boolean;
}

export const player = {
  play: (trackId: number, startPaused?: boolean) => invoke<void>("player_play", { trackId, startPaused }),
  playInContext: (trackIds: number[], trackId: number) =>
    invoke<void>("player_play_in_context", { trackIds, trackId }),
  setPlaybackOrder: (order: PlaybackOrder) =>
    invoke<void>("player_set_playback_order", { order }),
  getPlaybackOrder: () => invoke<PlaybackOrder>("player_get_playback_order"),
  togglePause: () => invoke<void>("player_toggle_pause"),
  stop: () => invoke<void>("player_stop"),
  seek: (positionMs: number) => invoke<void>("player_seek", { positionMs }),
  setVolume: (volume: number) => invoke<void>("player_set_volume", { volume }),
  setRepeat: (mode: RepeatMode) => invoke<void>("player_set_repeat", { mode }),
  setShuffle: (on: boolean) => invoke<void>("player_set_shuffle", { on }),
  setStopAfterCurrent: (enabled: boolean) => invoke<void>("player_set_stop_after_current", { enabled }),
  getStopAfterCurrent: () => invoke<boolean>("player_get_stop_after_current"),
  setAutoAdvance: (enabled: boolean) => invoke<void>("player_set_auto_advance", { enabled }),
  getAutoAdvance: () => invoke<boolean>("player_get_auto_advance"),
  peekNext: () => invoke<Track | null>("player_peek_next"),
  peekPrev: () => invoke<Track | null>("player_peek_prev"),
  seekRelative: (deltaMs: number) => invoke<void>("player_seek_relative", { deltaMs }),
  setSpectrumBars: (bars: number) => invoke<void>("player_set_spectrum_bars", { bars }),
  setSpectrumFftLen: (len: number) => invoke<void>("player_set_spectrum_fft_len", { len }),
  setSpectrumSource: (source: "pre_dsp" | "post_dsp") => invoke<void>("player_set_spectrum_source", { source }),
  getSpectrumSource: () => invoke<"pre_dsp" | "post_dsp">("player_get_spectrum_source"),
  setSpectrumEnabled: (enabled: boolean) => invoke<void>("player_set_spectrum_enabled", { enabled }),
  snapshot: () => invoke<PlayerSnapshot>("player_snapshot"),
  queueSnapshot: () => invoke<QueueSnapshot>("queue_snapshot"),
  setPlayOrder: (trackIds: number[], startTrackId: number | null) =>
    invoke<void>("player_set_play_order", { trackIds, startTrackId }),
  next: () => invoke<void>("player_next"),
  prev: () => invoke<void>("player_prev"),
  listOutputDevices: () => invoke<AudioDeviceInfo[]>("player_list_output_devices"),
  setOutputDevice: (deviceId: string | null) => invoke<void>("player_set_output_device", { deviceId }),
  setFadeMs: (ms: number) => invoke<void>("player_set_fade_ms", { ms }),
  setBufferMs: (ms: number) => invoke<void>("player_set_buffer_ms", { ms }),
  getWaveform: (trackId: number) => invoke<number[]>("player_get_waveform", { trackId }),
  precomputeWaveforms: (trackIds: number[]) => invoke<void>("player_precompute_waveforms", { trackIds }),
  setWasapiExclusive: (enabled: boolean) =>
    invoke<void>("player_set_wasapi_exclusive", { enabled }),
  setOutputLimiterMode: (mode: OutputLimiterMode) =>
    invoke<void>("player_set_output_limiter_mode", { mode }),
  setDspChain: (chain: DspItemConfig[], flush = false) =>
    invoke<void>("player_set_dsp_chain", { chain, flush }),
  setDspRouting: (routing: DspRoutingConfig, flush = false) =>
    invoke<void>("player_set_dsp_routing", { routing, flush }),
};

export type OutputLimiterMode = "off" | "soft_clip" | "limiter";

export interface AudioDeviceInfo {
  id: string;
  name: string;
  is_default: boolean;
}

export interface QueueUpcomingResponse {
  explicit: Track[];
  upcoming: Track[];
}

export const queue = {
  add: (trackIds: number[]) => invoke<void>("queue_add", { trackIds }),
  remove: (itemIndex: number) => invoke<void>("queue_remove", { itemIndex }),
  clear: () => invoke<void>("queue_clear"),
  list: () => invoke<Track[]>("queue_list"),
  move: (fromIndex: number, toIndex: number) =>
    invoke<void>("queue_move", { fromIndex, toIndex }),
  upcoming: (maxCount?: number) =>
    invoke<QueueUpcomingResponse>("queue_upcoming", { maxCount }),
};

export const library = {
  query: (q: LibraryQuery) => invoke<Page<Track>>("library_query", { q }),
  orderedIds: (q: LibraryQuery) => invoke<number[]>("library_ordered_ids", { q }),
  track: (trackId: number) => invoke<Track | null>("library_track", { trackId }),
  tracksByIds: (ids: number[]) => invoke<Track[]>("library_tracks_by_ids", { ids }),
  trackIdsUnder: (path: string) => invoke<number[]>("library_track_ids_under", { path }),
  resetArt: (trackIds: number[]) => invoke<void>("library_reset_art", { trackIds }),
  rescanAll: () => invoke<void>("library_rescan_all"),
  cancelScan: () => invoke<void>("library_cancel_scan"),
  facetValues: (kind: FacetKind, q: LibraryQuery) => invoke<FacetValue[]>("library_facet_values", { kind, q }),
  trackArt: (trackId: number) => invoke<string | null>("library_track_art", { trackId }),
  trackArtsBatch: (trackIds: number[]) =>
    invoke<Record<number, string | null>>("library_track_arts_batch", { trackIds }),
  /** Every distinct cover's tiny blurred-placeholder derivative at once, as
   * art_hash -> data: URI — meant to be fetched exactly once, at startup
   * (see `artCache.ts`'s `ensureMicroMapLoaded`). */
  artMicroMap: () => invoke<Record<string, string>>("library_art_micro_map"),
  saveArt: (destPath: string, dataBase64: string) => invoke<void>("library_save_art", { destPath, dataBase64 }),
  removeTrack: (trackId: number) => invoke<void>("library_remove_track", { trackId }),
  countUnrootedTracks: () => invoke<number>("library_count_unrooted_tracks"),
  getUnrootedTracks: () => invoke<Track[]>("library_get_unrooted_tracks"),
  removeUnrootedTracks: (protectIds?: number[]) => invoke<number>("library_remove_unrooted_tracks", { protectIds }),
  countExcludedTracks: (extensions: string[]) => invoke<number>("library_count_excluded_tracks", { extensions }),
  removeExcludedTracks: (extensions: string[]) => invoke<number>("library_remove_excluded_tracks", { extensions }),
  importPaths: (paths: string[]) => invoke<number[]>("library_import_paths", { paths }),
  getClipboardFiles: () => invoke<string[]>("get_clipboard_files"),
  resolvePlaylistTracks: (items: TrackResolveQuery[]) =>
    invoke<TrackResolveResult[]>("library_resolve_playlist_tracks", { items }),
};

export interface LocalLyricsPayload {
  source: "embedded" | "sidecar_lrc" | "sidecar_txt";
  raw_text: string;
  is_lrc: boolean;
}

export const lyricsApi = {
  getLocalLyrics: (path: string) =>
    invoke<LocalLyricsPayload | null>("get_local_lyrics", { path }),
};

export interface TrackResolveQuery {
  path: string;
  title?: string;
  artist?: string;
  album?: string;
  duration_ms?: number;
}

export interface TrackResolveResult {
  input_path: string;
  track_id: number | null;
  resolved_path: string | null;
  title?: string | null;
  artist?: string | null;
  album?: string | null;
  duration_ms?: number | null;
  matched: boolean;
}

export const tags = {
  write: (edits: TrackTagEdit[]) => invoke<TagWriteResult[]>("tags_write", { edits }),
};

export interface FolderStats {
  path: string;
  track_count: number;
  total_bytes: number;
}

export const watch = {
  list: () => invoke<string[]>("watch_list"),
  getFolderStats: () => invoke<FolderStats[]>("watch_get_folder_stats"),
  add: (path: string) => invoke<void>("watch_add", { path }),
  remove: (path: string, protectIds?: number[]) => invoke<void>("watch_remove", { path, protectIds }),
  rescanOne: (path: string) => invoke<void>("watch_rescan_one", { path }),
  cleanOrphans: (protectIds?: number[]) => invoke<number>("library_clean_orphans", { protectIds }),
};

export const system = {
  revealInExplorer: (trackId: number) => invoke<void>("sys_reveal_in_explorer", { trackId }),
  revealPath: (path: string) => invoke<void>("sys_reveal_path", { path }),
  setMinimizeToTray: (enabled: boolean) => invoke<void>("system_set_minimize_to_tray", { enabled }),
  setTrimRamInTray: (enabled: boolean) => invoke<void>("system_set_trim_ram_in_tray", { enabled }),
  setHighPriorityAudio: (enabled: boolean) => invoke<void>("system_set_high_priority_audio", { enabled }),
  setArtPreferEmbedded: (enabled: boolean) => invoke<void>("system_set_art_prefer_embedded", { enabled }),
  setIgnoreHiddenFiles: (enabled: boolean) => invoke<void>("system_set_ignore_hidden_files", { enabled }),
  setScanSubfolders: (enabled: boolean) => invoke<void>("system_set_scan_subfolders", { enabled }),
  setExcludedExtensions: (extensions: string[]) => invoke<void>("system_set_excluded_extensions", { extensions }),
  setAutoScanReplayGain: (enabled: boolean) => invoke<void>("system_set_auto_scan_replaygain", { enabled }),
  setAutoScanWaveforms: (enabled: boolean) => invoke<void>("system_set_auto_scan_waveforms", { enabled }),
  getAutoScanWaveforms: () => invoke<boolean>("system_get_auto_scan_waveforms"),
  isSafeMode: () => invoke<boolean>("system_is_safe_mode"),
  getSafeModeStatus: () => invoke<string | null>("system_get_safe_mode_status"),
  resetSafeMode: () => invoke<void>("system_reset_safe_mode"),
  getCliArgs: () => invoke<string[]>("system_get_cli_args"),
  registerFileAssociations: (includeAudio = true, includeVideo = false) =>
    invoke<boolean>("system_register_file_associations", {
      includeAudio,
      includeVideo,
    }),
  isAssociationsRegistered: () => invoke<boolean>("system_is_file_associations_registered"),
  getFileAssociationsStatus: () => invoke<FileAssociationsStatus>("system_get_file_associations_status"),
  openDefaultApps: () => invoke<void>("system_open_default_apps"),
  openPowershell: () => invoke<void>("system_open_powershell"),
  openHevcStoreSearch: () => invoke<void>("system_open_hevc_store_search"),
  setCinemaSeparateTray: (enabled: boolean) => invoke<void>("system_set_cinema_separate_tray", { enabled }),
  getCinemaAllowMultiWindows: () => invoke<boolean>("video_get_allow_multi_windows"),
  setCinemaAllowMultiWindows: (enabled: boolean) => invoke<void>("video_set_allow_multi_windows", { enabled }),
  getCinemaTrimRamInTray: () => invoke<boolean>("video_get_trim_ram_in_tray"),
  setCinemaTrimRamInTray: (enabled: boolean) => invoke<void>("video_set_trim_ram_in_tray", { enabled }),
  writeTextFile: (path: string, content: string) =>
    invoke<void>("system_write_text_file", { path, content }),
  readTextFile: (path: string) =>
    invoke<string>("system_read_text_file", { path }),
};

export interface FileAssociationsStatus {
  audio: boolean;
  video: boolean;
}

export interface ConverterDepsInfo {
  ffmpeg_available: boolean;
  ffmpeg_version: string;
  ffmpeg_path: string | null;
  native_wav_available: boolean;
}

export interface OutputFormatConfig {
  codec: string;
  mode?: string;
  bitrate?: string;
  compression_level?: number;
  sample_rate?: number;
  bit_depth?: number;
}

export interface DestinationConfig {
  mode: string; // "source_dir" | "custom_dir"
  custom_path?: string;
  pattern: string;
  preserve_folder_structure?: boolean;
  source_root_path?: string;
  include_root_folder?: boolean;
  copy_additional_files?: boolean;
  smart_passthrough?: boolean;
}

export interface FolderScanResult {
  folder_path: string;
  root_name: string;
  total_audio_files: number;
  total_subfolders: number;
  additional_files_count: number;
  tracks: ConvertTrackItem[];
}

export interface ConvertTrackItem {
  id: number;
  path: string;
  title: string;
  artist?: string;
  album_artist?: string;
  album?: string;
  track_no?: number;
  year?: number;
  genre?: string;
}

export interface ConvertParams {
  tracks: ConvertTrackItem[];
  format: OutputFormatConfig;
  destination: DestinationConfig;
  transfer_tags: boolean;
  transfer_art: boolean;
  overwrite_mode: string;
  apply_dsp?: boolean;
  dsp_chain?: any[];
}

export interface ConverterProgressPayload {
  index: number;
  total: number;
  current_track: string;
  output_path: string;
  percent: number;
  status: string;
  error?: string | null;
  completed: boolean;
  cancelled: boolean;
}

export const converter = {
  checkDependencies: () => invoke<ConverterDepsInfo>("converter_check_dependencies"),
  scanFolder: (folderPath: string) => invoke<FolderScanResult>("converter_scan_folder", { folderPath }),
  start: (params: ConvertParams) => invoke<void>("converter_start", { params }),
  cancel: () => invoke<void>("converter_cancel"),
};

export interface CacheStats {
  art_cache_bytes: number;
  art_count: number;
  waveforms_cache_bytes: number;
  waveforms_count: number;
  webview_cache_bytes: number;
  db_file_bytes: number;
  replaygain_cache_bytes?: number;
  replaygain_count?: number;
  video_transcode_bytes?: number;
  video_transcode_count?: number;
  video_thumbs_bytes?: number;
  video_thumbs_count?: number;
  play_stats_total_plays?: number;
  play_stats_tracks_count?: number;
  play_stats_bytes?: number;
  total_bytes: number;
}

export const cacheApi = {
  getStats: () => invoke<CacheStats>("cache_get_stats"),
  clear: (scope: "all" | "art" | "waveforms" | "webview" | "replaygain" | "video" | "video_transcode" | "video_thumbs" | "play_stats") =>
    invoke<CacheStats>("cache_clear", { scope }),
  setLimit: (maxMb: number) => invoke<void>("cache_set_limit", { maxMb }),
};

export interface VstPluginInfo {
  id: string;
  name: string;
  vendor: string;
  path: string;
  format: "VST3" | "VST2";
  is_64bit: boolean;
  file_size: number;
}

export interface VstStateChangedPayload {
  instance_id: string;
  state_base64: string | null;
}

export const vstApi = {
  scanPlugins: (customPaths: string[] = []) =>
    invoke<VstPluginInfo[]>("vst_scan_plugins", { customPaths }),
  openEditor: (instanceId: string, dllPath: string, title?: string, initialState?: string) =>
    invoke<void>("vst_open_editor", {
      instanceId,
      path: dllPath,
      dllPath,
      title: title || "VST Plugin",
      stateBase64: initialState || null,
      initialState: initialState || null,
    }),
  closeEditor: (instanceId: string) =>
    invoke<void>("vst_close_editor", { instanceId }),
  getState: (instanceId: string) =>
    invoke<string | null>("vst_get_state", { instanceId }),
  setState: (instanceId: string, stateBase64: string) =>
    invoke<boolean>("vst_set_state", { instanceId, stateBase64 }),
  measureFrequencyResponse: (instanceId: string, frequencies: number[], sampleRate?: number) =>
    invoke<number[]>("vst_measure_frequency_response", { instanceId, frequencies, sampleRate }),
};

export interface FfmpegInfo {
  available: boolean;
  version: string | null;
  path: string | null;
  location_type: "bundled" | "app_data" | "system" | "not_found";
}

export interface FfmpegUpdatePayload {
  status: string;
  percent: number;
  message: string;
}

export const ffmpegApi = {
  getInfo: () => invoke<FfmpegInfo>("get_ffmpeg_info"),
  update: () => invoke<string>("update_ffmpeg"),
};

export interface ReplayGainProgressPayload {
  current: number;
  total: number;
  track_title: string;
}

export interface ReplayGainStatus {
  is_scanning: boolean;
  scanned: number;
  total: number;
}

export interface ReplayGainTrackInfo {
  track_id: number;
  title: string;
  analyzed: boolean;
  track_lufs: number | null;
  album_lufs: number | null;
  sample_peak: number | null;
}

export const replaygainApi = {
  scanLibrary: (force: boolean = false) =>
    invoke<void>("replaygain_scan_library", { force }),
  cancelScan: () =>
    invoke<void>("replaygain_cancel_scan"),
  getStatus: () =>
    invoke<ReplayGainStatus>("replaygain_get_status"),
  getTrackInfo: (trackId?: number) =>
    invoke<ReplayGainTrackInfo | null>("replaygain_get_track_info", {
      trackId: trackId ?? null,
    }),
  analyzeTrack: (trackId?: number) =>
    invoke<ReplayGainTrackInfo | null>("replaygain_analyze_track", {
      trackId: trackId ?? null,
    }),
  analyzeTracks: (trackIds: number[]) =>
    invoke<number>("replaygain_analyze_tracks", { trackIds }),
  analyzeAlbumForTrack: (trackId: number) =>
    invoke<number>("replaygain_analyze_album_for_track", { trackId }),
};

export interface WaveformScanStatus {
  is_scanning: boolean;
  scanned: number;
  total: number;
}

export const waveformApi = {
  getStatus: () => invoke<WaveformScanStatus>("waveform_status"),
  scanLibrary: (forceRescan: boolean = false) =>
    invoke<void>("waveform_start_scan", { forceRescan }),
  cancelScan: () =>
    invoke<void>("waveform_cancel_scan"),
};

export interface SubtitleTrackInfo {
  id: string;
  title: string;
  language: string;
  file_path: string;
  format: string;
  content: string;
}

export interface VideoAudioTrackInfo {
  index: number;
  stream_index: number;
  codec: string;
  title: string;
  language: string;
  channels: number;
  channel_layout: string;
  is_default: boolean;
}

export interface VideoMediaInfo {
  probe_ok: boolean;
  video_codec: string;
  video_codec_long: string;
  video_profile: string;
  pix_fmt: string;
  width: number;
  height: number;
  fps: number;
  video_bitrate_kbps: number;
  audio_codec: string;
  audio_channels: number;
  audio_channel_layout: string;
  audio_sample_rate: number;
  audio_bitrate_kbps: number;
  duration_secs: number;
  needs_remux?: boolean;
  needs_transcode?: boolean;
  audio_tracks?: VideoAudioTrackInfo[];
}

export interface VideoTranscodeStatus {
  mode: "native" | "remux" | "transcode";
  ready: boolean;
  progress_pct: number;
  has_head: boolean;
}

export interface ScannedVideoItem {
  path: string;
  name: string;
  folder: string;
  size_bytes: number;
  modified_ts: number;
  ext: string;
}

export interface VideoFormatConfig {
  container: string;
  video_codec: string;
  resolution: string;
  fps: string;
  crf?: number;
  video_bitrate?: string;
  audio_codec: string;
  audio_bitrate?: string;
  downmix_stereo: boolean;
  audio_stream_index?: number;
  hwaccel?: string;
}

export interface VideoDestinationConfig {
  mode: string;
  custom_path?: string;
  overwrite_mode: string;
}

export interface VideoConvertParams {
  files: string[];
  format: VideoFormatConfig;
  destination: VideoDestinationConfig;
}

export interface VideoProgressPayload {
  current_index: number;
  total_count: number;
  current_file: string;
  output_file: string;
  percent: number;
  speed_str: string;
  fps: number;
  elapsed_secs: number;
  eta_secs: number;
  status: "converting" | "completed" | "error" | "cancelled";
  error_message?: string | null;
}

/** Emitted as `video:scan_progress` during folder scans and batch thumbnail generation. */
export interface VideoScanProgressPayload {
  /** "scan" = dir walk, "art" = thumbnail gen, "done" = finished, "cancelled" = user cancelled */
  phase: "scan" | "art" | "done" | "cancelled";
  done: number;
  total: number;
}

export const videoApi = {
  openVideoWindow: (paths?: string[], allowMulti?: boolean) =>
    invoke<boolean>("open_video_window", { paths, allowMulti }),
  setAlwaysOnTop: (alwaysOnTop: boolean) => invoke<void>("video_set_always_on_top", { alwaysOnTop }),
  getSubtitles: (videoPath: string) => invoke<SubtitleTrackInfo[]>("get_video_subtitles", { videoPath }),
  getVideoMediaInfo: (videoPath: string) => invoke<VideoMediaInfo>("probe_video_info", { videoPath }),
  getDefaultScreenshotsDir: () => invoke<string>("get_default_screenshots_dir"),
  saveScreenshot: (imageBase64: string, defaultName?: string, customDir?: string) =>
    invoke<string>("save_video_screenshot", { imageBase64, defaultName, customDir }),
  getVideoThumbnail: (videoPath: string, seekSec?: number) =>
    invoke<string>("get_video_thumbnail", { videoPath, seekSec }),
  getWatchedFolders: () => invoke<string[]>("video_get_watched_folders"),
  setWatchedFolders: (folders: string[]) => invoke<void>("video_set_watched_folders", { folders }),
  scanWatchedFolders: (folders: string[], excludedExtensions?: string[]) =>
    invoke<ScannedVideoItem[]>("video_scan_watched_folders", { folders, excludedExtensions }),
  /** Cancels any in-flight folder scan or batch thumbnail generation. */
  cancelScan: () => invoke<void>("video_cancel_scan"),
  /** Generates missing showcase thumbnails for the given paths in the background.
   *  Progress is reported via `video:scan_progress` events (phase="art"). */
  generateMissingThumbnails: (paths: string[]) => invoke<void>("video_generate_missing_thumbnails", { paths }),
  convertStart: (params: VideoConvertParams) => invoke<void>("video_convert_start", { params }),
  convertCancel: () => invoke<void>("video_convert_cancel"),
  convertIsRunning: () => invoke<boolean>("video_convert_is_running"),
  /** Drains and returns any file paths queued (cold-start CLI open, a
   * second-instance handoff) before the Cinema window finished mounting —
   * call once right after mount instead of racing a fixed sleep. */
  ready: () => invoke<string[]>("video_ready"),
  transcodeStatus: (videoPath: string, audioTrackIdx: number, forceRemux: boolean, forceTranscode: boolean, allowHw: boolean) =>
    invoke<VideoTranscodeStatus>("video_transcode_status", { videoPath, audioTrackIdx, forceRemux, forceTranscode, allowHw }),
  getEnabled: () => invoke<boolean>("video_get_enabled"),
  setEnabled: (enabled: boolean) => invoke<void>("video_set_enabled", { enabled }),
  /** Persistent transcode/remux cache budget in GiB (floored at 6 by the
   * backend). The actual eviction trigger is this value + a fixed 2 GiB
   * headroom — see `video_cache_budget_bytes` on the Rust side. */
  getCacheBudgetGb: () => invoke<number>("video_get_cache_budget_gb"),
  setCacheBudgetGb: (gb: number) => invoke<void>("video_set_cache_budget_gb", { gb }),
  getCacheMode: () => invoke<string>("video_get_cache_mode"),
  setCacheMode: (mode: string) => invoke<void>("video_set_cache_mode", { mode }),
  getRamBufferSecs: () => invoke<number>("video_get_ram_buffer_secs"),
  setRamBufferSecs: (secs: number) => invoke<void>("video_set_ram_buffer_secs", { secs }),
  clearRamCache: () => invoke<number>("video_clear_ram_cache"),
  /** Separate thumbnail preview cache budget in MiB (floored at 100 MiB). */
  getThumbsBudgetMb: () => invoke<number>("video_get_thumbs_budget_mb"),
  setThumbsBudgetMb: (mb: number) => invoke<void>("video_set_thumbs_budget_mb", { mb }),
  ramOpen: (params: {
    videoPath: string;
    audioTrackIdx: number;
    audioCodecHint: string;
    isTranscode: boolean;
    allowHw: boolean;
    startSecs: number;
    bufferSecs: number;
    maxRamMb: number;
    replaceSessionId?: number | null;
  }) => invoke<RamMseSessionInfo>("video_ram_open", params),
  ramSeek: (sessionId: number, startSecs: number) =>
    invoke<RamMseSessionInfo>("video_ram_seek", { sessionId, startSecs }),
  ramClose: (sessionId: number) => invoke<void>("video_ram_close", { sessionId }),
};

export interface RamMseSessionInfo {
  sessionId: number;
  epoch: number;
  mimeCandidates: string[];
  durationSecs: number;
}

export interface StoredPlaylistDto {
  id: string;
  name: string;
  trackIds: number[];
  trackPaths: string[];
}

export interface StorageBootstrapDto {
  kv: Record<string, string>;
  playlists: StoredPlaylistDto[];
  favoriteTracks: string[];
  favoriteAlbums: string[];
}

export interface FavoriteTrackInput {
  trackId: number;
  path: string;
  payloadJson: string;
  addedAt: number;
}

export interface FavoriteAlbumInput {
  albumKey: string;
  payloadJson: string;
  addedAt: number;
}

export const storageApi = {
  bootstrap: () => invoke<StorageBootstrapDto>("storage_bootstrap"),
  setBatch: (entries: Record<string, string>, removeKeys: string[]) =>
    invoke<void>("storage_set_batch", { entries, removeKeys }),
  syncPlaylists: (playlists: StoredPlaylistDto[]) =>
    invoke<void>("storage_sync_playlists", { playlists }),
  syncFavorites: (tracks: FavoriteTrackInput[], albums: FavoriteAlbumInput[]) =>
    invoke<void>("storage_sync_favorites", { tracks, albums }),
};

export interface ImpulseResponsePayload {
  left: number[];
  right: number[];
  sampleRate: number;
  peakDb: number;
}

export const dspApi = {
  loadImpulse: (path: string) =>
    invoke<ImpulseResponsePayload>("dsp_load_impulse", { path }),
};








