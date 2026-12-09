import { useEffect, useState } from "react";
import type { AppThemeKey } from "./themes";
import { cloneDspChain, normalizeDeviceKey, type DspItemConfig, type DspPreset } from "./dsp";
import { setAppLanguage, tr, type AppLanguage } from "./i18n";
import { appStorage } from "./appStorage";
import type { OutputLimiterMode } from "../api";

export type { OutputLimiterMode };

export type CoverLoadingStrategy = "instant" | "balanced" | "smooth_scroll";

export interface WavedriftSettings {
  // Звук
  audioDeviceId: string | null;
  /** Ring-buffer depth in ms — how much decoded-ahead audio the engine
   * keeps ready. Bigger = more slack against the decoder thread missing a
   * tick under background CPU load, at the cost of pause/seek latency.
   * Applied when the output stream (re)builds — next launch, device
   * switch, or exclusive-mode toggle, not mid-stream. */
  bufferSizeMs: number;
  fadeOnPauseMs: number;
  wasapiExclusive: boolean;
  outputLimiterMode: OutputLimiterMode;
  /** Raises the audio-engine thread's OS priority one step so background
   * CPU load (shader compilation, a virus scan, another app's build)
   * doesn't starve it into an audible crackle. Applied once at the
   * thread's spawn — takes effect on next launch, not live. */
  highPriorityAudio: boolean;
  /** Embedded-vs-folder cover art priority ("Embedded vs external").
   * true = embedded tag picture wins when a track
   * has one, folder.jpg/cover.jpg only as fallback (default — matches the
   * "Vicious Delicious" lesson, a stray folder image shouldn't silently
   * override a correct embedded cover). false = folder image always wins
   * when present. Changing this clears the art cache (see App.tsx's sync
   * effect) so the whole library actually gets re-evaluated under the new
   * priority instead of only affecting art resolved after the change. */
  artPreferEmbedded: boolean;
  // DSP & Эффекты
  dspMasterEnabled: boolean;
  dspChain: DspItemConfig[];
  dspCustomPresets: DspPreset[];
  activeDspProfileId: string | null;
  fallbackDspProfileId: string | null;
  autoSwitchDspProfileByDevice: boolean;
  vstSearchPaths: string[];
  // Медиатека
  ignoreHiddenFiles: boolean;
  scanSubfolders: boolean;
  excludedFileExtensions: string[];
  smartPlaylistTracking: boolean;
  // Плеер
  flushQueueOnManualChange: boolean;
  volumeStepDb: number;
  resumePlaybackOnStartup: boolean;
  /** Master switch — double-clicking the Artist/Album columns sets the
   * matching facet filter below. (Off: double-click only plays, never
   * touches filters — replaces the old "disabled" sync mode.) */
  playlistColumnClickFilters: boolean;
  /** Only meaningful when playlistColumnClickFilters is on: does
   * double-clicking the Album column also set the Artist filter, or just
   * Album alone? The Artist column always sets only Artist either way —
   * this used to be a third named mode ("album_and_artist" vs
   * "columns_only"), collapsed into one toggle since that was the only
   * actual behavioral difference between them. */
  albumClickAlsoSetsArtist: boolean;
  /** Hides the track artist cell when both Album Artist and Artist columns
   * are visible and their values match, highlighting only guest features (feat). */
  hideDuplicateArtist: boolean;
  /** How to resolve artist column clicks against Studio facets:
   * "auto" = follow clicked column (artist -> artist, album_artist -> albumArtist);
   * "album_artist" = always filter by album_artist;
   * "track_artist" = always filter by exact track artist. */
  artistSyncMode: "auto" | "album_artist" | "track_artist";
  /** Auto-switch Studio artist column (artist <-> albumArtist) on filter click.
   * When true (default), dynamically adapts the open artist column type in Studio so the artist cover and tile are visible.
   * When false, preserves user's column configuration while always applying the clicked artist filter. */
  autoSwitchArtistColumn: boolean;
  /** Automatically scroll Studio facet panels (grid / list) to the selected artist, album, etc. on filter change. */
  autoScrollStudioFacets: boolean;
  /** Automatically scroll Studio facet panels (grid / list) to the playing track's cover/album/artist when played from playlist.
   * Does NOT trigger when playing directly through the bottom discovery engine. */
  autoScrollToPlayingTrackFromPlaylist: boolean;
  /** Smart navigation & filtering enhancements:
   * quick enqueue on album card, return-to-playlist breadcrumbs,
   * smart empty search reset banner, and release format badges (FLAC / Hi-Res). */
  smartFilterUx: boolean;
  /** Адаптивный размер обложек: пропорционально уменьшает сетку обложек при недостатке места на компактных экранах. */
  adaptiveFacetTileScale: boolean;
  // Управление
  mouseBackForwardNav: boolean;
  customHotkeys: StudioCustomHotkeys;
  // Интерфейс
  language: AppLanguage;
  layoutMode: "studio" | "showcase";
  visualizerFps: number;
  visualizerFftSize: number;
  minimizeToTrayOnClose: boolean;
  trimRamInTray: boolean;
  seekbarStyle: "waveform" | "classic";
  seekbarMode: "waveform" | "spectrum";
  seekbarWaveStyle?: "continuous" | "bars";
  seekbarSpectrumStyle: "bars" | "wave";
  seekbarTheme: "auto" | "stock" | "neon" | "obsidian" | "emerald" | "sunset" | string;
  visualizerStyle: "bars" | "wave";
  visualizerTheme: string;
  visualizerBars: number;
  visualizerSource: "pre_dsp" | "post_dsp";
  appTheme: AppThemeKey;
  // Режим для слабых устройств и загрузка обложек
  lowSpecMode: boolean;
  coverLoadingStrategy: CoverLoadingStrategy;
  // Хранилище и кэш
  maxCacheMb: number;
  autoScanReplayGain: boolean;
  preScanWaveforms: boolean;
  // Wavedrift Cinema (Beta)
  cinemaEnabled: boolean;
}

