import type { ColConfig } from "../components/FacetColumn";
import { getFacetPlural } from "../components/FacetColumn";
import type { FacetKind } from "../types";
import { appStorage } from "./appStorage";
import { tr } from "./i18n";

export const DEFAULT_TAB_ID = "default";
export const FAVORITES_TAB_ID = "favorites";
export const SELECTION_TAB_ID = "selection";
export const SELECTION_PLAYING_TAB_ID = "selection_playing";

export interface PlaylistTab {
  id: string;
  name: string;
  isDefault?: boolean;
  isFavorites?: boolean;
  isSelection?: boolean;
  isPlayingSelection?: boolean;
  trackIds?: number[];
  trackPaths?: string[];
  search?: string;
}

export function getCustomPlaylistTrackIds(allTabs: PlaylistTab[]): number[] {
  const set = new Set<number>();
  for (const t of allTabs) {
    if (!t.isSelection && !t.isPlayingSelection && !t.isFavorites && t.trackIds) {
      for (const id of t.trackIds) {
        set.add(id);
      }
    }
  }
  return Array.from(set);
}

const AUDIO_EXTENSIONS = new Set([
  "mp3", "mp2", "mp1", "flac", "wav", "ogg", "oga", "opus", "m4a", "m4b",
  "aac", "alac", "aif", "aiff", "aifc", "wma", "ape", "wv", "mpc", "tta",
  "ac3", "eac3", "dts", "dtshd", "amr", "caf", "mid", "midi", "mod", "s3m",
  "it", "xm",
  "mp4", "m4v", "mkv", "webm", "avi", "mov", "wmv", "flv", "ts", "3gp",
]);

export function deriveDropName(paths: string[]): string | null {
  if (paths.length !== 1) return null;
  const segments = paths[0].split(/[\\/]/).filter(Boolean);
  const last = segments[segments.length - 1];
  if (!last) return null;
  const dot = last.lastIndexOf(".");
  const ext = dot > 0 ? last.slice(dot + 1).toLowerCase() : "";
  return ext && AUDIO_EXTENSIONS.has(ext) ? last.slice(0, dot) : last;
}

export function deriveOpenFilesName(paths: string[]): string {
  const single = deriveDropName(paths);
  if (single) return single;
  if (paths.length > 1) {
    const getDir = (p: string) => {
      const idx = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
      return idx > 0 ? p.slice(0, idx) : "";
    };
    const firstDir = getDir(paths[0]);
    const allSameDir = firstDir && paths.every((p) => getDir(p) === firstDir);
    if (allSameDir) {
      const segs = firstDir.split(/[\\/]/).filter(Boolean);
      if (segs.length > 0) return segs[segs.length - 1];
    }
    return `${paths.length} ${getFacetPlural("track", paths.length)}`;
  }
  return tr("Воспроизведение");
}

