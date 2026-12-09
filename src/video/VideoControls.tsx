import React, { useRef, useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { CinemaIcon } from "../components/CinemaIcon";
import { linearToDb, dbToLinear, fmtDb } from "../lib/visual";
import type { VideoAspectRatio } from "./videoSettings";
import type { VideoMediaInfo, VideoAudioTrackInfo } from "../api";
import { tr, trf, useLanguage } from "../lib/i18n";
import { CheckIcon, FolderIcon, SlidersIcon } from "../components/icons";

interface VideoControlsProps {
  visible: boolean;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  bufferedRanges: { start: number; end: number }[];
  transcodeProgress?: { pct: number } | null;
  transcodeIsReencode?: boolean;
  title: string;
  queueInfo?: { index: number; total: number };
  mediaInfo?: VideoMediaInfo | null;
  audioTracks?: VideoAudioTrackInfo[];
  selectedAudioTrack?: number;
  selectedAudioTrackIndex?: number;
  onSelectAudioTrack?: (index: number) => void;
  onPlayPause: () => void;
  onPrevTrack?: () => void;
  onNextTrack?: () => void;
  onSeek: (time: number) => void;
  onStepFrame: (forward: boolean) => void;
  onSkip: (deltaSec: number) => void;
  volume: number;
  muted: boolean;
  onVolumeChange: (vol: number) => void;
  onToggleMute: () => void;
  playbackSpeed: number;
  onSpeedChange: (speed: number) => void;
  aspectRatio: VideoAspectRatio;
  onAspectRatioChange: (aspect: VideoAspectRatio) => void;
  isFullscreen: boolean;
  onToggleFullscreen: () => void;
  isPiP: boolean;
  onTogglePiP: () => void;
  isShowcaseOpen?: boolean;
  onToggleShowcase?: () => void;
  alwaysOnTop: boolean;
  onToggleAlwaysOnTop: () => void;
  hardwareAcceleration?: boolean;
  onToggleHardwareAcceleration?: () => void;
  forceDirectPlay?: boolean;
  onToggleDirectPlay?: () => void;
  isSidebarOpen?: boolean;
  onToggleSubtitlesDrawer: () => void;
  onToggleEqualizerDrawer: () => void;
  onTogglePlaylistDrawer: () => void;
  onToggleSettingsDrawer: () => void;
  onOpenConverter: () => void;
  onCaptureScreenshot: () => void;
  onCopyScreenshot?: () => void;
  onOpenScreenshotsFolder?: () => void;
  onSelectScreenshotsFolder?: () => void;
  onOpenFiles: () => void;
}

function formatTime(sec: number): string {
  if (isNaN(sec) || sec < 0) return "0:00";
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  if (h > 0) {
    return `${h}:${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }
  return `${m}:${s.toString().padStart(2, "0")}`;
}

const SPEED_OPTIONS = [0.25, 0.5, 0.75, 1.0, 1.25, 1.5, 1.75, 2.0, 3.0];
const ASPECT_OPTIONS: { key: VideoAspectRatio; label: string }[] = [
  { key: "fit", label: "По размеру (Fit)" },
  { key: "fill", label: "Заполнение (Crop)" },
  { key: "16:9", label: "16 : 9" },
  { key: "4:3", label: "4 : 3" },
  { key: "21:9", label: "21 : 9 (Cinema)" },
  { key: "original", label: "Исходный (1:1)" },
];

// Clean monochrome SVG outline icons (matching Studio style)

function SettingsIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
    </svg>
  );
}

function PinIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="17" x2="12" y2="22" />
      <path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a1 1 0 0 0 1-1V3a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v2a1 1 0 0 0 1 1h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z" />
    </svg>
  );
}

function ListIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="8" y1="6" x2="21" y2="6" />
      <line x1="8" y1="12" x2="21" y2="12" />
      <line x1="8" y1="18" x2="21" y2="18" />
      <line x1="3" y1="6" x2="3.01" y2="6" />
      <line x1="3" y1="12" x2="3.01" y2="12" />
      <line x1="3" y1="18" x2="3.01" y2="18" />
    </svg>
  );
}

function ShowcaseIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="7" height="7"/>
      <rect x="14" y="3" width="7" height="7"/>
      <rect x="14" y="14" width="7" height="7"/>
      <rect x="3" y="14" width="7" height="7"/>
    </svg>
  );
}

function ConvertIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 12v-3a3 3 0 0 1 3-3h13m0 0-3-3m3 3-3 3" />
      <path d="M20 12v3a3 3 0 0 1-3 3H4m0 0 3 3m-3-3 3-3" />
    </svg>
  );
}

function SubtitlesIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect width="20" height="15" x="2" y="4.5" rx="2" />
      <path d="M7 15h4M15 15h2M7 11h2M13 11h4" />
    </svg>
  );
}

function CameraIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
      <circle cx="12" cy="13" r="3" />
    </svg>
  );
}

function MaximizeIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="15 3 21 3 21 9" />
      <polyline points="9 21 3 21 3 15" />
      <line x1="21" y1="3" x2="14" y2="10" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  );
}

function MinimizeIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="4 14 10 14 10 20" />
      <polyline points="20 10 14 10 14 4" />
      <line x1="14" y1="10" x2="21" y2="3" />
      <line x1="3" y1="21" x2="10" y2="14" />
    </svg>
  );
}

function PiPIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect width="18" height="14" x="3" y="5" rx="2" />
      <rect width="7" height="5" x="12" y="12" rx="1" />
    </svg>
  );
}

function VolumeMuteIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <line x1="23" y1="9" x2="17" y2="15" />
      <line x1="17" y1="9" x2="23" y2="15" />
    </svg>
  );
}

function VolumeLowIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    </svg>
  );
}

function VolumeHighIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
      <path d="M19.07 4.93a10 10 0 0 1 0 14.14" />
    </svg>
  );
}

function PlayIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <polygon points="5 3 19 12 5 21 5 3" />
    </svg>
  );
}

function PauseIcon({ className = "w-4 h-4" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <rect x="6" y="4" width="4" height="16" rx="1" />
      <rect x="14" y="4" width="4" height="16" rx="1" />
    </svg>
  );
}

function StepBackIcon({ className = "w-3 h-3" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="19 20 9 12 19 4 19 20" />
      <line x1="5" y1="19" x2="5" y2="5" />
    </svg>
  );
}

function StepForwardIcon({ className = "w-3 h-3" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="5 4 15 12 5 20 5 4" />
      <line x1="19" y1="5" x2="19" y2="19" />
    </svg>
  );
}

export const VideoControlsOverlay: React.FC<VideoControlsProps> = ({
  visible,
  isPlaying,
  currentTime,
  duration,
  bufferedRanges,
  transcodeProgress,
  transcodeIsReencode = false,
  title,
  queueInfo,
  mediaInfo,
  audioTracks,
  selectedAudioTrack,
  selectedAudioTrackIndex = 0,
  onSelectAudioTrack,
  onPlayPause,
  onPrevTrack,
  onNextTrack,
  onSeek,
  onStepFrame,
  onSkip,
  volume,
  muted,
  onVolumeChange,
  onToggleMute,
  playbackSpeed,
  onSpeedChange,
  aspectRatio,
  onAspectRatioChange,
  isFullscreen,
  onToggleFullscreen,
  isPiP,
  onTogglePiP,
  isShowcaseOpen = false,
  onToggleShowcase,
  alwaysOnTop,
  onToggleAlwaysOnTop,
  hardwareAcceleration = true,
  onToggleHardwareAcceleration,
  forceDirectPlay,
  onToggleDirectPlay,
  isSidebarOpen = false,
  onToggleSubtitlesDrawer,
  onToggleEqualizerDrawer,
  onTogglePlaylistDrawer,
  onToggleSettingsDrawer,
  onOpenConverter,
  onCaptureScreenshot,
  onCopyScreenshot,
  onOpenScreenshotsFolder,
  onSelectScreenshotsFolder,
  onOpenFiles,
}) => {
  useLanguage();
  const seekbarRef = useRef<HTMLDivElement>(null);
  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverPosPercent, setHoverPosPercent] = useState<number>(0);
  const [isDragging, setIsDragging] = useState<boolean>(false);
  const [showSpeedMenu, setShowSpeedMenu] = useState<boolean>(false);
  const [showAspectMenu, setShowAspectMenu] = useState<boolean>(false);
  const [showScreenshotMenu, setShowScreenshotMenu] = useState<boolean>(false);
  const [audioMenuLocation, setAudioMenuLocation] = useState<"top" | "bottom" | null>(null);
  const [showDecodeHelp, setShowDecodeHelp] = useState<boolean>(false);
  const decodeHelpBtnRef = useRef<HTMLButtonElement | null>(null);
  const [decodeHelpPos, setDecodeHelpPos] = useState<{ top: number; left: number } | null>(null);

  const availableAudioTracks = audioTracks || mediaInfo?.audio_tracks || [];
  const activeAudioTrackIdx =
    selectedAudioTrack !== undefined ? selectedAudioTrack : selectedAudioTrackIndex;

  const progressPct = duration > 0 ? (currentTime / duration) * 100 : 0;

  const anyInlineMenuOpen =
    showSpeedMenu || showAspectMenu || showScreenshotMenu || audioMenuLocation !== null;
  const anyMenuOpen = anyInlineMenuOpen || showDecodeHelp;

  const closeAllMenus = () => {
    setShowSpeedMenu(false);
    setShowAspectMenu(false);
    setShowScreenshotMenu(false);
    setAudioMenuLocation(null);
    setShowDecodeHelp(false);
  };

  useEffect(() => {
    if (!anyMenuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        closeAllMenus();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [anyMenuOpen]);

  const handleSeekbarMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!seekbarRef.current || duration <= 0) return;
    const rect = seekbarRef.current.getBoundingClientRect();
    const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setHoverTime(pos * duration);
    setHoverPosPercent(pos * 100);
  };

  const handleSeekbarMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!seekbarRef.current || duration <= 0) return;
    setIsDragging(true);
    const rect = seekbarRef.current.getBoundingClientRect();
    const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    onSeek(pos * duration);
  };

  useEffect(() => {
    if (!isDragging) return;

    const handleMouseMove = (e: MouseEvent) => {
      if (!seekbarRef.current || duration <= 0) return;
      const rect = seekbarRef.current.getBoundingClientRect();
      const pos = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      onSeek(pos * duration);
    };

    const handleMouseUp = () => {
      setIsDragging(false);
    };

    window.addEventListener("mousemove", handleMouseMove);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [isDragging, duration, onSeek]);

  return (
    <div
      className={`absolute inset-0 pointer-events-none flex flex-col justify-between transition-[opacity,visibility] duration-300 z-30 ${
        visible ? "opacity-100 visible" : "opacity-0 invisible pointer-events-none"
      }`}
    >
      {anyInlineMenuOpen && (
        <div
          className="pointer-events-auto fixed inset-0 z-40 bg-transparent"
          onClick={closeAllMenus}
        />
      )}

      {/* Top Header Bar */}
      <div className="relative z-50 pointer-events-auto flex items-center justify-between gap-2 @[720px]:gap-3 px-3 @[720px]:px-5 py-3 bg-gradient-to-b from-black/90 via-black/40 to-transparent select-none min-w-0">
        <div className="flex items-center gap-2 @[720px]:gap-3 flex-1 min-w-0 bg-[var(--panel)]/95 px-2.5 @[720px]:px-4 py-2 rounded-2xl border-0 shadow-2xl backdrop-blur-md">
          <button
            onClick={onOpenFiles}
            title={tr("Открыть видеофайл")}
            className="flex items-center gap-1.5 px-2.5 @[640px]:px-3.5 py-1.5 bg-[var(--panel-2)] hover:bg-[var(--accent)] hover:text-[#090a14] text-[var(--text)] rounded-xl text-[13px] font-bold border-0 transition-all flex-none shadow-sm cursor-pointer whitespace-nowrap"
          >
            <FolderIcon className="w-4 h-4 flex-none" />
            <span className="hidden @[640px]:inline">{tr("Открыть")}</span>
          </button>
          <span className="text-[13.5px] font-semibold text-white min-w-0 flex-1 drop-shadow flex items-center gap-2 overflow-hidden">
            <CinemaIcon size={16} className="w-4 h-4 flex-none text-[var(--accent)]" />
            <span className="truncate min-w-0 flex-1" title={title || "Wavedrift Cinema"}>
              {queueInfo && queueInfo.total > 0 && queueInfo.index >= 0 ? `[${queueInfo.index + 1}/${queueInfo.total}] ` : ""}
              {title || "Wavedrift Cinema"}
            </span>
          </span>

          {/* Stream Badges — progressively disclosed by actual viewport width so title never crushes */}
          <div className="hidden @[740px]:flex items-center gap-1.5 flex-none ml-1">
            <span
              onClick={onToggleHardwareAcceleration}
              className={`px-2.5 py-1 rounded-lg text-[12.5px] font-mono font-bold tracking-tight cursor-pointer transition-all border-0 shadow-sm select-none ${
                hardwareAcceleration
                  ? "bg-[var(--accent)]/25 text-[var(--accent)] shadow-[0_0_10px_var(--accent-glow)]/25 hover:bg-[var(--accent)]/35"
                  : "bg-[var(--panel-2)] text-[var(--text-dim)] hover:bg-[var(--panel-3)] hover:text-[var(--text)]"
              }`}
              title={
                hardwareAcceleration
                  ? tr("Аппаратное декодирование Direct3D11 / DXVA: ВКЛ (H\\W). Нажмите для переключения")
                  : tr("Программное декодирование (S\\W): ВЫКЛ. Нажмите для включения DXVA")
              }
            >
              {hardwareAcceleration ? "H\\W" : "S\\W"}
            </span>

            <span
              onClick={onToggleDirectPlay}
              className={`px-2.5 py-1 rounded-lg text-[12.5px] font-mono font-bold tracking-tight cursor-pointer transition-all border-0 shadow-sm select-none ${
                forceDirectPlay
                  ? "bg-[var(--accent)]/25 text-[var(--accent)] shadow-[0_0_10px_var(--accent-glow)]/25 hover:bg-[var(--accent)]/35"
                  : "bg-amber-400/25 text-amber-300 shadow-[0_0_10px_rgba(251,191,36,0.25)] hover:bg-amber-400/35"
              }`}
              title={
                forceDirectPlay
                  ? tr("Direct Play: ВКЛ (по умолчанию) — только напрямую, без ffmpeg. Если файл не воспроизводится так — он просто не запустится, транскод не включается сам. Нажмите, чтобы разрешить AUTO")
                  : tr("AUTO: ffmpeg-обработка РАЗРЕШЕНА — ремукс/транскод при необходимости. Нажмите, чтобы вернуться на Direct Play (без ffmpeg)")
              }
            >
              {forceDirectPlay ? "DIRECT" : "AUTO"}
            </span>

            {!forceDirectPlay && mediaInfo?.probe_ok && (
              <span
                className={`px-2.5 py-1 rounded-lg text-[12.5px] font-mono font-bold tracking-tight border-0 select-none shadow-sm ${
                  mediaInfo.needs_transcode
                    ? "bg-rose-500/20 text-rose-300"
                    : mediaInfo.needs_remux
                    ? "bg-amber-400/20 text-amber-300"
                    : "bg-emerald-500/20 text-emerald-300"
                }`}
                title={
                  mediaInfo.needs_transcode
                    ? tr("TRANSCODE: кодек не поддерживается браузером напрямую — ffmpeg полностью перекодирует видео в фоне. Качество может слегка пострадать от повторного сжатия, обработка занимает время и место на диске (кэш Cinema).")
                    : mediaInfo.needs_remux
                    ? tr("REMUX: кодеки совместимы, но контейнер — нет — ffmpeg просто перекладывает дорожки в MP4 без перекодирования. Без потери качества, но всё равно пишет файл на диск и занимает немного времени на старте.")
                    : tr("NATIVE: файл воспроизводится напрямую браузером, без обработки ffmpeg — без потери качества и без записи на диск.")
                }
              >
                {mediaInfo.needs_transcode ? "TRANSCODE" : mediaInfo.needs_remux ? "REMUX" : "NATIVE"}
              </span>
            )}

            <button
              ref={decodeHelpBtnRef}
              type="button"
              onClick={() => {
                const nextOpen = !showDecodeHelp;
                closeAllMenus();
                if (nextOpen && decodeHelpBtnRef.current) {
                  const r = decodeHelpBtnRef.current.getBoundingClientRect();
                  const clampedLeft = Math.min(Math.max(12, r.left), Math.max(12, window.innerWidth - 376));
                  const clampedTop = Math.min(Math.max(12, r.bottom + 6), Math.max(12, window.innerHeight - 360));
                  setDecodeHelpPos({ top: clampedTop, left: clampedLeft });
                  setShowDecodeHelp(true);
                }
              }}
              className="w-6 h-6 rounded-full bg-[var(--panel-2)] border-0 text-[var(--text-dim)] hover:text-[var(--accent)] flex items-center justify-center text-[12.5px] font-bold cursor-pointer select-none flex-none shadow-sm"
            >
              ?
            </button>
            {showDecodeHelp && decodeHelpPos && createPortal(
              <>
                <div className="fixed inset-0 z-[100]" onClick={() => setShowDecodeHelp(false)} />
                <div
                  className="fixed z-[101] w-[360px] max-w-[calc(100vw-24px)] max-h-[calc(100vh-24px)] overflow-y-auto bg-[var(--panel)] border-0 rounded-2xl p-4 shadow-2xl text-[12.5px] leading-relaxed text-[var(--text-dim)] space-y-2.5 backdrop-blur-2xl"
                  style={{ top: decodeHelpPos.top, left: decodeHelpPos.left }}
                >
                  <div>
                    <div className="text-white font-semibold mb-0.5">{tr("H\\W / S\\W — аппаратное декодирование через видеокарту вместо CPU")}</div>
                    <div>{tr("Кому включать: почти всем, особенно на видео 1080p+ или слабом CPU — снимает нагрузку.")}</div>
                    <div>{tr("На каких картах: практически любая GPU последних ~10 лет — NVIDIA GTX 600+/RTX, AMD Radeon HD 7000+/RX, Intel HD 4000+/Iris/Arc.")}</div>
                    <div>{tr("Когда выключать (S\\W): если видео дёргается/артефачит/крашится — обычно баг конкретного драйвера, программный декод медленнее, но надёжнее.")}</div>
                  </div>
                  <div className="pt-2 border-0 bg-white/[0.03] p-2 rounded-xl">
                    <div className="text-white font-semibold mb-0.5">{tr("DIRECT / AUTO — разрешение на обработку ffmpeg")}</div>
                    <div>{tr("DIRECT (по умолчанию): только напрямую, без ffmpeg вообще. Несовместимый файл просто не запустится — перекодирование не включается само.")}</div>
                    <div>{tr("AUTO: разрешает ремукс/транскод, когда файл сам по себе не воспроизводится — ценой возможной потери резкости от повторного сжатия.")}</div>
                    <div>{tr("Когда включать AUTO: конкретный файл не играет на DIRECT, и вы согласны на перекодирование ради совместимости.")}</div>
                  </div>
                  <div className="pt-2 border-0 bg-white/[0.03] p-2 rounded-xl">
                    <div className="text-white font-semibold mb-0.5">{tr("NATIVE / REMUX / TRANSCODE — что реально выбрал AUTO для этого файла")}</div>
                    <div>{tr("NATIVE: играет прямо в браузере, ffmpeg не трогает файл вообще.")}</div>
                    <div>{tr("REMUX: кодеки совместимы, но контейнер нет — дорожки перекладываются в MP4 без перекодирования, качество не теряется.")}</div>
                    <div>{tr("TRANSCODE: кодек несовместим — полное перекодирование ffmpeg, возможна небольшая потеря резкости от повторного сжатия.")}</div>
                  </div>
                </div>
              </>,
              (typeof document !== "undefined" && (document.fullscreenElement as HTMLElement)) || document.body
            )}

            {mediaInfo?.video_codec && (
              <span
                className="hidden @[1040px]:inline-flex px-2.5 py-1 rounded-lg text-[12.5px] font-mono font-bold bg-[var(--panel-2)] text-white border-0 uppercase shadow-sm whitespace-nowrap"
                title={`${mediaInfo.video_codec_long || mediaInfo.video_codec} ${mediaInfo.video_profile || ""} ${mediaInfo.pix_fmt || ""}`}
              >
                {mediaInfo.video_codec === "hevc" ? "HVC1" : mediaInfo.video_codec === "h264" ? "AVC1" : mediaInfo.video_codec}
              </span>
            )}
            {mediaInfo?.width && mediaInfo?.height ? (
              <span className="hidden @[1120px]:inline-flex px-2.5 py-1 rounded-lg text-[12.5px] font-mono font-semibold text-zinc-200 bg-[var(--panel-2)] border-0 tabular-nums shadow-sm whitespace-nowrap">
                {mediaInfo.width}x{mediaInfo.height}
                {mediaInfo.fps > 0 ? ` ${mediaInfo.fps}fps` : ""}
              </span>
            ) : null}
            {mediaInfo?.audio_codec && (
              <span
                className="hidden @[1180px]:inline-flex px-2.5 py-1 rounded-lg text-[12.5px] font-mono font-bold bg-[var(--panel-2)] text-[var(--accent)] border-0 uppercase shadow-sm whitespace-nowrap"
                title={`${mediaInfo.audio_codec.toUpperCase()} • ${mediaInfo.audio_sample_rate / 1000} kHz • ${mediaInfo.audio_bitrate_kbps} kbps`}
              >
                {mediaInfo.audio_codec}
              </span>
            )}
            {mediaInfo?.audio_channel_layout && (
              <span className="hidden @[1240px]:inline-flex px-2.5 py-1 rounded-lg text-[12.5px] font-mono font-semibold text-zinc-200 bg-[var(--panel-2)] border-0 shadow-sm whitespace-nowrap">
                {mediaInfo.audio_channel_layout}
              </span>
            )}
          </div>
        </div>

        {/* Top Right Action Pills */}
        <div className="flex items-center gap-1.5 @[720px]:gap-2 flex-none bg-[var(--panel)]/95 px-2.5 @[720px]:px-3 py-2 rounded-2xl border-0 shadow-2xl backdrop-blur-md">
          {/* Video Converter Button */}
          <button
            onClick={onOpenConverter}
            className="flex items-center gap-1.5 px-2.5 @[640px]:px-3.5 py-1.5 bg-[var(--accent)] hover:brightness-110 text-[#0b0f19] rounded-xl text-[13px] font-bold shadow-sm transition-all border-0 cursor-pointer whitespace-nowrap flex-none"
            title={tr("Конвертер видео и извлечение звука")}
          >
            <ConvertIcon className="w-4 h-4 flex-none" />
            <span className="hidden @[640px]:inline">{tr("Конвертер")}</span>
          </button>

          {/* Audio Tracks Dropdown if multiple */}
          {mediaInfo?.audio_tracks && mediaInfo.audio_tracks.length > 1 && (
            <div className="relative hidden @[820px]:block flex-none">
              <button
                onClick={() => {
                  const next = audioMenuLocation === "top" ? null : "top";
                  closeAllMenus();
                  setAudioMenuLocation(next);
                }}
                className="px-3 py-1.5 rounded-xl text-[13px] font-medium text-[var(--text)] hover:text-white bg-white/5 hover:bg-white/10 border-0 transition-colors flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                title={tr("Переключить аудиодорожку")}
              >
                <span>{tr("Дорожка")} {selectedAudioTrackIndex + 1}</span>
              </button>
              {audioMenuLocation === "top" && (
                <div className="absolute top-11 right-0 bg-[var(--panel)] border-0 rounded-2xl py-1.5 shadow-2xl z-50 flex flex-col min-w-[200px] max-w-[min(320px,90vw)] max-h-[60vh] overflow-y-auto backdrop-blur-2xl">
                  {mediaInfo.audio_tracks.map((t) => (
                    <button
                      key={t.index}
                      onClick={() => {
                        if (onSelectAudioTrack) onSelectAudioTrack(t.index);
                        setAudioMenuLocation(null);
                      }}
                      className={`px-3.5 py-2 text-left text-[12.5px] transition-colors flex items-center justify-between border-0 cursor-pointer ${
                        selectedAudioTrackIndex === t.index
                          ? "bg-[var(--accent)]/15 text-[var(--accent)] font-semibold"
                          : "text-[var(--text)] hover:bg-[var(--panel-2)]"
                      }`}
                    >
                      <span className="truncate">{t.title}</span>
                      <span className="text-[12.5px] font-mono text-zinc-300 uppercase ml-2">{t.codec}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Settings button */}
          <button
            onClick={onToggleSettingsDrawer}
            className="p-2 rounded-xl text-[var(--text-dim)] hover:text-white hover:bg-[var(--panel-2)] transition-colors cursor-pointer"
            title={tr("Настройки видеоплеера и темы")}
          >
            <SettingsIcon className="w-4.5 h-4.5" />
          </button>

          {/* Always on top toggle */}
          <button
            onClick={onToggleAlwaysOnTop}
            className={`p-2 rounded-xl transition-all border-0 cursor-pointer ${
              alwaysOnTop
                ? "bg-[var(--accent)] text-[#0b0f19] font-bold shadow-sm"
                : "text-[var(--text-dim)] hover:text-white hover:bg-white/10"
            }`}
            title={tr("Поверх всех окон (T)")}
          >
            <PinIcon className="w-4.5 h-4.5" />
          </button>

          {/* Showcase toggle */}
          {onToggleShowcase && (
            <button
              onClick={onToggleShowcase}
              className={`p-2 rounded-xl transition-all border-0 cursor-pointer ${
                isShowcaseOpen
                  ? "bg-[var(--accent)] text-[#0b0f19] font-bold shadow-sm"
                  : "text-[var(--text-dim)] hover:text-white hover:bg-white/10"
              }`}
              title={tr("Витрина видео (P)")}
            >
              <ShowcaseIcon className="w-4.5 h-4.5" />
            </button>
          )}

          {/* Playlist drawer toggle */}
          <button
            onClick={onTogglePlaylistDrawer}
            className={`p-2 rounded-xl transition-all border-0 cursor-pointer ${
              isSidebarOpen
                ? "bg-[var(--accent)] text-[#0b0f19] font-bold shadow-sm"
                : "text-[var(--text-dim)] hover:text-white hover:bg-white/10"
            }`}
            title={tr("Очередь воспроизведения (F8 / Ctrl+L)")}
          >
            <ListIcon className="w-4.5 h-4.5" />
          </button>
        </div>
      </div>

      {/* Bottom Control Bar */}
      <div className="relative z-50 pointer-events-auto px-3 @[720px]:px-5 pb-3 @[720px]:pb-4 pt-8 bg-gradient-to-t from-black/95 via-black/75 to-transparent flex flex-col gap-2 select-none">
        {/* Seekbar Container */}
        <div
          ref={seekbarRef}
          onMouseMove={handleSeekbarMouseMove}
          onMouseEnter={handleSeekbarMouseMove}
          onMouseLeave={() => setHoverTime(null)}
          onMouseDown={handleSeekbarMouseDown}
          className="relative w-full h-4 flex items-center cursor-pointer group"
        >
          {/* Track background */}
          <div className="w-full h-1.5 group-hover:h-2 bg-[var(--panel-2)] rounded-full overflow-hidden relative transition-all duration-150 border-0">
            {/* Multi-segment Buffered Ranges */}
            {duration > 0 &&
              bufferedRanges.map((range, idx) => {
                const leftPct = (range.start / duration) * 100;
                const widthPct = Math.max(0, ((range.end - range.start) / duration) * 100);
                return (
                  <div
                    key={idx}
                    className="absolute top-0 bottom-0 bg-[var(--accent)]/25 transition-all duration-150 rounded-full"
                    style={{ left: `${leftPct}%`, width: `${widthPct}%` }}
                  />
                );
              })}

            {/* Background Transcode / Remux Readiness Bar (YouTube-style preparation bar) */}
            {transcodeProgress && (
              <div
                className="absolute inset-y-0 left-0 bg-amber-400/35 transition-all duration-300 rounded-full pointer-events-none"
                style={{ width: `${Math.max(2, Math.min(100, transcodeProgress.pct))}%` }}
                title={trf("{0}: {1}%", transcodeIsReencode ? tr("Подготовка видео") : tr("Ремукс"), Math.round(transcodeProgress.pct))}
              />
            )}

            {/* Playback Progress */}
            <div
              className="h-full relative z-10 transition-all duration-75 shadow-sm bg-[var(--accent)]"
              style={{ width: `${progressPct}%` }}
            />
          </div>

          {/* Scrubber Thumb */}
          <div
            className="absolute z-20 top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-white shadow-md opacity-0 group-hover:opacity-100 transition-opacity border-0"
            style={{ left: `${progressPct}%` }}
          />

          {/* Hover Time Tooltip */}
          {hoverTime !== null && (
            <div
              className="absolute -top-7 -translate-x-1/2 bg-[var(--panel)]/95 text-white font-mono tabular-nums text-[12.5px] px-2 py-0.5 rounded-lg shadow-xl border-0 pointer-events-none whitespace-nowrap"
              style={{ left: `${hoverPosPercent}%` }}
            >
              {formatTime(hoverTime)}
            </div>
          )}
        </div>

        {/* Buttons Row */}
        <div className="flex flex-wrap items-center justify-between gap-x-2 @[720px]:gap-x-3 gap-y-1.5 text-[12.5px] text-[var(--text)] bg-[var(--panel)]/95 px-2.5 @[720px]:px-4 py-2 rounded-2xl border-0 shadow-2xl backdrop-blur-md min-w-0">
          {/* Left Actions */}
          <div className="flex items-center gap-1 @[720px]:gap-1.5 min-w-0">
            {/* Previous Video */}
            {onPrevTrack && (
              <button
                onClick={onPrevTrack}
                className="p-1.5 @[720px]:p-2 rounded-xl text-[var(--text-dim)] hover:text-white hover:bg-[var(--panel-2)] transition-colors active:scale-95 border-0"
                title={tr("Предыдущее видео (Alt+← / PageUp)")}
              >
                <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                  <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
                </svg>
              </button>
            )}

            {/* Play / Pause */}
            <button
              onClick={onPlayPause}
              className="w-8 h-8 @[720px]:w-9 @[720px]:h-9 rounded-xl bg-[var(--accent)] text-[#0b0f19] flex items-center justify-center font-bold text-sm shadow-md hover:brightness-110 active:scale-95 transition-all flex-none border-0"
              title={tr("Воспроизведение / Пауза (Пробел)")}
            >
              {isPlaying ? <PauseIcon className="w-4 h-4" /> : <PlayIcon className="w-4 h-4 ml-0.5" />}
            </button>

            {/* Next Video */}
            {onNextTrack && (
              <button
                onClick={onNextTrack}
                className="p-1.5 @[720px]:p-2 rounded-xl text-[var(--text-dim)] hover:text-white hover:bg-[var(--panel-2)] transition-colors active:scale-95 border-0"
                title={tr("Следующее видео (Alt+→ / PageDown)")}
              >
                <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                  <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" />
                </svg>
              </button>
            )}

            {/* Replay 10s */}
            <button
              onClick={() => onSkip(-10)}
              className="hidden @[720px]:inline-flex px-2.5 py-1.5 rounded-lg hover:bg-[var(--panel-2)] text-[var(--text)] hover:text-white transition-colors font-mono text-[12.5px] tabular-nums border-0 whitespace-nowrap"
              title={tr("Назад на 10 сек (←)")}
            >
              -10s
            </button>

            {/* Forward 10s */}
            <button
              onClick={() => onSkip(10)}
              className="hidden @[720px]:inline-flex px-2.5 py-1.5 rounded-lg hover:bg-[var(--panel-2)] text-[var(--text)] hover:text-white transition-colors font-mono text-[12.5px] tabular-nums border-0 whitespace-nowrap"
              title={tr("Вперед на 10 сек (→)")}
            >
              +10s
            </button>

            {/* Frame step backward */}
            <button
              onClick={() => onStepFrame(false)}
              className="hidden @[860px]:flex px-2 py-1.5 rounded-lg hover:bg-[var(--panel-2)] text-[var(--text-dim)] hover:text-white transition-colors items-center justify-center border-0"
              title={tr("Кадр назад (,)")}
            >
              <StepBackIcon className="w-3.5 h-3.5" />
            </button>

            {/* Frame step forward */}
            <button
              onClick={() => onStepFrame(true)}
              className="hidden @[860px]:flex px-2 py-1.5 rounded-lg hover:bg-[var(--panel-2)] text-[var(--text-dim)] hover:text-white transition-colors items-center justify-center border-0"
              title={tr("Кадр вперед (.)")}
            >
              <StepForwardIcon className="w-3.5 h-3.5" />
            </button>

            {/* Time display */}
            <div className="font-mono tabular-nums text-[12.5px] text-[var(--text-dim)] ml-1 @[720px]:ml-2 bg-[var(--panel-2)]/80 px-2 @[720px]:px-2.5 py-1 rounded-xl border-0 shadow-inner whitespace-nowrap flex-none">
              <span className="text-white font-semibold">{formatTime(currentTime)}</span>
              <span className="mx-1 @[720px]:mx-1.5 text-[var(--text-dim)]">/</span>
              <span>{formatTime(duration)}</span>
            </div>

            {/* Preparation Progress Pill inside Timeline Bar (only while background disk job runs) */}
            {transcodeProgress && (
              <div
                className="flex items-center gap-1.5 bg-amber-500/15 text-amber-300 font-mono tabular-nums text-[12px] font-semibold px-2.5 py-1 rounded-xl border-0 whitespace-nowrap flex-none"
                title={
                  transcodeIsReencode
                    ? tr("Идёт фоновая подготовка видео в полном качестве — перемотка доступна в пределах полосы подготовки на таймлайне")
                    : tr("Идёт фоновый ремукс — перемотка доступна в пределах полосы подготовки на таймлайне")
                }
              >
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400 animate-pulse flex-none" />
                <span className="hidden @[960px]:inline">
                  {transcodeIsReencode ? tr("Подготовка:") : tr("Ремукс:")}
                </span>
                <span>{Math.round(transcodeProgress.pct)}%</span>
              </div>
            )}
          </div>

          {/* Right Actions */}
          <div className="flex items-center gap-1 @[720px]:gap-2 flex-none">
            {/* Volume Control — Decibel scale (-100 dB .. 0.0 dB, 0.5 dB step) matching Studio 1-to-1 */}
            {(() => {
              const volumeDb = muted ? -100 : linearToDb(volume);
              return (
                <div
                  className="flex items-center gap-1.5 @[720px]:gap-2 bg-[var(--panel-2)]/80 px-2 @[720px]:px-2.5 py-1 rounded-xl border-0 select-none"
                  onWheel={(e) => {
                    e.stopPropagation();
                    const step = 1.0;
                    const delta = e.deltaY < 0 ? step : -step;
                    const nextDb = Math.max(-100, Math.min(0, volumeDb + delta));
                    onVolumeChange(dbToLinear(nextDb));
                  }}
                >
                  <button
                    onClick={onToggleMute}
                    className="text-[var(--text)] hover:text-white transition-colors cursor-pointer flex-none"
                    title={tr("Звук (M)")}
                  >
                    {muted || volume <= 0.0001 ? (
                      <VolumeMuteIcon className="w-4 h-4 text-[var(--accent)] opacity-85" />
                    ) : volume < 0.5 ? (
                      <VolumeLowIcon className="w-4 h-4 text-[var(--text)]" />
                    ) : (
                      <VolumeHighIcon className="w-4 h-4 text-[var(--accent)]" />
                    )}
                  </button>

                  <input
                    type="range"
                    min={-100}
                    max={0}
                    step={0.5}
                    value={volumeDb}
                    onDoubleClick={() => onVolumeChange(1.0)}
                    onChange={(e) => onVolumeChange(dbToLinear(parseFloat(e.target.value)))}
                    onInput={(e) => onVolumeChange(dbToLinear(parseFloat((e.target as HTMLInputElement).value)))}
                    className="w-14 @[720px]:w-20 @[900px]:w-24 accent-[var(--accent)] cursor-pointer h-1.5"
                    style={{
                      background: `linear-gradient(to right, var(--accent) 0%, var(--accent) ${volumeDb + 100}%, rgba(255, 255, 255, 0.12) ${volumeDb + 100}%, rgba(255, 255, 255, 0.12) 100%)`,
                    }}
                    title={trf("Громкость: {0} (двойной клик — 0.0 dB, колёсико — шаг 1.0 dB)", fmtDb(volumeDb))}
                  />
                  <span
                    onDoubleClick={() => onVolumeChange(1.0)}
                    className="hidden @[740px]:inline-block font-mono text-[12.5px] tabular-nums min-w-[58px] text-right text-[var(--accent)] font-semibold cursor-pointer select-none whitespace-nowrap"
                    title={tr("Двойной клик — сброс на 0.0 dB")}
                  >
                    {muted || volumeDb <= -100 ? "-100.0 dB" : fmtDb(volumeDb)}
                  </span>
                </div>
              );
            })()}

            {/* Audio Track Switcher (Multi-track selector) */}
            {availableAudioTracks.length > 1 && (
              <div className="relative flex-none">
                <button
                  onClick={() => {
                    const next = audioMenuLocation === "bottom" ? null : "bottom";
                    closeAllMenus();
                    setAudioMenuLocation(next);
                  }}
                  className="px-2 py-1 rounded-xl bg-white/5 hover:bg-white/10 text-[var(--accent)] hover:text-white text-[12.5px] font-mono font-semibold transition-colors border-0 flex items-center gap-1 whitespace-nowrap"
                  title={tr("Выбор звуковой дорожки")}
                >
                  <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M9 18V5l12-2v13" />
                    <circle cx="6" cy="18" r="3" />
                    <circle cx="18" cy="16" r="3" />
                  </svg>
                  <span>#{activeAudioTrackIdx + 1}</span>
                </button>

                {audioMenuLocation === "bottom" && (
                  <div className="absolute bottom-11 right-0 bg-[var(--panel)] border-0 rounded-2xl py-1.5 shadow-2xl z-50 flex flex-col min-w-[200px] max-w-[min(320px,90vw)] max-h-[60vh] overflow-y-auto backdrop-blur-2xl">
                    <div className="px-3 py-1 text-[13.5px] text-white font-bold uppercase tracking-wider border-0">
                      {tr("Аудиодорожки (")}{availableAudioTracks.length})
                    </div>
                    {availableAudioTracks.map((trk) => (
                      <button
                        key={trk.index}
                        onClick={() => {
                          onSelectAudioTrack?.(trk.index);
                          setAudioMenuLocation(null);
                        }}
                        className={`px-3 py-2 text-left text-[12.5px] transition-colors flex items-center justify-between gap-2 border-0 ${
                          activeAudioTrackIdx === trk.index
                            ? "bg-[var(--accent)]/15 text-[var(--accent)] font-semibold"
                            : "text-[var(--text)] hover:bg-[var(--panel-2)]"
                        }`}
                      >
                        <div className="truncate">
                          <div className="truncate font-bold text-[13px] text-white">{trk.title || `${trk.codec.toUpperCase()} (${trk.channels}ch)`}</div>
                          <div className="text-[12.5px] text-zinc-300 font-mono">{trk.language || "und"} · {trk.codec}</div>
                        </div>
                        {activeAudioTrackIdx === trk.index && (
                          <CheckIcon className="w-3.5 h-3.5 text-[var(--accent)] flex-none" />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Speed menu */}
            <div className="relative">
              <button
                onClick={() => {
                  const next = !showSpeedMenu;
                  closeAllMenus();
                  setShowSpeedMenu(next);
                }}
                className="px-2.5 py-1 rounded-xl bg-white/5 hover:bg-white/10 text-[var(--text)] hover:text-white text-[12.5px] font-mono font-semibold transition-colors border-0 tabular-nums"
                title={tr("Скорость воспроизведения")}
              >
                {playbackSpeed}x
              </button>

              {showSpeedMenu && (
                <div className="absolute bottom-11 right-0 bg-[var(--panel)] border-0 rounded-2xl py-1.5 shadow-2xl z-50 flex flex-col min-w-[80px] max-h-[60vh] overflow-y-auto backdrop-blur-2xl">
                  {SPEED_OPTIONS.map((spd) => (
                    <button
                      key={spd}
                      onClick={() => {
                        onSpeedChange(spd);
                        setShowSpeedMenu(false);
                      }}
                      className={`px-3 py-1 text-left text-[12.5px] font-mono transition-colors border-0 tabular-nums ${
                        playbackSpeed === spd
                          ? "bg-[var(--accent)]/15 text-[var(--accent)] font-bold"
                          : "text-[var(--text)] hover:bg-[var(--panel-2)]"
                      }`}
                    >
                      {spd}x
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Aspect ratio menu */}
            <div className="relative">
              <button
                onClick={() => {
                  const next = !showAspectMenu;
                  closeAllMenus();
                  setShowAspectMenu(next);
                }}
                className="p-1.5 rounded-xl hover:bg-white/5 text-[var(--text-dim)] hover:text-white transition-colors border-0"
                title={tr("Соотношение сторон")}
              >
                <MaximizeIcon className="w-4 h-4" />
              </button>

              {showAspectMenu && (
                <div className="absolute bottom-11 right-0 bg-[var(--panel)] border-0 rounded-2xl py-1.5 shadow-2xl z-50 flex flex-col min-w-[150px] max-h-[60vh] overflow-y-auto backdrop-blur-md">
                  {ASPECT_OPTIONS.map((opt) => (
                    <button
                      key={opt.key}
                      onClick={() => {
                        onAspectRatioChange(opt.key);
                        setShowAspectMenu(false);
                      }}
                      className={`px-3 py-1.5 text-left text-[12.5px] transition-colors border-0 ${
                        aspectRatio === opt.key
                          ? "bg-[var(--accent)]/15 text-[var(--accent)] font-semibold"
                          : "text-[var(--text)] hover:bg-[var(--panel-2)]"
                      }`}
                    >
                      {tr(opt.label)}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Subtitles Button */}
            <button
              onClick={onToggleSubtitlesDrawer}
              className="p-1.5 rounded-xl hover:bg-white/5 text-[var(--text-dim)] hover:text-white transition-colors border-0"
              title={tr("Субтитры (C)")}
            >
              <SubtitlesIcon className="w-4 h-4" />
            </button>

            {/* Equalizer Button */}
            <button
              onClick={onToggleEqualizerDrawer}
              className="p-1.5 rounded-xl hover:bg-white/5 text-[var(--text-dim)] hover:text-white transition-colors border-0"
              title={tr("Эквалайзер и DSP (Q)")}
            >
              <SlidersIcon className="w-4 h-4" />
            </button>

            {/* Screenshot Button */}
            <div className="relative">
              <div className="flex items-center rounded-xl hover:bg-white/5 transition-colors">
                <button
                  onClick={onCaptureScreenshot}
                  className="p-1.5 text-[var(--text-dim)] hover:text-white transition-colors border-0"
                  title={tr("Сохранить кадр (Ctrl+S / Shift+S)")}
                >
                  <CameraIcon className="w-4 h-4" />
                </button>
                <button
                  onClick={() => {
                    const next = !showScreenshotMenu;
                    closeAllMenus();
                    setShowScreenshotMenu(next);
                  }}
                  className="px-1 text-[12.5px] text-[var(--text-dim)] hover:text-[var(--text)] flex items-center justify-center border-0"
                  title={tr("Опции скриншотов")}
                >
                  <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="6 9 12 15 18 9" />
                  </svg>
                </button>
              </div>

              {showScreenshotMenu && (
                <div className="absolute bottom-11 right-0 bg-[var(--panel)] border-0 rounded-2xl py-1.5 shadow-2xl z-50 flex flex-col min-w-[190px] max-h-[60vh] overflow-y-auto backdrop-blur-2xl">
                  <button
                    onClick={() => {
                      onCaptureScreenshot();
                      setShowScreenshotMenu(false);
                    }}
                    className="px-3.5 py-2 text-left text-[12.5px] font-medium text-[var(--text)] hover:bg-[var(--panel-2)] transition-colors border-0"
                  >
                    {tr("Сохранить в Pictures")}
                  </button>
                  {onCopyScreenshot && (
                    <button
                      onClick={() => {
                        onCopyScreenshot();
                        setShowScreenshotMenu(false);
                      }}
                      className="px-3.5 py-2 text-left text-[12.5px] font-medium text-[var(--text)] hover:bg-[var(--panel-2)] transition-colors border-0"
                    >
                      {tr("Копировать в буфер")}
                    </button>
                  )}
                  {onOpenScreenshotsFolder && (
                    <button
                      onClick={() => {
                        onOpenScreenshotsFolder();
                        setShowScreenshotMenu(false);
                      }}
                      className="px-3.5 py-2 text-left text-[12.5px] font-medium text-[var(--text)] hover:bg-[var(--panel-2)] transition-colors border-0"
                    >
                      {tr("Открыть папку кадров")}
                    </button>
                  )}
                  {onSelectScreenshotsFolder && (
                    <button
                      onClick={() => {
                        onSelectScreenshotsFolder();
                        setShowScreenshotMenu(false);
                      }}
                      className="px-3.5 py-2 text-left text-[12.5px] font-medium text-[var(--text)] hover:bg-[var(--panel-2)] transition-colors border-0"
                    >
                      {tr("Выбрать каталог...")}
                    </button>
                  )}
                </div>
              )}
            </div>

            {/* Picture in Picture / Showcase */}
            <button
              onClick={onTogglePiP}
              className={`p-1.5 rounded-xl transition-colors border-0 ${
                isPiP ? "bg-[var(--accent)]/15 text-[var(--accent)]" : "text-[var(--text-dim)] hover:text-white hover:bg-white/10"
              }`}
              title={tr("Витрина и Картинка в картинке (P)")}
            >
              <PiPIcon className="w-4 h-4" />
            </button>

            {/* Fullscreen toggle */}
            <button
              onClick={onToggleFullscreen}
              className="p-1.5 rounded-xl hover:bg-white/10 text-[var(--text-dim)] hover:text-white transition-colors border-0"
              title={isFullscreen ? tr("Выйти из полного экрана (F)") : tr("Полный экран (F)")}
            >
              {isFullscreen ? <MinimizeIcon className="w-4 h-4" /> : <MaximizeIcon className="w-4 h-4" />}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
