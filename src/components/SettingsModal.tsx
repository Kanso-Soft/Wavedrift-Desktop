import { memo, useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { cacheApi, ffmpegApi, library, player, system, videoApi, type AudioDeviceInfo, type CacheStats, type FfmpegInfo, type FfmpegUpdatePayload } from "../api";
import type { PlayerSnapshot, ScanProgressPayload, Track } from "../types";
import { clearArtCacheAll } from "../lib/artCache";
import { useSettings, DEFAULT_STUDIO_HOTKEYS, formatStudioKeyCode, type StudioCustomHotkeys } from "../lib/settings";
import { APP_LANGUAGE_OPTIONS, getAppLanguage, setAppLanguage , tr, trf, getIntlLocale, useLanguage} from "../lib/i18n";
import { APP_THEMES, APP_THEMES_LIST, applyAppTheme, type AppThemeKey } from "../lib/themes";
import { BG_THEMES } from "./Visualizer";
import { DspManagerView } from "./DspManagerView";
import { getVideoPlaylists } from "../video/videoSettings";
import { exportAllVideoPlaylistsToFile, promptAndImportVideoPlaylists } from "../video/videoPlaylistExport";
import { ReplayGainSettingsPill } from "./ReplayGainPill";
import { AVAILABLE_DSPS, createDspInstance, doesDeviceMatch, resolveAutoProfileForDevice } from "../lib/dsp";
import { appStorage } from "../lib/appStorage";
import { appDialog } from "../lib/appDialog";
import { CheckIcon, CloseIcon, FolderIcon, SlidersIcon } from "./icons";
import { AppVersion } from "./AppVersion";

interface Props {
  open: boolean;
  onClose: () => void;
  folders: string[];
  folderStats?: Record<string, { track_count: number; total_bytes: number }>;
  onAddFolder: () => void;
  onRemoveFolder: (folder: string) => void;
  onRescan: () => void;
  rescanning: boolean;
  onResetLayout?: () => void;
  scan?: ScanProgressPayload | null;
  onExportAllPlaylists?: () => void;
  onImportPlaylists?: () => void;
  initialTab?: TabKey | null;
  onInitialTabConsumed?: () => void;
  activeOutputDevice?: string | null;
  onOutputDeviceChanged?: (deviceName: string | null) => void;
}

export type SettingsTabKey = "audio" | "codecs" | "library" | "playback" | "controls" | "appearance" | "themes" | "dsp" | "plugins" | "storage";
type TabKey = SettingsTabKey;

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return tr("0 Б");
  if (bytes < 1024) return trf("{0} Б", bytes);
  if (bytes < 1024 * 1024) return trf("{0} КБ", (bytes / 1024).toFixed(1));
  if (bytes < 1024 * 1024 * 1024) return trf("{0} МБ", (bytes / (1024 * 1024)).toFixed(1));
  return trf("{0} ГБ", (bytes / (1024 * 1024 * 1024)).toFixed(2));
}

function ActionSpinner({ className = "h-3.5 w-3.5 flex-none animate-spin" }: { className?: string }) {
  useLanguage();
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
    </svg>
  );
}

function VolumeIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  );
}

function CodecsIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="4" y="4" width="16" height="16" rx="2" />
      <rect x="9" y="9" width="6" height="6" />
      <path d="M9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3" />
    </svg>
  );
}

function LibraryIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m16 6 4 14" />
      <path d="M12 6v14" />
      <path d="M8 8v12" />
      <path d="M4 4v16" />
    </svg>
  );
}

function StorageIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="3" width="20" height="7" rx="2" />
      <rect x="2" y="14" width="20" height="7" rx="2" />
      <line x1="6" y1="6.5" x2="6.01" y2="6.5" strokeWidth="3" />
      <line x1="6" y1="17.5" x2="6.01" y2="17.5" strokeWidth="3" />
    </svg>
  );
}

function PlaybackIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <polygon points="10 8 16 12 10 16 10 8" fill="currentColor" stroke="none" />
    </svg>
  );
}

function ControlsIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect width="20" height="16" x="2" y="4" rx="2" />
      <path d="M6 8h.001M10 8h.001M14 8h.001M18 8h.001M8 12h.001M12 12h.001M16 12h.001M7 16h10" />
    </svg>
  );
}

function AppearanceIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect width="7" height="7" x="3" y="3" rx="1" />
      <rect width="7" height="7" x="14" y="3" rx="1" />
      <rect width="7" height="7" x="14" y="14" rx="1" />
      <rect width="7" height="7" x="3" y="14" rx="1" />
    </svg>
  );
}

function ThemesIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
      <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
      <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
      <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
      <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
    </svg>
  );
}

function DspIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="4" y1="21" x2="4" y2="14" />
      <line x1="4" y1="10" x2="4" y2="3" />
      <line x1="12" y1="21" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12" y2="3" />
      <line x1="20" y1="21" x2="20" y2="16" />
      <line x1="20" y1="12" x2="20" y2="3" />
      <line x1="1" y1="14" x2="7" y2="14" />
      <line x1="9" y1="8" x2="15" y2="8" />
      <line x1="17" y1="16" x2="23" y2="16" />
    </svg>
  );
}

function SettingsCogIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function TrashIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="3 6 5 6 21 6" />
      <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

function ImageIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
      <circle cx="8.5" cy="8.5" r="1.5" />
      <polyline points="21 15 16 10 5 21" />
    </svg>
  );
}

function WaveformIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 12h2l3-7 4 14 4-10 3 5 2-2h2" />
    </svg>
  );
}

function GlobeIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <line x1="2" y1="12" x2="22" y2="12" />
      <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
    </svg>
  );
}

function ScaleIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
      <path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
      <path d="M7 21h10" />
      <path d="M12 3v18" />
      <path d="M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2" />
    </svg>
  );
}

function DatabaseIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <ellipse cx="12" cy="5" rx="9" ry="3" />
      <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" />
      <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
    </svg>
  );
}

function InfoIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="16" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12.01" y2="8" />
    </svg>
  );
}

function RefreshIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
    </svg>
  );
}

function HeadphonesIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3" />
    </svg>
  );
}

function PianoIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <line x1="6" y1="5" x2="6" y2="13" />
      <line x1="10" y1="5" x2="10" y2="13" />
      <line x1="14" y1="5" x2="14" y2="13" />
      <line x1="18" y1="5" x2="18" y2="13" />
      <line x1="2" y1="13" x2="22" y2="13" />
    </svg>
  );
}

function VideoIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="2" y="4" width="20" height="16" rx="2.18" ry="2.18" />
      <line x1="7" y1="4" x2="7" y2="20" />
      <line x1="17" y1="4" x2="17" y2="20" />
      <line x1="2" y1="12" x2="22" y2="12" />
      <line x1="2" y1="8" x2="7" y2="8" />
      <line x1="2" y1="16" x2="7" y2="16" />
      <line x1="17" y1="8" x2="22" y2="8" />
      <line x1="17" y1="16" x2="22" y2="16" />
    </svg>
  );
}

function LayoutStudioIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect width="18" height="18" x="3" y="3" rx="2" />
      <line x1="3" y1="9" x2="21" y2="9" />
      <line x1="9" y1="21" x2="9" y2="9" />
    </svg>
  );
}

function LayoutShowcaseIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect width="7" height="7" x="3" y="3" rx="1" />
      <rect width="7" height="7" x="14" y="3" rx="1" />
      <rect width="7" height="7" x="14" y="14" rx="1" />
      <rect width="7" height="7" x="3" y="14" rx="1" />
    </svg>
  );
}

function SearchIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function FolderOpenIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 14 1.45-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.55 6a2 2 0 0 1-1.94 1.5H4a2 2 0 0 1-2-2V5c0-1.1.9-2 2-2h3.93a2 2 0 0 1 1.66.9l.82 1.2a2 2 0 0 0 1.66.9H18a2 2 0 0 1 2 2v2" />
    </svg>
  );
}

function CopyIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function ChevronDownIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function ExportIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="17 8 12 3 7 8" />
      <line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  );
}

function ImportIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

function KeyboardIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect width="20" height="16" x="2" y="4" rx="2" />
      <path d="M6 8h.001M10 8h.001M14 8h.001M18 8h.001M8 12h.001M12 12h.001M16 12h.001M7 16h10" />
    </svg>
  );
}

function ZapIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
    </svg>
  );
}

function ChartIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
    </svg>
  );
}

function LayersIcon({ className = "h-4 w-4 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="12 2 2 7 12 12 22 7 12 2" />
      <polyline points="2 17 12 22 22 17" />
      <polyline points="2 12 12 17 22 12" />
    </svg>
  );
}

interface SettingsToggleProps {
  label: string;
  sub?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  badge?: string;
  className?: string;
}

function SettingsToggle({ label, sub, checked, onChange, badge, className = "" }: SettingsToggleProps) {
  useLanguage();
  return (
    <div
      onClick={() => onChange(!checked)}
      className={`flex items-center justify-between gap-4 py-3.5 px-4 rounded-xl hover:bg-white/[0.04] transition-colors cursor-pointer select-none ${className}`}
    >
      <div className="flex-1 min-w-0 pr-3">
        <div className="flex items-center gap-2 font-semibold text-[14px] text-white tracking-[-0.01em]">
          <span>{label}</span>
          {badge && (
            <span className="studio-badge-accent text-xs font-bold uppercase tracking-wider flex-none">
              {badge}
            </span>
          )}
        </div>
        {sub && <p className="text-[12.5px] text-[#94a3b8] mt-1 leading-normal">{sub}</p>}
      </div>
      <label className="relative inline-flex items-center cursor-pointer flex-none pointer-events-none" onClick={(e) => e.stopPropagation()}>
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => onChange(e.target.checked)}
          className="sr-only peer"
        />
        <div className="w-11 h-6 bg-white/15 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-5 peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-[var(--accent)]" />
      </label>
    </div>
  );
}