export function deriveTabNameFromPayload(payload: { type: string; [key: string]: unknown }): string | null {
  switch (payload.type) {
    case "track":
    case "reorder":
      return typeof payload.title === "string" && payload.title ? payload.title : null;
    case "tracks": {
      const count = typeof payload.count === "number" ? payload.count : Array.isArray(payload.ids) ? payload.ids.length : 0;
      return count > 0 ? `${count} ${getFacetPlural("track", count)}` : null;
    }
    case "facet":
      return typeof payload.value === "string" && payload.value ? payload.value : null;
    case "facet_multiple":
    case "facet_all":
      return Array.isArray(payload.values) && payload.values.length === 1 && typeof payload.values[0] === "string"
        ? payload.values[0]
        : null;
    case "active_selection":
      return tr("Фильтры");
    default:
      return null;
  }
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(i > 1 ? 1 : 0)} ${units[i]}`;
}

export function folderBaseName(p: string): string {
  const parts = p.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || p;
}

export function loadTabs(): PlaylistTab[] {
  let defaultIds: number[] = [];
  try {
    const rawDefault = appStorage.getItem("wavedrift.defaultPlaylist.v1");
    if (rawDefault) defaultIds = JSON.parse(rawDefault);
  } catch {
    /* ignore */
  }

  let defaultPaths: string[] = [];
  try {
    const rawDefaultPaths = appStorage.getItem("wavedrift.defaultPlaylistPaths.v1");
    if (rawDefaultPaths) defaultPaths = JSON.parse(rawDefaultPaths);
  } catch {
    /* ignore */
  }

  let favIds: number[] = [];
  let favPaths: string[] = [];
  try {
    const rawFavs = appStorage.getItem("wavedrift.favorites.v1");
    if (rawFavs) {
      const parsed = JSON.parse(rawFavs) as { tracks?: Array<{ id: number; path: string }> };
      if (Array.isArray(parsed?.tracks)) {
        favIds = parsed.tracks.map((t) => t.id);
        favPaths = parsed.tracks.map((t) => t.path);
      }
    }
  } catch {
    /* ignore */
  }

  let selectionQueueIds: number[] = [];
  try {
    const rawQueue = appStorage.getItem("wavedrift.selectionQueueIds.v1");
    if (rawQueue) selectionQueueIds = JSON.parse(rawQueue);
  } catch {
    /* ignore */
  }

  let selectionPlayingIds: number[] = [];
  try {
    const rawPlaying = appStorage.getItem("wavedrift.selectionPlayingPlaylist.v1");
    if (rawPlaying) selectionPlayingIds = JSON.parse(rawPlaying);
  } catch {
    /* ignore */
  }

  let savedSelectionSearch = "";
  try {
    savedSelectionSearch = appStorage.getItem("wavedrift.selectionSearch.v1") || "";
  } catch {
    /* ignore */
  }

  let customTabs: PlaylistTab[] = [];
  try {
    const raw = appStorage.getItem("wavedrift.playlists.v3");
    if (raw) {
      const parsed: PlaylistTab[] = JSON.parse(raw);
      customTabs = parsed.filter(
        (t) =>
          !t.isDefault &&
          !t.isFavorites &&
          !t.isSelection &&
          !t.isPlayingSelection &&
          t.id !== DEFAULT_TAB_ID &&
          t.id !== FAVORITES_TAB_ID &&
          t.id !== SELECTION_TAB_ID &&
          t.id !== SELECTION_PLAYING_TAB_ID,
      );
    }
  } catch {
    /* ignore */
  }

  if (defaultIds.length > 0 && !customTabs.some((t) => t.name === "Default")) {
    customTabs.unshift({
      id: crypto.randomUUID(),
      name: "Default",
      trackIds: defaultIds,
      trackPaths: defaultPaths,
    });
  }

  return [
    { id: FAVORITES_TAB_ID, name: tr("Избранное"), isFavorites: true, trackIds: favIds, trackPaths: favPaths },
    { id: SELECTION_TAB_ID, name: tr("Медиатека"), isSelection: true, search: savedSelectionSearch, trackIds: selectionQueueIds },
    { id: SELECTION_PLAYING_TAB_ID, name: tr("Сейчас играет"), isPlayingSelection: true, trackIds: selectionPlayingIds },
    ...customTabs,
  ];
}

export const FACET_LABEL_SHORT: Record<FacetKind, string> = {
  folder: "Папка",
  artist: "Артист",
  albumArtist: "Артист альбома",
  album: "Альбом",
  genre: "Жанр",
  year: "Год",
};

export function clampButtonText(str: string, max = 24): string {
  if (!str) return "";
  if (str.length <= max) return str;
  return str.slice(0, max - 1).trimEnd() + "…";
}

export function shortenDisplayValue(kind: FacetKind, val: string): string {
  if (!val) return "";
  if (kind === "folder") {
    if (val.length <= 36) return val;
    const normalized = val.replace(/\\/g, "/");
    const parts = normalized.split("/").filter(Boolean);
    if (parts.length <= 2) return val;
    const drive = val.includes(":") ? val.slice(0, val.indexOf(":") + 1) + "\\" : "";
    const last = parts[parts.length - 1];
    const secondLast = parts[parts.length - 2];
    const formatted = `${drive}…\\${secondLast}\\${last}`;
    if (formatted.length <= 44) return formatted;
    return `…\\${last}`;
  }
  return clampButtonText(val, 24);
}

export const DEFAULT_COLS: ColConfig[] = [
  { id: "c1", facet: "albumArtist", view: "grid" },
  { id: "c2", facet: "album", view: "grid" },
  { id: "c3", facet: "track", view: "grid" },
];

export function loadCols(): ColConfig[] {
  try {
    const raw = appStorage.getItem("wavedrift.colsConfig.v6");
    if (raw) return JSON.parse(raw);
    appStorage.removeItem("wavedrift.colsConfig.v5");
    appStorage.removeItem("wavedrift.colsConfig.v4");
    appStorage.removeItem("wavedrift.colsConfig.v3");
    appStorage.removeItem("wavedrift.colsConfig.v2");
    appStorage.removeItem("wavedrift.colsConfig.v1");
    appStorage.removeItem("wavedrift.cols.v1");
    appStorage.setItem("wavedrift.colsConfig.v6", JSON.stringify(DEFAULT_COLS));
    return DEFAULT_COLS;
  } catch {
    /* ignore */
  }
  return DEFAULT_COLS;
}
