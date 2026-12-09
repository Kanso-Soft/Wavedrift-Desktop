import type { AppThemeKey } from "../lib/themes";
import type { DspItemConfig } from "../lib/dsp";
import type { OutputLimiterMode } from "../api";
import { tr, trf } from "../lib/i18n";
import { appStorage } from "../lib/appStorage";

/**
 * Cinema's own, fully independent DSP configuration.
 * Uses Web Audio DSP with shared Equalizer APO profile compatibility.
 */
export interface VideoCinemaDsp {
  enabled: boolean;
  chain: DspItemConfig[];
  activeProfileId?: string | null;
}

export type VideoAspectRatio = "fit" | "fill" | "16:9" | "4:3" | "21:9" | "original";
export type VideoSidebarTab = "playlist" | "showcase" | "folders";
// "folders" used to be a listed filter value here but was never actually
// wired to a distinct branch in VideoShowcase.tsx's item-building logic
// (it silently fell through to the same code path as "all") — dropped as
// dead surface area. Per-folder narrowing is now a real, separate control
// (a folder <select>) that composes with this filter instead.
export type VideoShowcaseFilter = "all" | "in_progress" | "recent" | string;
export type VideoShowcaseCardSize = "small" | "medium" | "large";
export type VideoShowcasePlayTarget = "fullscreen" | "pip";
export type VideoCardClickMode = "single" | "double";
// GPU sharpen filter (SVG `feConvolveMatrix`, applied via CSS `filter: url(#...)`
// directly on the `<video>` elements) — compensates Chromium's plain bilinear
// upscale when stretching e.g. 1080p source to a 1440p/4K window. "high" is
// tuned for legibility (text/UI/subtitles) over film-like softness.
export type VideoSharpenLevel = "off" | "low" | "medium" | "high";
// "default" = natural order (recency for the in_progress/recent tabs, scan
// order for "all") — sort keys are an explicit OVERRIDE of that, not a
// replacement for it, so a user who never touches sorting keeps the
// existing, already-meaningful ordering of those tabs.
export type VideoShowcaseSortKey = "default" | "name" | "date" | "duration" | "size" | "folder";
export type VideoShowcaseSortDir = "asc" | "desc";

export interface VideoCustomHotkeys {
  playPause?: string;
  nextTrack?: string;
  prevTrack?: string;
  toggleFullscreen?: string;
  togglePiP?: string;
  toggleAlwaysOnTop?: string;
  toggleSubtitles?: string;
  toggleEqualizer?: string;
  toggleTechOsd?: string;
  toggleMute?: string;
  stepFrameBack?: string;
  stepFrameForward?: string;
  speedDown?: string;
  speedUp?: string;
  toggleSidebar?: string;
}

export const DEFAULT_HOTKEYS: Record<keyof VideoCustomHotkeys, { code: string; label: string; desc: string }> = {
  playPause: { code: "Space", label: "Пробел", desc: "Воспроизведение / Пауза" },
  nextTrack: { code: "KeyN", label: "N", desc: "Следующее видео (трек)" },
  prevTrack: { code: "KeyB", label: "B", desc: "Предыдущее видео (трек)" },
  toggleFullscreen: { code: "KeyF", label: "F", desc: "Полноэкранный режим" },
  togglePiP: { code: "KeyP", label: "P", desc: "Мини-плеер (PiP / Витрина)" },
  toggleAlwaysOnTop: { code: "KeyT", label: "T", desc: "Поверх всех окон (Always on top)" },
  toggleSubtitles: { code: "KeyC", label: "C", desc: "Субтитры (Вкл / Выкл)" },
  toggleEqualizer: { code: "KeyQ", label: "Q", desc: "Эквалайзер и звуковые эффекты" },
  toggleTechOsd: { code: "KeyI", label: "I", desc: "Техническое OSD (кодек/декодер/кадры)" },
  toggleMute: { code: "KeyM", label: "M", desc: "Заглушить звук (Mute)" },
  stepFrameBack: { code: "Comma", label: ",", desc: "Покадрово назад" },
  stepFrameForward: { code: "Period", label: ".", desc: "Покадрово вперед" },
  speedDown: { code: "BracketLeft", label: "[", desc: "Замедлить скорость (-0.25x)" },
  speedUp: { code: "BracketRight", label: "]", desc: "Ускорить скорость (+0.25x)" },
  toggleSidebar: { code: "F8", label: "F8", desc: "Боковая панель (очередь / витрина)" },
};

