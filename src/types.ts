export interface Track {
  id: number;
  path: string;
  folder: string;
  duration_ms: number;
  sample_rate: number | null;
  channels: number | null;
  codec: string | null;
  bitrate_kbps: number | null;
  title: string;
  artist: string;
  album_artist: string;
  album: string;
  genre: string;
  year: number | null;
  track_no: number | null;
  added_at: number;
  play_count?: number;
  last_played_at?: number | null;
  missing: boolean;
  has_art?: boolean;
  art_hash?: string | null;
}

export interface SpectrumPayload {
  bars: number[];
  left: number;
  right: number;
  peak_left?: number;
  peak_right?: number;
}

export interface Page<T> {
  items: T[];
  total: number;
  offset: number;
}

export type FacetKind = "folder" | "artist" | "albumArtist" | "album" | "genre" | "year";

export interface FacetFilter {
  kind: FacetKind;
  value: string;
}

export interface FacetValue {
  value: string;
  count: number;
  sample_track_id: number;
  has_art?: boolean;
  art_hash?: string | null;
}

export interface LibraryQuery {
  search?: string;
  filters?: FacetFilter[];
  sort?: "title" | "artist" | "added_at" | "play_count";
  offset?: number;
  limit?: number;
}

export interface TrackTagEdit {
  track_id: number;
  title: string;
  artist: string;
  album: string;
  genre: string;
  album_artist?: string;
  year?: number | null;
  clear_year?: boolean;
  track_no?: number | null;
  clear_track_no?: boolean;
  cover_art_path?: string;
}

export interface TagWriteResult {
  track_id: number;
  ok: boolean;
  error: string | null;
}

export interface PlayerSnapshot {
  playing: boolean;
  position_ms: number;
  duration_ms: number;
  current_track_id: number | null;
  volume: number;
  output_sample_rate: number;
  is_exclusive: boolean;
  exclusive_status: string;
}

export type RepeatMode = "Off" | "All" | "One";

export type PlaybackOrder = "default" | "repeat_playlist" | "repeat_track" | "shuffle" | "random";

export interface QueueSnapshot {
  repeat: RepeatMode;
  shuffle: boolean;
  stop_after_current: boolean;
  auto_advance: boolean;
  order: PlaybackOrder;
  len: number;
  current_pos: number | null;
  total_items: number;
}

export interface ScanProgressPayload {
  root: string;
  done: number;
  total: number;
  phase: string;
}

export interface AppError {
  code: string;
  message: string;
}