function fmtTrackDuration(ms?: number | null): string {
  if (!ms || ms <= 0) return "0:00";
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${rem < 10 ? "0" : ""}${rem}`;
}

const SIDEBAR_TABS: { key: TabKey; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { key: "audio", label: "Звук", icon: VolumeIcon },
  { key: "codecs", label: "Кодеки & FFmpeg", icon: CodecsIcon },
  { key: "library", label: "Медиатека", icon: LibraryIcon },
  { key: "storage", label: "Кэш и память", icon: StorageIcon },
  { key: "playback", label: "Плеер", icon: PlaybackIcon },
  { key: "controls", label: "Управление", icon: ControlsIcon },
  { key: "appearance", label: "Интерфейс", icon: AppearanceIcon },
  { key: "themes", label: "Темы", icon: ThemesIcon },
  { key: "dsp", label: "DSP Менеджер", icon: DspIcon },
];

const ALL_THEME_OPTIONS = [
  { id: "auto", name: "По теме приложения (Автоматически)", subtitle: "Повторяет выбранную тему плеера", icon: "🎭", grad: "linear-gradient(90deg, #2fd8e6, #6d5bf6 55%, #b158f0)" },
  { id: "wavedrift", name: "Wavedrift Cyber (Неон)", subtitle: "Фирменная палитра (Cyan / Violet)", icon: "🌊", grad: "linear-gradient(90deg, #2fd8e6, #6d5bf6 55%, #b158f0)" },
  { id: "tokyo_night", name: "Tokyo Night", subtitle: "Ночной Токио: лазурь, аметист и коралл", icon: "🗼", grad: "linear-gradient(90deg, #7aa2f7, #bb9af7 55%, #f7768e)" },
  { id: "emerald", name: "Изумрудный VFD", subtitle: "Зелёный VFD и нефрит", icon: "🌲", grad: "linear-gradient(90deg, #34d399, #10b981 55%, #059669)" },
  { id: "amber", name: "Тёплый янтарь (Sunset)", subtitle: "Аналоговый янтарь и закатное пламя", icon: "🌅", grad: "linear-gradient(90deg, #fde047, #f59e0b 55%, #ea580c)" },
  { id: "crimson", name: "Crimson Velvet", subtitle: "Глубокий рубиновый бархат и роза", icon: "🍷", grad: "linear-gradient(90deg, #fb7185, #e11d48 55%, #9f1239)" },
  { id: "amethyst", name: "Amethyst Quartz", subtitle: "Фиолетовый аметист и кварц", icon: "🔮", grad: "linear-gradient(90deg, #c084fc, #9333ea 55%, #6b21a8)" },
  { id: "sapphire", name: "Deep Sapphire", subtitle: "Королевский сапфир и кобальт", icon: "💎", grad: "linear-gradient(90deg, #60a5fa, #2563eb 55%, #1d4ed8)" },
  { id: "obsidian", name: "Obsidian Монохром (Хром)", subtitle: "Минималистичный хром и стальной монохром", icon: "🖤", grad: "linear-gradient(90deg, #ffffff, #94a3b8 55%, #475569)" },
  { id: "nordic", name: "Nordic Frost", subtitle: "Скандинавский ледяной циан и платина", icon: "❄️", grad: "linear-gradient(90deg, #67e8f9, #06b6d4 55%, #0e7490)" },
];

const EXCLUDED_VIDEO_EXTS = ["mp4", "m4v", "mkv", "webm", "avi", "mov", "wmv", "flv", "ts", "3gp"];
const EXCLUDED_TRACKER_EXTS = ["mid", "midi", "mod", "s3m", "it", "xm"];
const EXCLUDED_VOICE_EXTS = ["amr", "3gp", "caf"];
const COMMON_TOGGLE_EXTS = ["mp4", "mkv", "avi", "mov", "webm", "wav", "mid", "amr", "flac", "ogg", "opus", "mp3"];

export const SettingsModal = memo(function SettingsModal({
  open,
  onClose,
  folders,
  folderStats,
  onAddFolder,
  onRemoveFolder,
  onRescan,
  rescanning,
  onResetLayout,
  scan,
  onExportAllPlaylists,
  onImportPlaylists,
  initialTab = null,
  onInitialTabConsumed,
  activeOutputDevice = null,
  onOutputDeviceChanged,
}: Props) {
  useLanguage();
  const [activeTab, setActiveTab] = useState<TabKey>("audio");

  useEffect(() => {
    if (open && initialTab) {
      setActiveTab(initialTab);
      onInitialTabConsumed?.();
    }
  }, [open, initialTab, onInitialTabConsumed]);
  const [resetSuccess, setResetSuccess] = useState(false);
  const [settings, updateSettings] = useSettings();
  const [themeDropdownOpen, setThemeDropdownOpen] = useState(false);
  const [devices, setDevices] = useState<AudioDeviceInfo[]>([]);
  const [devicesLoading, setDevicesLoading] = useState(false);
  const [playerSnap, setPlayerSnap] = useState<PlayerSnapshot | null>(null);

  // FFmpeg / Codecs state
  const [ffmpegInfo, setFfmpegInfo] = useState<FfmpegInfo | null>(null);
  const [ffmpegLoading, setFfmpegLoading] = useState(false);
  const [ffmpegUpdating, setFfmpegUpdating] = useState(false);
  const [ffmpegProgress, setFfmpegProgress] = useState<FfmpegUpdatePayload | null>(null);
  const [ffmpegFeedback, setFfmpegFeedback] = useState<string | null>(null);

  // Excluded file extensions state & handlers
  const [newExtInput, setNewExtInput] = useState("");
  const [excludedTracksCount, setExcludedTracksCount] = useState<number | null>(null);
  const [isCleaningExcluded, setIsCleaningExcluded] = useState(false);
  const [excludedCleanFeedback, setExcludedCleanFeedback] = useState<string | null>(null);

  // Windows File Associations state
  const [associationsRegistered, setAssociationsRegistered] = useState<boolean | null>(null);
  const [assocIncludeAudio, setAssocIncludeAudio] = useState<boolean>(() => {
    const saved = appStorage.getItem("wavedrift_assoc_audio");
    return saved !== null ? saved === "true" : true; // default: true (audio only)
  });
  const [assocIncludeVideo, setAssocIncludeVideo] = useState<boolean>(() => {
    const saved = appStorage.getItem("wavedrift_assoc_video");
    return saved !== null ? saved === "true" : false; // default: false
  });
  const [registeringAssoc, setRegisteringAssoc] = useState(false);
  const [assocSuccessMsg, setAssocSuccessMsg] = useState<string | null>(null);

  // Video playlists backup state & handlers
  const [videoPlaylistsCount, setVideoPlaylistsCount] = useState<number>(0);
  const [videoPlaylistFeedback, setVideoPlaylistFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (open && activeTab === "library" && settings.cinemaEnabled) {
      try {
        setVideoPlaylistsCount(getVideoPlaylists().length);
      } catch {}
    }
  }, [open, activeTab, settings.cinemaEnabled]);

  const handleExportVideoPlaylists = useCallback(async () => {
    try {
      const res = await exportAllVideoPlaylistsToFile();
      if (res) {
        setVideoPlaylistFeedback(trf("Экспортировано {0} видеоплейлистов ({1} видео)", res.exportedCount, res.totalItems));
        setTimeout(() => setVideoPlaylistFeedback(null), 4000);
      }
    } catch (e: any) {
      setVideoPlaylistFeedback(trf("Ошибка экспорта: {0}", e?.message || String(e)));
      setTimeout(() => setVideoPlaylistFeedback(null), 4000);
    }
  }, []);

  const handleImportVideoPlaylists = useCallback(async () => {
    try {
      const res = await promptAndImportVideoPlaylists();
      if (res) {
        setVideoPlaylistsCount(getVideoPlaylists().length);
        setVideoPlaylistFeedback(res.message);
        setTimeout(() => setVideoPlaylistFeedback(null), 4000);
      }
    } catch (e: any) {
      setVideoPlaylistFeedback(trf("Ошибка импорта: {0}", e?.message || String(e)));
      setTimeout(() => setVideoPlaylistFeedback(null), 4000);
    }
  }, []);

  // Hotkeys recording & feedback state
  const [recordingHotkey, setRecordingHotkey] = useState<keyof StudioCustomHotkeys | null>(null);
  const [hotkeyFeedback, setHotkeyFeedback] = useState<string | null>(null);

  useEffect(() => {
    if (!recordingHotkey) return;

    const handleRecordKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      // Cancel on Escape
      if (e.key === "Escape") {
        setRecordingHotkey(null);
        return;
      }

      // Reset to default on Backspace / Delete
      if (e.key === "Backspace" || e.key === "Delete") {
        const next = { ...(settings.customHotkeys || {}) };
        delete next[recordingHotkey];
        updateSettings({ customHotkeys: next });
        const desc = tr(DEFAULT_STUDIO_HOTKEYS[recordingHotkey]?.desc || "");
        setRecordingHotkey(null);
        setHotkeyFeedback(trf("Клавиша для «{0}» сброшена по умолчанию", desc));
        setTimeout(() => setHotkeyFeedback(null), 3500);
        return;
      }

      // Ignore pure modifier presses
      if (["Shift", "Control", "Alt", "Meta", "CapsLock", "Tab"].includes(e.key)) {
        return;
      }

      const code = e.code || e.key;
      const next = { ...(settings.customHotkeys || {}), [recordingHotkey]: code };
      updateSettings({ customHotkeys: next });
      const desc = tr(DEFAULT_STUDIO_HOTKEYS[recordingHotkey]?.desc || "");
      setRecordingHotkey(null);
      setHotkeyFeedback(trf("Назначена клавиша [{0}] для «{1}»", formatStudioKeyCode(code), desc));
      setTimeout(() => setHotkeyFeedback(null), 3500);
    };

    window.addEventListener("keydown", handleRecordKey, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleRecordKey, { capture: true });
    };
  }, [recordingHotkey, settings.customHotkeys, updateSettings]);

  const excludedExts = settings.excludedFileExtensions ?? [];

  useEffect(() => {
    if (!open || activeTab !== "library" || excludedExts.length === 0) {
      setExcludedTracksCount(null);
      return;
    }
    let cancelled = false;
    library.countExcludedTracks(excludedExts).then((count) => {
      if (!cancelled) setExcludedTracksCount(count);
    }).catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, activeTab, excludedExts]);

  const handleAddExcludedExt = useCallback((extToAdd?: string) => {
    const raw = (extToAdd ?? newExtInput).trim().toLowerCase().replace(/^\./, "");
    if (!raw) return;
    const parts = raw.split(/[\s,;]+/).map((s) => s.replace(/^\./, "").trim()).filter(Boolean);
    const current = new Set(settings.excludedFileExtensions ?? []);
    let changed = false;
    for (const p of parts) {
      if (!current.has(p)) {
        current.add(p);
        changed = true;
      }
    }
    if (changed) {
      updateSettings({ excludedFileExtensions: Array.from(current).sort() });
    }
    setNewExtInput("");
  }, [newExtInput, settings.excludedFileExtensions, updateSettings]);

  const handleRemoveExcludedExt = useCallback((extToRemove: string) => {
    const next = (settings.excludedFileExtensions ?? []).filter((e) => e !== extToRemove);
    updateSettings({ excludedFileExtensions: next });
  }, [settings.excludedFileExtensions, updateSettings]);

  const handleTogglePresetGroup = useCallback((groupExts: string[]) => {
    const current = new Set(settings.excludedFileExtensions ?? []);
    const allPresent = groupExts.every((e) => current.has(e));
    if (allPresent) {
      const next = (settings.excludedFileExtensions ?? []).filter((e) => !groupExts.includes(e));
      updateSettings({ excludedFileExtensions: next });
    } else {
      for (const e of groupExts) current.add(e);
      updateSettings({ excludedFileExtensions: Array.from(current).sort() });
    }
  }, [settings.excludedFileExtensions, updateSettings]);

  const handleCleanExcludedFromLibrary = useCallback(async () => {
    const exts = settings.excludedFileExtensions ?? [];
    if (exts.length === 0 || isCleaningExcluded) return;
    setIsCleaningExcluded(true);
    setExcludedCleanFeedback(null);
    try {
      const removedCount = await library.removeExcludedTracks(exts);
      setExcludedTracksCount(0);
      setExcludedCleanFeedback(trf("Удалено треков из медиатеки: {0}", removedCount));
    } catch (err) {
      setExcludedCleanFeedback(trf("Ошибка: {0}", String(err)));
    } finally {
      setIsCleaningExcluded(false);
    }
  }, [settings.excludedFileExtensions, isCleaningExcluded]);

  const loadFfmpegInfo = useCallback(() => {
    setFfmpegLoading(true);
    ffmpegApi
      .getInfo()
      .then((info) => {
        setFfmpegInfo(info);
        setFfmpegLoading(false);
      })
      .catch((err) => {
        console.error("Failed to load ffmpeg info:", err);
        setFfmpegLoading(false);
      });
  }, []);

  useEffect(() => {
    if (open && (activeTab === "codecs" || activeTab === "audio")) {
      loadFfmpegInfo();
    }
  }, [open, activeTab, loadFfmpegInfo]);

  useEffect(() => {
    if (open && activeTab === "playback") {
      system
        .getFileAssociationsStatus()
        .then((status) => {
          setAssociationsRegistered(status.audio || status.video);
        })
        .catch(() => {
          system.isAssociationsRegistered().then(setAssociationsRegistered).catch(() => {});
        });
    }
  }, [open, activeTab]);

  const handleRegisterAssociations = useCallback(async () => {
    const effectiveIncludeVideo = settings.cinemaEnabled && assocIncludeVideo;
    if (!assocIncludeAudio && !effectiveIncludeVideo) return;
    setRegisteringAssoc(true);
    setAssocSuccessMsg(null);
    try {
      const ok = await system.registerFileAssociations(assocIncludeAudio, effectiveIncludeVideo);
      if (ok) {
        setAssociationsRegistered(assocIncludeAudio || effectiveIncludeVideo);
        let msg = tr("Ассоциации успешно зарегистрированы в Windows!");
        if (assocIncludeAudio && effectiveIncludeVideo) {
          msg = tr("Ассоциации аудио и видео успешно зарегистрированы в Windows (Wavedrift + Cinema)!");
        } else if (assocIncludeAudio) {
          msg = tr("Ассоциации аудиоформатов успешно зарегистрированы в Windows!");
        } else if (effectiveIncludeVideo) {
          msg = tr("Ассоциации видеоформатов успешно зарегистрированы в Windows (Wavedrift Cinema)!");
        }
        setAssocSuccessMsg(msg);
        setTimeout(() => setAssocSuccessMsg(null), 6000);
      }
    } catch (e) {
      console.error(e);
    } finally {
      setRegisteringAssoc(false);
    }
  }, [assocIncludeAudio, assocIncludeVideo, settings.cinemaEnabled]);

  const handleOpenDefaultApps = useCallback(() => {
    system.openDefaultApps().catch(() => {});
  }, []);

  useEffect(() => {
    if (!open) return;
    const unlistenPromise = listen<FfmpegUpdatePayload>("ffmpeg:update_progress", (event) => {
      setFfmpegProgress(event.payload);
      if (event.payload.status === "done") {
        setFfmpegUpdating(false);
        setFfmpegFeedback(event.payload.message);
        loadFfmpegInfo();
      } else if (event.payload.status === "error") {
        setFfmpegUpdating(false);
        setFfmpegFeedback(tr("Ошибка: ") + event.payload.message);
      }
    });

    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, [open, loadFfmpegInfo]);

  const handleUpdateFfmpeg = async () => {
    try {
      setFfmpegUpdating(true);
      setFfmpegFeedback(null);
      setFfmpegProgress({
        status: "downloading",
        percent: 0,
        message: tr("Инициализация загрузки..."),
      });
      const res = await ffmpegApi.update();
      setFfmpegFeedback(res);
      loadFfmpegInfo();
    } catch (err) {
      console.error("Update ffmpeg error:", err);
      setFfmpegFeedback(trf("Ошибка обновления: {0}", err));
    } finally {
      setFfmpegUpdating(false);
    }
  };

  // Storage / Cache state
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [cacheLoading, setCacheLoading] = useState(false);
  const [clearingScope, setClearingScope] = useState<string | null>(null);
  const [cacheFeedback, setCacheFeedback] = useState<string | null>(null);
  const [hoveredCleanupAction, setHoveredCleanupAction] = useState<string | null>(null);
  const cleanupLeaveTimerRef = useRef<number | null>(null);

  const handleHoverCleanup = useCallback((desc: string | null) => {
    if (cleanupLeaveTimerRef.current) {
      window.clearTimeout(cleanupLeaveTimerRef.current);
      cleanupLeaveTimerRef.current = null;
    }
    if (desc) {
      setHoveredCleanupAction(desc);
    } else {
      cleanupLeaveTimerRef.current = window.setTimeout(() => {
        setHoveredCleanupAction(null);
      }, 180);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (cleanupLeaveTimerRef.current) {
        window.clearTimeout(cleanupLeaveTimerRef.current);
      }
    };
  }, []);
  const [unrootedCount, setUnrootedCount] = useState<number | null>(null);
  const [unrootedTracks, setUnrootedTracks] = useState<Track[] | null>(null);
  const [showUnrootedList, setShowUnrootedList] = useState(false);
  const [loadingUnrootedTracks, setLoadingUnrootedTracks] = useState(false);
  const [unrootedSearch, setUnrootedSearch] = useState("");
  const [removingUnrooted, setRemovingUnrooted] = useState(false);
  const [removingSingleTrackId, setRemovingSingleTrackId] = useState<number | null>(null);
  const [copiedTrackId, setCopiedTrackId] = useState<number | null>(null);

  const loadCacheStats = useCallback(async () => {
    setCacheLoading(true);
    try {
      const stats = await cacheApi.getStats();
      setCacheStats(stats);
    } catch (err) {
      console.error("Failed to load cache stats:", err);
    } finally {
      setCacheLoading(false);
    }
  }, []);

  const loadUnrootedTracksList = useCallback(async () => {
    setLoadingUnrootedTracks(true);
    try {
      const list = await library.getUnrootedTracks();
      setUnrootedTracks(list);
      setUnrootedCount(list.length);
    } catch (err) {
      console.error("Failed to load unrooted tracks list:", err);
    } finally {
      setLoadingUnrootedTracks(false);
    }
  }, []);

  const loadUnrootedCount = useCallback(() => {
    library
      .countUnrootedTracks()
      .then((count) => {
        setUnrootedCount(count);
        if (showUnrootedList) {
          loadUnrootedTracksList();
        }
      })
      .catch((err) => console.error("Failed to count unrooted tracks:", err));
  }, [showUnrootedList, loadUnrootedTracksList]);

  const handleToggleUnrootedList = useCallback(() => {
    setShowUnrootedList((prev) => {
      const next = !prev;
      if (next && unrootedTracks === null) {
        loadUnrootedTracksList();
      }
      return next;
    });
  }, [unrootedTracks, loadUnrootedTracksList]);

  const handleRemoveSingleTrack = async (track: Track) => {
    const trackLabel = trf("{0}{1}", track.artist ? `${track.artist} — ` : "", track.title || tr("Без названия"));
    const ok = await appDialog.confirm({
      title: tr("Удалить из библиотеки"),
      message: trf("Удалить трек \"{0}\" из библиотеки? Сами файлы на диске не тронутся.", trackLabel),
      confirmLabel: tr("Удалить"),
      tone: "danger",
    });
    if (!ok) {
      return;
    }
    try {
      setRemovingSingleTrackId(track.id);
      await library.removeTrack(track.id);
      setUnrootedTracks((prev) => (prev ? prev.filter((t) => t.id !== track.id) : null));
      setUnrootedCount((prev) => Math.max(0, (prev ?? 1) - 1));
      setCacheFeedback(trf("Трек удален из библиотеки: {0}", trackLabel));
      setTimeout(() => setCacheFeedback(null), 4000);
    } catch (err) {
      setCacheFeedback(trf("Ошибка удаления трека: {0}", err));
      setTimeout(() => setCacheFeedback(null), 4000);
    } finally {
      setRemovingSingleTrackId(null);
    }
  };

  const handleCopyTrackPath = async (track: Track) => {
    try {
      await navigator.clipboard.writeText(track.path);
      setCopiedTrackId(track.id);
      setTimeout(() => setCopiedTrackId(null), 2000);
    } catch (e) {
      console.error("Failed to copy path:", e);
    }
  };

  const handleRevealInExplorer = async (track: Track) => {
    try {
      await system.revealPath(track.path);
    } catch {
      try {
        await system.revealInExplorer(track.id);
      } catch (err) {
        console.error("Failed to reveal track:", err);
      }
    }
  };

  const handleRemoveUnrooted = async () => {
    if (unrootedCount === null || unrootedCount === 0) return;
    const ok = await appDialog.confirm({
      title: tr("Удалить треки без папки"),
      message: trf("Удалить {0} треков без привязки к отслеживаемой папке из библиотеки? Сами файлы на диске не тронутся.", unrootedCount),
      confirmLabel: tr("Удалить"),
      tone: "danger",
    });
    if (!ok) {
      return;
    }
    try {
      setRemovingUnrooted(true);
      const removed = await library.removeUnrootedTracks();
      setUnrootedCount(0);
      setUnrootedTracks([]);
      setShowUnrootedList(false);
      setCacheFeedback(trf("Удалено из библиотеки: {0}", removed));
      setTimeout(() => setCacheFeedback(null), 4000);
    } catch (err) {
      setCacheFeedback(trf("Ошибка удаления: {0}", err));
      setTimeout(() => setCacheFeedback(null), 4000);
    } finally {
      setRemovingUnrooted(false);
    }
  };

  useEffect(() => {
    if (open && activeTab === "storage") {
      loadCacheStats();
      loadUnrootedCount();
    }
  }, [open, activeTab, loadCacheStats, loadUnrootedCount]);

  const handleClearCache = async (scope: "all" | "art" | "waveforms" | "webview" | "replaygain" | "video" | "play_stats") => {
    try {
      setClearingScope(scope);
      const prevTotal = cacheStats?.total_bytes ?? 0;
      const newStats = await cacheApi.clear(scope);
      if (scope === "all" || scope === "art") {
        clearArtCacheAll();
      }
      setCacheStats(newStats);
      const freed = Math.max(0, prevTotal - newStats.total_bytes);

      setCacheFeedback(
        freed > 0
          ? trf("Очищено! Освобождено {0}", formatBytes(freed))
          : tr("Кэш успешно очищен")
      );
      setTimeout(() => setCacheFeedback(null), 4000);
    } catch (err) {
      setCacheFeedback(trf("Ошибка очистки: {0}", err));
      setTimeout(() => setCacheFeedback(null), 4000);
    } finally {
      setClearingScope(null);
    }
  };

  useEffect(() => {
    if (!open) return;
    setDevicesLoading(true);
    player
      .listOutputDevices()
      .then((d) => {
        setDevices(d);
        setDevicesLoading(false);
      })
      .catch((err) => {
        console.error("Failed to list output devices:", err);
        setDevicesLoading(false);
      });

    const unlistenPromise = listen("player:device_changed", () => {
      player.listOutputDevices().then(setDevices).catch(() => {});
    });

    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, [open]);

  useEffect(() => {
    if (!open || activeTab !== "audio") return;
    player.snapshot().then(setPlayerSnap).catch(() => {});
    const interval = setInterval(() => {
      player.snapshot().then(setPlayerSnap).catch(() => {});
      player.listOutputDevices().then(setDevices).catch(() => {});
    }, 1000);
    return () => clearInterval(interval);
  }, [open, activeTab]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && open && !e.defaultPrevented) {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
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
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ color: "var(--accent)" }}>
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
            <span>{tr("Настройки")}</span>
            <span className="settings-modal-title-sub">Wavedrift Preferences</span>
            {(scan || rescanning) && (
              <span className="font-mono text-xs text-[var(--cyan)] font-medium flex items-center gap-1.5 ml-2 px-2.5 py-0.5 rounded-full bg-[var(--cyan)]/15 border-0 shadow-sm animate-pulse">
                <ActionSpinner className="h-3.5 w-3.5 flex-none" />
                <span>
                  {scan
                    ? scan.total === 0
                      ? tr("Сканирование…")
                      : trf("{0} {1}/{2}…", scan.phase === "reconciling" ? tr("Проверка") : scan.phase === "rescanning" ? tr("Обновить") : scan.phase === "art" ? tr("Обложки") : tr("Импорт"), scan.done, scan.total)
                    : tr("Подготовка к сканированию…")}
                </span>
              </span>
            )}
            <ReplayGainSettingsPill scanActive={Boolean(scan)} rescanning={rescanning} />
          </div>
          <button
            onClick={onClose}
            className="settings-modal-close-btn"
            title={tr("Закрыть (Esc)")}
          >
            <CloseIcon className="h-4 w-4" />
          </button>
        </div>

        {/* Drawer Body Grid */}
        <div className="settings-modal-body">
          {/* Sidebar */}
          <nav className="settings-modal-sidebar select-none">
            {SIDEBAR_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.key || (tab.key === "dsp" && activeTab === "plugins");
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

          {/* Tab Content */}
          <div className="settings-modal-content [scrollbar-gutter:stable] text-[13.5px] text-[var(--text-primary)]">
            {/* 1. ЗВУК */}
            {activeTab === "audio" && (
              <div className="space-y-5">
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Устройство вывода (Output Device)")}</div>
                      <div className="settings-checkbox-sub">{tr("Выберите физическое звуковое устройство или ЦАП для воспроизведения.")}</div>
                    </div>
                  </div>

                  {devicesLoading ? (
                    <div className="font-mono text-xs text-[var(--text-faint)]">{tr("Опрос звуковых интерфейсов…")}</div>
                  ) : (
                    <select
                      value={settings.audioDeviceId ?? ""}
                      onChange={async (e) => {
                        const val = e.target.value === "" ? null : e.target.value;
                        const defaultDev = devices.find((d) => d.is_default)?.name ?? null;
                        const matchedDev = val
                          ? devices.find((d) => d.id === val || doesDeviceMatch(val, d.name))?.name ?? val
                          : defaultDev;

                        const switched = resolveAutoProfileForDevice({
                          activeOutputDevice: matchedDev,
                          profiles: settings.dspCustomPresets ?? [],
                          currentProfileId: settings.activeDspProfileId ?? null,
                          fallbackProfileId: settings.fallbackDspProfileId ?? null,
                          autoSwitchEnabled: settings.autoSwitchDspProfileByDevice !== false,
                        });

                        const nextRawChain = switched ? switched.nextChain : (settings.dspChain ?? []);
                        const nextActiveId = switched ? switched.nextProfileId : (settings.activeDspProfileId ?? null);
                        const nextFallbackId = switched ? switched.nextFallbackProfileId : (settings.fallbackDspProfileId ?? null);

                        updateSettings({
                          audioDeviceId: val,
                          ...(switched
                            ? {
                                activeDspProfileId: switched.nextProfileId,
                                dspChain: switched.nextChain,
                                fallbackDspProfileId: switched.nextFallbackProfileId,
                              }
                            : {}),
                        });

                        // Queue new DSP routing synchronously BEFORE switching hardware endpoint
                        await player
                          .setDspRouting(
                            {
                              masterEnabled: Boolean(settings.dspMasterEnabled),
                              rawChain: nextRawChain,
                              profiles: (settings.dspCustomPresets ?? []).map((p) => ({
                                id: p.id,
                                targetDevice: p.targetDevice ?? null,
                                chain: p.chain ?? [],
                              })),
                              activeProfileId: nextActiveId,
                              fallbackProfileId: nextFallbackId,
                              autoSwitchByDevice: settings.autoSwitchDspProfileByDevice !== false,
                            },
                            true,
                          )
                          .catch(() => {});

                        player.setOutputDevice(val).catch(() => {});
                        onOutputDeviceChanged?.(matchedDev);
                      }}
                      className="ui-select w-full h-[36px]"
                    >
                      <option value="">
                        {tr("По умолчанию (Системное устройство Windows)")}
                        {devices.find((d) => d.is_default) ? trf(" [Сейчас: {0}]", devices.find((d) => d.is_default)?.name) : ""}
                      </option>
                      {devices.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name} {d.is_default ? tr("(По умолчанию)") : ""}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Размер буфера воспроизведения (Buffer Size)")}</div>
                      <div className="settings-checkbox-sub">{tr("Быстрый движок: громкость, пауза и перемотка срабатывают за &lt;25 мс, а буфер в ОЗУ убирает заикания под нагрузкой.")}</div>
                    </div>
                  </div>
                  <div className="studio-segmented-track">
                    {[500, 1000, 1500, 2000, 2500].map((ms) => (
                      <button
                        key={ms}
                        onClick={() => updateSettings({ bufferSizeMs: ms })}
                        title={
                          ms === 500
                            ? tr("500 ms (0.5 с) — быстрый отклик для настройки эквалайзера и DSP")
                            : ms === 1000
                            ? tr("1000 ms (1.0 с) — стандартный надежный буфер")
                            : ms === 1500
                            ? tr("1500 ms (1.5 с) — по умолчанию: оптимальный баланс стабильности и защиты от заиканий")
                            : ms === 2000
                            ? tr("2000 ms (2.0 с) — повышенная защита при высокой нагрузке на систему")
                            : tr("2500 ms (2.5 с) — максимальная буферизация для медленных HDD и сетевых дисков")
                        }
                        className={`studio-segmented-item ${settings.bufferSizeMs === ms ? "active" : ""}`}
                      >
                        {ms} ms
                      </button>
                    ))}
                  </div>
                </div>

                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div className="settings-group-card-title">{tr("Параметры аудиопотока")}</div>
                  </div>
                  <div className="settings-card-group">
                  <div
                    className="settings-row-item cursor-pointer select-none"
                    onClick={() => updateSettings({ fadeOnPauseMs: settings.fadeOnPauseMs > 0 ? 0 : 75 })}
                  >
                    <div className="settings-row-info">
                      <div className="settings-row-label">{tr("Мягкое затухание (Soft Fade 75ms)")}</div>
                      <div className="settings-row-sub">{tr("Устраняет щелчки и треск в наушниках при нажатии паузы, остановки и возобновлении трека.")}</div>
                    </div>
                    <label className="ui-switch pointer-events-none">
                      <input
                        type="checkbox"
                        checked={settings.fadeOnPauseMs > 0}
                        readOnly
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>

                  <div className="settings-row-item vertical">
                    <div
                      className="flex items-center justify-between w-full cursor-pointer select-none"
                      onClick={() => {
                        const checked = !settings.wasapiExclusive;
                        updateSettings({ wasapiExclusive: checked });
                        player.setWasapiExclusive(checked);
                        setTimeout(() => {
                          player.snapshot().then(setPlayerSnap).catch(() => {});
                        }, 120);
                      }}
                    >
                      <div className="settings-row-info">
                        <div className="settings-row-label">
                          <span>{tr("Прямой монопольный доступ (WASAPI Exclusive)")}</span>
                          <span className="studio-badge-accent ml-2 text-[12px] font-semibold">Bit-Perfect Direct DAC</span>
                        </div>
                        <div className="settings-row-sub">{tr("Прямой вывод на ЦАП мимо микшера Windows (Audio Engine / APO) и лимитера. Bit-Perfect передача, Event-Driven режим и TPDF-дизеринг.")}</div>
                      </div>
                      <label className="ui-switch flex-none ml-3 pointer-events-none">
                        <input
                          type="checkbox"
                          checked={!!settings.wasapiExclusive}
                          readOnly
                        />
                        <span className="ui-slider-toggle" />
                      </label>
                    </div>

                    {settings.wasapiExclusive && (
                      <div className="w-full mt-2.5 rounded-xl bg-[var(--bg-surface-hover)] border-l-[3px] border-l-[var(--accent)] p-3.5 text-[13px] flex items-center justify-between shadow-sm">
                        <span className="text-white/70 font-medium">{tr("Аппаратный статус:")}</span>
                        {playerSnap?.is_exclusive ? (
                          <span className="font-mono text-emerald-400 font-bold flex items-center gap-1.5">
                            <span className="w-[7px] h-[7px] rounded-full bg-emerald-400 inline-block animate-pulse" />
                            {tr("EXCLUSIVE АКТИВЕН (")}{playerSnap.exclusive_status}) • {playerSnap.output_sample_rate} Hz
                          </span>
                        ) : playerSnap?.exclusive_status?.includes("fallback") ? (
                          <span className="font-mono text-amber-400 font-bold flex items-center gap-1.5">
                            <span className="w-[7px] h-[7px] rounded-full bg-amber-400 inline-block" />
                            {tr("FALLBACK В SHARED (устройство занято другим процессом)")}
                          </span>
                        ) : (
                          <span className="font-mono text-white/50 flex items-center gap-1.5">
                            <span className="w-[7px] h-[7px] rounded-full bg-gray-500 inline-block" />
                            {tr("Подключение прямого вывода…")}
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="settings-row-item vertical">
                    <div className="flex items-center justify-between w-full gap-3">
                      <div className="settings-row-info">
                        <div className="settings-row-label">
                          <span>{tr("Защита выхода от клиппинга (Output Safety)")}</span>
                          <span className="studio-badge-accent ml-2 text-[12px] font-semibold">
                            {(settings.outputLimiterMode ?? "off") === "off"
                              ? tr("Без лимитера")
                              : settings.outputLimiterMode === "soft_clip"
                              ? "Soft Clip"
                              : "Lookahead"}
                          </span>
                        </div>
                        <div className="settings-row-sub">
                          {(settings.outputLimiterMode ?? "off") === "off"
                            ? tr("В общем режиме сигнал в формате 32-bit float идёт напрямую в микшер Windows. В эксклюзивном режиме отсчёты до 0 dBFS сохраняются без изменений.")
                            : settings.outputLimiterMode === "soft_clip"
                            ? tr("Мягко закругляет только пики выше 0 dBFS без снижения общей громкости (без пампа). Всё ≤ 0 dBFS проходит 100% bit-exact.")
                            : tr("Упреждающий лимитер сглаживает пики при сильном усилении в эквалайзере. Сигнал до 0 dBFS проходит без изменений.")}
                        </div>
                      </div>
                    </div>

                    <div className="grid grid-cols-3 gap-2 w-full mt-2.5">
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
                            onClick={() => {
                              updateSettings({ outputLimiterMode: opt.key });
                              player.setOutputLimiterMode(opt.key).catch(() => {});
                            }}
                            className={`min-h-[36px] rounded-xl px-3 py-1.5 text-[12.5px] font-semibold transition-all cursor-pointer ${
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

                  <div
                    className="settings-row-item cursor-pointer select-none"
                    onClick={() => updateSettings({ highPriorityAudio: !settings.highPriorityAudio })}
                  >
                    <div className="settings-row-info">
                      <div className="settings-row-label">{tr("Повышенный приоритет аудиопотока (MMCSS)")}</div>
                      <div className="settings-row-sub">{tr("Снижает треск/заикания звука при фоновой нагрузке на CPU (компиляция шейдеров, антивирус, сборка проекта).")}</div>
                    </div>
                    <label className="ui-switch pointer-events-none">
                      <input
                        type="checkbox"
                        checked={settings.highPriorityAudio}
                        readOnly
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>

                  <div className="settings-row-item">
                    <div className="settings-row-info">
                      <div className="settings-row-label flex items-center gap-2">
                        <CodecsIcon className="h-4 w-4 text-[var(--cyan)] flex-none" />
                        <span>{tr("Встроенный декодер FFmpeg")}</span>
                        {ffmpegInfo?.location_type === "bundled" && (
                          <span className="studio-badge-accent text-[12px] font-bold">{tr("Встроен")}</span>
                        )}
                        {ffmpegInfo?.location_type === "app_data" && (
                          <span className="studio-badge-accent text-[12px] font-bold">{tr("Обновлён")}</span>
                        )}
                      </div>
                      <div className="settings-row-sub">{ffmpegInfo?.version ?? tr("Проверка FFmpeg...")}</div>
                    </div>
                    <button
                      onClick={() => setActiveTab("codecs")}
                      className="cleanup-action-btn flex-none"
                    >
                      {tr("Форматы и обновление →")}
                    </button>
                  </div>
                </div>
                </div>
              </div>
            )}

            {/* КОДЕКИ И FFMPEG */}
            {activeTab === "codecs" && (
              <div className="space-y-5">
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Аудиокодеки и встроенный FFmpeg")}</div>
                      <div className="settings-checkbox-sub">{tr("Гибридная архитектура: быстрый Rust Symphonia (FLAC, MP3, WAV, AAC, ALAC) и встроенный FFmpeg для 100% форматов.")}</div>
                    </div>
                    <button
                      onClick={loadFfmpegInfo}
                      disabled={ffmpegLoading}
                      className="refresh-pill-btn"
                    >
                      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className={ffmpegLoading ? "animate-spin" : ""}>
                        <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
                      </svg>
                      <span>{ffmpegLoading ? tr("Проверка…") : tr("Обновить статус")}</span>
                    </button>
                  </div>

                  <div className="storage-meter-box">
                    <div className="flex items-center gap-3">
                      <span className="text-[var(--accent)] flex-none p-2 rounded-lg bg-[var(--accent)]/10">
                        <SettingsCogIcon className="h-5 w-5" />
                      </span>
                      <div>
                        <div className="text-[14px] font-bold text-white">{tr("Статус библиотеки FFmpeg")}</div>
                        <div className="text-[13px] font-mono text-[var(--accent)] mt-0.5">
                          {ffmpegLoading ? tr("Определение версии...") : (ffmpegInfo?.version ?? tr("Не обнаружен"))}
                        </div>
                      </div>
                    </div>

                    {ffmpegInfo?.path && (
                      <div className="text-[12.5px] font-mono text-[#94a3b8] pt-2 mt-1 truncate" title={ffmpegInfo.path}>
                        {tr("Путь:")} {ffmpegInfo.path}
                      </div>
                    )}
                  </div>
                </div>

                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Обновление библиотеки FFmpeg")}</div>
                      <div className="settings-checkbox-sub">{tr("В один клик скачать свежую сборку FFmpeg с официального сайта Gyan.dev essentials во внутреннее хранилище приложения.")}</div>
                    </div>
                  </div>

                  <div className="settings-row-item">
                    <div className="settings-row-info">
                      <div className="settings-row-label">{tr("Официальный релиз Gyan.dev")}</div>
                      <div className="settings-row-sub">{tr("Пакет ffmpeg-release-essentials.zip (~106 МБ)")}</div>
                    </div>
                    <button
                      onClick={handleUpdateFfmpeg}
                      disabled={ffmpegUpdating}
                      className="cleanup-action-btn flex-none border-0"
                      style={{
                        background: "color-mix(in srgb, var(--accent) 14%, transparent)",
                        color: "var(--accent)",
                        fontWeight: 700,
                        border: "none",
                      }}
                    >
                      {ffmpegUpdating ? (
                        <>
                          <ActionSpinner className="h-3.5 w-3.5 animate-spin" />
                          <span>{ffmpegProgress ? trf("Загрузка: {0}%", Math.round(ffmpegProgress.percent)) : tr("Установка...")}</span>
                        </>
                      ) : (
                        <>
                          <ImportIcon className="h-3.5 w-3.5" />
                          <span>{tr("Обновить FFmpeg")}</span>
                        </>
                      )}
                    </button>
                  </div>

                  {ffmpegFeedback && !ffmpegUpdating && (
                    <div className={`rounded-lg p-2.5 text-xs font-medium border-0 ${
                      !ffmpegFeedback.startsWith("Ошибка") &&
                      !ffmpegFeedback.startsWith("Помилка") &&
                      !ffmpegFeedback.startsWith("Error")
                        ? "bg-emerald-500/15 text-emerald-300"
                        : "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] text-[var(--accent)]"
                    }`}>
                      {ffmpegFeedback}
                    </div>
                  )}
                </div>

                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div className="settings-group-card-title">{tr("Поддерживаемые медиаформаты (24 формата)")}</div>
                  </div>
                  <div className="codecs-format-grid">
                    <span className="codec-pill hires">FLAC (24/192)</span>
                    <span className="codec-pill hires">ALAC</span>
                    <span className="codec-pill hires">WAV</span>
                    <span className="codec-pill hires">AIFF</span>
                    <span className="codec-pill hires">APE</span>
                    <span className="codec-pill hires">WavPack</span>
                    <span className="codec-pill hires">TTA</span>
                    <span className="codec-pill">MP3</span>
                    <span className="codec-pill">AAC</span>
                    <span className="codec-pill">M4A</span>
                    <span className="codec-pill">OGG Vorbis</span>
                    <span className="codec-pill">OPUS</span>
                    <span className="codec-pill">WMA</span>
                    <span className="codec-pill">Musepack</span>
                    <span className="codec-pill cinema">AC3 5.1</span>
                    <span className="codec-pill cinema">DTS</span>
                    <span className="codec-pill cinema">MP4 Video</span>
                    <span className="codec-pill cinema">MKV Video</span>
                    <span className="codec-pill cinema">WEBM</span>
                    <span className="codec-pill cinema">AVI</span>
                    <span className="codec-pill">MOD Tracker</span>
                    <span className="codec-pill">S3M</span>
                    <span className="codec-pill">XM</span>
                    <span className="codec-pill">IT</span>
                  </div>
                </div>
              </div>
            )}

            {/* 2. МЕДИАТЕКА */}
            {activeTab === "library" && (
              <div className="space-y-5">
                {/* Отслеживаемые директории */}
                <div className="settings-group-card">
                  <div className="settings-group-card-header flex items-center justify-between gap-4">
                    <div className="min-w-0 flex-1">
                      <div className="settings-group-card-title">{tr("Папки с музыкой")}</div>
                      <div className="settings-checkbox-sub">{tr("Папки, в которых плеер автоматически находит и индексирует аудиофайлы.")}</div>
                    </div>
                    <div className="flex items-center gap-2.5 flex-shrink-0">
                      <button
                        onClick={onAddFolder}
                        className="h-9 min-w-[172px] px-4 rounded-xl border-0 shadow-sm bg-[var(--cyan)] text-[12.5px] font-bold text-black hover:brightness-110 active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap flex-shrink-0 select-none"
                      >
                        <FolderOpenIcon className="h-4 w-4 flex-none" />
                        <span className="leading-none">{tr("Добавить папку")}</span>
                      </button>
                      <button
                        onClick={onRescan}
                        disabled={rescanning || Boolean(scan) || folders.length === 0}
                        className="h-9 min-w-[172px] px-4 rounded-xl border border-white/10 shadow-sm bg-white/10 text-[12.5px] font-bold text-white hover:bg-white/15 hover:border-white/20 active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap flex-shrink-0 select-none"
                      >
                        <RefreshIcon className={`h-4 w-4 flex-none ${rescanning || Boolean(scan) ? "animate-spin" : ""}`} />
                        <span className="leading-none">
                          {rescanning || Boolean(scan)
                            ? scan
                              ? trf("Сканирование ({0}/{1})…", scan.done, scan.total)
                              : tr("Сканирование…")
                            : tr("Пересканировать всё")}
                        </span>
                      </button>
                    </div>
                  </div>

                  {folders.length === 0 ? (
                    <div className="rounded-2xl border-0 p-8 text-center text-[13.5px] text-white/70 bg-white/[0.02] shadow-inner font-medium">
                      {tr("Нет добавленных папок для автосканирования")}
                    </div>
                  ) : (
                    <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                      {folders.map((f) => {
                        const parts = f.replace(/\\/g, "/").split("/").filter(Boolean);
                        const name = parts[parts.length - 1] || f;
                        const stat = folderStats?.[f];
                        return (
                          <div
                            key={f}
                            className="flex items-center justify-between rounded-xl border-0 bg-[var(--bg-well)] px-4 py-3 hover:bg-[var(--bg-surface-elevated)] transition-all shadow-sm"
                          >
                            <div className="flex items-center gap-3.5 min-w-0 mr-3">
                              <div className="w-8 h-8 rounded-lg bg-[var(--accent)]/15 flex items-center justify-center text-[var(--accent)] flex-none">
                                <FolderIcon className="w-4.5 h-4.5" />
                              </div>
                              <div className="min-w-0">
                                <div className="text-[14px] font-semibold text-white truncate">{name}</div>
                                <div className="text-[12.5px] text-white/70 font-mono truncate mt-0.5" title={f}>{f}</div>
                              </div>
                            </div>
                            <div className="flex items-center gap-2.5 flex-none">
                              {stat && (
                                <span className="text-[12px] font-mono text-[var(--accent)] px-3 py-1 bg-[var(--accent)]/15 rounded-lg whitespace-nowrap font-bold">
                                  {stat.track_count.toLocaleString(getIntlLocale())} {tr("треков (")}{formatBytes(stat.total_bytes)})
                                </span>
                              )}
                              <button
                                onClick={() => onRemoveFolder(f)}
                                title={tr("Удалить из отслеживаемых")}
                                className="flex h-8 w-8 flex-none items-center justify-center rounded-lg text-white/60 hover:bg-[var(--accent)]/15 hover:text-[var(--accent)] transition-colors cursor-pointer"
                              >
                                <CloseIcon className="h-4 w-4" />
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Параметры сканирования файлов */}
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Параметры сканирования файлов")}</div>
                      <div className="settings-checkbox-sub">{tr("Настройка правил обхода каталогов и слежения за перемещениями файлов.")}</div>
                    </div>
                  </div>

                  <div className="divide-y divide-white/5 -mx-1">
                    <SettingsToggle
                      label={tr("Игнорировать скрытые файлы и папки")}
                      sub={tr("Не сканировать служебные каталоги (начинающиеся с точки: .sync, .git или помеченные как скрытые в Windows).")}
                      checked={settings.ignoreHiddenFiles}
                      onChange={(checked) => updateSettings({ ignoreHiddenFiles: checked })}
                    />
                    <SettingsToggle
                      label={tr("Сканировать подпапки (вложенные каталоги)")}
                      sub={tr("По умолчанию включено. Снимите флажок, чтобы исключить подпапки из просчёта скана и считывать только файлы верхнего уровня.")}
                      checked={settings.scanSubfolders ?? true}
                      onChange={(checked) => updateSettings({ scanSubfolders: checked })}
                    />
                    <SettingsToggle
                      label={tr("Умное отслеживание перемещённых файлов в плейлистах")}
                      sub={tr("По умолчанию включено. Автоматически восстанавливать треки в плейлистах при перемещении файлов в другие папки или их переименовании на диске. Ручные плейлисты защищены от случайного удаления папок в любом режиме.")}
                      checked={settings.smartPlaylistTracking ?? true}
                      onChange={(checked) => updateSettings({ smartPlaylistTracking: checked })}
                    />
                    <SettingsToggle
                      label={tr("Выравнивание громкости (ReplayGain 2.0)")}
                      sub={tr("Нормализация громкости треков по стандарту EBU R128. При отключении полностью выключает ReplayGain из активного списка DSP-эффектов и останавливает фоновое сканирование медиатеки.")}
                      checked={
                        (settings.dspChain ?? []).some(
                          (item) => item.dspType === "replaygain" && item.enabled
                        )
                      }
                      onChange={(checked) => {
                        let nextChain = [...(settings.dspChain ?? [])];
                        const hasRg = nextChain.some((item) => item.dspType === "replaygain");
                        if (checked) {
                          if (hasRg) {
                            nextChain = nextChain.map((item) =>
                              item.dspType === "replaygain" ? { ...item, enabled: true } : item
                            );
                          } else {
                            const def = AVAILABLE_DSPS.find((d) => d.type === "replaygain");
                            if (def) {
                              nextChain.push(createDspInstance(def));
                            }
                          }
                          updateSettings({
                            dspChain: nextChain,
                            autoScanReplayGain: true,
                          });
                          system.setAutoScanReplayGain(true).catch(() => {});
                        } else {
                          nextChain = nextChain.map((item) =>
                            item.dspType === "replaygain" ? { ...item, enabled: false } : item
                          );
                          updateSettings({
                            dspChain: nextChain,
                            autoScanReplayGain: false,
                          });
                          system.setAutoScanReplayGain(false).catch(() => {});
                        }
                      }}
                    />
                    {(settings.dspChain ?? []).some(
                      (item) => item.dspType === "replaygain" && item.enabled
                    ) && (
                      <SettingsToggle
                        label={tr("Автоматический фоновый расчет ReplayGain")}
                        sub={tr("Фоновое сканирование медиатеки при запуске и добавлении треков. Если выключено, ReplayGain применяется только для уже просканированных треков (или при запуске ручного перескана в настройках DSP).")}
                        checked={settings.autoScanReplayGain ?? false}
                        onChange={(checked) => {
                          updateSettings({ autoScanReplayGain: checked });
                          system.setAutoScanReplayGain(checked).catch(() => {});
                        }}
                      />
                    )}
                    <SettingsToggle
                      label={tr("Предварительный расчет формы волны (спектра)")}
                      sub={tr("Фоновое сканирование медиатеки для предварительного расчета формы волны и спектрограммы всех треков. При отключении спектр рассчитывается только для активной очереди воспроизведения (на 10 треков вперед) и текущего трека без нагрузки на диск.")}
                      checked={settings.preScanWaveforms ?? false}
                      onChange={(checked) => {
                        updateSettings({ preScanWaveforms: checked });
                        system.setAutoScanWaveforms(checked).catch(() => {});
                      }}
                    />
                  </div>
                </div>

                {/* Резервное копирование и экспорт плейлистов */}
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Резервное копирование и экспорт плейлистов")}</div>
                      <div className="settings-checkbox-sub">{tr("Сохранение и перенос структуры списков воспроизведения в JSON формат.")}</div>
                    </div>
                  </div>

                  <div className="divide-y divide-white/5 -mx-1">
                    <div className="flex items-center justify-between gap-4 py-3.5 px-3.5 rounded-xl hover:bg-white/[0.02] transition-colors">
                      <div className="min-w-0 pr-2">
                        <div className="font-semibold text-[13.5px] text-white">{tr("Плейлисты Студии (Аудио)")}</div>
                        <p className="text-[13px] text-[var(--text-secondary)] mt-1 leading-relaxed">
                          {tr("Экспорт всех запомненных аудиоплейлистов в JSON или импорт с автоматическим поиском файлов и бесконфликтным слиянием.")}
                        </p>
                      </div>
                      <div className="flex items-center gap-2.5 flex-shrink-0">
                        {onImportPlaylists && (
                          <button
                            type="button"
                            onClick={onImportPlaylists}
                            className="h-9 min-w-[172px] px-4 rounded-xl border-0 shadow-sm bg-[var(--cyan)] text-[12.5px] font-bold text-black hover:brightness-110 active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap flex-shrink-0 select-none"
                          >
                            <ImportIcon className="h-4 w-4 flex-none" />
                            <span className="leading-none">{tr("Импортировать…")}</span>
                          </button>
                        )}
                        {onExportAllPlaylists && (
                          <button
                            type="button"
                            onClick={onExportAllPlaylists}
                            className="h-9 min-w-[172px] px-4 rounded-xl border border-white/10 shadow-sm bg-white/10 text-[12.5px] font-bold text-white hover:bg-white/15 hover:border-white/20 active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap flex-shrink-0 select-none"
                          >
                            <ExportIcon className="h-4 w-4 flex-none opacity-80" />
                            <span className="leading-none">{tr("Экспорт")}</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {settings.cinemaEnabled && (
                      <div className="flex items-center justify-between gap-4 py-3.5 px-3.5 rounded-xl hover:bg-white/[0.02] transition-colors">
                        <div className="min-w-0 pr-2">
                          <div className="font-semibold text-[13.5px] text-white flex items-center gap-2">
                            <span>{tr("Плейлисты Cinema (Видео)")}</span>
                            {videoPlaylistsCount > 0 && (
                              <span className="studio-badge-accent font-mono text-xs">
                                {videoPlaylistsCount}
                              </span>
                            )}
                          </div>
                          <p className="text-[13px] text-[var(--text-secondary)] mt-1 leading-relaxed">
                            {tr("Экспорт всех созданных видеоплейлистов Wavedrift Cinema в JSON или импорт с бесконфликтным добавлением.")}
                          </p>
                          {videoPlaylistFeedback && (
                            <div className="text-[12.5px] text-[var(--accent)] font-mono mt-1">
                              {videoPlaylistFeedback}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2.5 flex-shrink-0">
                          <button
                            type="button"
                            onClick={handleImportVideoPlaylists}
                            className="h-9 min-w-[172px] px-4 rounded-xl border-0 shadow-sm bg-[var(--cyan)] text-[12.5px] font-bold text-black hover:brightness-110 active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap flex-shrink-0 select-none"
                          >
                            <ImportIcon className="h-4 w-4 flex-none" />
                            <span className="leading-none">{tr("Импортировать…")}</span>
                          </button>
                          <button
                            type="button"
                            onClick={handleExportVideoPlaylists}
                            className="h-9 min-w-[172px] px-4 rounded-xl border border-white/10 shadow-sm bg-white/10 text-[12.5px] font-bold text-white hover:bg-white/15 hover:border-white/20 active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap flex-shrink-0 select-none"
                          >
                            <ExportIcon className="h-4 w-4 flex-none opacity-80" />
                            <span className="leading-none">{tr("Экспорт")}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Исключение типов файлов */}
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Исключение типов файлов из сканирования")}</div>
                      <div className="settings-checkbox-sub">{tr("Файлы с указанными расширениями будут полностью пропускаться при сканировании папок, импорте и фоновом авто-отслеживании.")}</div>
                    </div>
                    {excludedExts.length > 0 && (
                      <button
                        type="button"
                        onClick={() => updateSettings({ excludedFileExtensions: [] })}
                        className="text-[13px] font-semibold text-[var(--text-muted)] hover:text-[var(--accent)] hover:bg-[var(--accent)]/10 px-2.5 py-1 rounded-lg transition-colors flex-none cursor-pointer"
                        title={tr("Очистить весь список исключений")}
                      >
                        {tr("Сбросить все")}
                      </button>
                    )}
                  </div>

                  <div className="space-y-3">
                    {/* Active Excluded Chips */}
                    <div className="flex flex-wrap gap-1.5 min-h-[42px] p-3 rounded-xl bg-[var(--bg-well)] border-0 items-center">
                      {excludedExts.length === 0 ? (
                        <span className="text-[13.5px] text-[var(--text-secondary)]">
                          {tr("Нет исключений (сканируются все поддерживаемые аудио и видео форматы)")}
                        </span>
                      ) : (
                        excludedExts.map((ext) => (
                          <span
                            key={ext}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)]/20 border-0 px-3 py-1 text-[13px] text-[var(--accent)] font-mono font-semibold shadow-sm"
                          >
                            <span>.{ext}</span>
                            <button
                              type="button"
                              onClick={() => handleRemoveExcludedExt(ext)}
                              className="text-[var(--accent)] hover:text-white ml-1 leading-none cursor-pointer inline-flex items-center"
                              title={trf("Удалить .{0} из исключений", ext)}
                            >
                              <CloseIcon className="h-3 w-3" />
                            </button>
                          </span>
                        ))
                      )}
                    </div>

                    {/* Input */}
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={newExtInput}
                        onChange={(e) => setNewExtInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault();
                            handleAddExcludedExt();
                          }
                        }}
                        placeholder={tr("Добавить расширение (например: mp4, mkv, wav)...")}
                        className="flex-1 rounded-xl border-0 bg-[var(--bg-well)] px-4 py-2.5 text-[13.5px] text-white placeholder-[var(--text-muted)] outline-none focus:ring-1 focus:ring-[var(--accent)] font-mono transition-colors shadow-inner"
                      />
                      <button
                        type="button"
                        onClick={() => handleAddExcludedExt()}
                        disabled={!newExtInput.trim()}
                        className="rounded-xl border-0 bg-[var(--accent)] hover:brightness-110 active:scale-[0.98] text-[#0b0f19] px-4 py-2.5 text-[13.5px] font-bold disabled:opacity-40 disabled:pointer-events-none transition-all cursor-pointer shadow-md"
                      >
                        {tr("+ Добавить")}
                      </button>
                    </div>

                    {/* Presets */}
                    <div className="space-y-2 pt-1">
                      <div className="text-[13px] font-semibold text-[var(--text-secondary)]">{tr("Быстрые пресеты:")}</div>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => handleTogglePresetGroup(EXCLUDED_VIDEO_EXTS)}
                          className={`rounded-xl border-0 px-3.5 py-2 text-[13px] font-semibold transition-all flex items-center gap-2 cursor-pointer shadow-sm ${
                            EXCLUDED_VIDEO_EXTS.every((e) => excludedExts.includes(e))
                              ? "bg-[var(--accent)]/20 text-[var(--accent)] font-bold shadow-md"
                              : "bg-[var(--bg-well)] text-[var(--text-muted)] hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                          }`}
                        >
                          <VideoIcon className="h-4 w-4 text-amber-400 flex-none" />
                          <span>{tr("Все видеоконтейнеры (mp4, mkv, avi...)")}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleTogglePresetGroup(EXCLUDED_TRACKER_EXTS)}
                          className={`rounded-xl border-0 px-3.5 py-2 text-[13px] font-semibold transition-all flex items-center gap-2 cursor-pointer shadow-sm ${
                            EXCLUDED_TRACKER_EXTS.every((e) => excludedExts.includes(e))
                              ? "bg-[var(--accent)]/20 text-[var(--accent)] font-bold shadow-md"
                              : "bg-[var(--bg-well)] text-[var(--text-muted)] hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                          }`}
                        >
                          <PianoIcon className="h-4 w-4 text-purple-400 flex-none" />
                          <span>{tr("MIDI и трекерные (mid, mod, xm...)")}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleTogglePresetGroup(EXCLUDED_VOICE_EXTS)}
                          className={`rounded-xl border-0 px-3.5 py-2 text-[13px] font-semibold transition-all flex items-center gap-2 cursor-pointer shadow-sm ${
                            EXCLUDED_VOICE_EXTS.every((e) => excludedExts.includes(e))
                              ? "bg-[var(--accent)]/20 text-[var(--accent)] font-bold shadow-md"
                              : "bg-[var(--bg-well)] text-[var(--text-muted)] hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                          }`}
                        >
                          <HeadphonesIcon className="h-4 w-4 text-[var(--accent)] flex-none" />
                          <span>{tr("Голосовые (amr, 3gp)")}</span>
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <span className="text-[13px] text-[var(--text-secondary)] mr-1.5 font-medium">{tr("Популярные:")}</span>
                        {COMMON_TOGGLE_EXTS.map((ext) => {
                          const isExcluded = excludedExts.includes(ext);
                          return (
                            <button
                              key={ext}
                              type="button"
                              onClick={() => {
                                if (isExcluded) handleRemoveExcludedExt(ext);
                                else handleAddExcludedExt(ext);
                              }}
                              className={`rounded-lg px-2.5 py-1 text-[12.5px] font-mono font-medium transition-all border-0 cursor-pointer shadow-sm ${
                                isExcluded
                                  ? "bg-[var(--accent)]/25 text-[var(--accent)] font-bold shadow-sm"
                                  : "bg-[var(--bg-well)] text-[var(--text-muted)] hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                              }`}
                            >
                              {isExcluded ? `- .${ext}` : `+ .${ext}`}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    {excludedTracksCount != null && excludedTracksCount > 0 && (
                      <div className="rounded-xl bg-amber-500/10 border-0 border-l-[3px] border-l-amber-500 p-3 text-[13px] flex items-center justify-between gap-3 mt-2">
                        <div className="text-amber-200 leading-relaxed text-[13px]">
                          {tr("В текущей медиатеке найдено")} <strong className="font-semibold text-white">{excludedTracksCount}</strong> {tr("треков с исключёнными расширениями.")}
                        </div>
                        <button
                          type="button"
                          onClick={handleCleanExcludedFromLibrary}
                          disabled={isCleaningExcluded}
                          className="rounded-xl bg-amber-500/25 border-0 px-4 py-2 text-[13px] font-bold text-amber-100 hover:bg-amber-500/35 hover:text-white disabled:opacity-50 transition-all flex-none cursor-pointer shadow-sm"
                        >
                          {isCleaningExcluded ? tr("Удаление…") : trf("Очистить из библиотеки ({0})", excludedTracksCount)}
                        </button>
                      </div>
                    )}

                    {excludedCleanFeedback && (
                      <div className="text-[13px] text-emerald-400 font-medium">
                        {excludedCleanFeedback}
                      </div>
                    )}

                    <div className="rounded-xl bg-sky-500/10 border-0 border-l-[3px] border-l-sky-400 p-3.5 text-[13px] text-sky-200 flex items-start gap-2.5">
                      <InfoIcon className="h-4 w-4 text-sky-400 flex-none mt-0.5" />
                      <div className="leading-relaxed text-[13px]">
                        {tr("Новые, изменённые и удалённые треки в папках обновляются автоматически через службу Windows (")}<code className="text-white font-mono">ReadDirectoryChangesW</code>{tr(") без нагрузки на диск.")}
                      </div>
                    </div>
                  </div>
                </div>

                {/* Источник обложки */}
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Источник обложки (Cover Priority)")}</div>
                      <div className="settings-checkbox-sub">{tr("Приоритет источника: что отображать, если у трека есть и вшитая обложка, и файл вроде cover.jpg в папке.")}</div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={async () => {
                        if (!settings.artPreferEmbedded) {
                          updateSettings({ artPreferEmbedded: true });
                          await cacheApi.clear("art").catch(() => {});
                          clearArtCacheAll();
                        }
                      }}
                      className={`rounded-xl p-4 text-left transition-all cursor-pointer border-l-[3px] ${
                        settings.artPreferEmbedded
                          ? "bg-[var(--bg-surface-hover)] text-white shadow-md border-l-[var(--accent)]"
                          : "bg-[var(--bg-well)] text-[var(--text-dim)] hover:bg-[var(--bg-surface-elevated)] hover:text-white border-l-transparent"
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <span className={`h-2.5 w-2.5 rounded-full ${settings.artPreferEmbedded ? "bg-[var(--cyan)]" : "bg-white/20"}`} />
                        <span className="font-bold text-[13.5px] text-white">{tr("Вшитая (embedded)")}</span>
                      </div>
                      <div className="text-[12.5px] text-[#94a3b8] mt-1.5 leading-relaxed">
                        {tr("По умолчанию. Внешний файл (cover.jpg) используется только если вшитая обложка отсутствует.")}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (settings.artPreferEmbedded) {
                          updateSettings({ artPreferEmbedded: false });
                          await cacheApi.clear("art").catch(() => {});
                          clearArtCacheAll();
                        }
                      }}
                      className={`rounded-xl p-4 text-left transition-all cursor-pointer border-l-[3px] ${
                        !settings.artPreferEmbedded
                          ? "bg-[var(--bg-surface-hover)] text-white shadow-md border-l-[var(--accent)]"
                          : "bg-[var(--bg-well)] text-[var(--text-dim)] hover:bg-[var(--bg-surface-elevated)] hover:text-white border-l-transparent"
                      }`}
                    >
                      <div className="flex items-center gap-2.5">
                        <span className={`h-2.5 w-2.5 rounded-full ${!settings.artPreferEmbedded ? "bg-[var(--cyan)]" : "bg-white/20"}`} />
                        <span className="font-bold text-[13.5px] text-white">{tr("Файл в папке (folder.jpg)")}</span>
                      </div>
                      <div className="text-[12.5px] text-[#94a3b8] mt-1.5 leading-relaxed">
                        {tr("Приоритет внешнего файла. Вшитая обложка используется только если в каталоге нет подходящей картинки.")}
                      </div>
                    </button>
                  </div>
                  <div className="text-[12.5px] text-[#94a3b8] mt-2.5">
                    {tr("При переключении кэш обложек автоматически сбрасывается для всей библиотеки.")}
                  </div>
                </div>
              </div>
            )}

            {/* 3. ПЛЕЕР */}
            {activeTab === "playback" && (
              <div className="space-y-5">
                {/* Воспроизведение и громкость */}
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Воспроизведение и громкость")}</div>
                      <div className="settings-checkbox-sub">{tr("Параметры шага громкости, очереди и восстановления сессии.")}</div>
                    </div>
                  </div>

                  {/* Шаг громкости через segmented track */}
                  <div className="p-4 rounded-xl bg-[var(--bg-well)] border-0 space-y-2.5 mb-3.5 shadow-sm">
                    <div className="flex items-center justify-between">
                      <span className="text-[13.5px] font-semibold text-white">{tr("Шаг регулировки громкости колёсиком мыши")}</span>
                      <span className="studio-badge-accent font-mono text-[12px] font-bold">
                        {settings.volumeStepDb || 1.0} dB
                      </span>
                    </div>
                    <p className="text-[13px] text-white/75 leading-relaxed">
                      {tr("Размер изменения уровня громкости в децибелах (dB) за один щелчок колёсика над слайдером.")}
                    </p>
                    <div className="studio-segmented-track mt-2">
                      {[0.5, 1.0, 2.0, 3.0, 5.0].map((step) => (
                        <button
                          key={step}
                          onClick={() => updateSettings({ volumeStepDb: step })}
                          className={`studio-segmented-item ${settings.volumeStepDb === step ? "active" : ""}`}
                        >
                          {step.toFixed(1)} dB
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="divide-y divide-white/5 -mx-1">
                    <SettingsToggle
                      label={tr("Сбрасывать очередь при ручном выборе трека (Flush queue on manual select)")}
                      sub={tr("Если включено, двойной клик по произвольному треку очищает запланированную очередь. Если отключено, трек воспроизводится сразу, а очередь сохраняется.")}
                      checked={settings.flushQueueOnManualChange}
                      onChange={(checked) => updateSettings({ flushQueueOnManualChange: checked })}
                    />
                    <SettingsToggle
                      label={tr("Запоминать последний трек и позицию при закрытии")}
                      sub={tr("При следующем запуске плеер откроет игравший трек на сохранённой секунде на паузе (воспроизводится только сам трек).")}
                      checked={settings.resumePlaybackOnStartup}
                      onChange={(checked) => updateSettings({ resumePlaybackOnStartup: checked })}
                    />
                  </div>
                </div>

                {/* Синхронизация с нижними колонками (Studio Facets) */}
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Синхронизация с нижними колонками")}</div>
                      <div className="settings-checkbox-sub">{tr("Поведение при взаимодействии с колонками исполнителя или альбома в таблице плейлиста.")}</div>
                    </div>
                  </div>

                  <div className="divide-y divide-white/5 -mx-1">
                    <SettingsToggle
                      label={tr("Фильтр по клику в списке треков")}
                      sub={tr("Клик (ЛКМ) по ячейке «Артист», «Альбом», «Жанр» или «Год» ставит фильтр, а двойной клик включает трек. Если выключено — клик просто выделяет строку.")}
                      checked={settings.playlistColumnClickFilters}
                      onChange={(checked) => updateSettings({ playlistColumnClickFilters: checked })}
                    />

                    {settings.playlistColumnClickFilters && (
                      <div className="py-3 px-3.5 space-y-3 bg-white/[0.01]">
                        <SettingsToggle
                          label={tr("Клик по «Альбом» также выбирает артиста альбома")}
                          sub={tr("Раскрывает альбом конкретного автора (Артист + Альбом). Исключает смешивание одноимённых альбомов разных исполнителей (например, «Greatest Hits»).")}
                          checked={settings.albumClickAlsoSetsArtist}
                          onChange={(checked) => updateSettings({ albumClickAlsoSetsArtist: checked })}
                          className="!px-0 !py-1"
                        />

                        <div className="pt-2">
                          <div className="text-[13.5px] font-bold text-white mb-2">{tr("Разрешение «Артист» vs «Артист альбома»:")}</div>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            {[
                              {
                                id: "auto",
                                label: tr("По нажатой колонке"),
                                desc: tr("Клик по «Артист» фильтрует по автору трека, по «Артист альбома» — по автору релиза."),
                              },
                              {
                                id: "album_artist",
                                label: tr("Всегда Артист альбома"),
                                desc: tr("Группирует дискографию по автору релиза (игнорирует фиты и сборники)."),
                              },
                              {
                                id: "track_artist",
                                label: tr("Строго Артист трека"),
                                desc: tr("Ищет точное совпадение конкретного исполнителя (включая фиты вида «feat.»)."),
                              },
                            ].map((mode) => (
                              <button
                                key={mode.id}
                                type="button"
                                onClick={() => updateSettings({ artistSyncMode: mode.id as any })}
                                className={`flex flex-col text-left rounded-xl p-3.5 transition-all cursor-pointer border-l-[3px] ${
                                  settings.artistSyncMode === mode.id
                                    ? "bg-[var(--bg-surface-hover)] text-white shadow-md border-l-[var(--accent)]"
                                    : "bg-[var(--bg-well)] text-[var(--text-dim)] hover:bg-[var(--bg-surface-elevated)] hover:text-white border-l-transparent"
                                }`}
                              >
                                <div className="flex items-center gap-2.5">
                                  <span
                                    className={`h-2.5 w-2.5 rounded-full ${
                                      settings.artistSyncMode === mode.id ? "bg-[var(--cyan)]" : "bg-white/20"
                                    }`}
                                  />
                                  <span className="text-[13.5px] font-bold text-white">
                                    {mode.label}
                                  </span>
                                </div>
                                <div className="mt-1.5 text-[12.5px] text-white/75 leading-relaxed">{mode.desc}</div>
                              </button>
                            ))}
                          </div>
                        </div>

                        <SettingsToggle
                          label={tr("Автоматически переключать тип колонки в Студии")}
                          sub={tr("Если в Студии открыта колонка «Артист альбома», а в плейлисте выбран «Артист» (или наоборот), автоматически заменять тип открытой колонки для отображения обложки.")}
                          checked={settings.autoSwitchArtistColumn}
                          onChange={(checked) => updateSettings({ autoSwitchArtistColumn: checked })}
                          className="!px-0 !py-1"
                        />
                      </div>
                    )}

                    <SettingsToggle
                      label={tr("Скрывать артиста трека при совпадении с артистом альбома")}
                      sub={tr("Если в плейлисте включены обе колонки («Артист альбома» и «Артист»), колонка «Артист» остаётся пустой при совпадении и выделяет только треки с гостями (feat) или сборники (VA).")}
                      checked={settings.hideDuplicateArtist ?? false}
                      onChange={(checked) => updateSettings({ hideDuplicateArtist: checked })}
                    />
                    <SettingsToggle
                      label={tr("Автоматически проматывать к обложке выбранного элемента")}
                      sub={tr("При фильтрации или выборе артиста, альбома или папки автоматически прокручивать панели Студии к соответствующей обложке или строке.")}
                      checked={settings.autoScrollStudioFacets}
                      onChange={(checked) => updateSettings({ autoScrollStudioFacets: checked })}
                    />
                    <SettingsToggle
                      label={tr("Прокручивать к обложке трека при воспроизведении из плейлиста")}
                      sub={tr("При запуске трека из таблицы плейлиста автоматически прокручивает нижнюю панель (артисты, альбомы, треки) к соответствующей обложке. Не срабатывает при кликах в самом нижнем меню.")}
                      checked={settings.autoScrollToPlayingTrackFromPlaylist ?? true}
                      onChange={(checked) => updateSettings({ autoScrollToPlayingTrackFromPlaylist: checked })}
                    />
                    <SettingsToggle
                      label={tr("Умная навигация и фильтрация (Smart UX)")}
                      sub={tr("Включает кнопку быстрого добавления альбома «+ В очередь» на обложках Витрины, баннер сброса фильтров при пустом поиске, кнопку возврата («← Назад к плейлисту») и бейджи аудиоформатов релизов.")}
                      checked={settings.smartFilterUx}
                      onChange={(checked) => updateSettings({ smartFilterUx: checked })}
                      badge="NEW"
                    />
                    <SettingsToggle
                      label={tr("Адаптивный размер обложек")}
                      sub={tr("Уменьшает сетку обложек при недостатке места на компактных экранах, сохраняя больше карточек в ряд.")}
                      checked={settings.adaptiveFacetTileScale ?? true}
                      onChange={(checked) => updateSettings({ adaptiveFacetTileScale: checked })}
                    />
                  </div>
                </div>

                {/* Модуль Cinema и системная интеграция */}
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title flex items-center gap-2">
                        <span>{tr("Модуль Wavedrift Cinema")}</span>
                        <span className="studio-badge-accent font-mono text-xs">Beta</span>
                      </div>
                      <div className="settings-checkbox-sub">{tr("Аппаратный видеоплеер с DSP обработкой звука и субтитрами.")}</div>
                    </div>
                  </div>

                  <div className="divide-y divide-white/5 -mx-1">
                    <SettingsToggle
                      label={tr("Включить видеоплеер Wavedrift Cinema (Beta)")}
                      sub={tr("Включает кнопку «Cinema» на панели, открытие видео в отдельном окне и привязку видеоформатов в Windows.")}
                      checked={settings.cinemaEnabled}
                      onChange={(enabled) => {
                        updateSettings({ cinemaEnabled: enabled });
                        videoApi.setEnabled(enabled).catch(() => {});
                      }}
                      badge={settings.cinemaEnabled ? tr("Активен") : undefined}
                    />
                  </div>

                  {/* Windows File Associations */}
                  <div className="mt-4 pt-2 space-y-3">
                    <div className="flex items-center justify-between">
                      <div className="text-[13.5px] font-semibold text-white">{tr("Интеграция с Windows и запуск файлов")}</div>
                      {associationsRegistered !== null && (
                        <span
                          className={`text-[12px] font-bold px-2.5 py-0.5 rounded-full flex items-center gap-1.5 border-0 ${
                            associationsRegistered
                              ? "bg-[var(--cyan)]/15 text-[var(--cyan)]"
                              : "bg-white/10 text-white/60"
                          }`}
                        >
                          <span className={`h-1.5 w-1.5 rounded-full ${associationsRegistered ? "bg-[var(--cyan)]" : "bg-white/30"}`} />
                          {associationsRegistered ? tr("Зарегистрировано в Windows") : tr("Не зарегистрировано")}
                        </span>
                      )}
                    </div>
                    <p className="text-[13px] text-white/75 leading-relaxed">
                      {tr("Одно окно: треки из Проводника открываются в текущем окне плеера.")}
                    </p>

                    <div className="p-4 rounded-xl bg-[var(--bg-well)] border-0 space-y-3.5 shadow-sm">
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <span className="text-[13.5px] font-semibold text-white">{tr("Ассоциации форматов:")}</span>
                          <span className="studio-badge-accent font-mono text-[12px] font-bold">
                            {assocIncludeAudio && (settings.cinemaEnabled && assocIncludeVideo)
                              ? tr("Аудио + Видео")
                              : assocIncludeAudio
                              ? tr("Только Аудио")
                              : (settings.cinemaEnabled && assocIncludeVideo)
                              ? tr("Только Видео")
                              : tr("Отключено")}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 flex-none">
                          <button
                            type="button"
                            onClick={handleRegisterAssociations}
                            disabled={registeringAssoc || (!assocIncludeAudio && !(settings.cinemaEnabled && assocIncludeVideo))}
                            className="h-8 rounded-lg bg-[var(--cyan)] px-3.5 text-[12.5px] font-bold text-black hover:brightness-110 transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                          >
                            {registeringAssoc ? (
                              <span className="flex items-center gap-1.5">
                                <ActionSpinner />
                                <span>{tr("Регистрация…")}</span>
                              </span>
                            ) : associationsRegistered ? (
                              tr("Обновить ассоциации")
                            ) : (
                              tr("Ассоциировать с Wavedrift")
                            )}
                          </button>
                          <button
                            type="button"
                            onClick={handleOpenDefaultApps}
                            className="h-8 rounded-lg border-0 bg-white/10 hover:bg-white/15 px-3 text-[12.5px] font-bold text-white transition-all cursor-pointer flex items-center gap-1.5"
                            title={tr("Открыть системные параметры приложений по умолчанию Windows")}
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                              <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                              <polyline points="15 3 21 3 21 9" />
                              <line x1="10" y1="14" x2="21" y2="3" />
                            </svg>
                            <span>{tr("Параметры Windows")}</span>
                          </button>
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
                        <label className={`flex items-start gap-3.5 p-3.5 rounded-xl border-0 border-l-[3px] cursor-pointer transition-all ${
                          assocIncludeAudio
                            ? "bg-[var(--bg-surface-hover)] border-l-[var(--accent)] shadow-sm"
                            : "bg-[var(--bg-well)] border-l-transparent hover:bg-[var(--bg-surface-elevated)]"
                        }`}>
                          <input
                            type="checkbox"
                            checked={assocIncludeAudio}
                            onChange={(e) => {
                              setAssocIncludeAudio(e.target.checked);
                              appStorage.setItem("wavedrift_assoc_audio", String(e.target.checked));
                            }}
                            className="hidden"
                          />
                          <div className={`w-4 h-4 rounded-md border-0 flex items-center justify-center flex-none mt-0.5 transition-colors ${
                            assocIncludeAudio ? "bg-[var(--accent)] text-black font-bold" : "bg-white/10"
                          }`}>
                            {assocIncludeAudio && <CheckIcon className="w-3 h-3 stroke-[3]" />}
                          </div>
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center justify-between">
                              <span className="text-[14px] font-semibold text-white">{tr("Аудио форматы")}</span>
                              <span className="text-[12px] text-cyan-300 font-mono font-bold">{tr("13 типов")}</span>
                            </div>
                            <div className="text-[12.5px] text-white/70 mt-1 truncate">
                              .mp3, .flac, .wav, .opus, .ogg, .m4a, .aac, .alac...
                            </div>
                          </div>
                        </label>

                        {settings.cinemaEnabled && (
                          <label className={`flex items-start gap-3.5 p-3.5 rounded-xl border-0 border-l-[3px] cursor-pointer transition-all ${
                            assocIncludeVideo
                              ? "bg-[var(--bg-surface-hover)] border-l-purple-400 shadow-sm"
                              : "bg-[var(--bg-well)] border-l-transparent hover:bg-[var(--bg-surface-elevated)]"
                          }`}>
                            <input
                              type="checkbox"
                              checked={assocIncludeVideo}
                              onChange={(e) => {
                                setAssocIncludeVideo(e.target.checked);
                                appStorage.setItem("wavedrift_assoc_video", String(e.target.checked));
                              }}
                              className="hidden"
                            />
                            <div className={`w-4 h-4 rounded-md border-0 flex items-center justify-center flex-none mt-0.5 transition-colors ${
                              assocIncludeVideo ? "bg-purple-500 text-white font-bold" : "bg-white/10"
                            }`}>
                              {assocIncludeVideo && <CheckIcon className="w-3 h-3 stroke-[3]" />}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between">
                                <span className="text-[14px] font-semibold text-white">
                                  {tr("Видео форматы")}
                                </span>
                                <span className="text-[12px] text-purple-300 font-mono font-bold">{tr("19 типов")}</span>
                              </div>
                              <div className="text-[12.5px] text-white/70 mt-1 truncate">
                                .mp4, .mkv, .webm, .avi, .mov, .flv, .ts...
                              </div>
                            </div>
                          </label>
                        )}
                      </div>

                      {assocSuccessMsg && (
                        <div className="rounded-xl bg-[var(--accent)]/10 border-0 border-l-[3px] border-l-[var(--accent)] p-3 text-xs text-[var(--accent)] flex items-start gap-2.5 shadow-sm">
                          <CheckIcon className="w-4 h-4 flex-none mt-0.5" />
                          <div>
                            <div className="font-semibold">{assocSuccessMsg}</div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {/* 4. УПРАВЛЕНИЕ */}
            {activeTab === "controls" && (
              <div className="space-y-5">
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Навигация мыши")}</div>
                    </div>
                  </div>
                  <div
                    className="settings-row-item cursor-pointer select-none"
                    onClick={() => updateSettings({ mouseBackForwardNav: !settings.mouseBackForwardNav })}
                  >
                    <div className="settings-row-info">
                      <div className="settings-row-label">{tr("Боковые кнопки мыши (Mouse 4/5) для навигации")}</div>
                      <div className="settings-checkbox-sub">{tr("Переключение на предыдущий/следующий трек кнопками назад/вперед мыши.")}</div>
                    </div>
                    <label className="ui-switch pointer-events-none">
                      <input
                        type="checkbox"
                        checked={settings.mouseBackForwardNav}
                        readOnly
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>
                </div>

                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Горячие клавиши Wavedrift")}</div>
                      <div className="settings-checkbox-sub">{tr("Нажмите клавишу для переназначения. Esc — отмена, Backspace — сброс.")}</div>
                    </div>
                    <button
                      onClick={() => {
                        updateSettings({ customHotkeys: {} });
                        setHotkeyFeedback(tr("Все горячие клавиши сброшены по умолчанию (к стоку)"));
                        setTimeout(() => setHotkeyFeedback(null), 3500);
                      }}
                      className="refresh-pill-btn"
                      title={tr("Сбросить все горячие клавиши на заводские значения (Сброс к стоку)")}
                    >
                      <RefreshIcon className="h-3 w-3" />
                      <span>{tr("Сброс к стоку")}</span>
                    </button>
                  </div>

                {hotkeyFeedback && (
                  <div className="rounded-xl bg-[var(--cyan)]/10 border-0 border-l-[3px] border-l-[var(--accent)] p-3 text-xs text-[var(--cyan)] flex items-center gap-2.5 font-medium mb-3 shadow-sm">
                    <KeyboardIcon className="h-4 w-4 flex-none text-[var(--cyan)]" />
                    <span>{hotkeyFeedback}</span>
                  </div>
                )}

                {/* Hotkeys Matrix */}
                <div className="hotkeys-table-grid">
                  {(Object.keys(DEFAULT_STUDIO_HOTKEYS) as Array<keyof StudioCustomHotkeys>).map((actionKey) => {
                    const def = DEFAULT_STUDIO_HOTKEYS[actionKey];
                    const customKey = settings.customHotkeys?.[actionKey];
                    const activeCode = customKey || def.code;
                    const isCustom = !!customKey && customKey !== def.code;
                    const isRecording = recordingHotkey === actionKey;

                    return (
                      <div
                        key={actionKey}
                        onClick={() => setRecordingHotkey(actionKey)}
                        className={`hotkey-slot-card cursor-pointer transition-all ${
                          isRecording ? "border-[var(--cyan)] bg-[color-mix(in_srgb,var(--cyan)_12%,var(--panel-2))] ring-2 ring-[var(--cyan)]/40 animate-pulse" : ""
                        }`}
                        title={tr("Нажмите для переназначения горячей клавиши")}
                      >
                        <span className="text-[13px] font-medium text-white truncate">{tr(def.label)}</span>
                        <div className="flex items-center gap-1.5 flex-none">
                          <kbd className={`font-mono font-bold px-2.5 py-1 rounded-lg text-[12.5px] shadow-sm select-none ${
                            isRecording
                              ? "bg-[var(--cyan)] text-black"
                              : isCustom
                              ? "bg-[var(--cyan)]/25 text-[var(--cyan)] border-0"
                              : "bg-white/10 text-white/90 border-0"
                          }`}>
                            {isRecording ? tr("Нажмите…") : formatStudioKeyCode(activeCode)}
                          </kbd>
                          {isCustom && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const next = { ...(settings.customHotkeys || {}) };
                                delete next[actionKey];
                                updateSettings({ customHotkeys: next });
                              }}
                              className="text-[var(--accent)] hover:text-white text-xs px-1 flex items-center justify-center cursor-pointer"
                              title={tr("Сбросить эту клавишу на стандартную")}
                            >
                              <CloseIcon className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                </div>

                {/* System & Mouse Cheat Sheet */}
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Системные комбинации и работа с мышью")}</div>
                      <div className="settings-checkbox-sub">{tr("Справочник стандартных сочетаний клавиш и жестов мыши в плеере.")}</div>
                    </div>
                  </div>

                  <div className="hotkeys-table-grid">
                    {[
                      { action: tr("Окно настроек (Preferences)"), keys: ["Ctrl", "P"] },
                      { action: tr("Снять выделение / сбросить фильтры"), keys: ["Esc"] },
                      { action: tr("Выделить все треки"), keys: ["Ctrl", "A"] },
                      { action: tr("Выбор диапазона треков"), keys: ["Shift", tr("ЛКМ")] },
                      { action: tr("Мультивыбор (добавить/убрать)"), keys: ["Ctrl", tr("ЛКМ")] },
                      { action: tr("Воспроизвести выбранный трек"), keys: ["Enter"] },
                      { action: tr("Навигация по списку треков"), keys: ["↑", "↓"] },
                      { action: tr("Перемотка на 10 секунд"), keys: ["Shift", "←", "→"] },
                      { action: tr("Удалить выбранные треки"), keys: ["Delete"] },
                    ].map((row, idx) => (
                      <div key={idx} className="hotkey-slot-card">
                        <span className="text-[13px] text-white font-medium truncate pr-2">{row.action}</span>
                        <div className="flex items-center gap-1 flex-none">
                          {row.keys.map((k, kIdx) => (
                            <kbd
                              key={kIdx}
                              className="font-mono text-[12.5px] font-bold px-2 py-0.5 rounded-md shadow-sm bg-white/10 text-[var(--accent)] border-0"
                            >
                              {k}
                            </kbd>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* 5. ИНТЕРФЕЙС */}
            {activeTab === "appearance" && (
              <div className="space-y-6">
                {/* Язык интерфейса / Language */}
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Язык интерфейса")}</div>
                      <div className="settings-checkbox-sub">
                        {tr("Переключает язык Студии, настроек и плеера Cinema без перезапуска.")}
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
                          onClick={() => {
                            setAppLanguage(opt.id);
                            updateSettings({ language: opt.id });
                          }}
                          className={`studio-segmented-item ${activeLang ? "active" : ""}`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Режим для слабых устройств & оптимизация скролла */}
                <div className="settings-group-card">
                  <div
                    className="settings-group-card-header cursor-pointer select-none"
                    onClick={() => updateSettings({ lowSpecMode: !settings.lowSpecMode })}
                  >
                    <div className="flex items-center gap-3">
                      <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--cyan)]/15 text-[var(--cyan)] flex-none shadow-sm">
                        <ZapIcon className="h-4.5 w-4.5" />
                      </div>
                      <div>
                        <div className="flex items-center gap-2 font-bold text-[14.5px] text-white">
                          <span>{tr("Режим для слабых устройств (Энергосбережение)")}</span>
                          {settings.lowSpecMode && (
                            <span className="studio-badge-accent">
                              {tr("АКТИВЕН")}
                            </span>
                          )}
                        </div>
                        <p className="text-[13px] text-white/75 mt-1">
                          {tr("Снижает нагрузку на процессор и видеокарту: отключает эффекты размытия фона и оптимизирует плавность прокрутки.")}
                        </p>
                      </div>
                    </div>

                    <label className="ui-switch pointer-events-none flex-none ml-4">
                      <input
                        type="checkbox"
                        checked={settings.lowSpecMode}
                        readOnly
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>

                  {/* Выбор стратегии подгрузки обложек */}
                  <div className="pt-2">
                    <div className="flex items-center justify-between mb-2.5">
                      <label className="text-[13px] font-semibold text-white/90 flex items-center gap-2">
                        <ImageIcon className="h-4 w-4 text-[var(--cyan)] flex-none" />
                        <span>{tr("Режим загрузки обложек в библиотеке")}</span>
                      </label>
                      <span className="text-[12px] font-mono text-[var(--cyan)] font-medium">
                        {settings.coverLoadingStrategy === "instant"
                          ? tr("Мгновенный")
                          : settings.coverLoadingStrategy === "balanced"
                          ? tr("Сбалансированный")
                          : tr("Плавная прокрутка")}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      {[
                        {
                          id: "instant",
                          label: tr("Мгновенный"),
                          icon: ZapIcon,
                          desc: tr("Загружает все обложки сразу. Подходит для быстрых ПК и небольших списков."),
                        },
                        {
                          id: "balanced",
                          label: tr("Сбалансированный"),
                          icon: SlidersIcon,
                          desc: tr("Загружает картинки с микропаузой при прокрутке. Экономит ресурсы диска."),
                        },
                        {
                          id: "smooth_scroll",
                          label: tr("Плавная прокрутка"),
                          icon: LayersIcon,
                          desc: tr("Приостанавливает подгрузку при быстром скролле для максимальной плавности."),
                        },
                      ].map((strategy) => {
                        const isSelected = settings.coverLoadingStrategy === strategy.id;
                        const Icon = strategy.icon;
                        return (
                          <button
                            key={strategy.id}
                            type="button"
                            onClick={() => updateSettings({ coverLoadingStrategy: strategy.id as any })}
                            className={`flex flex-col items-start gap-2 rounded-xl p-3.5 sm:p-4 text-left transition-all duration-150 cursor-pointer border-l-[3px] ${
                              isSelected
                                ? "bg-[var(--bg-surface-elevated)] text-[var(--text-primary)] shadow-md border-l-[var(--accent)]"
                                : "bg-[var(--bg-well)] text-[var(--text-muted)] hover:bg-[var(--bg-surface-hover)] hover:text-[var(--text-primary)] border-l-transparent"
                            }`}
                          >
                            <div className="flex items-center justify-between w-full">
                              <span className="font-semibold text-[13.5px] flex items-center gap-2 text-[var(--text-primary)]">
                                <Icon className={`h-4 w-4 flex-none transition-colors ${isSelected ? "text-[var(--cyan)]" : "text-[var(--text-muted)]"}`} />
                                <span>{strategy.label}</span>
                              </span>
                              <span
                                className={`h-2.5 w-2.5 rounded-full flex-none transition-all ${
                                   isSelected
                                    ? "bg-[var(--cyan)] shadow-[0_0_8px_var(--cyan)] scale-110"
                                    : "bg-white/20"
                                }`}
                              />
                            </div>
                            <p className="text-[12.5px] text-white/70 leading-relaxed">
                              {strategy.desc}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Спектроанализатор (FFT Visualizer)")}</div>
                      <div className="settings-checkbox-sub">{tr("Настройка частоты отрисовки кадров и разрешения спектрального анализа.")}</div>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-4">
                    <div>
                      <label className="text-[13px] font-medium text-white/80 block mb-1.5">
                        {tr("Частота обновления (FPS)")}
                      </label>
                      <select
                        value={settings.visualizerFps}
                        onChange={(e) => updateSettings({ visualizerFps: Number(e.target.value) })}
                        className="ui-select w-full h-[36px]"
                      >
                        <option value={120}>{tr("120 FPS (Ultra-smooth / Высокая герцовка)")}</option>
                        <option value={60}>{tr("60 FPS (Стандартная плавность)")}</option>
                        <option value={30}>{tr("30 FPS (Экономия батареи и GPU)")}</option>
                      </select>
                    </div>

                    <div>
                      <label className="text-[13px] font-medium text-white/80 block mb-1.5">
                        {tr("Разрешение FFT (Размер окна)")}
                      </label>
                      <select
                        value={settings.visualizerFftSize}
                        onChange={(e) => updateSettings({ visualizerFftSize: Number(e.target.value) })}
                        className="ui-select w-full h-[36px]"
                      >
                        <option value={2048}>{tr("2048 точек (Быстрый отклик)")}</option>
                        <option value={4096}>{tr("4096 точек (Высокая точность)")}</option>
                        <option value={8192}>{tr("8192 точек (Студийный референс / Ultra-HD)")}</option>
                      </select>
                    </div>
                  </div>
                </div>

                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Стиль полосы перемотки (Сикбар)")}</div>
                      <div className="settings-checkbox-sub">{tr("Выберите внешний вид перемотки трека: новый волновой минибар или классический тонкий слайдер с ползунком.")}</div>
                    </div>
                  </div>

                  <div className="seekbar-choice-grid mb-3">
                    <div
                      className={`seekbar-choice-card cursor-pointer ${settings.seekbarStyle !== "classic" ? "active" : ""}`}
                      onClick={() => updateSettings({ seekbarStyle: "waveform" })}
                    >
                      <div className="flex justify-between items-center w-full">
                        <span className="font-bold text-[13.5px] text-white">{tr("∿ Волновой минибар")}</span>
                        <span className="studio-badge-accent text-xs font-bold">{tr("Новый вид")}</span>
                      </div>
                      <div className="seekbar-preview-box">
                        <div className="w-full h-4 flex items-center gap-[2px]">
                          <div className="flex-1 h-full bg-[var(--cyan)] rounded-[1px]" />
                          <div className="flex-1 h-[60%] bg-[var(--cyan)] rounded-[1px]" />
                          <div className="flex-1 h-[85%] bg-[var(--cyan)] rounded-[1px]" />
                          <div className="flex-1 h-[40%] bg-white/20 rounded-[1px]" />
                          <div className="flex-1 h-[75%] bg-white/20 rounded-[1px]" />
                        </div>
                      </div>
                      <div className="text-[13px] leading-relaxed text-white/75">
                        {tr("Высокодетализированные студийные пики (Hi-Res Studio Bars) в фирменный цвет темы без пересвета.")}
                      </div>
                    </div>

                    <div
                      className={`seekbar-choice-card cursor-pointer ${settings.seekbarStyle === "classic" ? "active" : ""}`}
                      onClick={() => updateSettings({ seekbarStyle: "classic" })}
                    >
                      <div className="flex justify-between items-center w-full">
                        <span className="font-bold text-[13.5px] text-white">{tr("— Классический ползунок")}</span>
                      </div>
                      <div className="seekbar-preview-box">
                        <div className="w-full h-1 bg-white/20 rounded-[2px] relative">
                          <div className="w-[45%] h-full bg-[var(--cyan)] rounded-[2px]" />
                        </div>
                      </div>
                      <div className="text-[13px] leading-relaxed text-white/75">
                        {tr("Тонкая минималистичная линия с бегунком текущей позиции.")}
                      </div>
                    </div>
                  </div>

                  {/* Sub-options for Waveform / Spectrum (visible when Waveform is selected) */}
                  {settings.seekbarStyle !== "classic" && (
                    <div className="rounded-xl bg-[var(--bg-well)] p-4 space-y-3.5 shadow-sm border-0">
                      <div className="text-[13.5px] font-bold text-white">
                        {tr("Настройки волнового минибара:")}
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                        <div>
                          <label className="text-[13px] font-medium text-white/80 block mb-1.5">
                            {tr("Режим отображения")}
                          </label>
                          <select
                            value={settings.seekbarMode}
                            onChange={(e) => updateSettings({ seekbarMode: e.target.value as any })}
                            className="ui-select w-full h-[36px]"
                          >
                            <option value="waveform">{tr("Волна (Спектрограмма)")}</option>
                            <option value="spectrum">{tr("Живой спектр (Realtime FFT)")}</option>
                          </select>
                        </div>

                        {settings.seekbarMode === "spectrum" ? (
                          <div>
                            <label className="text-[13px] font-medium text-white/80 block mb-1.5">
                              {tr("Стиль живого спектра минибара")}
                            </label>
                            <select
                              value={settings.seekbarSpectrumStyle || "bars"}
                              onChange={(e) => updateSettings({ seekbarSpectrumStyle: e.target.value as "bars" | "wave" })}
                              className="ui-select w-full h-[36px]"
                            >
                              <option value="bars">{tr("Столбцы (Bands)")}</option>
                              <option value="wave">{tr("Волна (Огибающая)")}</option>
                            </select>
                          </div>
                        ) : (
                          <div>
                            <label className="text-[13px] font-medium text-white/80 block mb-1.5">
                              {tr("Стиль звуковой волны минибара")}
                            </label>
                            <select
                              value={settings.seekbarWaveStyle || "continuous"}
                              onChange={(e) => updateSettings({ seekbarWaveStyle: e.target.value as "continuous" | "bars" })}
                              className="ui-select w-full h-[36px]"
                            >
                              <option value="continuous">{tr("Рельефная студийная волна (DAW / Сглаженная)")}</option>
                              <option value="bars">{tr("Студийные полосы (Hi-Res Bars / SoundCloud)")}</option>
                            </select>
                          </div>
                        )}
                      </div>

                      {/* Цветовая схема со скроллом на все внешки */}
                      <div>
                        <div className="flex items-center justify-between mb-1.5">
                          <label className="text-[13px] font-medium text-white/80">
                            {tr("Цветовая схема спектров (верхний и нижний)")}
                          </label>
                          <span className="text-[12px] font-mono text-[var(--cyan)] font-semibold">
                            {ALL_THEME_OPTIONS.length} {tr("тем со скроллом")}
                          </span>
                        </div>

                        <div className="relative">
                          {(() => {
                            const effectiveThemeId = settings.seekbarTheme === "stock" ? "wavedrift" : (settings.seekbarTheme || "auto");
                            const currentTh = ALL_THEME_OPTIONS.find((t) => t.id === effectiveThemeId)
                              || (effectiveThemeId in APP_THEMES
                                  ? { id: effectiveThemeId, name: APP_THEMES[effectiveThemeId as AppThemeKey].name, subtitle: APP_THEMES[effectiveThemeId as AppThemeKey].subtitle, icon: APP_THEMES[effectiveThemeId as AppThemeKey].icon, grad: APP_THEMES[effectiveThemeId as AppThemeKey].colors.grad }
                                  : ALL_THEME_OPTIONS[0]);

                            return (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setThemeDropdownOpen(!themeDropdownOpen)}
                                  className="flex w-full items-center justify-between rounded-xl border-0 bg-[var(--bg-surface)] px-3.5 py-2.5 text-[13px] text-white outline-none hover:bg-[var(--bg-surface-elevated)] transition-colors cursor-pointer shadow-sm"
                                >
                                  <div className="flex items-center gap-2.5 truncate mr-2">
                                    <span className="text-base flex-none">{currentTh.icon}</span>
                                    <div className="truncate text-left">
                                      <span className="font-semibold text-white block leading-tight truncate">{tr(currentTh.name)}</span>
                                      <span className="text-[12px] text-[#94a3b8] block leading-tight truncate mt-0.5">{tr(currentTh.subtitle)}</span>
                                    </div>
                                  </div>
                                  <div className="flex items-center gap-2 flex-none">
                                    <span
                                      className="h-2.5 w-12 rounded-full border-0 shadow-sm"
                                      style={{ background: currentTh.grad }}
                                    />
                                    <ChevronDownIcon className={`h-3.5 w-3.5 text-[var(--text-faint)] transition-transform ${themeDropdownOpen ? "rotate-180" : ""}`} />
                                  </div>
                                </button>

                                {themeDropdownOpen && (
                                  <div className="absolute top-full left-0 right-0 mt-1.5 z-50 max-h-60 overflow-y-auto rounded-2xl border-0 bg-[var(--bg-surface-elevated)] p-1.5 shadow-2xl space-y-1 backdrop-blur-md">
                                    {ALL_THEME_OPTIONS.map((th) => {
                                      const isSelected = effectiveThemeId === th.id;
                                      return (
                                        <div
                                          key={th.id}
                                          onClick={() => {
                                            updateSettings({ seekbarTheme: th.id });
                                            setThemeDropdownOpen(false);
                                          }}
                                          className={`flex items-center justify-between rounded-xl px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                                            isSelected
                                              ? "bg-[var(--cyan)]/20 text-white font-semibold border-0 shadow-sm"
                                              : "text-[#c0c4d6] hover:bg-white/10 hover:text-white"
                                          }`}
                                        >
                                          <div className="flex items-center gap-2.5 truncate mr-2">
                                            <span className="text-base flex-none">{th.icon}</span>
                                            <div className="truncate">
                                              <div className="font-medium text-white truncate leading-tight">{tr(th.name)}</div>
                                              <div className="text-[12px] text-[#94a3b8] truncate leading-tight mt-0.5">{tr(th.subtitle)}</div>
                                            </div>
                                          </div>
                                          <div className="flex items-center gap-2 flex-none">
                                            <span
                                              className="h-2.5 w-12 rounded-full border-0 shadow-sm flex-none"
                                              style={{ background: th.grad }}
                                            />
                                            <span className="w-4 text-center font-bold text-[var(--cyan)] text-xs flex items-center justify-center">
                                              {isSelected && <CheckIcon className="h-3.5 w-3.5" />}
                                            </span>
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </>
                            );
                          })()}
                        </div>
                      </div>

                      <div className="pt-2 border-t border-white/10">
                        <SettingsToggle
                          label={tr("Предварительный расчет формы волны (спектра) всей медиатеки")}
                          sub={tr("Фоновый расчет формы волны для всей медиатеки. При отключении плеер предрассчитывает форму волны только для активной очереди воспроизведения (на 10 треков вперед) и текущего трека.")}
                          checked={settings.preScanWaveforms ?? false}
                          onChange={(checked) => {
                            updateSettings({ preScanWaveforms: checked });
                            system.setAutoScanWaveforms(checked).catch(() => {});
                          }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Настройки нижнего спектра-анализатора */}
                  <div className="rounded-xl bg-[var(--bg-well)] p-4 space-y-3.5 shadow-sm border-0 mt-3">
                    <div className="flex items-center justify-between">
                      <div className="text-[13.5px] font-bold text-white flex items-center gap-2">
                        <ChartIcon className="h-4 w-4 text-[var(--cyan)]" />
                        <span>{tr("Настройки нижнего спектра-анализатора:")}</span>
                      </div>
                      <span className="rounded-md bg-[var(--cyan)]/15 border-0 px-2.5 py-0.5 text-xs font-mono text-[var(--cyan)] font-semibold">
                        {tr("Нижний спектр")}
                      </span>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                      {/* 1. Стиль спектра */}
                      <div>
                        <label className="text-[13px] font-medium text-white/80 block mb-1.5">
                          {tr("Стиль визуализации")}
                        </label>
                        <select
                          value={settings.visualizerStyle || "bars"}
                          onChange={(e) => {
                            const val = e.target.value as "bars" | "wave";
                            updateSettings({ visualizerStyle: val });
                            appStorage.setItem("wavedrift_viz_style", val);
                          }}
                          className="ui-select w-full h-[36px]"
                        >
                          <option value="bars">{tr("Столбцы (Discrete Bands)")}</option>
                          <option value="wave">{tr("Волна (Continuous Spline)")}</option>
                        </select>
                      </div>

                      {/* 2. Количество полос */}
                      <div>
                        <label className="text-[13px] font-medium text-white/80 block mb-1.5">
                          {tr("Количество частотных полос")}
                        </label>
                        <select
                          value={settings.visualizerBars || 80}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            updateSettings({ visualizerBars: val });
                            appStorage.setItem("wavedrift_spectrum_bars", String(val));
                            player.setSpectrumBars(val).catch(() => {});
                          }}
                          className="ui-select w-full h-[36px]"
                        >
                          <option value={10}>{tr("10 полос (Широкие)")}</option>
                          <option value={20}>{tr("20 полос (Классика)")}</option>
                          <option value={40}>{tr("40 полос")}</option>
                          <option value={80}>{tr("80 полос (Студийный баланс)")}</option>
                          <option value={160}>{tr("160 полос (Максимальная детализация)")}</option>
                        </select>
                      </div>

                      {/* 3. Стиль фона спектра со скроллом */}
                      <div>
                        <label className="text-[13px] font-medium text-white/80 block mb-1.5">
                          {tr("Стиль фона спектра (атмосфера)")}
                        </label>
                        <select
                          value={settings.visualizerTheme || "studio"}
                          onChange={(e) => {
                            const val = e.target.value;
                            updateSettings({ visualizerTheme: val });
                            appStorage.setItem("wavedrift_viz_theme", val);
                          }}
                          className="ui-select w-full h-[36px]"
                        >
                          {Object.values(BG_THEMES).map((bg) => (
                            <option key={bg.id} value={bg.id}>
                              {tr(bg.name)}
                            </option>
                          ))}
                        </select>
                      </div>

                      {/* 4. Источник сигнала */}
                      <div>
                        <label className="text-[13px] font-medium text-white/80 block mb-1.5">
                          {tr("Источник сигнала (спектр & VU)")}
                        </label>
                        <select
                          value={settings.visualizerSource || "post_dsp"}
                          onChange={(e) => {
                            const val = e.target.value as "pre_dsp" | "post_dsp";
                            updateSettings({ visualizerSource: val });
                            appStorage.setItem("wavedrift_spectrum_source", val);
                            player.setSpectrumSource(val).catch(() => {});
                          }}
                          className="ui-select w-full h-[36px]"
                        >
                          <option value="post_dsp">{tr("После DSP (с эквалайзером и эффектами)")}</option>
                          <option value="pre_dsp">{tr("До DSP (нативный чистый сигнал)")}</option>
                        </select>
                      </div>
                    </div>

                    {/* Дополнительные параметры производительности */}
                    <div className="pt-2 grid grid-cols-2 gap-3.5">
                      <div>
                        <label className="text-[12.5px] font-medium text-white/80 block mb-1.5">
                          {tr("Частота отрисовки (FPS)")}
                        </label>
                        <select
                          value={settings.visualizerFps || 60}
                          onChange={(e) => updateSettings({ visualizerFps: Number(e.target.value) })}
                          className="ui-select w-full h-[36px]"
                        >
                          <option value={30}>{tr("30 FPS (Энергосбережение)")}</option>
                          <option value={60}>{tr("60 FPS (Плавный стандарт)")}</option>
                          <option value={120}>{tr("120 FPS (Ультра-плавность)")}</option>
                        </select>
                      </div>

                      <div>
                        <label className="text-[12.5px] font-medium text-white/80 block mb-1.5">
                          {tr("Размер FFT (точность баса)")}
                        </label>
                        <select
                          value={settings.visualizerFftSize || 8192}
                          onChange={(e) => {
                            const val = Number(e.target.value);
                            updateSettings({ visualizerFftSize: val });
                            player.setSpectrumFftLen(val).catch(() => {});
                          }}
                          className="ui-select w-full h-[36px]"
                        >
                          <option value={2048}>{tr("2048 точек (Быстрый отклик)")}</option>
                          <option value={4096}>{tr("4096 точек (Баланс)")}</option>
                          <option value={8192}>{tr("8192 точек (Высокая точность 20-80 Гц)")}</option>
                        </select>
                      </div>
                    </div>
                  </div>
                </div>

                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Основной макет интерфейса")}</div>
                      <div className="settings-checkbox-sub">{tr("Выберите стиль рабочей области приложения. Переключать также можно кнопками в шапке окна.")}</div>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <button
                      type="button"
                      onClick={() => updateSettings({ layoutMode: "studio" })}
                      className={`flex flex-col items-start gap-2 rounded-xl p-4 text-left transition-all duration-150 cursor-pointer ${
                        settings.layoutMode === "studio"
                          ? "bg-[var(--bg-surface-hover)] text-white shadow-md border-l-[3px] border-l-[var(--accent)]"
                          : "bg-[var(--bg-well)] text-[var(--text-dim)] hover:bg-[var(--bg-surface-elevated)] hover:text-white border-l-[3px] border-l-transparent"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 font-semibold text-[13.5px] text-white">
                        <LayoutStudioIcon className="h-4.5 w-4.5 text-[var(--cyan)] flex-none" />
                        <span>{tr("Студия (Колонки)")}</span>
                      </div>
                      <span className="text-[12.5px] text-[#94a3b8] leading-relaxed">
                        {tr("Колонки библиотеки, обложка трека и список воспроизведения.")}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => updateSettings({ layoutMode: "showcase" })}
                      className={`flex flex-col items-start gap-2 rounded-xl p-4 text-left transition-all duration-150 cursor-pointer ${
                        settings.layoutMode === "showcase"
                          ? "bg-[var(--bg-surface-hover)] text-white shadow-md border-l-[3px] border-l-[var(--accent)]"
                          : "bg-[var(--bg-well)] text-[var(--text-dim)] hover:bg-[var(--bg-surface-elevated)] hover:text-white border-l-[3px] border-l-transparent"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 font-semibold text-[13.5px] text-white">
                        <LayoutShowcaseIcon className="h-4.5 w-4.5 text-[var(--cyan)] flex-none" />
                        <span>{tr("Витрина (Альбомы)")}</span>
                      </div>
                      <span className="text-[12.5px] text-[#94a3b8] leading-relaxed">
                        {tr("3-панельный современный макет: плеер слева, сетка альбомов с сортировкой в центре, плейлист справа.")}
                      </span>
                    </button>
                  </div>
                </div>

                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div className="settings-group-card-title">{tr("Поведение при закрытии окна")}</div>
                    <div className="settings-group-card-subtitle">
                      {tr("Действие по умолчанию при нажатии крестика в верхнем правом углу окна.")}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-2">
                    <button
                      type="button"
                      onClick={() => updateSettings({ minimizeToTrayOnClose: true })}
                      className={`flex flex-col text-left p-4 rounded-xl border-0 border-l-[3px] transition-all cursor-pointer ${
                        settings.minimizeToTrayOnClose
                          ? "bg-[var(--bg-surface-hover)] shadow-md border-l-[var(--accent)]"
                          : "bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] border-l-transparent"
                      }`}
                    >
                      <div className="flex items-center justify-between w-full mb-1.5">
                        <span className="text-[14px] font-semibold text-white">{tr("Сворачивать в системный трей")}</span>
                        <div className={`w-4 h-4 rounded-full border-0 flex items-center justify-center ${
                          settings.minimizeToTrayOnClose ? "bg-[var(--accent)]" : "bg-white/15"
                        }`}>
                          {settings.minimizeToTrayOnClose && <div className="w-2 h-2 rounded-full bg-black" />}
                        </div>
                      </div>
                      <span className="text-[12.5px] text-[#94a3b8] leading-relaxed">
                        {tr("Окно скрывается, музыка продолжает играть в фоне. Значок остаётся в области уведомлений Windows.")}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => updateSettings({ minimizeToTrayOnClose: false })}
                      className={`flex flex-col text-left p-4 rounded-xl border-0 border-l-[3px] transition-all cursor-pointer ${
                        !settings.minimizeToTrayOnClose
                          ? "bg-[var(--bg-surface-hover)] shadow-md border-l-[var(--accent)]"
                          : "bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] border-l-transparent"
                      }`}
                    >
                      <div className="flex items-center justify-between w-full mb-1.5">
                        <span className="text-[14px] font-semibold text-white">{tr("Полный выход из программы")}</span>
                        <div className={`w-4 h-4 rounded-full border-0 flex items-center justify-center ${
                          !settings.minimizeToTrayOnClose ? "bg-[var(--accent)]" : "bg-white/15"
                        }`}>
                          {!settings.minimizeToTrayOnClose && <div className="w-2 h-2 rounded-full bg-black" />}
                        </div>
                      </div>
                      <span className="text-[12.5px] text-[#94a3b8] leading-relaxed">
                        {tr("Полная остановка воспроизведения, выгрузка фоновых процессов аудиодвижка и закрытие приложения.")}
                      </span>
                    </button>
                  </div>

                  {settings.minimizeToTrayOnClose && (
                    <div className="mt-3">
                      <SettingsToggle
                        checked={settings.trimRamInTray}
                        onChange={(checked) => updateSettings({ trimRamInTray: checked })}
                        label={tr("Освобождать оперативную память при сворачивании в трей")}
                        sub={tr("Выгружает неиспользуемую память интерфейса при работе в фоне (SetProcessWorkingSetSize). Музыка продолжает играть чисто и без пауз.")}
                      />
                    </div>
                  )}
                </div>

                <div className="settings-group-card">
                  <div className="flex items-center justify-between gap-4">
                    <div className="min-w-0 flex-1 pr-2">
                      <div className="settings-group-card-title mb-0.5">{tr("Макет и расположение колонок")}</div>
                      <p className="text-[12.5px] text-[#94a3b8] leading-relaxed">
                        {tr("Сбросить размеры обложек, колонки плейлиста, слайдбары панелей, высоту спектра и порядок колонок: Артист альбома (Сетка) → Альбом (Сетка) → Трек (Сетка).")}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onResetLayout?.();
                        setResetSuccess(true);
                        setTimeout(() => setResetSuccess(false), 2000);
                      }}
                      className={`h-9 min-w-[172px] px-4 rounded-xl shadow-sm text-[12.5px] font-bold transition-all cursor-pointer flex items-center justify-center gap-2 whitespace-nowrap flex-shrink-0 select-none active:scale-[0.98] ${
                        resetSuccess
                          ? "bg-[var(--cyan)] text-black border-0 shadow-[0_0_12px_rgba(6,182,212,0.4)]"
                          : "bg-white/10 border border-white/10 text-white hover:bg-white/15 hover:border-white/20"
                      }`}
                    >
                      {resetSuccess ? (
                        <>
                          <CheckIcon className="h-4 w-4 flex-none" />
                          <span className="leading-none">{tr("Сброшено")}</span>
                        </>
                      ) : (
                        <>
                          <RefreshIcon className="h-4 w-4 flex-none opacity-80" />
                          <span className="leading-none">{tr("По умолчанию")}</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* 8. ТЕМЫ ОФОРМЛЕНИЯ (d-themes) — 10 НАУЧНЫХ ТЕМ */}
            {activeTab === "themes" && (
              <div id="d-themes" className="drawer-section space-y-4">
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Цветовые темы")}</div>
                      <div className="settings-checkbox-sub">
                        {tr("Кликните на любую карточку палитры, чтобы мгновенно перекрасить весь интерфейс Студии и спектр:")}
                      </div>
                    </div>
                  </div>

                  <div className="themes-matrix-grid">
                  {APP_THEMES_LIST.map((th) => {
                    const isSelected = settings.appTheme === th.id;
                    return (
                      <div
                        key={th.id}
                        className={`theme-card-slot ${isSelected ? "active" : ""}`}
                        data-theme-name={th.id}
                        onClick={() => {
                          updateSettings({ appTheme: th.id, seekbarTheme: "auto" });
                          applyAppTheme(th.id);
                        }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                          <span style={{ fontWeight: 700, fontSize: 13.5, color: "#ffffff" }}>{tr(th.name)}</span>
                          <span
                            className="studio-badge-accent"
                            style={{ fontSize: 12, fontWeight: 700, display: isSelected ? "inline-block" : "none" }}
                          >
                            {tr("Активна")}
                          </span>
                        </div>
                        <div className="theme-palette-swatches">
                          {th.palette.slice(0, 4).map((c, i) => (
                            <div key={i} className="swatch-dot" style={{ background: c }} />
                          ))}
                        </div>
                        <div style={{ fontSize: 12.5, lineHeight: 1.48, color: "rgba(255, 255, 255, 0.75)" }}>
                          {tr(th.description || th.subtitle)}
                        </div>
                      </div>
                    );
                  })}
                </div>
                </div>
              </div>
            )}

            {/* DSP & VST MANAGER TAB */}
            

            {/* DSP & VST MANAGER TAB */}
            {(activeTab === "dsp" || activeTab === "plugins") && (
              <DspManagerView
                settings={settings}
                updateSettings={updateSettings}
                activeOutputDevice={
                  activeOutputDevice ??
                  settings.audioDeviceId ??
                  devices.find((d) => d.is_default)?.name ??
                  null
                }
                outputDevices={devices}
              />
            )}

            {/* 7. КЭШ И ПАМЯТЬ */}
            {activeTab === "storage" && (
              <div className="space-y-5">
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Дисковое пространство и кэш")}</div>
                      <div className="settings-checkbox-sub">{tr("Мониторинг занимаемого места, настройка максимального лимита и ручная очистка.")}</div>
                    </div>
                    <button
                      onClick={loadCacheStats}
                      disabled={cacheLoading}
                      className="refresh-pill-btn"
                    >
                    <svg
                      className={`h-3 w-3 flex-none ${cacheLoading ? "animate-spin text-[var(--accent)]" : ""}`}
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.5"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
                    </svg>
                    <span>{cacheLoading ? tr("Замер...") : tr("Обновить")}</span>
                  </button>
                </div>

                {/* Status Feedback Banner */}
                {cacheFeedback && (
                  <div className="rounded-lg border-0 border-l-[3px] border-l-[var(--accent)] bg-[var(--cyan)]/10 px-3.5 py-2 text-xs text-[var(--cyan)] font-medium flex items-center justify-between animate-in fade-in duration-150">
                    <span>{cacheFeedback}</span>
                    <button onClick={() => setCacheFeedback(null)} className="text-[var(--text-faint)] hover:text-white p-1"><CloseIcon className="h-3.5 w-3.5" /></button>
                  </div>
                )}

                {/* Storage Meter Gauge */}
                <div className="storage-meter-box">
                  <div className="storage-meter-header">
                    <span>
                      {tr("Занято кэшем:")} <strong>{formatBytes(cacheStats?.total_bytes ?? 0)}</strong> {tr("из")} <strong>{((settings.maxCacheMb || 4096) / 1024).toFixed((settings.maxCacheMb || 4096) % 1024 === 0 ? 0 : 1)} {tr("ГБ")}</strong>
                    </span>
                    <span className="storage-percent-label">
                      {Math.min(
                        100,
                        Math.round(
                          ((cacheStats?.total_bytes ?? 0) /
                            ((settings.maxCacheMb || 4096) * 1024 * 1024)) *
                            100
                        )
                      )}%
                    </span>
                  </div>

                  <div className="storage-bar-outer">
                    <div
                      className="storage-bar-fill"
                      style={{
                        width: `${Math.max(
                          2,
                          Math.min(
                            100,
                            Math.round(
                              ((cacheStats?.total_bytes ?? 0) /
                                ((settings.maxCacheMb || 4096) * 1024 * 1024)) *
                                100
                            )
                          )
                        )}%`,
                      }}
                    />
                  </div>

                  {/* Breakdown Grid */}
                  <div className="storage-breakdown-grid">
                    <div className="storage-item-card">
                      <div className="storage-item-top">
                        <span className="storage-item-title">
                          <span style={{ color: "#60a5fa" }}><ImageIcon className="h-3.5 w-3.5" /></span>
                          <span>{tr("Обложки альбомов (SQLite)")}</span>
                        </span>
                        <span className="storage-item-bytes">{formatBytes(cacheStats?.art_cache_bytes ?? 0)}</span>
                      </div>
                      <div className="storage-item-desc">{cacheStats?.art_count ?? 0} {tr("уникальных обложек в базе")}</div>
                    </div>

                    <div className="storage-item-card">
                      <div className="storage-item-top">
                        <span className="storage-item-title">
                          <span style={{ color: "#818cf8" }}><WaveformIcon className="h-3.5 w-3.5" /></span>
                          <span>{tr("Пики амплитуды волн")}</span>
                        </span>
                        <span className="storage-item-bytes">{formatBytes(cacheStats?.waveforms_cache_bytes ?? 0)}</span>
                      </div>
                      <div className="storage-item-desc">{cacheStats?.waveforms_count ?? 0} {tr("треков с просчитанной волной")}</div>
                    </div>

                    <div className="storage-item-card">
                      <div className="storage-item-top">
                        <span className="storage-item-title">
                          <span style={{ color: "#34d399" }}><GlobeIcon className="h-3.5 w-3.5" /></span>
                          <span>{tr("Графический кэш интерфейса")}</span>
                        </span>
                        <span className="storage-item-bytes">{formatBytes(cacheStats?.webview_cache_bytes ?? 0)}</span>
                      </div>
                      <div className="storage-item-desc">{tr("Временные файлы рендеринга и графики")}</div>
                    </div>

                    <div className="storage-item-card">
                      <div className="storage-item-top">
                        <span className="storage-item-title">
                          <span style={{ color: "#c084fc" }}><ScaleIcon className="h-3.5 w-3.5" /></span>
                          <span>{tr("Маркеры громкости (ReplayGain)")}</span>
                        </span>
                        <span className="storage-item-bytes">{formatBytes(cacheStats?.replaygain_cache_bytes ?? 0)}</span>
                      </div>
                      <div className="storage-item-desc">{cacheStats?.replaygain_count ?? 0} {tr("треков с метаданными EBU R128")}</div>
                    </div>

                    <div className="storage-item-card">
                      <div className="storage-item-top">
                        <span className="storage-item-title">
                          <span style={{ color: "#a78bfa" }}><CodecsIcon className="h-3.5 w-3.5" /></span>
                          <span>{tr("Cinema: перекодированное видео")}</span>
                        </span>
                        <span className="storage-item-bytes">{formatBytes(cacheStats?.video_transcode_bytes ?? 0)}</span>
                      </div>
                      <div className="storage-item-desc">{cacheStats?.video_transcode_count ?? 0} {tr("готовых файлов на диске")}</div>
                    </div>

                    <div className="storage-item-card">
                      <div className="storage-item-top">
                        <span className="storage-item-title">
                          <span style={{ color: "#22d3ee" }}><ImageIcon className="h-3.5 w-3.5" /></span>
                          <span>{tr("Cinema: превью витрины")}</span>
                        </span>
                        <span className="storage-item-bytes">{formatBytes(cacheStats?.video_thumbs_bytes ?? 0)}</span>
                      </div>
                      <div className="storage-item-desc">{cacheStats?.video_thumbs_count ?? 0} {tr("миниатюр в базе данных")}</div>
                    </div>

                    {/* Play Stats Card */}
                    <div className="storage-item-card wide">
                      <div className="storage-item-top">
                        <span className="storage-item-title">
                          <span style={{ color: "#38bdf8" }}><ChartIcon className="h-3.5 w-3.5" /></span>
                          <span>{tr("Статистика прослушиваний треков")}</span>
                        </span>
                        <span className="storage-item-bytes tabular-nums">
                          {cacheStats?.play_stats_total_plays ?? 0} {tr("просл.")}
                        </span>
                      </div>
                      <div className="storage-item-desc">
                        {trf(
                          "{0} треков воспроизводилось хотя бы раз (индекс {1})",
                          cacheStats?.play_stats_tracks_count ?? 0,
                          formatBytes(cacheStats?.play_stats_bytes ?? 0),
                        )}
                      </div>
                    </div>

                    {/* Wide DB Card */}
                    <div className="storage-item-card wide">
                      <div className="storage-item-top">
                        <span className="storage-item-title">
                          <span style={{ color: "#fbbf24" }}><DatabaseIcon className="h-4 w-4" /></span>
                          <span>{tr("База данных медиатеки")}</span>
                        </span>
                        <span className="storage-item-bytes">{formatBytes(cacheStats?.db_file_bytes ?? 0)}</span>
                      </div>
                      <div className="storage-item-desc">{tr("Файл library.db + журнал опережающей записи WAL")}</div>
                    </div>
                  </div>
                </div>
                </div>

                {/* Limit Configuration */}
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Максимальный объём кэша (Лимит на диске)")}</div>
                      <div className="settings-checkbox-sub">{tr("Задаёт максимальный объём диска для обложек, волновых форм и графики. При заполнении самые старые файлы будут автоматически очищаться.")}</div>
                    </div>
                  </div>

                <div className="storage-presets-row">
                  <div className="storage-preset-btn-group">
                    {[1024, 2048, 4096, 6144, 8192].map((mb) => (
                      <button
                        key={mb}
                        onClick={() => {
                          updateSettings({ maxCacheMb: mb });
                          cacheApi.setLimit(mb);
                        }}
                        className={`storage-preset-btn ${settings.maxCacheMb === mb ? "active" : ""}`}
                      >
                        {trf("{0} ГБ", mb / 1024)}
                      </button>
                    ))}
                  </div>

                  <div className="storage-manual-input-box">
                    <span>{tr("Вручную:")}</span>
                    <input
                      type="number"
                      min={1024}
                      max={32768}
                      step={512}
                      value={settings.maxCacheMb || 4096}
                      onChange={(e) => {
                        const val = Math.max(1024, parseInt(e.target.value) || 4096);
                        updateSettings({ maxCacheMb: val });
                        cacheApi.setLimit(val);
                      }}
                      className="storage-manual-input"
                    />
                    <span className="storage-manual-unit">{tr("МБ")}</span>
                  </div>
                </div>
                </div>

                {/* Manual Cleanup Actions */}
                <div className="settings-group-card">
                  <div className="settings-group-card-header">
                    <div>
                      <div className="settings-group-card-title">{tr("Ручная очистка")}</div>
                      <div className="settings-checkbox-sub">{tr("Освобождает место на диске. Ваши плейлисты, медиатека, теги аудио и пути к файлам остаются нетронутыми.")}</div>
                    </div>
                  </div>

                <div className="cleanup-actions-container" onMouseLeave={() => handleHoverCleanup(null)}>
                  {/* Hero Full Purge Button */}
                  <button
                    onClick={() => handleClearCache("all")}
                    disabled={clearingScope !== null}
                    onMouseEnter={() =>
                      handleHoverCleanup(
                        tr("Полная очистка: удаляет все сохранённые обложки, формы волны и графический кэш, а также сжимает базу данных. Освобождает максимум места на диске."),
                      )
                    }
                    onMouseLeave={() => handleHoverCleanup(null)}
                    className={`cleanup-action-btn full-purge ${
                      clearingScope === "all" ? "opacity-75 cursor-not-allowed" : ""
                    }`}
                  >
                    {clearingScope === "all" ? (
                      <ActionSpinner className="h-4 w-4 flex-none animate-spin text-[var(--accent)]" />
                    ) : (
                      <TrashIcon className="h-4 w-4 flex-none" />
                    )}
                    <span>{clearingScope === "all" ? tr("Очистка всего кэша...") : tr("Очистить весь кэш (Полный сброс и сжатие)")}</span>
                  </button>

                  {/* 3x2 Grid for sub-actions */}
                  <div className="cleanup-actions-grid">
                    <button
                      onClick={() => handleClearCache("art")}
                      disabled={clearingScope !== null}
                      onMouseEnter={() =>
                        handleHoverCleanup(
                          tr("Сброс обложек: удаляет сохранённые миниатюры альбомов и треков. Полезно, если вы обновили картинки в аудиофайлах и хотите загрузить свежие."),
                        )
                      }
                      onMouseLeave={() => handleHoverCleanup(null)}
                      className="cleanup-action-btn"
                    >
                      {clearingScope === "art" ? (
                        <ActionSpinner className="h-3.5 w-3.5 flex-none animate-spin text-[var(--cyan)]" />
                      ) : (
                        <span style={{ color: "#60a5fa" }}><ImageIcon className="h-3.5 w-3.5 flex-none" /></span>
                      )}
                      <span>{clearingScope === "art" ? tr("Очистка...") : tr("Сбросить обложки")}</span>
                    </button>

                    <button
                      onClick={() => handleClearCache("waveforms")}
                      disabled={clearingScope !== null}
                      onMouseEnter={() =>
                        handleHoverCleanup(
                          tr("Сброс форм волны: удаляет сохранённые графики звуковой дорожки. При запуске треков графики волны рассчитаются заново."),
                        )
                      }
                      onMouseLeave={() => handleHoverCleanup(null)}
                      className="cleanup-action-btn"
                    >
                      {clearingScope === "waveforms" ? (
                        <ActionSpinner className="h-3.5 w-3.5 flex-none animate-spin text-[var(--cyan)]" />
                      ) : (
                        <span style={{ color: "#818cf8" }}><WaveformIcon className="h-3.5 w-3.5 flex-none" /></span>
                      )}
                      <span>{clearingScope === "waveforms" ? tr("Очистка...") : tr("Сбросить формы волны")}</span>
                    </button>

                    <button
                      onClick={() => handleClearCache("webview")}
                      disabled={clearingScope !== null}
                      onMouseEnter={() =>
                        handleHoverCleanup(
                          tr("Графический кэш: удаляет временные данные отрисовки интерфейса. Настройки и медиатека остаются нетронутыми."),
                        )
                      }
                      onMouseLeave={() => handleHoverCleanup(null)}
                      className="cleanup-action-btn"
                    >
                      {clearingScope === "webview" ? (
                        <ActionSpinner className="h-3.5 w-3.5 flex-none animate-spin text-[var(--cyan)]" />
                      ) : (
                        <span style={{ color: "#34d399" }}><GlobeIcon className="h-3.5 w-3.5 flex-none" /></span>
                      )}
                      <span>{clearingScope === "webview" ? tr("Очистка...") : tr("Очистить графический кэш")}</span>
                    </button>

                    <button
                      onClick={() => handleClearCache("replaygain")}
                      disabled={clearingScope !== null}
                      onMouseEnter={() =>
                        handleHoverCleanup(
                          tr("Сброс ReplayGain: удаляет сохранённые маркеры громкости треков. При включённом авто-выравнивании громкости библиотека заново проанализирует треки."),
                        )
                      }
                      onMouseLeave={() => handleHoverCleanup(null)}
                      className="cleanup-action-btn"
                    >
                      {clearingScope === "replaygain" ? (
                        <ActionSpinner className="h-3.5 w-3.5 flex-none animate-spin text-[var(--cyan)]" />
                      ) : (
                        <span style={{ color: "#c084fc" }}><ScaleIcon className="h-3.5 w-3.5 flex-none" /></span>
                      )}
                      <span>{clearingScope === "replaygain" ? tr("Очистка...") : tr("Сбросить ReplayGain")}</span>
                    </button>

                    <button
                      onClick={() => handleClearCache("play_stats")}
                      disabled={clearingScope !== null}
                      onMouseEnter={() =>
                        handleHoverCleanup(
                          tr("Сброс статистики: обнуляет счётчики прослушиваний всех треков. Файлы, плейлисты и кэш обложек остаются нетронутыми."),
                        )
                      }
                      onMouseLeave={() => handleHoverCleanup(null)}
                      className="cleanup-action-btn"
                    >
                      {clearingScope === "play_stats" ? (
                        <ActionSpinner className="h-3.5 w-3.5 flex-none animate-spin text-[var(--cyan)]" />
                      ) : (
                        <span style={{ color: "#38bdf8" }}><ChartIcon className="h-3.5 w-3.5 flex-none" /></span>
                      )}
                      <span>{clearingScope === "play_stats" ? tr("Сброс...") : tr("Сбросить прослушивания")}</span>
                    </button>
                  </div>

                  {/* Interactive hover description hint bar */}
                  <div
                    className={`rounded-xl px-3.5 py-2.5 min-h-[48px] overflow-hidden flex items-center transition-all duration-200 ease-out shadow-sm ${
                      hoveredCleanupAction
                        ? "border-0 border-l-[3px] border-l-[var(--accent)] bg-[var(--bg-surface-hover)]"
                        : "border-0 bg-[var(--bg-well)]"
                    }`}
                  >
                    <div className="relative w-full min-h-[32px] flex items-center">
                      <div
                        className={`transition-opacity duration-200 ease-out flex items-center gap-1.5 ${
                          hoveredCleanupAction ? "opacity-100" : "opacity-0 pointer-events-none absolute inset-0"
                        }`}
                      >
                        <InfoIcon className="h-3.5 w-3.5 text-[var(--cyan)] flex-none self-start mt-0.5" />
                        <div className="text-xs leading-relaxed text-white">
                          <span className="text-[var(--cyan)] font-semibold mr-1.5">{tr("Подсказка:")}</span>
                          <span>{hoveredCleanupAction}</span>
                        </div>
                      </div>
                      <div
                        className={`text-[12px] leading-relaxed text-[var(--text-secondary)] italic transition-opacity duration-200 ease-out flex items-center ${
                          hoveredCleanupAction ? "opacity-0 pointer-events-none absolute inset-0" : "opacity-100"
                        }`}
                      >
                        {tr("Наведите курсор на кнопку очистки, чтобы увидеть подробное описание действия.")}
                      </div>
                    </div>
                  </div>
                  <p className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed mt-2.5">
                    {tr("Кэш Wavedrift Cinema (перекодированные видео и превью) управляется отдельно — в настройках самого Cinema.")}
                  </p>
                </div>
                </div>

                {/* Unrooted tracks: dropped via drag-and-drop from a folder that
                    was never added as a watched root — invisible to rescan,
                    orphan-cleanup, and cache-clearing alike, so they need their
                    own explicit removal path. Only shown when there's actually
                    something to remove. */}
                {unrootedCount !== null && unrootedCount > 0 && (
                  <div className="settings-group-card">
                    <div className="settings-group-card-header">
                      <div className="flex items-center gap-2">
                        <div className="settings-group-card-title">{tr("Треки без привязки к папке")}</div>
                        <span className="studio-badge-warning">
                          {unrootedCount} {unrootedCount === 1 ? tr("трек") : tr("треков")}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={handleToggleUnrootedList}
                        className="flex items-center gap-1.5 rounded-lg border-0 bg-[var(--panel-3)] px-2.5 py-1 text-xs text-white hover:bg-[var(--panel-4)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                      >
                        <ChevronDownIcon
                          className={`h-3.5 w-3.5 transition-transform duration-200 ${
                            showUnrootedList ? "rotate-180 text-[var(--accent)]" : ""
                          }`}
                        />
                        <span>{showUnrootedList ? tr("Скрыть список") : trf("Посмотреть список ({0})", unrootedCount)}</span>
                      </button>
                    </div>

                    <p className="text-[12.5px] text-[var(--text-secondary)] leading-relaxed">
                      {tr("Эти треки попали в медиатеку через перетаскивание файла или плейлиста из папок, которые не добавлены в отслеживаемые. Они не проверяются при пересканировании медиатеки и не очищаются кэшем. Файлы на диске не удаляются.")}
                    </p>

                    {/* Expandable Tracks Inspection Panel */}
                    {showUnrootedList && (
                      <div className="rounded-xl bg-[var(--bg-well)] p-4 space-y-3.5 shadow-md border-0 animate-in fade-in duration-200">
                        {/* Search & Stats Bar */}
                        <div className="flex items-center gap-2.5">
                          <div className="relative flex-1">
                            <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-[var(--text-dim)]" />
                            <input
                              type="text"
                              value={unrootedSearch}
                              onChange={(e) => setUnrootedSearch(e.target.value)}
                              placeholder={tr("Поиск по названию, артисту, альбому или пути...")}
                              className="w-full rounded-lg border-0 bg-[var(--panel-3)] pl-8 pr-7 py-1.5 text-[13px] text-white placeholder-[var(--text-dim)] outline-none focus:ring-1 focus:ring-[var(--accent)]"
                            />
                            {unrootedSearch && (
                              <button
                                type="button"
                                onClick={() => setUnrootedSearch("")}
                                className="absolute right-2 top-1/2 -translate-y-1/2 text-[12px] text-[var(--text-dim)] hover:text-white"
                              >
                                <CloseIcon className="h-3 w-3" />
                              </button>
                            )}
                          </div>
                          <button
                            type="button"
                            onClick={loadUnrootedTracksList}
                            disabled={loadingUnrootedTracks}
                            title={tr("Обновить список треков")}
                            className="flex items-center gap-1 rounded-lg border-0 bg-[var(--panel-3)] px-2.5 py-1.5 text-[12.5px] font-semibold text-[var(--text-dim)] hover:bg-[var(--panel-4)] hover:text-white transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            <ActionSpinner className={`h-3 w-3 ${loadingUnrootedTracks ? "animate-spin text-[var(--accent)]" : ""}`} />
                            <span className="hidden sm:inline">{tr("Обновить")}</span>
                          </button>
                        </div>

                        {/* List Content */}
                        {loadingUnrootedTracks && unrootedTracks === null ? (
                          <div className="flex items-center justify-center py-8 gap-2 text-[12.5px] text-[var(--text-dim)]">
                            <ActionSpinner className="h-4 w-4 animate-spin text-[var(--cyan)]" />
                            <span>{tr("Загрузка списка треков...")}</span>
                          </div>
                        ) : (() => {
                          const list = unrootedTracks ?? [];
                          const query = unrootedSearch.trim().toLowerCase();
                          const filtered = query
                            ? list.filter((t) =>
                                (t.title && t.title.toLowerCase().includes(query)) ||
                                (t.artist && t.artist.toLowerCase().includes(query)) ||
                                (t.album && t.album.toLowerCase().includes(query)) ||
                                (t.path && t.path.toLowerCase().includes(query)) ||
                                (t.codec && t.codec.toLowerCase().includes(query))
                              )
                            : list;

                          if (list.length === 0) {
                            return (
                              <div className="py-6 text-center text-[12.5px] text-[var(--text-dim)]">
                                {tr("В медиатеке нет треков без привязки к папке.")}
                              </div>
                            );
                          }

                          if (filtered.length === 0) {
                            return (
                              <div className="py-6 text-center text-[12.5px] text-[var(--text-dim)]">
                                {tr("По запросу «")}{unrootedSearch}{tr("» ничего не найдено.")}
                              </div>
                            );
                          }

                          return (
                            <div className="space-y-2">
                              <div className="flex items-center justify-between text-[12.5px] text-[#94a3b8] px-1 font-medium">
                                <span>
                                  {tr("Показано")} {filtered.length} {tr("из")} {list.length} {tr("треков")}
                                </span>
                                <span>
                                  {tr("Общая длительность:")}{" "}
                                  <strong className="text-white font-mono">
                                    {fmtTrackDuration(filtered.reduce((sum, t) => sum + (t.duration_ms || 0), 0))}
                                  </strong>
                                </span>
                              </div>

                              <div className="max-h-72 overflow-y-auto pr-1 space-y-1.5 custom-scrollbar">
                                {filtered.map((track, idx) => {
                                  const isCopied = copiedTrackId === track.id;
                                  const isDeleting = removingSingleTrackId === track.id;

                                  return (
                                    <div
                                      key={track.id}
                                      className="group flex flex-col gap-1.5 rounded-xl border-0 bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)] p-3 transition-colors shadow-sm"
                                    >
                                      {/* Top Row: Index, Title, Artist, Tech badges, Actions */}
                                      <div className="flex items-center justify-between gap-2.5">
                                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                                          <span className="font-mono text-[12px] text-[#94a3b8] w-5 text-right flex-none">
                                            {idx + 1}.
                                          </span>
                                          <div className="min-w-0 flex-1 truncate">
                                            <span className="font-semibold text-[13.5px] text-white group-hover:text-[var(--cyan)] transition-colors truncate mr-1.5">
                                              {track.title || tr("Без названия")}
                                            </span>
                                            {track.artist && (
                                              <span className="text-[13px] text-[#94a3b8] truncate">
                                                — {track.artist}
                                              </span>
                                            )}
                                          </div>
                                        </div>

                                        <div className="flex items-center gap-2 flex-none">
                                          {track.codec && (
                                            <span className="rounded-lg bg-white/10 border-0 px-2 py-0.5 text-[12px] font-mono text-white font-medium">
                                              {track.codec.toUpperCase()}
                                            </span>
                                          )}
                                          {track.bitrate_kbps && track.bitrate_kbps > 0 && (
                                            <span className="rounded-lg bg-white/10 border-0 px-2 py-0.5 text-[12px] font-mono text-[#94a3b8] tabular-nums">
                                              {track.bitrate_kbps} kbps
                                            </span>
                                          )}
                                          <span className="font-mono text-[12px] text-[#94a3b8] ml-1 tabular-nums">
                                            {fmtTrackDuration(track.duration_ms)}
                                          </span>

                                          {/* Action Buttons */}
                                          <div className="flex items-center gap-1 ml-2">
                                            <button
                                              type="button"
                                              onClick={() => handleRevealInExplorer(track)}
                                              title={tr("Показать файл в Проводнике Windows")}
                                              className="rounded p-1 text-[var(--text-dim)] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
                                            >
                                              <FolderOpenIcon className="h-3.5 w-3.5" />
                                            </button>

                                            <button
                                              type="button"
                                              onClick={() => handleCopyTrackPath(track)}
                                              title={isCopied ? tr("Путь скопирован!") : tr("Скопировать полный путь файла")}
                                              className={`rounded p-1 transition-colors cursor-pointer ${
                                                isCopied
                                                  ? "bg-emerald-500/20 text-emerald-400"
                                                  : "text-[var(--text-dim)] hover:bg-white/10 hover:text-white"
                                              }`}
                                            >
                                              {isCopied ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
                                            </button>

                                            <button
                                              type="button"
                                              onClick={() => handleRemoveSingleTrack(track)}
                                              disabled={isDeleting}
                                              title={tr("Удалить этот трек из медиатеки")}
                                              className="rounded p-1 text-[var(--text-dim)] hover:bg-[var(--accent)]/15 hover:text-[var(--accent)] transition-colors disabled:opacity-50 cursor-pointer"
                                            >
                                              {isDeleting ? (
                                                <ActionSpinner className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
                                              ) : (
                                                <TrashIcon className="h-3.5 w-3.5" />
                                              )}
                                            </button>
                                          </div>
                                        </div>
                                      </div>

                                      {/* Bottom Row: Album & Full File Path */}
                                      <div className="flex items-center justify-between gap-2 pl-7 text-[12px] text-[#94a3b8]">
                                        <div className="truncate flex-1 font-mono select-all text-[12px] text-[var(--text-secondary)]" title={track.path}>
                                          {track.path}
                                        </div>
                                        {track.album && (
                                          <div className="truncate max-w-[200px] text-right text-[12px] text-[#94a3b8] flex-none">
                                            {track.album} {track.year ? `(${track.year})` : ""}
                                          </div>
                                        )}
                                      </div>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          );
                        })()}
                      </div>
                    )}

                    {/* Bulk Delete Button */}
                    <div className="flex items-center gap-3">
                      <button
                        onClick={handleRemoveUnrooted}
                        disabled={removingUnrooted}
                        className={`flex flex-1 items-center justify-center gap-2 rounded-lg border-0 px-3.5 py-2.5 text-[12.5px] font-semibold transition-all duration-150 cursor-pointer ${
                          removingUnrooted
                            ? "bg-black/75 text-[var(--text-muted)] shadow-inner cursor-not-allowed"
                            : "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] text-[var(--accent)] hover:bg-[color-mix(in_srgb,var(--accent)_22%,transparent)] hover:text-white hover:shadow-[0_4px_16px_color-mix(in_srgb,var(--accent)_25%,transparent)]"
                        }`}
                      >
                        {removingUnrooted ? (
                          <ActionSpinner className="h-3.5 w-3.5 flex-none animate-spin text-[var(--accent)]" />
                        ) : (
                          <TrashIcon className="h-3.5 w-3.5 flex-none" />
                        )}
                        <span>{removingUnrooted ? tr("Удаление треков из медиатеки...") : trf("Удалить все ({0}) из библиотеки", unrootedCount)}</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Drawer Footer */}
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
    </div>
  );
});