export function formatKeyCode(code?: string): string {
  if (!code) return "—";
  if (code.startsWith("Key")) return code.replace("Key", "");
  if (code.startsWith("Digit")) return code.replace("Digit", "");
  if (code === "Space") return tr("Пробел");
  if (code === "BracketLeft") return "[";
  if (code === "BracketRight") return "]";
  if (code === "Comma") return ",";
  if (code === "Period") return ".";
  if (code === "Semicolon") return ";";
  if (code === "Quote") return "'";
  if (code === "Slash") return "/";
  if (code === "Backslash") return "\\";
  if (code === "Minus") return "-";
  if (code === "Equal") return "=";
  if (code === "Backquote") return "`";
  return code;
}

export type VideoCacheMode = "ram" | "disk";

export interface VideoSettings {
  volume: number; // 0.0 .. 1.0 (100% ceiling — boost lives in cinemaPreampDb instead)
  cinemaPreampDb: number; // -20 .. +20 dB, global DSP-chain preamp, independent of any loaded EQ profile
  muted: boolean;
  playbackSpeed: number; // 0.25 .. 3.0
  aspectRatio: VideoAspectRatio;
  alwaysOnTop: boolean;
  subtitlesEnabled: boolean;
  subtitleFontSize: number; // 16 .. 48 px
  subtitleDelayMs: number; // -5000 .. +5000 ms
  subtitleColor: string;
  bufferTargetSeconds: number; // 10 .. 60
  videoRamBufferSecs: number; // 10 .. 120 (RAM prefetch buffer)
  videoCacheMode: VideoCacheMode; // "ram" | "disk" (default: "ram" for 0 SSD writes)
  ramBufferMb: number; // 100, 300, 500
  pauseOnMinimizeToTray: boolean;
  trimRamOnMinimize: boolean;
  cinemaSeparateTray: boolean;
  cinemaDsp: VideoCinemaDsp;
  dialogueBoost: boolean;
  outputLimiterMode: OutputLimiterMode;
  hardLimiterEnabled: boolean;
  hardLimiterThresholdDb: number;
  hardwareAcceleration: boolean;
  forceDirectPlay: boolean;
  sharpenLevel: VideoSharpenLevel;
  showTechOsd: boolean;
  resumePlayback: boolean;
  lastPlayedVideoPath: string | null;
  screenshotsDir: string | null;
  sidebarOpen: boolean;
  sidebarWidth: number;
  sidebarTab: VideoSidebarTab;
  watchedFolders: string[];
  showcaseFilter: VideoShowcaseFilter;
  showcaseCardSize: VideoShowcaseCardSize;
  showcasePlayTarget: VideoShowcasePlayTarget;
  showcaseSortBy: VideoShowcaseSortKey;
  showcaseSortDir: VideoShowcaseSortDir;
  showcaseGroupByFolder: boolean;
  showcaseCardClickMode: VideoCardClickMode;
  appTheme: AppThemeKey | "inherit";
  inheritStudioTheme: boolean;
  customHotkeys: VideoCustomHotkeys;
  /** File extensions excluded from Cinema library scanning (e.g. ["ts", "vob", "3gp"]). */
  excludedFileExtensions: string[];
  /** When true, every file open from Explorer / tray spawns a NEW independent Cinema window. */
  allowMultipleWindows?: boolean;
}

export interface RecentVideo {
  path: string;
  title: string;
  durationSec: number;
  lastPositionSec: number;
  lastPlayedAt: number;
}

const SETTINGS_KEY = "wavedrift_cinema_settings_v1";
const RECENT_KEY = "wavedrift_cinema_recent_v1";

