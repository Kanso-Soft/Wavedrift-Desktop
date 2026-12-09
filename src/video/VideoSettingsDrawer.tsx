import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { system, videoApi, cacheApi, type VideoMediaInfo, type CacheStats } from "../api";
import { APP_THEMES_LIST, type AppThemeKey } from "../lib/themes";
import { APP_LANGUAGE_OPTIONS, getAppLanguage, setAppLanguage , tr, trf, useLanguage} from "../lib/i18n";
import {
  resolveVideoTheme,
  DEFAULT_HOTKEYS,
  formatKeyCode,
  getVideoPlaylists,
  type VideoSettings,
  type VideoCustomHotkeys,
} from "./videoSettings";
import {
  exportAllVideoPlaylistsToFile,
  promptAndImportVideoPlaylists,
} from "./videoPlaylistExport";
import { CheckIcon, CloseIcon } from "../components/icons";
import { AppVersion } from "../components/AppVersion";

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return tr("0 Б");
  if (bytes < 1024) return trf("{0} Б", bytes);
  if (bytes < 1024 * 1024) return trf("{0} КБ", (bytes / 1024).toFixed(1));
  if (bytes < 1024 * 1024 * 1024) return trf("{0} МБ", (bytes / (1024 * 1024)).toFixed(1));
  return trf("{0} ГБ", (bytes / (1024 * 1024 * 1024)).toFixed(2));
}