export interface StudioCustomHotkeys {
  playPause?: string;
  stop?: string;
  toggleSac?: string;
  nextTrack?: string;
  prevTrack?: string;
  seekForward?: string;
  seekBackward?: string;
  volumeUp?: string;
  volumeDown?: string;
  playSelected?: string;
  deleteTracks?: string;
  clearSelection?: string;
  selectAll?: string;
  openSettings?: string;
}

export const DEFAULT_STUDIO_HOTKEYS: Record<
  keyof StudioCustomHotkeys,
  { code: string; label: string; desc: string }
> = {
  playPause: { code: "Space", label: "Пробел", desc: "Воспроизведение / Пауза" },
  stop: { code: "KeyS", label: "S", desc: "Стоп (сброс в начало)" },
  toggleSac: { code: "KeyV", label: "V", desc: "Остановить после трека (SAC)" },
  nextTrack: { code: "KeyN", label: "N", desc: "Следующий трек" },
  prevTrack: { code: "KeyB", label: "B", desc: "Предыдущий трек" },
  seekForward: { code: "ArrowRight", label: "→", desc: "Перемотка вперед (+5 сек)" },
  seekBackward: { code: "ArrowLeft", label: "←", desc: "Перемотка назад (-5 сек)" },
  volumeUp: { code: "ArrowUp", label: "↑", desc: "Увеличить громкость" },
  volumeDown: { code: "ArrowDown", label: "↓", desc: "Уменьшить громкость" },
  playSelected: { code: "Enter", label: "Enter", desc: "Воспроизвести выбранный трек" },
  deleteTracks: { code: "Delete", label: "Delete", desc: "Удалить выбранные треки" },
  clearSelection: { code: "Escape", label: "Esc", desc: "Снять выделение / фильтры" },
  selectAll: { code: "KeyA", label: "Ctrl + A", desc: "Выделить все треки" },
  openSettings: { code: "KeyP", label: "Ctrl + P", desc: "Окно настроек (Preferences)" },
};