export const DEFAULT_VIDEO_SETTINGS: VideoSettings = {
  volume: 0.85,
  cinemaPreampDb: 0,
  muted: false,
  playbackSpeed: 1.0,
  aspectRatio: "fit",
  alwaysOnTop: false,
  subtitlesEnabled: true,
  subtitleFontSize: 24,
  subtitleDelayMs: 0,
  subtitleColor: "#ffffff",
  bufferTargetSeconds: 25,
  videoRamBufferSecs: 30,
  videoCacheMode: "ram",
  ramBufferMb: 200,
  pauseOnMinimizeToTray: true,
  trimRamOnMinimize: true,
  cinemaSeparateTray: false,
  cinemaDsp: { enabled: false, chain: [] },
  dialogueBoost: false,
  outputLimiterMode: "off",
  hardLimiterEnabled: false,
  hardLimiterThresholdDb: 0,
  hardwareAcceleration: true,
  forceDirectPlay: false,
  sharpenLevel: "off",
  showTechOsd: false,
  resumePlayback: true,
  lastPlayedVideoPath: null,
  screenshotsDir: null,
  sidebarOpen: true,
  sidebarWidth: 380,
  sidebarTab: "playlist",
  watchedFolders: [],
  showcaseFilter: "all",
  showcaseCardSize: "medium",
  showcasePlayTarget: "fullscreen",
  showcaseCardClickMode: "single",
  showcaseSortBy: "default",
  showcaseSortDir: "desc",
  showcaseGroupByFolder: false,
  appTheme: "inherit",
  inheritStudioTheme: true,
  customHotkeys: {},
  excludedFileExtensions: [],
  allowMultipleWindows: false,
};

export function resolveVideoTheme(settings: VideoSettings): AppThemeKey {
  if (settings.inheritStudioTheme || settings.appTheme === "inherit") {
    try {
      const raw = appStorage.getItem("wavedrift.settings.v1");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed.appTheme) return parsed.appTheme as AppThemeKey;
      }
    } catch {
      /* ignore */
    }
    return "wavedrift";
  }
  return settings.appTheme;
}

export function loadVideoSettings(): VideoSettings {
  try {
    const raw = appStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_VIDEO_SETTINGS };
    const parsed = JSON.parse(raw);
    // `volume` used to go up to 2.0 (a 200% boost baked into the same
    // slider as normal volume). It's now capped at 1.0 — boost moved to
    // the independent `cinemaPreampDb` DSP control instead. Without this
    // migration, anyone who had turned their volume above 100% would
    // silently lose that boost on upgrade (the new slider can't even
    // represent a value above 1) with no explanation.
    if (typeof parsed.volume === "number" && parsed.volume > 1) {
      const impliedDb = Math.max(0, Math.min(20 * Math.log10(parsed.volume), 20));
      if (typeof parsed.cinemaPreampDb !== "number") {
        parsed.cinemaPreampDb = impliedDb;
      }
      parsed.volume = 1;
    }
    return {
      ...DEFAULT_VIDEO_SETTINGS,
      ...parsed,
      outputLimiterMode:
        parsed.outputLimiterMode === "off" ||
        parsed.outputLimiterMode === "soft_clip" ||
        parsed.outputLimiterMode === "limiter"
          ? parsed.outputLimiterMode
          : "off",
    };
  } catch {
    return { ...DEFAULT_VIDEO_SETTINGS };
  }
}

export function saveVideoSettings(settings: Partial<VideoSettings>): VideoSettings {
  const current = loadVideoSettings();
  const next = { ...current, ...settings };
  try {
    appStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
  } catch (e) {
    console.error("Failed to save video settings:", e);
  }
  return next;
}