// Sleek SVG Icons
const SettingsCogIcon = ({ className = "" }: { className?: string }) => (
  <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={`w-4 h-4 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
    <circle cx="12" cy="12" r="3" />
  </svg>
);

const PlaybackIcon = ({ className = "" }: { className?: string }) => (
  <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={`w-4 h-4 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <polygon points="10 8 16 12 10 16 10 8" fill="currentColor" stroke="none" />
  </svg>
);

const VolumeIcon = ({ className = "" }: { className?: string }) => (
  <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={`w-4 h-4 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
    <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
  </svg>
);

const SubtitlesIcon = ({ className = "" }: { className?: string }) => (
  <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={`w-4 h-4 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="4" width="20" height="16" rx="2" />
    <path d="M7 15h4M15 15h2M7 11h10" />
  </svg>
);

const CameraIcon = ({ className = "" }: { className?: string }) => (
  <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={`w-4 h-4 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z" />
    <circle cx="12" cy="13" r="4" />
  </svg>
);

const ShowcaseIcon = ({ className = "" }: { className?: string }) => (
  <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={`w-4 h-4 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="3" width="20" height="14" rx="2" />
    <line x1="8" y1="21" x2="16" y2="21" />
    <line x1="12" y1="17" x2="12" y2="21" />
  </svg>
);

const StorageIcon = ({ className = "" }: { className?: string }) => (
  <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={`w-4 h-4 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="3" width="20" height="7" rx="2" />
    <rect x="2" y="14" width="20" height="7" rx="2" />
    <line x1="6" y1="6.5" x2="6.01" y2="6.5" strokeWidth="3" />
    <line x1="6" y1="17.5" x2="6.01" y2="17.5" strokeWidth="3" />
  </svg>
);

const KeyboardIcon = ({ className = "" }: { className?: string }) => (
  <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={`w-4 h-4 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="4" width="20" height="16" rx="2" />
    <path d="M6 8h.001M10 8h.001M14 8h.001M18 8h.001M8 12h.001M12 12h.001M16 12h.001M7 16h10" />
  </svg>
);

const PaletteIcon = ({ className = "" }: { className?: string }) => (
  <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={`w-4 h-4 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
    <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
    <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
    <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
    <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
  </svg>
);

const FilmIcon = ({ className = "" }: { className?: string }) => (
  <svg width="14" height="14" style={{ minWidth: 14, minHeight: 14 }} className={`w-3.5 h-3.5 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18" />
    <line x1="7" y1="2" x2="7" y2="22" />
    <line x1="17" y1="2" x2="17" y2="22" />
    <line x1="2" y1="12" x2="22" y2="12" />
    <line x1="2" y1="7" x2="7" y2="7" />
    <line x1="2" y1="17" x2="7" y2="17" />
    <line x1="17" y1="17" x2="22" y2="17" />
    <line x1="17" y1="7" x2="22" y2="7" />
  </svg>
);

const RadioTowerIcon = ({ className = "" }: { className?: string }) => (
  <svg width="14" height="14" style={{ minWidth: 14, minHeight: 14 }} className={`w-3.5 h-3.5 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9" />
    <path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5" />
    <circle cx="12" cy="12" r="2" />
    <path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5" />
    <path d="M19.1 4.9C23 8.8 23 15.1 19.1 19" />
  </svg>
);

const GlobeIcon = ({ className = "" }: { className?: string }) => (
  <svg width="14" height="14" style={{ minWidth: 14, minHeight: 14 }} className={`w-3.5 h-3.5 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" />
    <line x1="2" y1="12" x2="22" y2="12" />
    <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
  </svg>
);

const FolderOpenIcon = ({ className = "" }: { className?: string }) => (
  <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={`w-4 h-4 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="m6 14 1.45-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5c0-1.1.9-2 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2" />
  </svg>
);

const TrashIcon = ({ className = "" }: { className?: string }) => (
  <svg width="16" height="16" style={{ minWidth: 16, minHeight: 16 }} className={`w-4 h-4 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="3 6 5 6 21 6" />
    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
  </svg>
);

const EXCLUDED_LEGACY_EXTS = ["3gp", "rm", "rmvb", "asf", "wmv", "vob"];
const EXCLUDED_STREAM_EXTS = ["ts", "m2ts", "mts"];
const EXCLUDED_WEB_EXTS = ["flv", "webm", "ogv"];
const COMMON_VIDEO_TOGGLE_EXTS = ["ts", "m2ts", "3gp", "vob", "wmv", "flv", "webm", "avi", "mov", "mkv", "mp4"];

export type CinemaTabKey =
  | "playback"
  | "audio"
  | "subtitles"
  | "screenshots"
  | "showcase"
  | "storage"
  | "hotkeys"
  | "appearance";

interface TabDefinition {
  key: CinemaTabKey;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const CINEMA_SETTINGS_TABS: TabDefinition[] = [
  { key: "playback", label: "Воспроизведение", icon: PlaybackIcon },
  { key: "audio", label: "Звук и эффекты", icon: VolumeIcon },
  { key: "subtitles", label: "Субтитры", icon: SubtitlesIcon },
  { key: "screenshots", label: "Скриншоты", icon: CameraIcon },
  { key: "showcase", label: "Витрина и папки", icon: ShowcaseIcon },
  { key: "storage", label: "Кэш и память", icon: StorageIcon },
  { key: "hotkeys", label: "Горячие клавиши", icon: KeyboardIcon },
  { key: "appearance", label: "Оформление и трей", icon: PaletteIcon },
];

interface VideoSettingsDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  settings: VideoSettings;
  onUpdateSettings: (patch: Partial<VideoSettings>) => void;
  mediaInfo?: VideoMediaInfo | null;
  onShowToast: (msg: string) => void;
  watchedFolders?: string[];
  onAddFolder?: (path: string) => void;
  onRemoveFolder?: (path: string) => void;
  onRescan?: (folders?: string[]) => void;
  isScanning?: boolean;
  initialTab?: CinemaTabKey | null;
  onInitialTabConsumed?: () => void;
}

export const VideoSettingsDrawer: React.FC<VideoSettingsDrawerProps> = ({
  isOpen,
  onClose,
  settings,
  onUpdateSettings,
  mediaInfo,
  onShowToast,
  watchedFolders: propWatchedFolders,
  onAddFolder: propOnAddFolder,
  onRemoveFolder: propOnRemoveFolder,
  onRescan: propOnRescan,
  isScanning: propIsScanning,
  initialTab,
  onInitialTabConsumed,
}) => {
  useLanguage();
  const [activeTab, setActiveTab] = useState<CinemaTabKey>("playback");
  const [defaultPicturesDir, setDefaultPicturesDir] = useState<string>("");
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);

  // Local watched folders fallback if not passed as props
  const [internalWatchedFolders, setInternalWatchedFolders] = useState<string[]>([]);

  // Transcode & thumbnails budget
  const [cacheBudgetGb, setCacheBudgetGb] = useState<number>(8);
  const [savingBudget, setSavingBudget] = useState(false);
  const [thumbsBudgetMb, setThumbsBudgetMb] = useState<number>(800);
  const [savingThumbsBudget, setSavingThumbsBudget] = useState(false);

  // Separate clearing states
  const [clearingTranscode, setClearingTranscode] = useState(false);
  const [clearingThumbs, setClearingThumbs] = useState(false);

  // Video Playlists backup state & count
  const [videoPlaylistsCount, setVideoPlaylistsCount] = useState<number>(0);

  // File extension exclusion state
  const [newExcludedExtInput, setNewExcludedExtInput] = useState<string>("");
  const excludedExts = settings.excludedFileExtensions ?? [];

  useEffect(() => {
    if (isOpen) {
      if (initialTab) {
        setActiveTab(initialTab);
        onInitialTabConsumed?.();
      }
      try {
        setVideoPlaylistsCount(getVideoPlaylists().length);
      } catch {}
    }
  }, [isOpen, initialTab, onInitialTabConsumed]);

  const handleExportVideoPlaylists = async () => {
    try {
      const res = await exportAllVideoPlaylistsToFile();
      if (res) {
        onShowToast(trf("Экспортировано {0} видеоплейлистов ({1} видео)", res.exportedCount, res.totalItems));
      }
    } catch (e: any) {
      onShowToast(trf("Ошибка экспорта: {0}", e?.message || String(e)));
    }
  };

  const handleImportVideoPlaylists = async () => {
    try {
      const res = await promptAndImportVideoPlaylists();
      if (res) {
        setVideoPlaylistsCount(getVideoPlaylists().length);
        onShowToast(res.message);
      }
    } catch (e: any) {
      onShowToast(trf("Ошибка импорта: {0}", e?.message || String(e)));
    }
  };

  // Hotkey remapping state
  const [recordingAction, setRecordingAction] = useState<keyof VideoCustomHotkeys | null>(null);

  const effectiveWatchedFolders = propWatchedFolders ?? internalWatchedFolders;

  useEffect(() => {
    if (!recordingAction) return;

    const handleKeyDownCapture = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === "Escape") {
        setRecordingAction(null);
        return;
      }

      if (e.key === "Backspace" || e.key === "Delete") {
        const next = { ...(settings.customHotkeys || {}) };
        delete next[recordingAction];
        onUpdateSettings({ customHotkeys: next });
        setRecordingAction(null);
        onShowToast(trf("Клавиша для «{0}» сброшена", tr(DEFAULT_HOTKEYS[recordingAction].desc)));
        return;
      }

      const next = {
        ...(settings.customHotkeys || {}),
        [recordingAction]: e.code,
      };
      onUpdateSettings({ customHotkeys: next });
      setRecordingAction(null);
      onShowToast(trf("Клавиша для «{0}»: {1}", tr(DEFAULT_HOTKEYS[recordingAction].desc), formatKeyCode(e.code)));
    };

    window.addEventListener("keydown", handleKeyDownCapture, { capture: true });
    return () => window.removeEventListener("keydown", handleKeyDownCapture, { capture: true });
  }, [recordingAction, settings.customHotkeys, onUpdateSettings, onShowToast]);

  useEffect(() => {
    if (!isOpen) {
      setRecordingAction(null);
    }
  }, [isOpen]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isOpen && !recordingAction) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [isOpen, recordingAction, onClose]);

  useEffect(() => {
    videoApi
      .getDefaultScreenshotsDir()
      .then((dir) => setDefaultPicturesDir(dir))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    cacheApi.getStats().then(setCacheStats).catch(() => {});
    videoApi.getCacheBudgetGb().then(setCacheBudgetGb).catch(() => {});
    videoApi.getThumbsBudgetMb().then(setThumbsBudgetMb).catch(() => {});
    if (!propWatchedFolders) {
      videoApi.getWatchedFolders().then(setInternalWatchedFolders).catch(() => {});
    }
  }, [isOpen, propWatchedFolders]);

  const handleSetCacheBudget = async (gb: number) => {
    setCacheBudgetGb(gb);
    setSavingBudget(true);
    try {
      await videoApi.setCacheBudgetGb(gb);
    } catch (e) {
      onShowToast(trf("Не удалось сохранить лимит кэша: {0}", e));
    } finally {
      setSavingBudget(false);
    }
  };

  const handleSetThumbsBudget = async (mb: number) => {
    setThumbsBudgetMb(mb);
    setSavingThumbsBudget(true);
    try {
      await videoApi.setThumbsBudgetMb(mb);
    } catch (e) {
      onShowToast(trf("Не удалось сохранить лимит превью: {0}", e));
    } finally {
      setSavingThumbsBudget(false);
    }
  };

  const handleClearTranscode = async () => {
    setClearingTranscode(true);
    try {
      const prevBytes = cacheStats?.video_transcode_bytes ?? 0;
      const next = await cacheApi.clear("video_transcode");
      setCacheStats(next);
      const freed = Math.max(0, prevBytes - (next.video_transcode_bytes ?? 0));
      onShowToast(
        freed > 0
          ? trf("Кэш перекодирования очищен — освобождено {0}", formatBytes(freed))
          : tr("Кэш перекодирования очищен")
      );
    } catch (e) {
      onShowToast(trf("Ошибка очистки: {0}", e));
    } finally {
      setClearingTranscode(false);
    }
  };

  const handleClearThumbs = async () => {
    setClearingThumbs(true);
    try {
      const prevBytes = cacheStats?.video_thumbs_bytes ?? 0;
      const next = await cacheApi.clear("video_thumbs");
      setCacheStats(next);
      const freed = Math.max(0, prevBytes - (next.video_thumbs_bytes ?? 0));
      onShowToast(
        freed > 0
          ? trf("Кэш превью очищен — освобождено {0}", formatBytes(freed))
          : tr("Кэш превью очищен")
      );
    } catch (e) {
      onShowToast(trf("Ошибка очистки: {0}", e));
    } finally {
      setClearingThumbs(false);
    }
  };

  const currentScreenshotsDir =
    settings.screenshotsDir || defaultPicturesDir || "Pictures/Wavedrift";
  const activeThemeKey = resolveVideoTheme(settings);

  const handleChooseScreenshotsFolder = async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: tr("Выберите каталог для сохранения скриншотов"),
        defaultPath: currentScreenshotsDir,
      });

      if (selected && typeof selected === "string") {
        onUpdateSettings({ screenshotsDir: selected });
        onShowToast(trf("Каталог скриншотов изменен: {0}", selected));
      }
    } catch (e) {
      console.error("Failed to select folder:", e);
    }
  };

  const handleOpenScreenshotsFolder = () => {
    system.revealPath(currentScreenshotsDir).catch((e) => {
      console.error("Failed to reveal folder:", e);
      onShowToast(tr("Не удалось открыть каталог в Проводнике"));
    });
  };

  const handleResetScreenshotsFolder = () => {
    onUpdateSettings({ screenshotsDir: null });
    onShowToast(tr("Каталог скриншотов сброшен на стандартный"));
  };

  const handleAddWatchedFolder = async () => {
    try {
      const selected = await openDialog({
        directory: true,
        multiple: false,
        title: tr("Выберите папку с видеофайлами для библиотеки Cinema"),
      });
      if (typeof selected === "string" && selected.trim()) {
        if (propOnAddFolder) {
          propOnAddFolder(selected);
        } else {
          const current = await videoApi.getWatchedFolders();
          if (!current.includes(selected)) {
            const next = [...current, selected];
            await videoApi.setWatchedFolders(next);
            setInternalWatchedFolders(next);
            onShowToast(tr("Каталог видео добавлен"));
          }
        }
      }
    } catch (e) {
      console.error("Failed to pick folder:", e);
    }
  };

  const handleRemoveWatchedFolder = async (folderPath: string) => {
    if (propOnRemoveFolder) {
      propOnRemoveFolder(folderPath);
    } else {
      const current = await videoApi.getWatchedFolders();
      const next = current.filter((f) => f !== folderPath);
      await videoApi.setWatchedFolders(next);
      setInternalWatchedFolders(next);
      onShowToast(tr("Каталог видео удален"));
    }
  };

  const handleAddExcludedExt = (extToAdd?: string) => {
    const raw = (extToAdd ?? newExcludedExtInput).trim().toLowerCase().replace(/^\./, "");
    if (!raw) return;
    const parts = raw.split(/[\s,;]+/).map((s) => s.replace(/^\./, "").trim().toLowerCase()).filter(Boolean);
    const current = new Set(settings.excludedFileExtensions ?? []);
    let changed = false;
    for (const p of parts) {
      if (!current.has(p)) {
        current.add(p);
        changed = true;
      }
    }
    if (changed) {
      const next = Array.from(current).sort();
      onUpdateSettings({ excludedFileExtensions: next });
      onShowToast(trf("Расширение(я) .{0} исключено(ы) из сканирования", parts.join(", .")));
      propOnRescan?.();
    }
    setNewExcludedExtInput("");
  };

  const handleRemoveExcludedExt = (extToRemove: string) => {
    const next = (settings.excludedFileExtensions ?? []).filter((e) => e !== extToRemove);
    onUpdateSettings({ excludedFileExtensions: next });
    onShowToast(trf("Расширение .{0} возвращено в сканирование", extToRemove));
    propOnRescan?.();
  };

  const handleTogglePresetGroup = (groupExts: string[], groupLabel: string) => {
    const current = new Set(settings.excludedFileExtensions ?? []);
    const allPresent = groupExts.every((e) => current.has(e));
    if (allPresent) {
      const next = (settings.excludedFileExtensions ?? []).filter((e) => !groupExts.includes(e));
      onUpdateSettings({ excludedFileExtensions: next });
      onShowToast(trf("Пресет «{0}» выключен", groupLabel));
    } else {
      for (const e of groupExts) current.add(e);
      const next = Array.from(current).sort();
      onUpdateSettings({ excludedFileExtensions: next });
      onShowToast(trf("Пресет «{0}» применён", groupLabel));
    }
    propOnRescan?.();
  };

  const handleResetExcludedExts = () => {
    onUpdateSettings({ excludedFileExtensions: [] });
    onShowToast(tr("Все исключения сброшены"));
    propOnRescan?.();
  };

  const handleSelectTheme = (themeId: AppThemeKey) => {
    onUpdateSettings({
      appTheme: themeId,
      inheritStudioTheme: false,
    });
    onShowToast(trf("Тема оформлена: {0}", themeId));
  };

  const handleSyncWithStudio = () => {
    onUpdateSettings({
      appTheme: "inherit",
      inheritStudioTheme: true,
    });
    onShowToast(tr("Тема синхронизирована со Студией"));
  };

  if (!isOpen) return null;

  return createPortal(
    <div
      className="settings-modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="settings-modal-window"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="settings-modal-header select-none">
          <div className="settings-modal-title">
            <SettingsCogIcon className="h-4.5 w-4.5 flex-none text-[var(--accent)]" />
            <span>{tr("Настройки Cinema")}</span>
            <span className="settings-modal-title-sub">Wavedrift Cinema Preferences</span>
          </div>
          <button
            onClick={onClose}
            className="settings-modal-close-btn"
            title={tr("Закрыть (Esc)")}
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        {/* Modal Body: Left Category Sidebar + Right Content Area */}
        <div className="settings-modal-body">
          {/* Left Sidebar */}
          <nav className="settings-modal-sidebar select-none">
            {CINEMA_SETTINGS_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  className={`settings-nav-btn ${isActive ? "active" : ""}`}
                >
                  <Icon className="nav-svg-icon h-4 w-4 flex-none" />
                  <span className="truncate">{tr(tab.label)}</span>
                </button>
              );
            })}
          </nav>

          {/* Right Content Pane */}
          <div className="settings-modal-content [scrollbar-gutter:stable] text-[13.5px] text-[var(--text-primary)]">
            {/* 1. ВОСПРОИЗВЕДЕНИЕ И ДЕКОД */}
            {activeTab === "playback" && (
              <div className="space-y-6">
                <div>
                  <h3 className="font-bold text-[15.5px] text-white mb-1">{tr("Аппаратное декодирование и воспроизведение")}</h3>
                  <p className="text-[13px] text-zinc-300 mb-4 leading-relaxed">
                    {tr("Параметры видеопотока, аппаратного ускорения GPU (NVENC/D3D11) и фильтрации.")}
                  </p>
                </div>

                {/* Hardware Acceleration */}
                <div className="settings-group-card">
                  <div
                    className="settings-group-card-header cursor-pointer select-none"
                    onClick={() =>
                      onUpdateSettings({
                        hardwareAcceleration: settings.hardwareAcceleration === false ? true : false,
                      })
                    }
                  >
                    <div className="flex items-center gap-3">
                      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent)]/15 text-[var(--accent)] flex-none shadow-sm">
                        <PlaybackIcon className="h-4.5 w-4.5" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2 font-semibold text-[13.5px] text-[var(--text-primary)]">
                          <span>{tr("Аппаратное декодирование (GPU)")}</span>
                          {settings.hardwareAcceleration !== false && (
                            <span className="studio-badge-accent">
                              {tr("АКТИВНО")}
                            </span>
                          )}
                        </div>
                        <p className="settings-checkbox-sub mt-1">
                          {tr("Использовать видеокарту (GPU) вместо центрального процессора для декодирования видео. Значительно снижает нагрузку на CPU.")}
                        </p>
                      </div>
                    </div>
                    <label className="ui-switch pointer-events-none flex-none ml-4">
                      <input
                        type="checkbox"
                        checked={settings.hardwareAcceleration !== false}
                        readOnly
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>
                </div>

                {/* GPU Sharpen Filter */}
                <div className="settings-group-card space-y-3">
                  <div>
                    <div className="settings-group-card-title">{tr("Резкость видео (GPU-фильтр)")}</div>
                    <div className="settings-checkbox-sub">{tr("Компенсирует билинейное размытие браузера при масштабировании видео на монитор высокого разрешения (1440p / 4K).")}</div>
                  </div>
                  <div className="studio-segmented-track w-full">
                    {(
                      [
                        { key: "off", label: tr("Выкл") },
                        { key: "low", label: tr("Мягкая") },
                        { key: "medium", label: tr("Средняя") },
                        { key: "high", label: tr("Текст") },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => onUpdateSettings({ sharpenLevel: opt.key })}
                        className={`studio-segmented-item flex-1 py-2 text-[12.5px] font-semibold ${
                          settings.sharpenLevel === opt.key ? "active" : ""
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                  {(!settings.sharpenLevel || settings.sharpenLevel === "off") ? (
                    <div className="flex items-center gap-2 text-[12.5px] text-[var(--accent)] bg-[var(--accent)]/10 px-3.5 py-2.5 rounded-xl border-0 shadow-sm">
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0 animate-pulse" />
                      <span>{tr("Прямой DirectComposition оверлей активен — совместимо с NVIDIA RTX Video Super Resolution (VSR).")}</span>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2 text-[12.5px] text-amber-300 bg-amber-400/10 px-3.5 py-2.5 rounded-xl border-0 shadow-sm">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
                      <span>{tr("CSS-шейдер заменяет аппаратный оверлей — RTX VSR драйвера временно отключается в пользу шейдера.")}</span>
                    </div>
                  )}
                </div>

                {/* Resume Playback & Tech OSD */}
                <div className="settings-group-card">
                  <div
                    className="settings-group-card-header cursor-pointer select-none"
                    onClick={() => onUpdateSettings({ resumePlayback: !settings.resumePlayback })}
                  >
                    <div>
                      <div className="settings-group-card-title">{tr("Запоминать позицию воспроизведения")}</div>
                      <div className="settings-checkbox-sub">{tr("Автоматически возобновлять просмотр видеофайла с момента последней остановки.")}</div>
                    </div>
                    <label className="ui-switch pointer-events-none flex-none ml-4">
                      <input
                        type="checkbox"
                        checked={settings.resumePlayback !== false}
                        readOnly
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>

                  <div className="border-t border-white/5 pt-3.5 mt-3.5">
                    <div
                      className="settings-group-card-header cursor-pointer select-none"
                      onClick={() => onUpdateSettings({ showTechOsd: !settings.showTechOsd })}
                    >
                      <div>
                        <div className="settings-group-card-title">{tr("Технические данные (OSD, клавиша I)")}</div>
                        <div className="settings-checkbox-sub">{tr("Отображать в реальном времени кодек, разрешение, FPS, битрейт, буфер и пропущенные кадры.")}</div>
                      </div>
                      <label className="ui-switch pointer-events-none flex-none ml-4">
                        <input
                          type="checkbox"
                          checked={!!settings.showTechOsd}
                          readOnly
                        />
                        <span className="ui-slider-toggle" />
                      </label>
                    </div>
                  </div>
                </div>

                {/* Multiple Cinema Windows */}
                <div className="settings-group-card">
                  <div
                    className="settings-group-card-header cursor-pointer select-none"
                    onClick={() => {
                      const next = !settings.allowMultipleWindows;
                      onUpdateSettings({ allowMultipleWindows: next });
                      system.setCinemaAllowMultiWindows(next).catch(() => {});
                    }}
                  >
                    <div>
                      <div className="settings-group-card-title">{tr("Разрешить несколько окон Cinema")}</div>
                      <div className="settings-checkbox-sub">
                        {tr("При включении каждый файл, открытый из Проводника или ярлыка, создаёт новое независимое окно Cinema.")}
                        <span className="text-[var(--accent)] block mt-0.5 font-medium">{tr("Горячая клавиша: Ctrl + N открывает новое окно Cinema в любой момент.")}</span>
                      </div>
                    </div>
                    <label className="ui-switch pointer-events-none flex-none ml-4">
                      <input
                        type="checkbox"
                        checked={!!settings.allowMultipleWindows}
                        readOnly
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>
                </div>

                {/* Buffer Target & RAM */}
                <div className="settings-group-card space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="settings-group-card-title">{tr("Буфер предзагрузки в ОЗУ")}</div>
                      <div className="settings-checkbox-sub">{tr("Скользящее окно предзагрузки видеопотока в оперативной памяти (аналог буфера Studio).")}</div>
                    </div>
                    <span className="font-mono text-[13px] text-[var(--accent)] font-bold px-2.5 py-0.5 rounded-lg bg-[var(--accent)]/15 border-0 shadow-sm tabular-nums">
                      {settings.videoRamBufferSecs ?? settings.bufferTargetSeconds ?? 30} {tr("сек.")}
                    </span>
                  </div>

                  {/* Preset Pills */}
                  <div className="flex flex-wrap items-center gap-2 pt-0.5">
                    {[
                      { secs: 15, label: tr("15 сек"), sub: tr("~40 МБ") },
                      { secs: 30, label: tr("30 сек"), sub: tr("~80 МБ") },
                      { secs: 60, label: tr("60 сек"), sub: tr("~180 МБ") },
                    ].map((preset) => {
                      const currentVal = settings.videoRamBufferSecs ?? settings.bufferTargetSeconds ?? 30;
                      const active = currentVal === preset.secs;
                      return (
                        <button
                          key={preset.secs}
                          type="button"
                          onClick={() => onUpdateSettings({ videoRamBufferSecs: preset.secs, bufferTargetSeconds: preset.secs })}
                          className={`rounded-xl border-0 px-3 py-1.5 font-mono text-[12px] font-semibold transition-all cursor-pointer shadow-sm flex items-center gap-1.5 ${
                            active
                              ? "bg-[var(--accent)]/20 text-[var(--accent)] font-bold"
                              : "bg-[var(--bg-well)] text-[var(--text-secondary)] hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                          }`}
                        >
                          <span>{preset.label}</span>
                          <span className="text-[12px] opacity-75">({preset.sub})</span>
                        </button>
                      );
                    })}
                  </div>

                  <input
                    type="range"
                    min={10}
                    max={120}
                    step={5}
                    value={settings.videoRamBufferSecs ?? settings.bufferTargetSeconds ?? 30}
                    onChange={(e) => {
                      const val = parseInt(e.target.value, 10);
                      onUpdateSettings({ videoRamBufferSecs: val, bufferTargetSeconds: val });
                    }}
                    className="w-full accent-[var(--accent)] cursor-pointer"
                  />
                  <div className="flex justify-between text-[12px] text-zinc-400 font-mono">
                    <span>{tr("10 сек (Быстрый старт)")}</span>
                    <span>{tr("30 сек (Стандарт)")}</span>
                    <span>{tr("120 сек (Макс. стабильность)")}</span>
                  </div>
                </div>

                {/* Live Stream Telemetry if available */}
                {mediaInfo?.probe_ok && (
                  <div className="settings-group-card space-y-2.5 border-0 border-l-[3px] border-l-[var(--accent)] shadow-sm">
                    <div className="font-bold text-[12.5px] text-[var(--accent)] flex items-center gap-2">
                      <span className="w-2 h-2 rounded-full bg-[var(--accent)] animate-pulse" />
                      <span>{tr("Текущий активный видеопоток")}</span>
                    </div>
                    <div className="grid grid-cols-3 gap-2.5 pt-1 font-mono text-[12.5px]">
                      <div className="bg-[var(--bg-well)] p-2.5 rounded-xl border-0 shadow-inner">
                        <div className="text-[12.5px] text-zinc-300 font-medium">{tr("Кодек:")}</div>
                        <div className="text-white font-bold uppercase">{mediaInfo.video_codec} ({mediaInfo.pix_fmt})</div>
                      </div>
                      <div className="bg-[var(--bg-well)] p-2.5 rounded-xl border-0 shadow-inner">
                        <div className="text-[12.5px] text-zinc-300 font-medium">{tr("Разрешение:")}</div>
                        <div className="text-[var(--accent)] font-bold tabular-nums">{mediaInfo.width}x{mediaInfo.height} @ {mediaInfo.fps} fps</div>
                      </div>
                      <div className="bg-[var(--bg-well)] p-2.5 rounded-xl border-0 shadow-inner">
                        <div className="text-[12.5px] text-zinc-300 font-medium">{tr("Режим конвейера:")}</div>
                        <div className="text-white font-bold">{mediaInfo.needs_transcode ? tr("Перекодирование") : mediaInfo.needs_remux ? tr("Ремультиплексирование") : "Direct Play"}</div>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* 2. ЗВУК И ЭФФЕКТЫ */}
            {activeTab === "audio" && (
              <div className="space-y-5">
                {/* Preamp Boost */}
                <div className="settings-group-card space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="settings-group-card-title">{tr("Предусиление звука (Preamp)")}</div>
                      <div className="settings-checkbox-sub">{tr("Аппаратное усиление тихих видеодорожек независимо от эквалайзера.")}</div>
                    </div>
                    <span className="font-mono text-[13px] text-[var(--accent)] font-bold px-2.5 py-0.5 rounded-lg bg-[var(--accent)]/15 border-0 shadow-sm">
                      {(settings.cinemaPreampDb ?? 0) > 0 ? `+${settings.cinemaPreampDb} dB` : `${settings.cinemaPreampDb ?? 0} dB`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-12}
                    max={20}
                    step={1}
                    value={settings.cinemaPreampDb ?? 0}
                    onChange={(e) => onUpdateSettings({ cinemaPreampDb: parseFloat(e.target.value) })}
                    className="w-full accent-[var(--accent)] cursor-pointer"
                  />
                  <div className="flex justify-between text-[12.5px] text-zinc-300 font-mono">
                    <span>-12 dB</span>
                    <span>{tr("0 dB (Норма)")}</span>
                    <span>{tr("+20 dB (Макс. буст)")}</span>
                  </div>
                </div>

                {/* Dialogue Boost */}
                <div className="settings-group-card">
                  <div
                    className="settings-group-card-header cursor-pointer select-none"
                    onClick={() => onUpdateSettings({ dialogueBoost: !settings.dialogueBoost })}
                  >
                    <div>
                      <div className="settings-group-card-title">{tr("Усиление диалогов (Dialogue Boost)")}</div>
                      <div className="settings-checkbox-sub">{tr("Выделяет голосовой диапазон (1–4 кГц) и сжимает фоновые взрывы/музыку для разборчивой речи.")}</div>
                    </div>
                    <label className="ui-switch pointer-events-none flex-none ml-4">
                      <input
                        type="checkbox"
                        checked={!!settings.dialogueBoost}
                        readOnly
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>
                </div>

                {/* 3-Mode Output Safety Limiter */}
                <div className="settings-group-card space-y-3">
                  <div>
                    <div className="settings-group-card-title">
                      {tr("Защита выхода от клиппинга (Output Safety)")}
                    </div>
                    <div className="settings-checkbox-sub">
                      {(settings.outputLimiterMode ?? "off") === "off"
                        ? tr("Прямой вывод 32-bit float в аудиодвижок Windows без компрессора/лимитера.")
                        : settings.outputLimiterMode === "soft_clip"
                        ? tr("Мягко закругляет только пики выше 0 dBFS без снижения общей громкости (без пампа). Всё ≤ 0 dBFS проходит 100% bit-exact.")
                        : tr("Плавное упреждающее ограничение огибающей с настраиваемым порогом Ceiling.")}
                    </div>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { key: "off", label: tr("Выкл (Bit-Perfect)") },
                        { key: "soft_clip", label: tr("Soft Clip (пики)") },
                        { key: "limiter", label: tr("Lookahead-лимитер") },
                      ] as const
                    ).map((opt) => {
                      const active = (settings.outputLimiterMode ?? "off") === opt.key;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() =>
                            onUpdateSettings({
                              outputLimiterMode: opt.key,
                              hardLimiterEnabled: opt.key === "limiter",
                            })
                          }
                          className={`min-h-[36px] rounded-xl px-2.5 py-1.5 text-[12.5px] font-semibold transition-all cursor-pointer ${
                            active
                              ? "bg-[var(--accent)] text-[#090a14] font-bold shadow-sm"
                              : "bg-[var(--bg-well)] text-white/80 hover:bg-white/10 hover:text-white"
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* 3. СУБТИТРЫ */}
            {activeTab === "subtitles" && (
              <div className="space-y-5">
                {/* Subtitles Enabled by Default */}
                <div className="settings-group-card">
                  <div
                    className="settings-group-card-header cursor-pointer select-none"
                    onClick={() => onUpdateSettings({ subtitlesEnabled: !settings.subtitlesEnabled })}
                  >
                    <div>
                      <div className="settings-group-card-title">{tr("Включение субтитров по умолчанию")}</div>
                      <div className="settings-checkbox-sub">{tr("Автоматически активировать обнаруженные субтитры при открытии видео.")}</div>
                    </div>
                    <label className="ui-switch pointer-events-none flex-none ml-4">
                      <input
                        type="checkbox"
                        checked={!!settings.subtitlesEnabled}
                        readOnly
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>
                </div>

                {/* Subtitle Font Size */}
                <div className="settings-group-card space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="settings-group-card-title">{tr("Размер шрифта субтитров")}</div>
                      <div className="settings-checkbox-sub">{tr("Масштабирование текста для удобного чтения.")}</div>
                    </div>
                    <span className="font-mono text-[13px] text-[var(--accent)] font-bold px-2.5 py-0.5 rounded-lg bg-[var(--accent)]/15 border-0 shadow-sm">
                      {settings.subtitleFontSize ?? 24} px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={16}
                    max={48}
                    step={2}
                    value={settings.subtitleFontSize ?? 24}
                    onChange={(e) => onUpdateSettings({ subtitleFontSize: parseInt(e.target.value) })}
                    className="w-full accent-[var(--accent)] cursor-pointer"
                  />
                  <div className="flex gap-2 pt-1">
                    {[18, 22, 26, 32, 38].map((size) => (
                      <button
                        key={size}
                        onClick={() => onUpdateSettings({ subtitleFontSize: size })}
                        className={`px-3.5 py-2 rounded-xl border-0 text-[12.5px] font-mono font-semibold transition-all cursor-pointer ${
                          (settings.subtitleFontSize ?? 24) === size
                            ? "bg-[var(--accent)] text-[#090a14] font-bold shadow-sm"
                            : "bg-[var(--bg-well)] text-[var(--text-secondary)] hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                        }`}
                      >
                        {size}px
                      </button>
                    ))}
                  </div>
                </div>

                {/* Subtitle Color */}
                <div className="settings-group-card space-y-3">
                  <div>
                    <div className="settings-group-card-title">{tr("Цвет текста субтитров")}</div>
                    <div className="settings-checkbox-sub">{tr("Контрастный оттенок символов для читаемости на любых сценах.")}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2.5">
                    {[
                      { label: tr("Белый"), color: "#ffffff" },
                      { label: tr("Желтый"), color: "#ffd700" },
                      { label: tr("Циан"), color: "#2fd8e6" },
                      { label: tr("Зеленый"), color: "#4ade80" },
                      { label: tr("Оранжевый"), color: "#fb923c" },
                    ].map((item) => (
                      <button
                        key={item.color}
                        onClick={() => onUpdateSettings({ subtitleColor: item.color })}
                        className={`flex items-center gap-2 px-3.5 py-2 rounded-xl border-0 transition-all cursor-pointer ${
                          (settings.subtitleColor || "#ffffff") === item.color
                            ? "bg-[var(--accent)]/15 text-[var(--accent)] shadow-sm font-semibold"
                            : "bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] text-[var(--text-primary)]"
                        }`}
                      >
                        <div className="w-3.5 h-3.5 rounded-full border-0 shadow-sm" style={{ backgroundColor: item.color }} />
                        <span className="text-[12.5px] font-medium">{item.label}</span>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Subtitle Delay */}
                <div className="settings-group-card space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="settings-group-card-title">{tr("Смещение тайминга (Задержка)")}</div>
                      <div className="settings-checkbox-sub">{tr("Коррекция рассинхронизации звука и внешних субтитров.")}</div>
                    </div>
                    <span className="font-mono text-[13px] text-[var(--accent)] font-bold px-2.5 py-0.5 rounded-lg bg-[var(--accent)]/15 border-0 shadow-sm">
                      {(settings.subtitleDelayMs ?? 0) > 0
                        ? trf("+{0} мс", settings.subtitleDelayMs)
                        : trf("{0} мс", settings.subtitleDelayMs ?? 0)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() =>
                        onUpdateSettings({ subtitleDelayMs: Math.max(-5000, (settings.subtitleDelayMs ?? 0) - 250) })
                      }
                      className="px-3.5 py-2 bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] rounded-xl border-0 shadow-sm font-mono text-[12.5px] font-bold text-[var(--text-primary)] transition-all cursor-pointer"
                    >
                      {tr("-250 мс")}
                    </button>
                    <button
                      onClick={() => onUpdateSettings({ subtitleDelayMs: 0 })}
                      className="px-3.5 py-2 bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] rounded-xl border-0 shadow-sm font-mono text-[12.5px] font-semibold text-[var(--text-dim)] hover:text-white transition-all cursor-pointer"
                    >
                      {tr("0 мс (Сброс)")}
                    </button>
                    <button
                      onClick={() =>
                        onUpdateSettings({ subtitleDelayMs: Math.min(5000, (settings.subtitleDelayMs ?? 0) + 250) })
                      }
                      className="px-3.5 py-2 bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] rounded-xl border-0 shadow-sm font-mono text-[12.5px] font-bold text-[var(--text-primary)] transition-all cursor-pointer"
                    >
                      {tr("+250 мс")}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* 4. СКРИНШОТЫ */}
            {activeTab === "screenshots" && (
              <div className="space-y-5">
                {/* Target Screenshots Directory */}
                <div className="settings-group-card space-y-3">
                  <div className="settings-group-card-title">{tr("Папка сохранения скриншотов")}</div>
                  <div className="settings-checkbox-sub">{tr("Каталог на диске для автоматического сохранения оригинальных кадров в полном разрешении.")}</div>

                  <div className="flex items-center gap-2.5 p-3 rounded-xl bg-[var(--bg-well)] border-0 shadow-sm">
                    <FolderOpenIcon className="h-4 w-4 text-[var(--accent)] flex-none" />
                    <span className="font-mono text-[12.5px] text-[var(--text-primary)] truncate select-all flex-1" title={currentScreenshotsDir}>
                      {currentScreenshotsDir}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    <button
                      onClick={handleChooseScreenshotsFolder}
                      className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)]/15 hover:bg-[var(--accent)]/25 border-0 shadow-sm px-4 py-2 text-[13px] font-semibold text-[var(--accent)] transition-all cursor-pointer"
                    >
                      <FolderOpenIcon className="h-4 w-4 flex-none" />
                      <span>{tr("Выбрать папку…")}</span>
                    </button>
                    <button
                      onClick={handleOpenScreenshotsFolder}
                      className="inline-flex items-center gap-2 rounded-xl bg-white/5 hover:bg-white/10 border-0 shadow-sm px-4 py-2 text-[13px] font-semibold text-[var(--text-primary)] transition-all cursor-pointer"
                      title={tr("Открыть папку в Проводнике Windows")}
                    >
                      <span>{tr("В Проводнике")}</span>
                    </button>
                    {settings.screenshotsDir && (
                      <button
                        onClick={handleResetScreenshotsFolder}
                        className="rounded-xl px-3 py-2 text-[12.5px] font-semibold text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent)]/10 transition-colors cursor-pointer"
                        title={tr("Сбросить на стандартную папку")}
                      >
                        {tr("Сбросить")}
                      </button>
                    )}
                  </div>
                </div>

                {/* Screenshot Shortcuts Helper */}
                <div className="settings-group-card space-y-3">
                  <div className="settings-group-card-title">{tr("Клавиши для скриншотов")}</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="bg-[var(--bg-well)] p-3.5 rounded-xl border-0 space-y-1.5 shadow-sm">
                      <div className="flex items-center justify-between">
                        <span className="text-white font-bold text-[13.5px]">{tr("Сохранить скриншот")}</span>
                        <span className="font-mono text-[12.5px] text-[var(--accent)] bg-[var(--accent)]/15 px-2.5 py-0.5 rounded-lg border-0 shadow-sm font-bold">Ctrl + S</span>
                      </div>
                      <p className="text-[12.5px] text-zinc-300 leading-relaxed">{tr("Сохраняет текущий кадр в папку на диске в полном разрешении.")}</p>
                    </div>

                    <div className="bg-[var(--bg-well)] p-3.5 rounded-xl border-0 space-y-1.5 shadow-sm">
                      <div className="flex items-center justify-between">
                        <span className="text-white font-bold text-[13.5px]">{tr("Копировать в буфер")}</span>
                        <span className="font-mono text-[12.5px] text-[var(--accent)] bg-[var(--accent)]/15 px-2.5 py-0.5 rounded-lg border-0 shadow-sm font-bold">Ctrl + C</span>
                      </div>
                      <p className="text-[12.5px] text-zinc-300 leading-relaxed">{tr("Копирует снимок кадра в буфер обмена Windows для быстрой вставки (Ctrl+V).")}</p>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 5. ВИТРИНА И ПАПКИ */}
            {activeTab === "showcase" && (
              <div className="space-y-5">
                {/* Watched Folders Management */}
                <div className="settings-group-card space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="settings-group-card-title">
                        {tr("Папки с видео (")}{effectiveWatchedFolders.length})
                      </div>
                      <div className="settings-checkbox-sub">{tr("Папки на диске для автоматического включения в медиатеку и витрину Cinema.")}</div>
                    </div>
                    <div className="flex items-center gap-2 flex-shrink-0">
                      <button
                        onClick={handleAddWatchedFolder}
                        className="inline-flex items-center justify-center gap-2 rounded-xl bg-[var(--accent)]/15 hover:bg-[var(--accent)]/25 border-0 shadow-sm px-3.5 py-2 text-[12.5px] font-semibold text-[var(--accent)] transition-all cursor-pointer whitespace-nowrap flex-shrink-0 leading-none"
                      >
                        <span>{tr("+ Добавить папку")}</span>
                      </button>
                      {propOnRescan && (
                        <button
                          onClick={() => propOnRescan()}
                          disabled={propIsScanning}
                          className={`inline-flex items-center justify-center gap-2 rounded-xl bg-white/5 hover:bg-white/10 border-0 shadow-sm px-3.5 py-2 text-[12.5px] font-semibold text-[var(--text-primary)] transition-all cursor-pointer whitespace-nowrap flex-shrink-0 leading-none ${
                            propIsScanning ? "opacity-50" : ""
                          }`}
                        >
                          <span>{propIsScanning ? tr("Сканирование...") : tr("Обновить")}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {effectiveWatchedFolders.length === 0 ? (
                    <div className="p-6 text-center text-[var(--text-muted)] bg-[var(--bg-well)] rounded-xl border-0">
                      {tr("Каталоги пока не добавлены. Нажмите «+ Добавить папку», чтобы Cinema просканировала ваши видео.")}
                    </div>
                  ) : (
                    <div className="space-y-1.5 max-h-48 overflow-y-auto custom-scrollbar">
                      {effectiveWatchedFolders.map((f) => (
                        <div
                          key={f}
                          className="flex items-center justify-between p-2.5 bg-[var(--bg-well)] rounded-xl border-0 hover:bg-[var(--bg-surface-elevated)] transition-colors"
                        >
                          <div className="flex items-center gap-2 min-w-0 pr-2">
                            <span className="font-mono text-[12.5px] text-[var(--text-primary)] truncate" title={f}>
                              {f}
                            </span>
                          </div>
                          <div className="flex items-center gap-1.5 flex-none">
                            <button
                              onClick={() => system.revealPath(f)}
                              className="px-3 py-1.5 text-[12.5px] font-semibold text-[var(--text-dim)] hover:text-white bg-white/5 hover:bg-white/10 rounded-lg border-0 shadow-sm transition-colors cursor-pointer"
                              title={tr("Открыть в Проводнике")}
                            >
                              {tr("Проводник")}
                            </button>
                            <button
                              onClick={() => handleRemoveWatchedFolder(f)}
                              className="p-1.5 text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent)]/10 rounded-lg transition-colors cursor-pointer"
                              title={tr("Удалить из библиотеки")}
                            >
                              <CloseIcon className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* File Types Exclusion from Scanning */}
                <div className="settings-group-card space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="settings-group-card-title">{tr("Исключение типов файлов из сканирования")}</div>
                      <div className="settings-checkbox-sub">{tr("Файлы с указанными расширениями будут полностью пропускаться при сканировании каталогов Cinema.")}</div>
                    </div>
                    {excludedExts.length > 0 && (
                      <button
                        type="button"
                        onClick={handleResetExcludedExts}
                        className="text-[12.5px] font-semibold text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent)]/10 px-2.5 py-1 rounded-lg transition-colors flex-none cursor-pointer"
                        title={tr("Очистить весь список исключений")}
                      >
                        {tr("Сбросить все")}
                      </button>
                    )}
                  </div>

                  {/* Active Excluded Extensions Chips */}
                  <div className="flex flex-wrap gap-1.5 min-h-[38px] p-2.5 rounded-xl bg-[var(--bg-well)] border-0 items-center">
                    {excludedExts.length === 0 ? (
                      <span className="text-[12.5px] text-[var(--text-muted)] italic">
                        {tr("Нет исключений (сканируются все поддерживаемые видео форматы)")}
                      </span>
                    ) : (
                      excludedExts.map((ext) => (
                        <span
                          key={ext}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)]/15 border-0 shadow-sm px-3 py-1.5 text-[12.5px] text-[var(--accent)] font-mono font-semibold"
                        >
                          <span>.{ext}</span>
                          <button
                            type="button"
                            onClick={() => handleRemoveExcludedExt(ext)}
                            className="text-[var(--accent)] hover:text-white ml-0.5 leading-none cursor-pointer"
                            title={trf("Удалить .{0} из исключений", ext)}
                          >
                            <CloseIcon className="w-3 h-3" />
                          </button>
                        </span>
                      ))
                    )}
                  </div>

                  {/* Input field to add custom extension */}
                  <div className="flex items-center gap-2.5">
                    <div className="relative flex-1">
                      <input
                        type="text"
                        value={newExcludedExtInput}
                        onChange={(e) => setNewExcludedExtInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddExcludedExt();
                          }
                        }}
                        placeholder={tr("Добавить расширение (например: ts, vob, 3gp)...")}
                        className="w-full rounded-xl border-0 shadow-sm bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] px-4 py-2.5 text-[13px] text-white placeholder:text-zinc-300 placeholder:font-medium focus:text-white focus:bg-[var(--bg-surface-elevated)] focus:ring-1 focus:ring-[var(--accent)]/40 outline-none transition-colors"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => handleAddExcludedExt()}
                      disabled={!newExcludedExtInput.trim()}
                      className="rounded-xl border-0 shadow-sm bg-[var(--accent)]/15 px-4.5 py-2.5 text-[13px] font-semibold text-[var(--accent)] hover:bg-[var(--accent)]/25 disabled:opacity-40 disabled:pointer-events-none transition-colors cursor-pointer"
                    >
                      {tr("+ Добавить")}
                    </button>
                  </div>

                  {/* Quick Presets & Toggles */}
                  <div className="space-y-2 pt-1">
                    <div className="text-[12.5px] font-semibold text-zinc-300">{tr("Быстрые пресеты:")}</div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => handleTogglePresetGroup(EXCLUDED_LEGACY_EXTS, tr("Устаревшие и мобильные"))}
                        className={`rounded-xl border-0 px-3.5 py-2 text-[12.5px] transition-colors flex items-center gap-2 cursor-pointer shadow-sm font-medium ${
                          EXCLUDED_LEGACY_EXTS.every((e) => excludedExts.includes(e))
                            ? "bg-[var(--accent)]/20 text-[var(--accent)] font-bold shadow-sm"
                            : "bg-[var(--bg-well)] text-zinc-300 hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                        }`}
                      >
                        <FilmIcon className="h-4 w-4 text-amber-400 flex-none" />
                        <span>{tr("Устаревшие и мобильные (3gp, rm, vob...)")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleTogglePresetGroup(EXCLUDED_STREAM_EXTS, tr("Транспортные потоки"))}
                        className={`rounded-xl border-0 px-3.5 py-2 text-[12.5px] transition-colors flex items-center gap-2 cursor-pointer shadow-sm font-medium ${
                          EXCLUDED_STREAM_EXTS.every((e) => excludedExts.includes(e))
                            ? "bg-[var(--accent)]/20 text-[var(--accent)] font-bold shadow-sm"
                            : "bg-[var(--bg-well)] text-zinc-300 hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                        }`}
                      >
                        <RadioTowerIcon className="h-4 w-4 text-purple-400 flex-none" />
                        <span>{tr("Транспортные потоки (ts, m2ts, mts)")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => handleTogglePresetGroup(EXCLUDED_WEB_EXTS, tr("Web и Flash"))}
                        className={`rounded-xl border-0 px-3.5 py-2 text-[12.5px] transition-colors flex items-center gap-2 cursor-pointer shadow-sm font-medium ${
                          EXCLUDED_WEB_EXTS.every((e) => excludedExts.includes(e))
                            ? "bg-[var(--accent)]/20 text-[var(--accent)] font-bold shadow-sm"
                            : "bg-[var(--bg-well)] text-zinc-300 hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                        }`}
                      >
                        <GlobeIcon className="h-4 w-4 text-[var(--accent)] flex-none" />
                        <span>{tr("Web и Flash (flv, webm, ogv)")}</span>
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 pt-1.5">
                      <span className="text-[12.5px] font-medium text-zinc-300 mr-1">{tr("Популярные:")}</span>
                      {COMMON_VIDEO_TOGGLE_EXTS.map((ext) => {
                        const isExcluded = excludedExts.includes(ext);
                        return (
                          <button
                            key={ext}
                            type="button"
                            onClick={() => {
                              if (isExcluded) handleRemoveExcludedExt(ext);
                              else handleAddExcludedExt(ext);
                            }}
                            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-mono font-semibold transition-colors border-0 shadow-sm cursor-pointer ${
                              isExcluded
                                ? "bg-[var(--accent)]/25 text-[var(--accent)] font-bold shadow-sm"
                                : "bg-[var(--bg-well)] text-[var(--text-secondary)] hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                            }`}
                          >
                            {isExcluded ? (
                              <>
                                <CloseIcon className="w-2.5 h-2.5" />
                                <span>.{ext}</span>
                              </>
                            ) : (
                              <span>+ .{ext}</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Video Playlists Backup */}
                <div className="settings-group-card space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="settings-group-card-title">
                        {tr("Резервное копирование видеоплейлистов")} {videoPlaylistsCount > 0 ? `(${videoPlaylistsCount})` : ""}
                      </div>
                      <div className="settings-checkbox-sub">{tr("Экспорт всех созданных видеоплейлистов Cinema в JSON-файл или импорт с автоматическим бесконфликтным слиянием.")}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 pt-1">
                    <button
                      onClick={handleExportVideoPlaylists}
                      className="inline-flex items-center gap-2 rounded-xl bg-white/5 hover:bg-white/10 border-0 shadow-sm px-4 py-2 text-[13px] font-semibold text-[var(--text-primary)] transition-all cursor-pointer"
                    >
                      <span>{tr("Экспорт видеоплейлистов")}</span>
                    </button>
                    <button
                      onClick={handleImportVideoPlaylists}
                      className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)]/15 hover:bg-[var(--accent)]/25 border-0 shadow-sm px-4 py-2 text-[13px] font-semibold text-[var(--accent)] transition-all cursor-pointer"
                    >
                      <span>{tr("Импортировать видеоплейлисты…")}</span>
                    </button>
                  </div>
                </div>

                {/* Showcase Play Target (Fullscreen vs Floating PiP) */}
                <div className="settings-group-card space-y-3">
                  <div>
                    <div className="settings-group-card-title">{tr("Действие при клике на видео в витрине")}</div>
                    <div className="settings-checkbox-sub">{tr("Целевой режим воспроизведения при выборе карточки на витрине.")}</div>
                  </div>
                  <div className="studio-segmented-track w-full">
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateSettings({ showcasePlayTarget: "fullscreen" });
                        onShowToast(tr("Витрина: клик открывает видео на весь экран"));
                      }}
                      className={`studio-segmented-item flex-1 py-2.5 text-[12.5px] font-semibold ${
                        (settings.showcasePlayTarget || "fullscreen") === "fullscreen" ? "active" : ""
                      }`}
                    >
                      {tr("Полный экран (по умолчанию)")}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateSettings({ showcasePlayTarget: "pip" });
                        onShowToast(tr("Витрина: клик открывает видео в мини-плеере PiP"));
                      }}
                      className={`studio-segmented-item flex-1 py-2.5 text-[12.5px] font-semibold ${
                        settings.showcasePlayTarget === "pip" ? "active" : ""
                      }`}
                    >
                      {tr("Мини-плеер (PiP режим)")}
                    </button>
                  </div>
                </div>

                {/* Showcase Click Mode (1 click vs 2 clicks) */}
                <div className="settings-group-card space-y-3">
                  <div>
                    <div className="settings-group-card-title">{tr("Режим открытия карточек в витрине")}</div>
                    <div className="settings-checkbox-sub">{tr("Количество кликов мыши для запуска воспроизведения.")}</div>
                  </div>
                  <div className="studio-segmented-track w-full">
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateSettings({ showcaseCardClickMode: "single" });
                        onShowToast(tr("Витрина: 1 клик запускает видео"));
                      }}
                      className={`studio-segmented-item flex-1 py-2.5 text-[12.5px] font-semibold ${
                        (settings.showcaseCardClickMode || "single") === "single" ? "active" : ""
                      }`}
                    >
                      {tr("1 клик (Воспроизведение)")}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateSettings({ showcaseCardClickMode: "double" });
                        onShowToast(tr("Витрина: 2 клика открывают, 1 клик выделяет (Проводник)"));
                      }}
                      className={`studio-segmented-item flex-1 py-2.5 text-[12.5px] font-semibold ${
                        settings.showcaseCardClickMode === "double" ? "active" : ""
                      }`}
                    >
                      {tr("2 клика (Режим Проводника)")}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* 6. КЭШ И ПАМЯТЬ */}
            {activeTab === "storage" && (
              <div className="space-y-5">
                {/* Video Storage & Cache Mode */}
                <div className="settings-group-card space-y-3.5">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="settings-group-card-title">{tr("Режим буферизации видео (Кэш)")}</div>
                      <div className="settings-checkbox-sub">
                        {tr("Выберите, где хранить поток для неподдерживаемых браузером контейнеров (MKV, AVI, AC3).")}
                      </div>
                    </div>
                    <span className={`font-mono text-[12px] font-bold px-2.5 py-1 rounded-xl border-0 shadow-sm ${
                      (settings.videoCacheMode ?? "ram") === "ram"
                        ? "bg-emerald-500/15 text-emerald-400"
                        : "bg-blue-500/15 text-blue-400"
                    }`}>
                      {(settings.videoCacheMode ?? "ram") === "ram" ? tr("0 байт на диске") : tr("Кэш на диске")}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    {/* RAM mode card */}
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateSettings({ videoCacheMode: "ram" });
                        videoApi.setCacheMode("ram").catch(() => {});
                        onShowToast(tr("Режим потока: В оперативной памяти (0 записей на SSD)"));
                      }}
                      className={`text-left p-3.5 rounded-2xl border-0 transition-all cursor-pointer relative shadow-sm flex flex-col justify-between ${
                        (settings.videoCacheMode ?? "ram") === "ram"
                          ? "bg-[var(--accent)]/15 text-white ring-2 ring-[var(--accent)]/50"
                          : "bg-[var(--bg-well)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)]"
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-[13px] text-white">{tr("В оперативной памяти (ОЗУ)")}</span>
                          <span className="text-[12px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-400 font-semibold flex-none">
                            {tr("Рекомендуется")}
                          </span>
                        </div>
                        <p className="text-[12px] leading-relaxed opacity-80 pt-1">
                          {tr("Потоковый fMP4-ремультиплексинг в ОЗУ.")} <strong className="text-emerald-400 font-semibold">{tr("0 записей на SSD")}</strong>{tr(", мгновенный старт, память мгновенно освобождается при закрытии.")}
                        </p>
                      </div>
                    </button>

                    {/* Disk mode card */}
                    <button
                      type="button"
                      onClick={() => {
                        onUpdateSettings({ videoCacheMode: "disk" });
                        videoApi.setCacheMode("disk").catch(() => {});
                        onShowToast(tr("Режим потока: Дисковый накопитель (SSD/HDD)"));
                      }}
                      className={`text-left p-3.5 rounded-2xl border-0 transition-all cursor-pointer relative shadow-sm flex flex-col justify-between ${
                        (settings.videoCacheMode ?? "ram") === "disk"
                          ? "bg-[var(--accent)]/15 text-white ring-2 ring-[var(--accent)]/50"
                          : "bg-[var(--bg-well)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)]"
                      }`}
                    >
                      <div className="space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-bold text-[13px] text-white">{tr("Дисковый накопитель (SSD/HDD)")}</span>
                        </div>
                        <p className="text-[12px] leading-relaxed opacity-80 pt-1">
                          {tr("Сохраняет полный перекодированный MP4-файл на диск. Требует свободного места под размер фильма и расходует ресурс записи SSD.")}
                        </p>
                      </div>
                    </button>
                  </div>

                  {(settings.videoCacheMode ?? "ram") === "ram" && (
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[12px] text-zinc-400">
                        {tr("Очистить временные буферы потоков в памяти:")}
                      </span>
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const freed = await videoApi.clearRamCache();
                            const mb = (freed / (1024 * 1024)).toFixed(1);
                            onShowToast(trf("Освобождено памяти: {0} МБ", mb));
                          } catch {
                            onShowToast(tr("Буфер ОЗУ чист"));
                          }
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] border-0 shadow-sm px-3 py-1.5 text-[12px] font-semibold text-[var(--accent)] transition-all cursor-pointer"
                      >
                        <TrashIcon className="w-3.5 h-3.5" />
                        <span>{tr("Сбросить буфер ОЗУ")}</span>
                      </button>
                    </div>
                  )}
                </div>

                {/* Transcode Cache */}
                <div className="settings-group-card space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="settings-group-card-title">{tr("Кэш перекодированных видео")}</div>
                      <div className="settings-checkbox-sub">{tr("Временные видеофайлы, созданные FFmpeg для форматов, не поддерживаемых WebView напрямую.")}</div>
                    </div>
                    <span className="font-mono text-[12.5px] font-bold text-white bg-[var(--bg-well)] px-3 py-1.5 rounded-xl border-0 shadow-sm">
                      {cacheStats ? trf("{0} · {1} файлов", formatBytes(cacheStats.video_transcode_bytes ?? 0), cacheStats.video_transcode_count ?? 0) : "…"}
                    </span>
                  </div>

                  <div className="space-y-2 pt-1">
                    <div className="flex items-center justify-between text-[12.5px]">
                      <span className="text-[var(--text-muted)] font-medium">{tr("Лимит кэша (автоматическая очистка по LRU):")}</span>
                      {savingBudget && <span className="text-[var(--accent)] font-mono">{tr("Сохранение…")}</span>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {[1, 2, 4, 8, 16].map((gb) => (
                        <button
                          key={gb}
                          onClick={() => handleSetCacheBudget(gb)}
                          className={`rounded-xl border-0 px-3.5 py-2 font-mono text-[12.5px] font-semibold transition-all cursor-pointer shadow-sm ${
                            cacheBudgetGb === gb
                              ? "bg-[var(--accent)]/20 text-[var(--accent)] font-bold"
                              : "bg-[var(--bg-well)] text-[var(--text-secondary)] hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                          }`}
                        >
                          {gb} {tr("ГБ")}
                        </button>
                      ))}
                      <div className="flex items-center gap-1.5 ml-auto">
                        <span className="text-[12.5px] text-[var(--text-muted)] font-medium">{tr("Свой лимит:")}</span>
                        <input
                          type="number"
                          min={1}
                          max={512}
                          step={1}
                          value={cacheBudgetGb}
                          onChange={(e) => handleSetCacheBudget(Math.max(1, parseInt(e.target.value) || 1))}
                          className="w-16 rounded-xl border-0 shadow-sm bg-[var(--bg-well)] px-2.5 py-1 text-right font-mono text-[12.5px] font-semibold text-white outline-none focus:bg-[var(--bg-surface-elevated)]"
                        />
                        <span className="font-mono text-[12.5px] text-[var(--text-dim)] font-medium">{tr("ГБ")}</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex justify-end pt-2">
                    <button
                      onClick={handleClearTranscode}
                      disabled={clearingTranscode}
                      className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)]/15 hover:bg-[var(--accent)]/25 border-0 shadow-sm px-4 py-2 text-[12.5px] font-semibold text-[var(--accent)] transition-all cursor-pointer disabled:opacity-50"
                    >
                      <span>{clearingTranscode ? tr("Очистка кэша...") : tr("Очистить кэш перекодирования")}</span>
                    </button>
                  </div>
                </div>

                {/* Thumbnails Cache */}
                <div className="settings-group-card space-y-3">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="settings-group-card-title">{tr("Кэш миниатюр витрины")}</div>
                      <div className="settings-checkbox-sub">{tr("Сохраненные в базе данных кадры превью для моментальной отрисовки карточек витрины.")}</div>
                    </div>
                    <span className="font-mono text-[12.5px] font-bold text-white bg-[var(--bg-well)] px-3 py-1.5 rounded-xl border-0 shadow-sm">
                      {cacheStats ? trf("{0} · {1} превью", formatBytes(cacheStats.video_thumbs_bytes ?? 0), cacheStats.video_thumbs_count ?? 0) : "…"}
                    </span>
                  </div>

                  <div className="space-y-2 pt-1">
                    <div className="flex items-center justify-between text-[12.5px]">
                      <span className="text-[var(--text-muted)] font-medium">{tr("Лимит кэша превью:")}</span>
                      {savingThumbsBudget && <span className="text-[var(--accent)] font-mono">{tr("Сохранение…")}</span>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      {[512, 1024, 2048, 4096, 8192].map((mb) => (
                        <button
                          key={mb}
                          onClick={() => handleSetThumbsBudget(mb)}
                          className={`rounded-xl border-0 px-3.5 py-2 font-mono text-[12.5px] font-semibold transition-all cursor-pointer shadow-sm ${
                            thumbsBudgetMb === mb
                              ? "bg-[var(--accent)]/20 text-[var(--accent)] font-bold"
                              : "bg-[var(--bg-well)] text-[var(--text-secondary)] hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                          }`}
                        >
                          {mb >= 1024 ? trf("{0} ГБ", mb / 1024) : trf("{0} МБ", mb)}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex justify-end pt-2">
                    <button
                      onClick={handleClearThumbs}
                      disabled={clearingThumbs}
                      className="inline-flex items-center gap-2 rounded-xl bg-[var(--accent)]/15 hover:bg-[var(--accent)]/25 border-0 shadow-sm px-4 py-2 text-[12.5px] font-semibold text-[var(--accent)] transition-all cursor-pointer disabled:opacity-50"
                    >
                      <span>{clearingThumbs ? tr("Очистка превью...") : tr("Очистить кэш превью")}</span>
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* 7. ГОРЯЧИЕ КЛАВИШИ */}
            {activeTab === "hotkeys" && (
              <div className="space-y-5">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="settings-group-card-title">{tr("Настройка горячих клавиш Cinema")}</div>
                    <div className="settings-checkbox-sub">{tr("Нажмите на любую кнопку для переназначения клавиши. Нажмите Esc для отмены, Backspace для сброса.")}</div>
                  </div>
                  <button
                    onClick={() => {
                      onUpdateSettings({ customHotkeys: {} });
                      onShowToast(tr("Все горячие клавиши сброшены к заводским значениям"));
                    }}
                    className={`px-3.5 py-1.5 text-[12.5px] font-bold rounded-xl border-0 transition-all shadow-sm flex-none cursor-pointer ${
                      Object.keys(settings.customHotkeys || {}).length > 0
                        ? "bg-amber-500/20 text-amber-300 hover:bg-amber-500/30"
                        : "bg-[var(--bg-well)] text-[var(--text-secondary)] hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                    }`}
                  >
                    <span>{tr("Сброс к стоку")}</span>
                  </button>
                </div>

                {/* Customizable Actions Grid */}
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {(Object.keys(DEFAULT_HOTKEYS) as Array<keyof VideoCustomHotkeys>).map((actionKey) => {
                    const def = DEFAULT_HOTKEYS[actionKey];
                    const customKey = settings.customHotkeys?.[actionKey];
                    const activeCode = customKey || def.code;
                    const isCustom = !!customKey && customKey !== def.code;
                    const isRecording = recordingAction === actionKey;

                    return (
                      <div
                        key={actionKey}
                        className={`flex items-center justify-between gap-2 p-3 rounded-xl border-0 transition-all ${
                          isRecording
                            ? "bg-[var(--accent)]/15 border-l-[3px] border-l-[var(--accent)] shadow-[0_0_12px_rgba(47,216,230,0.25)]"
                            : isCustom
                            ? "bg-[var(--bg-surface-elevated)] border-l-[3px] border-l-[var(--accent)]/50 shadow-sm"
                            : "bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] border-l-[3px] border-l-transparent shadow-sm"
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="text-[13.5px] font-bold text-white truncate" title={tr(def.desc)}>
                            {tr(def.desc)}
                          </div>
                          <div className="text-[12.5px] text-zinc-300 font-medium truncate mt-0.5">
                            {tr("По умолч.:")} {tr(def.label)}
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 flex-none">
                          <button
                            onClick={() => setRecordingAction(isRecording ? null : actionKey)}
                            className={`px-3 py-1.5 rounded-lg text-[12.5px] font-mono font-bold transition-all border-0 shadow-sm cursor-pointer ${
                              isRecording
                                ? "bg-[var(--accent)] text-[#090a14] animate-pulse font-bold"
                                : isCustom
                                ? "bg-[var(--accent)]/20 text-[var(--accent)] hover:bg-[var(--accent)]/30 font-bold"
                                : "bg-white/10 text-white hover:bg-white/20"
                            }`}
                            title={isRecording ? tr("Нажмите новую клавишу на клавиатуре") : tr("Нажмите, чтобы изменить клавишу")}
                          >
                            {isRecording ? tr("Нажмите клавишу…") : formatKeyCode(activeCode)}
                          </button>

                          {isCustom && !isRecording && (
                            <button
                              onClick={() => {
                                const next = { ...(settings.customHotkeys || {}) };
                                delete next[actionKey];
                                onUpdateSettings({ customHotkeys: next });
                                onShowToast(trf("Клавиша для «{0}» сброшена на {1}", tr(def.desc), tr(def.label)));
                              }}
                              className="p-1.5 rounded-md text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent)]/10 text-[12.5px] transition-colors cursor-pointer"
                              title={tr("Сбросить эту клавишу на стандартную")}
                            >
                              <CloseIcon className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Fixed Combinations Reference */}
                <div className="settings-group-card space-y-3">
                  <div className="settings-group-card-title">{tr("Комбинации клавиш и навигация:")}</div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2.5 text-[12.5px]">
                    <div className="flex justify-between items-center">
                      <span className="text-zinc-200 font-medium">{tr("Перемотка 5с / 10с:")}</span>
                      <span className="font-mono text-white bg-white/10 px-2.5 py-1 rounded-lg border-0 shadow-sm font-semibold">
                        {tr("← / → (Shift: 10с)")}
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-zinc-200 font-medium">{tr("Громкость (шаг 1.0 dB):")}</span>
                      <span className="font-mono text-white bg-white/10 px-2.5 py-1 rounded-lg border-0 shadow-sm font-semibold">
                        ↑ / ↓
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-zinc-200 font-medium">{tr("След. / пред. трек:")}</span>
                      <span className="font-mono text-[var(--accent)] bg-[var(--accent)]/15 px-2.5 py-1 rounded-lg border-0 shadow-sm font-semibold">
                        {tr("Alt + → / ← или PgDn/PgUp")}
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-zinc-200 font-medium">{tr("Покадровый шаг:")}</span>
                      <span className="font-mono text-[var(--accent)] bg-[var(--accent)]/15 px-2.5 py-1 rounded-lg border-0 shadow-sm font-semibold">
                        Ctrl + ← / →
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-zinc-200 font-medium">{tr("Скриншот кадра:")}</span>
                      <span className="font-mono text-[var(--accent)] bg-[var(--accent)]/15 px-2.5 py-1 rounded-lg border-0 shadow-sm font-semibold">
                        {tr("Ctrl + S (или Shift + S)")}
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-zinc-200 font-medium">{tr("Копировать кадр в буфер:")}</span>
                      <span className="font-mono text-white bg-white/10 px-2.5 py-1 rounded-lg border-0 shadow-sm font-semibold">
                        Ctrl + C
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-zinc-200 font-medium">{tr("Открыть файл / папку:")}</span>
                      <span className="font-mono text-white bg-white/10 px-2.5 py-1 rounded-lg border-0 shadow-sm font-semibold">
                        Ctrl + O / Ctrl + Shift + O
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-zinc-200 font-medium">{tr("Новое окно Cinema:")}</span>
                      <span className="font-mono text-[var(--accent)] bg-[var(--accent)]/15 px-2.5 py-1 rounded-lg border-0 shadow-sm font-semibold">
                        Ctrl + N
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-zinc-200 font-medium">{tr("Очередь / Боковая панель:")}</span>
                      <span className="font-mono text-white bg-white/10 px-2.5 py-1 rounded-lg border-0 shadow-sm font-semibold">
                        Ctrl + L
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-zinc-200 font-medium">{tr("Выход из полного экрана:")}</span>
                      <span className="font-mono text-white bg-white/10 px-2.5 py-1 rounded-lg border-0 shadow-sm font-semibold">
                        Escape
                      </span>
                    </div>
                    <div className="flex justify-between items-center">
                      <span className="text-zinc-200 font-medium">{tr("Полноэкранный режим:")}</span>
                      <span className="font-mono text-[var(--accent)] bg-[var(--accent)]/15 px-2.5 py-1 rounded-lg border-0 shadow-sm font-semibold">
                        {tr("Двойной клик")}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 8. ОФОРМЛЕНИЕ И ТРЕЙ */}
            {activeTab === "appearance" && (
              <div className="space-y-5">
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Язык интерфейса")}</div>
                      <div className="settings-checkbox-sub">
                        {tr("Переключает язык Cinema и синхронизируется со Студией.")}
                      </div>
                    </div>
                  </div>
                  <div className="studio-segmented-track">
                    {APP_LANGUAGE_OPTIONS.map((opt) => {
                      const activeLang = getAppLanguage() === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          data-lang-option={opt.id}
                          onClick={() => setAppLanguage(opt.id)}
                          className={`studio-segmented-item ${activeLang ? "active" : ""}`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-4">
                  <div>
                    <div className="settings-group-card-title">{tr("Темы Wavedrift Cinema")}</div>
                    <div className="settings-checkbox-sub">{tr("Выберите цветовую палитру оформления Cinema или синхронизируйте со Студией.")}</div>
                  </div>
                  {settings.inheritStudioTheme ? (
                    <span className="text-[12.5px] font-bold text-[var(--accent)] bg-[var(--accent)]/15 px-3.5 py-2 rounded-xl border-0 shadow-sm flex-none flex items-center gap-1.5">
                      <CheckIcon className="w-3.5 h-3.5" />
                      <span>{tr("Синхронизировано со Студией")}</span>
                    </span>
                  ) : (
                    <button
                      onClick={handleSyncWithStudio}
                      className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[var(--accent)]/15 hover:bg-[var(--accent)]/25 text-[var(--accent)] text-[12.5px] font-bold transition-all border-0 shadow-sm flex-none cursor-pointer"
                      title={tr("Использовать цветовую тему из Studio")}
                    >
                      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2" />
                      </svg>
                      <span>{tr("Синхронизировать со Студией")}</span>
                    </button>
                  )}
                </div>

                {/* Theme Cards Grid */}
                <div className="grid grid-cols-2 lg:grid-cols-3 gap-3.5">
                  {APP_THEMES_LIST.map((th) => {
                    const isSelected = activeThemeKey === th.id;
                    return (
                      <div
                        key={th.id}
                        onClick={() => handleSelectTheme(th.id)}
                        className={`group relative flex flex-col justify-between rounded-2xl border-0 p-4 cursor-pointer transition-all duration-150 ${
                          isSelected
                            ? "bg-[var(--bg-surface-hover)] border-l-[3px] border-l-[var(--accent)] shadow-md"
                            : "bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)] border-l-[3px] border-l-transparent shadow-sm"
                        }`}
                      >
                        <div>
                          <div className="flex items-start justify-between gap-2">
                            <div className="flex items-center gap-3">
                              <div
                                className="w-7 h-7 rounded-xl border-0 shadow-sm flex items-center justify-center flex-none"
                                style={{ background: th.colors.grad }}
                              />
                              <div>
                                <span className="font-bold text-white text-[14px] group-hover:text-[var(--accent)] transition-colors">
                                  {th.name}
                                </span>
                                <div className="text-[12.5px] text-[var(--accent)] font-semibold leading-tight mt-0.5">
                                  {tr(th.subtitle)}
                                </div>
                              </div>
                            </div>

                            {isSelected && (
                              <span className="flex items-center justify-center rounded-full bg-[var(--accent)] w-5 h-5 text-[#090a14] shadow-sm flex-none font-bold">
                                <CheckIcon className="w-3.5 h-3.5" />
                              </span>
                            )}
                          </div>

                          <p className="mt-2.5 text-[13px] leading-relaxed text-zinc-200 line-clamp-4 font-normal min-h-[56px]">
                            {tr(th.description)}
                          </p>
                        </div>

                        <div className="mt-3.5 space-y-2 pt-2 border-0 bg-white/[0.03] p-2.5 rounded-xl">
                          <div
                            className="h-1.5 w-full rounded-full shadow-sm"
                            style={{ background: th.colors.grad }}
                          />
                          <div className="flex items-center justify-between pt-0.5">
                            <div className="flex items-center gap-1.5">
                              {th.palette.map((c, i) => (
                                <div
                                  key={i}
                                  className="h-3.5 w-3.5 rounded-full border-0 shadow-sm"
                                  style={{ backgroundColor: c }}
                                  title={c}
                                />
                              ))}
                            </div>
                            <span className="font-mono text-[12.5px] font-bold text-zinc-100">
                              {th.colors.cyan}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* System Tray & Behavior */}
                <div className="settings-group-card">
                  <div
                    className="settings-group-card-header cursor-pointer select-none"
                    onClick={() => onUpdateSettings({ pauseOnMinimizeToTray: !settings.pauseOnMinimizeToTray })}
                  >
                    <div>
                      <div className="settings-group-card-title">{tr("Пауза при сворачивании в трей")}</div>
                      <div className="settings-checkbox-sub">
                        {settings.pauseOnMinimizeToTray
                          ? tr("ВКЛ: при сворачивании в системный трей воспроизведение ставится на паузу.")
                          : tr("ВЫКЛ: при сворачивании видео продолжает играть в фоне (звук слышен) — для музыки и подкастов.")}
                      </div>
                    </div>
                    <label className="ui-switch pointer-events-none flex-none ml-4">
                      <input
                        type="checkbox"
                        checked={!!settings.pauseOnMinimizeToTray}
                        readOnly
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>

                  <div className="pt-3 mt-3 border-0">
                    <div
                      className="settings-group-card-header cursor-pointer select-none"
                      onClick={async () => {
                        const next = !settings.trimRamOnMinimize;
                        onUpdateSettings({ trimRamOnMinimize: next });
                        try {
                          await system.setCinemaTrimRamInTray(next);
                        } catch (e) {
                          console.error("Failed to sync cinema_trim_ram_in_tray", e);
                        }
                      }}
                    >
                      <div>
                        <div className="settings-group-card-title">{tr("Освобождать оперативную память при сворачивании в трей")}</div>
                        <div className="settings-checkbox-sub">
                          {settings.trimRamOnMinimize
                            ? tr("ВКЛ: сжимает неиспользуемую память видеодекодера и кэш кадров при простое в трее (с ~500 МБ до ~30 МБ).")
                            : tr("ВЫКЛ: память остаётся в ОЗУ для мгновенного разворачивания без подгрузки из свопа.")}
                        </div>
                      </div>
                      <label className="ui-switch pointer-events-none flex-none ml-4">
                        <input
                          type="checkbox"
                          checked={!!settings.trimRamOnMinimize}
                          readOnly
                        />
                        <span className="ui-slider-toggle" />
                      </label>
                    </div>
                  </div>

                  <div className="pt-3 mt-3 border-0">
                    <div
                      className="settings-group-card-header cursor-pointer select-none"
                      onClick={async () => {
                        const next = !settings.cinemaSeparateTray;
                        onUpdateSettings({ cinemaSeparateTray: next });
                        try {
                          await system.setCinemaSeparateTray(next);
                        } catch (e) {
                          onShowToast(trf("Не удалось переключить иконку трея: {0}", e));
                        }
                      }}
                    >
                      <div>
                        <div className="settings-group-card-title">{tr("Отдельная иконка Cinema в системном трее")}</div>
                        <div className="settings-checkbox-sub">
                          {tr("Создает независимую иконку Cinema в трее Windows рядом со Студией для быстрого управления окном.")}
                        </div>
                      </div>
                      <label className="ui-switch pointer-events-none flex-none ml-4">
                        <input
                          type="checkbox"
                          checked={!!settings.cinemaSeparateTray}
                          readOnly
                        />
                        <span className="ui-slider-toggle" />
                      </label>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Modal Footer */}
        <div className="settings-modal-footer select-none">
          <div className="settings-auto-save-text">{tr("Настройки сохраняются автоматически при каждом изменении")}</div>
          <AppVersion />
          <button
            onClick={onClose}
            className="settings-done-btn"
          >
            {tr("Готово")}
          </button>
        </div>
      </div>
    </div>,
    (typeof document !== "undefined" && (document.fullscreenElement as HTMLElement)) || document.body
  );
};