export function formatStudioKeyCode(code?: string): string {
  if (!code) return "—";
  if (code.startsWith("Key")) return code.replace("Key", "");
  if (code.startsWith("Digit")) return code.replace("Digit", "");
  if (code === "Space") return tr("Пробел");
  if (code === "ArrowRight") return "→";
  if (code === "ArrowLeft") return "←";
  if (code === "ArrowUp") return "↑";
  if (code === "ArrowDown") return "↓";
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
  if (code === "Escape") return "Esc";
  if (code === "Enter") return "Enter";
  if (code === "Delete") return "Delete";
  if (code === "Backspace") return "Backspace";
  return code;
}

export const DEFAULT_DSP_CHAIN: DspItemConfig[] = [
  {
    id: "dsp_resampler_sox_default",
    dspType: "resampler_sox",
    name: "Resampler (SoX)",
    category: "resample",
    enabled: true,
    params: { targetRate: 48000, quality: "very_high", passband: 99.0, phase: "linear" },
  },
];

export const DEFAULT_VST_PATHS = [
  "C:\\Program Files\\Common Files\\VST3",
  "C:\\Program Files\\VstPlugins",
  "C:\\Program Files\\Steinberg\\VstPlugins",
];

export const DEFAULT_SETTINGS: WavedriftSettings = {
  audioDeviceId: null,
  bufferSizeMs: 1500,
  fadeOnPauseMs: 75,
  wasapiExclusive: false,
  outputLimiterMode: "off",
  highPriorityAudio: true,
  artPreferEmbedded: true,
  dspMasterEnabled: true,
  dspChain: DEFAULT_DSP_CHAIN,
  dspCustomPresets: [
    {
      id: "profile_main",
      name: "Основной",
      description: "Базовый профиль обработки звука",
      targetDevice: null,
      chain: DEFAULT_DSP_CHAIN,
    },
  ],
  activeDspProfileId: "profile_main",
  fallbackDspProfileId: "profile_main",
  autoSwitchDspProfileByDevice: true,
  vstSearchPaths: DEFAULT_VST_PATHS,
  ignoreHiddenFiles: true,
  scanSubfolders: true,
  excludedFileExtensions: [],
  smartPlaylistTracking: true,
  flushQueueOnManualChange: true,
  volumeStepDb: 1.0,
  resumePlaybackOnStartup: true,
  playlistColumnClickFilters: true,
  albumClickAlsoSetsArtist: false,
  hideDuplicateArtist: false,
  artistSyncMode: "auto",
  autoSwitchArtistColumn: true,
  autoScrollStudioFacets: true,
  autoScrollToPlayingTrackFromPlaylist: true,
  smartFilterUx: true,
  adaptiveFacetTileScale: true,
  mouseBackForwardNav: true,
  customHotkeys: {},
  language: "en",
  layoutMode: "studio",
  visualizerFps: 60,
  visualizerFftSize: 8192,
  minimizeToTrayOnClose: true,
  trimRamInTray: true,
  seekbarStyle: "waveform",
  seekbarMode: "waveform",
  seekbarWaveStyle: "bars",
  seekbarSpectrumStyle: "bars",
  seekbarTheme: "auto",
  visualizerStyle: "bars",
  visualizerTheme: "studio",
  visualizerBars: 80,
  visualizerSource: "post_dsp",
  appTheme: "wavedrift",
  lowSpecMode: false,
  coverLoadingStrategy: "instant",
  maxCacheMb: 4096,
  autoScanReplayGain: false,
  preScanWaveforms: false,
  cinemaEnabled: true,
};

const STORAGE_KEY = "wavedrift.settings.v1";
const listeners = new Set<(s: WavedriftSettings) => void>();

let cachedSettings: WavedriftSettings | null = null;

export function resetSettingsCache(): void {
  cachedSettings = null;
}