export function getRecentVideos(): RecentVideo[] {
  try {
    const raw = appStorage.getItem(RECENT_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function addRecentVideo(item: { path: string; title: string; durationSec: number; lastPositionSec: number }): RecentVideo[] {
  const list = getRecentVideos().filter((v) => v.path !== item.path);
  const updated: RecentVideo = {
    ...item,
    lastPlayedAt: Date.now(),
  };
  list.unshift(updated);
  const trimmed = list.slice(0, 50); // Keep last 50
  try {
    appStorage.setItem(RECENT_KEY, JSON.stringify(trimmed));
  } catch (e) {
    console.error("Failed to update recent videos:", e);
  }
  return trimmed;
}

export function updateVideoPosition(path: string, positionSec: number, durationSec: number): void {
  const list = getRecentVideos();
  const idx = list.findIndex((v) => v.path === path);
  if (idx >= 0) {
    list[idx].lastPositionSec = positionSec;
    list[idx].durationSec = durationSec > 0 ? durationSec : list[idx].durationSec;
    list[idx].lastPlayedAt = Date.now();
    try {
      appStorage.setItem(RECENT_KEY, JSON.stringify(list));
    } catch {}
  }
}

export function removeRecentVideo(path: string): RecentVideo[] {
  const list = getRecentVideos().filter((v) => v.path !== path);
  try {
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {}
  return list;
}

export function clearRecentVideos(): void {
  try {
    appStorage.removeItem(RECENT_KEY);
  } catch {}
}

export function getVideoResumePosition(path: string): number {
  const item = getRecentVideos().find((v) => v.path === path);
  if (!item || item.lastPositionSec < 5) return 0;
  // If watched > 95% of video, restart from beginning
  if (item.durationSec > 0 && item.lastPositionSec >= item.durationSec * 0.95) return 0;
  return item.lastPositionSec;
}

export interface VideoPlaylist {
  id: string;
  name: string;
  paths: string[];
  createdAt: number;
}

const VIDEO_PLAYLISTS_KEY = "wavedrift_cinema_playlists_v1";

export function getVideoPlaylists(): VideoPlaylist[] {
  try {
    const raw = appStorage.getItem(VIDEO_PLAYLISTS_KEY);
    if (!raw) return [];
    const list = JSON.parse(raw);
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveVideoPlaylists(playlists: VideoPlaylist[]): void {
  try {
    appStorage.setItem(VIDEO_PLAYLISTS_KEY, JSON.stringify(playlists));
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("wavedrift:video_playlists_changed"));
    }
  } catch (e) {
    console.error("Failed to save video playlists:", e);
  }
}

export function createVideoPlaylist(name: string, paths: string[] = []): VideoPlaylist {
  const playlists = getVideoPlaylists();
  const newPl: VideoPlaylist = {
    id: `vpl_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    name: name.trim() || trf("Плейлист {0}", playlists.length + 1),
    paths: [...new Set(paths)],
    createdAt: Date.now(),
  };
  playlists.push(newPl);
  saveVideoPlaylists(playlists);
  return newPl;
}

export function deleteVideoPlaylist(id: string): void {
  const playlists = getVideoPlaylists().filter((p) => p.id !== id);
  saveVideoPlaylists(playlists);
}

export function renameVideoPlaylist(id: string, newName: string): void {
  const playlists = getVideoPlaylists();
  const pl = playlists.find((p) => p.id === id);
  if (pl) {
    pl.name = newName.trim() || pl.name;
    saveVideoPlaylists(playlists);
  }
}

export function addVideosToPlaylist(id: string, paths: string[]): void {
  const playlists = getVideoPlaylists();
  const pl = playlists.find((p) => p.id === id);
  if (pl) {
    const set = new Set(pl.paths);
    for (const p of paths) {
      if (p) set.add(p);
    }
    pl.paths = Array.from(set);
    saveVideoPlaylists(playlists);
  }
}

export function removeVideoFromPlaylist(id: string, path: string): void {
  const playlists = getVideoPlaylists();
  const pl = playlists.find((p) => p.id === id);
  if (pl) {
    pl.paths = pl.paths.filter((p) => p !== path);
    saveVideoPlaylists(playlists);
  }
}

export function clearVideoPlaylist(id: string): void {
  const playlists = getVideoPlaylists();
  const pl = playlists.find((p) => p.id === id);
  if (pl) {
    pl.paths = [];
    saveVideoPlaylists(playlists);
  }
}