export function loadSettings(): WavedriftSettings {
  if (cachedSettings) return cachedSettings;
  try {
    const raw = appStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (!parsed.seekbarTheme || parsed.seekbarTheme === "stock") {
        parsed.seekbarTheme = "auto";
      } else if (parsed.seekbarTheme === "foobar") {
        parsed.seekbarTheme = "sunset";
      }
      if (!parsed.seekbarWaveStyle) {
        parsed.seekbarWaveStyle = "bars";
      }
      if (!parsed.maxCacheMb || parsed.maxCacheMb < 1024) {
        parsed.maxCacheMb = 4096;
      }
      if (!parsed.visualizerFftSize || parsed.visualizerFftSize < 2048) {
        parsed.visualizerFftSize = 8192;
      }
      if (!Array.isArray(parsed.dspChain)) {
        parsed.dspChain = DEFAULT_DSP_CHAIN;
      }
      if (!Array.isArray(parsed.vstSearchPaths)) {
        parsed.vstSearchPaths = DEFAULT_VST_PATHS;
      }
      if (!Array.isArray(parsed.dspCustomPresets)) {
        parsed.dspCustomPresets = [];
      }
      if (parsed.activeDspProfileId === undefined) {
        if (parsed.dspCustomPresets.length === 0) {
          parsed.dspCustomPresets = [
            {
              id: "profile_main",
              name: tr("Основной"),
              description: tr("Базовый профиль обработки звука"),
              targetDevice: null,
              chain: cloneDspChain(parsed.dspChain),
            },
          ];
          parsed.activeDspProfileId = "profile_main";
          parsed.fallbackDspProfileId = "profile_main";
        } else {
          parsed.activeDspProfileId = null;
          parsed.fallbackDspProfileId = null;
        }
      }
      if (typeof parsed.autoSwitchDspProfileByDevice !== "boolean") {
        parsed.autoSwitchDspProfileByDevice = true;
      }
      if (parsed.fallbackDspProfileId === undefined) {
        parsed.fallbackDspProfileId = parsed.activeDspProfileId ?? null;
      }
      if (typeof parsed.dspMasterEnabled !== "boolean") {
        parsed.dspMasterEnabled = true;
      }
      if (typeof parsed.autoScanReplayGain !== "boolean") {
        parsed.autoScanReplayGain = false;
      }
      if (typeof parsed.preScanWaveforms !== "boolean") {
        parsed.preScanWaveforms = false;
      }
      if (!parsed.bufferSizeMs || parsed.bufferSizeMs < 500) {
        parsed.bufferSizeMs = 1500;
      } else if (parsed.bufferSizeMs > 5000) {
        parsed.bufferSizeMs = 2500;
      }
      if (typeof parsed.smartPlaylistTracking !== "boolean") {
        parsed.smartPlaylistTracking = true;
      }
      if (typeof parsed.hideDuplicateArtist !== "boolean") {
        parsed.hideDuplicateArtist = false;
      }
      if (typeof parsed.lowSpecMode !== "boolean") {
        parsed.lowSpecMode = false;
      }
      if (typeof parsed.cinemaEnabled !== "boolean") {
        parsed.cinemaEnabled = true;
      }
      if (parsed.coverLoadingStrategy !== "instant" && parsed.coverLoadingStrategy !== "balanced" && parsed.coverLoadingStrategy !== "smooth_scroll") {
        parsed.coverLoadingStrategy = "instant";
      }
      if (!parsed.customHotkeys || typeof parsed.customHotkeys !== "object") {
        parsed.customHotkeys = {};
      }
      try {
        const migrated = appStorage.getItem("wavedrift.smartTrackingMigrated.v1");
        if (!migrated) {
          parsed.smartPlaylistTracking = true;
          appStorage.setItem("wavedrift.smartTrackingMigrated.v1", "true");
        }
        const dupMigratedV2 = appStorage.getItem("wavedrift.hideDupArtistMigrated.v2");
        if (!dupMigratedV2) {
          // Reset default to false for v2 migration if previously auto-migrated to true
          parsed.hideDuplicateArtist = false;
          appStorage.setItem("wavedrift.hideDupArtistMigrated.v2", "true");
        }
        const cinemaMigrated = appStorage.getItem("wavedrift.cinemaDefaultMigrated.v1");
        if (!cinemaMigrated) {
          parsed.cinemaEnabled = true;
          appStorage.setItem("wavedrift.cinemaDefaultMigrated.v1", "true");
        }
      } catch {
        /* ignore */
      }
      const loaded: WavedriftSettings = { ...DEFAULT_SETTINGS, ...parsed };
      cachedSettings = loaded;
      return loaded;
    }
  } catch {
    /* ignore */
  }
  const fallback: WavedriftSettings = { ...DEFAULT_SETTINGS };
  cachedSettings = fallback;
  return fallback;
}

export function saveSettings(patch: Partial<WavedriftSettings>): WavedriftSettings {
  if (patch.maxCacheMb !== undefined) {
    patch.maxCacheMb = Math.max(1024, patch.maxCacheMb);
  }
  if (patch.bufferSizeMs !== undefined) {
    patch.bufferSizeMs = Math.max(500, Math.min(5000, patch.bufferSizeMs));
  }
  const current = loadSettings();
  const nextPatch: Partial<WavedriftSettings> = { ...patch };

  // Keep active custom DSP profile synchronized when editing dspChain directly
  if (
    nextPatch.dspChain !== undefined &&
    nextPatch.dspCustomPresets === undefined &&
    nextPatch.activeDspProfileId === undefined &&
    current.activeDspProfileId
  ) {
    const idx = (current.dspCustomPresets ?? []).findIndex(
      (p) => p.id === current.activeDspProfileId,
    );
    if (idx >= 0) {
      const updatedPresets = [...current.dspCustomPresets];
      updatedPresets[idx] = {
        ...updatedPresets[idx],
        chain: cloneDspChain(nextPatch.dspChain),
      };
      nextPatch.dspCustomPresets = updatedPresets;
    }
  }

  // Remember latest unbound profile as fallback when manually switching profiles
  if (nextPatch.activeDspProfileId !== undefined && nextPatch.fallbackDspProfileId === undefined) {
    const pool = nextPatch.dspCustomPresets ?? current.dspCustomPresets ?? [];
    const picked = pool.find((p) => p.id === nextPatch.activeDspProfileId);
    if (picked && (!picked.targetDevice || normalizeDeviceKey(picked.targetDevice) === "all")) {
      nextPatch.fallbackDspProfileId = picked.id;
    }
  }

  // If turning on lowSpecMode, automatically default cover strategy to smooth_scroll and visualizer to 30 FPS
  if (nextPatch.lowSpecMode === true && current.lowSpecMode !== true) {
    if (nextPatch.coverLoadingStrategy === undefined) {
      nextPatch.coverLoadingStrategy = "smooth_scroll";
    }
    if (nextPatch.visualizerFps === undefined) {
      nextPatch.visualizerFps = 30;
    }
  } else if (nextPatch.lowSpecMode === false && current.lowSpecMode === true) {
    // If turning off lowSpecMode, restore instant strategy and 60 FPS if they were on low-spec defaults
    if (nextPatch.coverLoadingStrategy === undefined && current.coverLoadingStrategy === "smooth_scroll") {
      nextPatch.coverLoadingStrategy = "instant";
    }
    if (nextPatch.visualizerFps === undefined && current.visualizerFps === 30) {
      nextPatch.visualizerFps = 60;
    }
  }

  const updated: WavedriftSettings = { ...current, ...nextPatch };
  if (nextPatch.language) {
    setAppLanguage(nextPatch.language);
  }
  cachedSettings = updated;
  try {
    appStorage.setItem(STORAGE_KEY, JSON.stringify(updated));
  } catch {
    /* ignore */
  }
  listeners.forEach((cb) => cb(updated));
  return updated;
}

export function useSettings(): [WavedriftSettings, (patch: Partial<WavedriftSettings>) => void] {
  const [settings, setSettings] = useState<WavedriftSettings>(loadSettings);

  useEffect(() => {
    listeners.add(setSettings);
    return () => {
      listeners.delete(setSettings);
    };
  }, []);

  return [settings, saveSettings];
}

export function useCoverLoadingStrategy(): CoverLoadingStrategy {
  const [strategy, setStrategy] = useState<CoverLoadingStrategy>(() => loadSettings().coverLoadingStrategy);

  useEffect(() => {
    const cb = (s: WavedriftSettings) => {
      setStrategy(s.coverLoadingStrategy);
    };
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  }, []);

  return strategy;
}

export function useLowSpecMode(): boolean {
  const [lowSpec, setLowSpec] = useState<boolean>(() => loadSettings().lowSpecMode);

  useEffect(() => {
    const cb = (s: WavedriftSettings) => {
      setLowSpec(s.lowSpecMode);
    };
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  }, []);

  return lowSpec;
}

