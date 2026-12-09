import React, { useState, useEffect, useMemo, useCallback, useRef, forwardRef } from "react";
import { VirtuosoGrid, type VirtuosoGridHandle } from "react-virtuoso";
import { system, videoApi, type ScannedVideoItem } from "../api";
import { useMenu, MenuPortal, type MenuItem } from "../components/Dropdown";
import { usePromptDialog } from "../components/PromptDialog";
import type {
  RecentVideo,
  VideoShowcaseFilter,
  VideoShowcaseCardSize,
  VideoShowcasePlayTarget,
  VideoShowcaseSortKey,
  VideoShowcaseSortDir,
  VideoPlaylist,
  VideoCardClickMode,
} from "./videoSettings";
import {
  getVideoPlaylists,
  createVideoPlaylist,
  deleteVideoPlaylist,
  renameVideoPlaylist,
  addVideosToPlaylist,
  removeVideoFromPlaylist,
  clearVideoPlaylist,
} from "./videoSettings";
import { videoThumbnailService } from "./VideoThumbnailService";
import { tr, trf, useLanguage } from "../lib/i18n";
import { CloseIcon } from "../components/icons";

export interface ShowcasePersistentState {
  topItemIndex: number;
  dockedScrollTop: number;
  fullscreenScrollTop: number;
  groupedScrollTop: number;
  search: string;
  folderFilter: string;
}

export const showcasePersistentState: ShowcasePersistentState = {
  topItemIndex: 0,
  dockedScrollTop: 0,
  fullscreenScrollTop: 0,
  groupedScrollTop: 0,
  search: "",
  folderFilter: "",
};

const CARD_SIZE_PX: Record<VideoShowcaseCardSize, number> = {
  small: 160,
  medium: 220,
  large: 300,
};
const CARD_SIZE_ORDER: VideoShowcaseCardSize[] = ["small", "medium", "large"];

const PlusIcon = ({ className = "" }: { className?: string }) => (
  <svg width="14" height="14" style={{ minWidth: 14, minHeight: 14 }} className={`w-3.5 h-3.5 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

// Grid components are rebuilt (via useMemo, keyed on `minPx`) rather than
// module-level constants now that card size is adjustable — Virtuoso reacts
// to the changed `gridTemplateColumns` in the returned List component the
// same way it already reacts to any other style change.
//
// Same virtualized-CSS-grid pattern as the Studio's own cover showcase
// (`ShowcaseView.tsx`'s `albumGridComponents`) — only cards within the
// viewport (plus a runway) ever mount, so only THOSE ever trigger a
// thumbnail fetch. Before this, the grid was a plain (non-virtualized) CSS
// grid: every video in a folder mounted at once regardless of scroll
// position, so opening a library of a few hundred videos queued a few
// hundred ffmpeg frame-grabs immediately. Video tiles are 16:9 and
// comparatively heavy per-thumbnail (a real decoded video frame, not a
// small album cover), so the viewport runway is deliberately smaller than
// the Studio's `{top:1200, bottom:2000}` — enough to stay ahead of a normal
// scroll without queuing the whole library at once.
function useVideoGridComponents(minPx: number) {
  useLanguage();
  return useMemo(
    () => ({
      List: forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ style, children, className, ...props }, ref) => (
        <div
          ref={ref}
          {...props}
          className={className}
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(auto-fill, minmax(${minPx}px, 1fr))`,
            gap: "10px",
            padding: "12px",
            overflow: "visible",
            ...style,
          }}
        >
          {children}
        </div>
      )),
      Item: forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ children, className, style, ...props }, ref) => (
        <div ref={ref} {...props} className={`min-w-0 ${className || ""}`} style={{ minWidth: 0, ...style }}>
          {children}
        </div>
      )),
    }),
    [minPx]
  );
}

interface ShowcaseItem {
  path: string;
  title: string;
  folder?: string;
  size_bytes?: number;
  durationSec?: number;
  lastPositionSec?: number;
  ext?: string;
  /** File-system modified time (from the folder scan) — the closest thing
   * to a real "date added" this app tracks today without a backend change. */
  modifiedTs?: number;
  /** Fallback date signal for items that only came from watch history
   * (never scanned from a watched folder, so no `modifiedTs`). */
  lastPlayedAt?: number;
}

interface VideoShowcaseProps {
  scannedVideos: ScannedVideoItem[];
  recentVideos: RecentVideo[];
  currentPlayingPath: string | null;
  isPlaying?: boolean;
  onPlayVideo: (path: string, title?: string) => void;
  onPlayPiP?: (path: string, title?: string) => void;
  onEnqueueVideo: (path: string, title?: string) => void;
  onOpenNewWindow?: (paths: string[]) => void;
  onOpenConverter?: (path: string) => void;
  onShowToast?: (msg: string) => void;
  onRescan: () => void;
  isScanning: boolean;
  filter: VideoShowcaseFilter;
  onFilterChange: (filter: VideoShowcaseFilter) => void;
  cardSize: VideoShowcaseCardSize;
  onCardSizeChange: (size: VideoShowcaseCardSize) => void;
  playTarget?: VideoShowcasePlayTarget;
  onPlayTargetChange?: (target: VideoShowcasePlayTarget) => void;
  sortBy: VideoShowcaseSortKey;
  sortDir: VideoShowcaseSortDir;
  onSortChange: (by: VideoShowcaseSortKey, dir: VideoShowcaseSortDir) => void;
  groupByFolder: boolean;
  onGroupByFolderChange: (v: boolean) => void;
  cardClickMode?: VideoCardClickMode;
  onCardClickModeChange?: (mode: VideoCardClickMode) => void;
  /** True when this instance is mounted inside the fullscreen overlay
   * rather than the docked sidebar tab — swaps the fullscreen button to an
   * "exit" affordance and relaxes a couple of narrow-width truncations. */
  isFullscreenMode?: boolean;
  onToggleFullscreen?: () => void;
  onClose?: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

function formatDuration(sec: number): string {
  if (!sec || isNaN(sec) || sec < 0) return "--:--";
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  const h = Math.floor(m / 60);
  if (h > 0) {
    const remM = m % 60;
    return `${h}:${remM.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}`;
  }
  return `${m}:${s.toString().padStart(2, "0")}`;
}

function getFallbackGlow(_name: string, _ext?: string) {
  return {
    from: "rgba(255, 255, 255, 0.05)",
    to: "rgba(255, 255, 255, 0.02)",
    accent: "var(--accent)",
  };
}

function getRelativeFolderDisplay(folder?: string): string {
  if (!folder) return "";
  const parts = folder.replace(/[/\\]+$/, "").split(/[/\\]/).filter(Boolean);
  if (parts.length === 0) return "";
  if (parts.length <= 2) return parts[parts.length - 1];
  return `${parts[parts.length - 2]} / ${parts[parts.length - 1]}`;
}

const VideoCard = React.memo(function VideoCard({
  item,
  isCurrentItem,
  isPlaying,
  isSelected = false,
  onPlay,
  onEnqueue,
  onContextMenu,
  onClick,
  onDoubleClick,
  onPointerDown,
  onToggleSelect,
}: {
  item: ShowcaseItem;
  isCurrentItem: boolean;
  isPlaying: boolean;
  isSelected?: boolean;
  onPlay: () => void;
  onEnqueue: () => void;
  onContextMenu?: (e: React.MouseEvent) => void;
  onClick?: (e: React.MouseEvent) => void;
  onDoubleClick?: (e: React.MouseEvent) => void;
  onPointerDown?: (e: React.PointerEvent) => void;
  onToggleSelect?: (e: React.MouseEvent) => void;
}) {
  useLanguage();
  const [thumb, setThumb] = useState<string | null>(() => videoThumbnailService.getCached(item.path));
  const [hasImgError, setHasImgError] = useState<boolean>(false);

  useEffect(() => {
    let mounted = true;
    if (!thumb) {
      videoThumbnailService.getThumbnail(item.path).then((data) => {
        if (mounted && data) {
          setThumb(data);
          setHasImgError(false);
        }
      });
    }
    return () => {
      mounted = false;
    };
  }, [item.path, thumb]);

  const fallbackGlow = useMemo(() => getFallbackGlow(item.title || item.path, item.ext), [item.title, item.path, item.ext]);
  const showFallback = !thumb || hasImgError;

  const isInProgress =
    item.lastPositionSec !== undefined &&
    item.lastPositionSec > 10 &&
    item.durationSec !== undefined &&
    item.durationSec > 0 &&
    item.lastPositionSec < item.durationSec - 10;

  const isFinished =
    item.durationSec !== undefined &&
    item.durationSec > 0 &&
    item.lastPositionSec !== undefined &&
    item.lastPositionSec >= item.durationSec - 10;

  const remainingSec =
    item.durationSec && item.lastPositionSec
      ? Math.max(0, Math.round(item.durationSec - item.lastPositionSec))
      : 0;

  const progressPct =
    item.durationSec && item.durationSec > 0 && item.lastPositionSec && item.lastPositionSec > 0
      ? Math.min(100, Math.round((item.lastPositionSec / item.durationSec) * 100))
      : 0;

  return (
    <div
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onPointerDown={onPointerDown}
      onContextMenu={(e) => {
        e.preventDefault();
        e.stopPropagation();
        onContextMenu?.(e);
      }}
      className={`group relative flex flex-col rounded-2xl overflow-hidden border-0 transition-all duration-200 cursor-pointer select-none shadow-sm ${
        isSelected
          ? "bg-[var(--panel-3)] shadow-[0_0_20px_rgba(0,0,0,0.5),0_0_12px_var(--accent)]/35 border-l-[3px] border-l-[var(--accent)]"
          : isPlaying
          ? "bg-[var(--panel-3)] shadow-[0_0_20px_rgba(0,0,0,0.4),0_0_12px_var(--accent)]/25 border-l-[3px] border-l-[var(--accent)]"
          : "bg-[var(--panel-2)]/60 hover:bg-[var(--panel-2)] hover:shadow-[0_8px_24px_rgba(0,0,0,0.4)] border-l-[3px] border-l-transparent"
      }`}
    >
      {/* 16:9 Thumbnail Poster */}
      <div className="relative aspect-video w-full bg-[var(--bg-canvas)] flex items-center justify-center overflow-hidden" style={{ contain: "strict" }}>
        {!showFallback ? (
          <img
            src={thumb!}
            alt=""
            decoding="async"
            loading="lazy"
            draggable={false}
            onError={() => setHasImgError(true)}
            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300 pointer-events-none select-none"
          />
        ) : (
          <div
            className="w-full h-full relative flex flex-col items-center justify-center overflow-hidden select-none"
            style={{
              background: `radial-gradient(circle at 75% 25%, ${fallbackGlow.from}, transparent 65%), radial-gradient(circle at 20% 80%, ${fallbackGlow.to}, transparent 65%), var(--bg-canvas)`,
            }}
          >
            {/* Subtle decorative dot grid */}
            <div
              className="absolute inset-0 opacity-[0.04] pointer-events-none"
              style={{
                backgroundImage: `radial-gradient(circle, #fff 1px, transparent 1px)`,
                backgroundSize: "16px 16px",
              }}
            />

            {/* Decorative Filmstrip Perforations at Top and Bottom */}
            <div className="absolute top-1.5 left-2 right-2 flex justify-between opacity-20 pointer-events-none">
              <div className="w-2.5 h-1.5 rounded-sm bg-white/50" />
              <div className="w-2.5 h-1.5 rounded-sm bg-white/50" />
              <div className="w-2.5 h-1.5 rounded-sm bg-white/50" />
              <div className="w-2.5 h-1.5 rounded-sm bg-white/50" />
              <div className="w-2.5 h-1.5 rounded-sm bg-white/50" />
              <div className="w-2.5 h-1.5 rounded-sm bg-white/50" />
            </div>
            <div className="absolute bottom-1.5 left-2 right-2 flex justify-between opacity-20 pointer-events-none">
              <div className="w-2.5 h-1.5 rounded-sm bg-white/50" />
              <div className="w-2.5 h-1.5 rounded-sm bg-white/50" />
              <div className="w-2.5 h-1.5 rounded-sm bg-white/50" />
              <div className="w-2.5 h-1.5 rounded-sm bg-white/50" />
              <div className="w-2.5 h-1.5 rounded-sm bg-white/50" />
              <div className="w-2.5 h-1.5 rounded-sm bg-white/50" />
            </div>

            {/* Stylized Frosted Glass Center Emblem */}
            <div className="relative z-10 flex flex-col items-center gap-1.5">
              <div
                className="w-11 h-11 rounded-2xl bg-white/10 border-0 flex items-center justify-center shadow-lg group-hover:scale-110 transition-all duration-300"
                style={{ boxShadow: `0 8px 24px -4px ${fallbackGlow.from}` }}
              >
                <svg
                  className="w-5 h-5"
                  style={{ color: fallbackGlow.accent }}
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18" />
                  <line x1="7" y1="2" x2="7" y2="22" />
                  <line x1="17" y1="2" x2="17" y2="22" />
                  <line x1="2" y1="12" x2="22" y2="12" />
                  <line x1="2" y1="7" x2="7" y2="7" />
                  <line x1="2" y1="17" x2="7" y2="17" />
                  <line x1="17" y1="17" x2="22" y2="17" />
                  <line x1="17" y1="7" x2="22" y2="7" />
                </svg>
              </div>
              <span className="text-[12.5px] uppercase tracking-widest font-mono font-bold px-2.5 py-0.5 rounded-full bg-black/60 border-0 text-white/80 shadow-sm">
                {item.ext || "VIDEO"}
              </span>
            </div>
          </div>
        )}

        {/* Hover Action Overlay */}
        <div className="absolute inset-0 bg-black/70 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-3 z-20">
          <button
            onClick={(e) => {
              e.stopPropagation();
              onPlay();
            }}
            className="w-10 h-10 rounded-full bg-[var(--accent)] text-[#090a14] flex items-center justify-center shadow-lg hover:scale-110 active:scale-95 transition-transform font-bold cursor-pointer"
            title={isPlaying ? tr("Пауза") : tr("Воспроизвести")}
          >
            {isPlaying ? (
              <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
                <rect x="6" y="4" width="4" height="16" rx="1" />
                <rect x="14" y="4" width="4" height="16" rx="1" />
              </svg>
            ) : (
              <svg className="w-4 h-4 fill-current ml-0.5" viewBox="0 0 24 24">
                <polygon points="5 3 19 12 5 21 5 3"/>
              </svg>
            )}
          </button>
          <button
            onClick={(e) => {
              e.stopPropagation();
              onEnqueue();
            }}
            className="w-8 h-8 rounded-full bg-[var(--panel-2)] text-[var(--text)] flex items-center justify-center border-0 hover:bg-[var(--panel-3)] hover:scale-105 transition-transform text-sm shadow"
            title={tr("Добавить в очередь")}
          >
            +
          </button>
        </div>

        {/* Top-Right Badges: Remaining Time or Finished */}
        {isInProgress && remainingSec > 0 ? (
          <div
            className="absolute top-1.5 right-1.5 px-2 py-0.5 bg-black/90 text-[12.5px] font-mono font-semibold text-[var(--accent)] rounded-lg border-0 shadow-md flex items-center gap-1 z-10 tabular-nums"
            title={trf("Продолжить с {0}", formatDuration(item.lastPositionSec!))}
          >
            <svg className="w-2.5 h-2.5 text-[var(--accent)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10" />
              <polyline points="12 6 12 12 16 14" />
            </svg>
            <span>{tr("Осталось")} {formatDuration(remainingSec)}</span>
          </div>
        ) : isFinished ? (
          <div className="absolute top-1.5 right-1.5 px-2 py-0.5 bg-black/90 text-[12.5px] font-mono font-medium text-emerald-400 rounded-lg border-0 shadow-md flex items-center gap-1 z-10">
            <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
            <span>{tr("Просмотрено")}</span>
          </div>
        ) : null}

        {/* Badges on Thumbnail Bottom Right */}
        <div className="absolute bottom-1.5 right-1.5 flex items-center gap-1 z-10">
          {item.ext && (
            <span className="px-2 py-0.5 bg-black/90 text-[12.5px] font-mono font-bold uppercase text-[var(--accent)] rounded-lg border-0 shadow-sm">
              {item.ext}
            </span>
          )}
          {item.durationSec ? (
            <span className="px-2 py-0.5 bg-black/90 text-[12.5px] font-mono text-zinc-300 rounded-lg border-0 shadow-sm tabular-nums">
              {formatDuration(item.durationSec)}
            </span>
          ) : null}
        </div>

        {/* In-Progress Watch Line */}
        {progressPct > 0 && (
          <div className="absolute bottom-0 left-0 right-0 h-1.5 bg-black/70 z-10 overflow-hidden">
            <div
              className="h-full rounded-r-full bg-[var(--accent)] shadow-[0_0_8px_var(--accent-glow)]"
              style={{ width: `${progressPct}%` }}
            />
          </div>
        )}

        {/* Selection Checkbox (always visible when selected, visible on hover otherwise) */}
        <button
          onClick={(e) => {
            e.stopPropagation();
            onToggleSelect?.(e);
          }}
          className={`absolute top-1.5 left-1.5 w-6 h-6 rounded-lg flex items-center justify-center shadow-lg transition-all z-30 ${
            isSelected
              ? "bg-[var(--accent)] text-[#090a14] font-bold text-[12.5px] ring-2 ring-black/50 scale-100 opacity-100"
              : "bg-black/60 hover:bg-black/85 text-white/90 border-0 opacity-0 group-hover:opacity-100 hover:scale-105 active:scale-95"
          }`}
          title={isSelected ? tr("Снять выбор (Клик / Ctrl+Клик)") : tr("Выбрать видео (Ctrl+Клик / Shift+Клик)")}
        >
          {isSelected ? (
            <svg className="w-3.5 h-3.5 stroke-current stroke-[3] fill-none" viewBox="0 0 24 24">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          ) : (
            <span className="w-2.5 h-2.5 rounded-sm bg-white/70" />
          )}
        </button>

        {/* Playing indicator badge */}
        {isCurrentItem && (
          <div
            className={`absolute top-1.5 ${
              isSelected ? "left-9" : "left-1.5 group-hover:left-9"
            } px-2 py-0.5 bg-[var(--accent)] text-[#090a14] text-[12.5px] font-bold rounded-lg shadow-md flex items-center gap-1.5 z-20 transition-all`}
          >
            <span className={`w-1.5 h-1.5 rounded-full bg-[#090a14] ${isPlaying ? "animate-ping" : "opacity-75"}`} />
            {isPlaying ? tr("Играет") : tr("Пауза")}
          </div>
        )}
      </div>

      {/* Info Details */}
      <div className="p-3 flex flex-col gap-1.5 flex-1">
        <h4
          className={`text-[13.5px] font-semibold line-clamp-1 break-all ${
            isCurrentItem ? "text-[var(--accent)]" : "text-white group-hover:text-[var(--accent)]"
          } transition-colors`}
          title={item.title}
        >
          {item.title}
        </h4>

        <div className="flex items-center justify-between text-[12.5px] text-zinc-300 font-mono mt-auto pt-1 gap-2 min-w-0 tabular-nums">
          <span
            className="truncate min-w-0 flex-1 opacity-80 hover:opacity-100 transition-opacity"
            title={item.path || item.folder || ""}
          >
            {getRelativeFolderDisplay(item.folder)}
          </span>
          {item.size_bytes ? (
            <span className="flex-none opacity-90 font-medium" title={trf("Размер: {0}", formatBytes(item.size_bytes))}>
              {formatBytes(item.size_bytes)}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
});

// Default expansion + a per-section reveal cap: grouping by folder can
// bunch nearly the whole library into one section if the user only watches
// a single big folder, and this section is a plain (non-virtualized) grid —
// mounting all of it at once would reintroduce exactly the "a few hundred
// ffmpeg frame-grabs queued immediately" problem the outer VirtuosoGrid
// exists to avoid. Capping how many cards mount per expanded section (with
// a "show more" to reveal the rest) keeps folder grouping safe without
// needing nested virtualization inside a non-fixed-height container.
const GROUP_REVEAL_STEP = 60;

const FolderSection: React.FC<{
  folder: string;
  items: ShowcaseItem[];
  defaultExpanded: boolean;
  minPx: number;
  currentPlayingPath: string | null;
  isPlaying?: boolean;
  selectedPaths: Set<string>;
  onPlay: (path: string, title?: string) => void;
  onEnqueue: (path: string, title?: string) => void;
  onContextMenu?: (e: React.MouseEvent, item: ShowcaseItem) => void;
  onCardClick: (e: React.MouseEvent, item: ShowcaseItem, path: string) => void;
  onCardDoubleClick: (e: React.MouseEvent, item: ShowcaseItem) => void;
  onCardPointerDown: (e: React.PointerEvent, item: ShowcaseItem) => void;
  onToggleSelect: (path: string) => void;
}> = ({
  folder,
  items,
  defaultExpanded,
  minPx,
  currentPlayingPath,
  isPlaying = false,
  selectedPaths,
  onPlay,
  onEnqueue,
  onContextMenu,
  onCardClick,
  onCardDoubleClick,
  onCardPointerDown,
  onToggleSelect,
}) => {
  useLanguage();
  const [expanded, setExpanded] = useState(defaultExpanded);
  const [revealedCount, setRevealedCount] = useState(Math.min(items.length, GROUP_REVEAL_STEP));

  const visibleItems = items.slice(0, revealedCount);
  const hasMore = revealedCount < items.length;

  return (
    <div className="border-0">
      <button
        onClick={() => setExpanded((e) => !e)}
        className="w-full flex items-center justify-between gap-2 px-3.5 py-2.5 text-[13.5px] font-bold text-white hover:bg-[var(--panel-2)]/60 transition-colors sticky top-0 bg-[var(--panel)] z-10 border-0"
      >
        <span className="flex items-center gap-2 min-w-0">
          <svg
            className={`w-3 h-3 flex-none text-[var(--text-dim)] transition-transform duration-150 ${expanded ? "rotate-90" : ""}`}
            viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"
          >
            <polyline points="9 18 15 12 9 6"/>
          </svg>
          <svg className="w-3.5 h-3.5 flex-none text-[var(--accent)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
          </svg>
          <span className="truncate" title={folder || tr("Без папки")}>
            {folder ? folder.split(/[\\/]/).pop() || folder : tr("Без папки")}
          </span>
        </span>
        <span className="text-[12.5px] text-zinc-300 font-mono tabular-nums flex-none">{items.length}</span>
      </button>
      {expanded && (
        <>
          <div className="grid gap-2.5 p-2.5" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${minPx}px, 1fr))` }}>
            {visibleItems.map((item) => (
              <VideoCard
                key={item.path}
                item={item}
                isCurrentItem={currentPlayingPath === item.path}
                isPlaying={currentPlayingPath === item.path && isPlaying}
                isSelected={selectedPaths.has(item.path)}
                onPlay={() => onPlay(item.path, item.title)}
                onEnqueue={() => onEnqueue(item.path, item.title)}
                onContextMenu={(e) => onContextMenu?.(e, item)}
                onClick={(e) => onCardClick(e, item, item.path)}
                onDoubleClick={(e) => onCardDoubleClick(e, item)}
                onPointerDown={(e) => onCardPointerDown(e, item)}
                onToggleSelect={() => onToggleSelect(item.path)}
              />
            ))}
          </div>
          {hasMore && (
            <div className="px-2.5 pb-3 flex justify-center">
              <button
                onClick={() => setRevealedCount((c) => Math.min(items.length, c + GROUP_REVEAL_STEP))}
                className="px-3.5 py-1.5 bg-[var(--bg-surface-elevated)] hover:bg-[var(--panel-2)] text-[var(--text-dim)] hover:text-[var(--text)] rounded-full text-[12.5px] font-semibold border-0 shadow-sm transition-all tabular-nums"
              >
                {tr("Показать ещё (")}{items.length - revealedCount})
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
};

const SORT_KEY_LABELS: { key: Exclude<VideoShowcaseSortKey, "default">; label: string }[] = [
  { key: "date", label: "Сначала новые" },
  { key: "name", label: "Имя" },
  { key: "duration", label: "Длительность" },
  { key: "size", label: "Размер" },
  { key: "folder", label: "Папка" },
];

// First click on a sort key jumps to whichever direction reads as the
// "natural" starting point for that key (A-Z for text, newest/longest/
// biggest first for numeric ones) rather than always defaulting to the
// same direction regardless of key.
const SORT_KEY_DEFAULT_DIR: Record<Exclude<VideoShowcaseSortKey, "default">, VideoShowcaseSortDir> = {
  date: "desc",
  name: "asc",
  duration: "desc",
  size: "desc",
  folder: "asc",
};

function compareShowcaseItems(a: ShowcaseItem, b: ShowcaseItem, sortBy: VideoShowcaseSortKey, dir: VideoShowcaseSortDir): number {
  let cmp = 0;
  switch (sortBy) {
    case "name":
      cmp = a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" });
      break;
    case "date":
      cmp = (a.modifiedTs ?? a.lastPlayedAt ?? 0) - (b.modifiedTs ?? b.lastPlayedAt ?? 0);
      break;
    case "duration":
      cmp = (a.durationSec ?? 0) - (b.durationSec ?? 0);
      break;
    case "size":
      cmp = (a.size_bytes ?? 0) - (b.size_bytes ?? 0);
      break;
    case "folder":
      cmp =
        (a.folder || "").localeCompare(b.folder || "", undefined, { numeric: true, sensitivity: "base" }) ||
        a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" });
      break;
    default:
      return 0;
  }
  return dir === "asc" ? cmp : -cmp;
}

export const VideoShowcase: React.FC<VideoShowcaseProps> = ({
  scannedVideos,
  recentVideos,
  currentPlayingPath,
  isPlaying = false,
  onPlayVideo,
  onPlayPiP,
  onEnqueueVideo,
  onOpenNewWindow,
  onOpenConverter,
  onShowToast,
  onRescan,
  isScanning,
  filter,
  onFilterChange,
  cardSize,
  onCardSizeChange,
  playTarget = "fullscreen",
  onPlayTargetChange,
  sortBy,
  sortDir,
  onSortChange,
  groupByFolder,
  onGroupByFolderChange,
  cardClickMode = "single",
  onCardClickModeChange,
  isFullscreenMode = false,
  onToggleFullscreen,
  onClose,
}) => {
  useLanguage();
  const [search, setSearch] = useState(() => showcasePersistentState.search);
  const [folderFilter, setFolderFilter] = useState(() => showcasePersistentState.folderFilter);
  const [playlists, setPlaylists] = useState<VideoPlaylist[]>(getVideoPlaylists);
  const [editingPlaylistId, setEditingPlaylistId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState<string>("");
  const [isCreatingPlaylist, setIsCreatingPlaylist] = useState<boolean>(false);
  const [newPlaylistName, setNewPlaylistName] = useState<string>("");

  // Multi-selection & drag states
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
  const lastClickedIndexRef = useRef<number | null>(null);
  const pointerStartRef = useRef<{ x: number; y: number; item: ShowcaseItem; time: number } | null>(null);
  const justDraggedRef = useRef<boolean>(false);
  const [dragState, setDragState] = useState<{
    paths: string[];
    leadItem: ShowcaseItem;
    x: number;
    y: number;
  } | null>(null);
  const [hoveredPlaylistId, setHoveredPlaylistId] = useState<string | null>(null);
  const [isHoveredNewPlaylist, setIsHoveredNewPlaylist] = useState<boolean>(false);

  useEffect(() => {
    const sync = () => {
      setPlaylists(getVideoPlaylists());
    };
    window.addEventListener("wavedrift:video_playlists_changed", sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener("wavedrift:video_playlists_changed", sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const cardMenu = useMenu();
  const tabMenu = useMenu();
  const { promptText, dialogElement: promptDialogElement } = usePromptDialog();
  const virtuosoGridRef = useRef<VirtuosoGridHandle>(null);
  const groupedContainerRef = useRef<HTMLDivElement>(null);
  const isInitialRenderRef = useRef(true);
  const scrollerElRef = useRef<HTMLElement | null>(null);

  const handleTabContextMenu = useCallback(
    (e: React.MouseEvent, pl: VideoPlaylist) => {
      const menuItems: MenuItem[] = [
        { label: trf("Воспроизвести все ({0})", pl.paths.length), value: "play_all" },
        { label: tr("Переименовать"), value: "rename" },
        { label: tr("Очистить плейлист"), value: "clear" },
        { label: "", value: "sep", sep: true },
        { label: tr("Удалить плейлист"), value: "delete", danger: true },
      ];

      tabMenu.openAtPoint(e.clientX, e.clientY, menuItems, (val) => {
        switch (val) {
          case "play_all":
            if (pl.paths.length > 0) {
              onPlayVideo(pl.paths[0]);
              for (let i = 1; i < pl.paths.length; i++) {
                onEnqueueVideo(pl.paths[i]);
              }
              onShowToast?.(trf("Воспроизведение плейлиста «{0}»", pl.name));
            } else {
              onShowToast?.(tr("Плейлист пуст"));
            }
            break;
          case "rename":
            setEditingPlaylistId(pl.id);
            setEditingName(pl.name);
            break;
          case "clear":
            clearVideoPlaylist(pl.id);
            onShowToast?.(trf("Плейлист «{0}» очищен", pl.name));
            break;
          case "delete":
            deleteVideoPlaylist(pl.id);
            if (filter === pl.id) {
              onFilterChange("all");
            }
            onShowToast?.(trf("Плейлист «{0}» удален", pl.name));
            break;
        }
      });
    },
    [tabMenu, onPlayVideo, onEnqueueVideo, onShowToast, filter, onFilterChange]
  );

  const handleCardContextMenu = useCallback(
    (e: React.MouseEvent, item: ShowcaseItem) => {
      const isCustomPlaylist = playlists.some((p) => p.id === filter);
      const isSelected = selectedPaths.has(item.path);
      if (!isSelected && selectedPaths.size > 0) {
        setSelectedPaths(new Set([item.path]));
        lastClickedIndexRef.current = items.findIndex((i) => i.path === item.path);
      }
      const targetPaths = isSelected && selectedPaths.size > 1 ? Array.from(selectedPaths) : [item.path];
      const countSuffix = targetPaths.length > 1 ? ` (${targetPaths.length})` : "";

      const playlistChildren: MenuItem[] = [
        ...playlists.map((pl) => {
          const inPl = targetPaths.every((p) => pl.paths.includes(p));
          return {
            label: pl.name,
            value: `toggle_pl:${pl.id}`,
            selected: inPl,
          };
        }),
        ...(playlists.length > 0 ? [{ label: "", value: "sep_pl", sep: true }] : []),
        { label: tr("Новый плейлист..."), value: "create_pl_for_item" },
      ];

      const menuItems: MenuItem[] = [
        { label: trf("Воспроизвести{0}", countSuffix), value: "play" },
        ...(targetPaths.length === 1 ? [{ label: tr("Воспроизвести в PiP"), value: "pip" }] : []),
        { label: trf("Открыть в новом окне Cinema{0}", countSuffix), value: "open_new_window" },
        { label: trf("Добавить в очередь{0}", countSuffix), value: "enqueue" },
        { label: trf("Добавить в плейлист{0}", countSuffix), value: "pl_sub", children: playlistChildren },
      ];

      if (isCustomPlaylist) {
        menuItems.push({
          label: trf("Удалить из этого плейлиста{0}", countSuffix),
          value: "remove_from_current_pl",
          danger: true,
        });
      }

      if (targetPaths.length === 1) {
        menuItems.push(
          { label: "", value: "sep1", sep: true },
          { label: tr("Показать в Проводнике"), value: "reveal" },
          { label: tr("Скопировать путь к файлу"), value: "copy_path" },
        );

        if (onOpenConverter) {
          menuItems.push(
            { label: "", value: "sep2", sep: true },
            { label: tr("Конвертировать видео..."), value: "convert" }
          );
        }

        menuItems.push(
          { label: "", value: "sep3", sep: true },
          { label: tr("Свойства файла"), value: "info" }
        );
      } else {
        menuItems.push(
          { label: "", value: "sep1", sep: true },
          { label: tr("Скопировать пути файлов"), value: "copy_path" },
        );
      }

      if (isSelected || selectedPaths.size > 0) {
        menuItems.push(
          { label: "", value: "sep_clear", sep: true },
          { label: tr("Снять выделение"), value: "clear_selection" }
        );
      }

      cardMenu.openAtPoint(e.clientX, e.clientY, menuItems, async (val) => {
        if (val.startsWith("toggle_pl:")) {
          const plId = val.replace("toggle_pl:", "");
          const targetPl = playlists.find((p) => p.id === plId);
          if (targetPl) {
            const allInPl = targetPaths.every((p) => targetPl.paths.includes(p));
            if (allInPl) {
              for (const p of targetPaths) {
                removeVideoFromPlaylist(plId, p);
              }
              onShowToast?.(trf("Удалено из «{0}»", targetPl.name));
            } else {
              addVideosToPlaylist(plId, targetPaths);
              onShowToast?.(trf("Добавлено {0} видео в «{1}»", targetPaths.length, targetPl.name));
            }
          }
          return;
        }

        switch (val) {
          case "create_pl_for_item": {
            const defaultName = trf("Плейлист {0}", playlists.length + 1);
            const name = await promptText({
              title: tr("Название нового плейлиста:"),
              defaultValue: defaultName,
              confirmLabel: tr("Создать"),
            });
            if (name) {
              const created = createVideoPlaylist(name, targetPaths);
              onShowToast?.(trf("Создан плейлист «{0}» с {1} видео", created.name, targetPaths.length));
            }
            break;
          }
          case "remove_from_current_pl":
            for (const p of targetPaths) {
              removeVideoFromPlaylist(filter, p);
            }
            if (isSelected) setSelectedPaths(new Set());
            onShowToast?.(trf("Удалено {0} видео из плейлиста", targetPaths.length));
            break;
          case "play":
            if (targetPaths.length > 0) {
              onPlayVideo(targetPaths[0], item.title);
              for (let i = 1; i < targetPaths.length; i++) {
                onEnqueueVideo(targetPaths[i]);
              }
            }
            break;
          case "pip":
            if (onPlayPiP) {
              onPlayPiP(item.path, item.title);
            } else {
              onPlayVideo(item.path, item.title);
            }
            break;
          case "open_new_window":
            if (onOpenNewWindow) {
              onOpenNewWindow(targetPaths);
            } else {
              videoApi.openVideoWindow(targetPaths, true).catch(() => {});
              onShowToast?.(targetPaths.length > 1 ? tr("Видео открыты в новом окне Cinema") : tr("Видео открыто в новом окне Cinema"));
            }
            break;
          case "enqueue":
            for (const p of targetPaths) {
              onEnqueueVideo(p);
            }
            onShowToast?.(trf("Добавлено {0} видео в очередь", targetPaths.length));
            break;
          case "reveal":
            system.revealPath(item.path).catch(() => {});
            break;
          case "copy_path":
            navigator.clipboard.writeText(targetPaths.join("\n")).then(() => {
              onShowToast?.(targetPaths.length > 1 ? tr("Пути к файлам скопированы") : tr("Путь к файлу скопирован"));
            }).catch(() => {});
            break;
          case "convert":
            onOpenConverter?.(item.path);
            break;
          case "info": {
            const durationStr = item.durationSec ? formatDuration(item.durationSec) : "—";
            const sizeStr = item.size_bytes ? formatBytes(item.size_bytes) : "—";
            onShowToast?.(`${item.title} (${durationStr} · ${sizeStr})`);
            break;
          }
          case "clear_selection":
            setSelectedPaths(new Set());
            lastClickedIndexRef.current = null;
            break;
        }
      });
    },
    [cardMenu, playlists, filter, selectedPaths, onPlayVideo, onPlayPiP, onEnqueueVideo, onOpenConverter, onShowToast]
  );

  const handleSearchChange = useCallback((val: string) => {
    setSearch(val);
    showcasePersistentState.search = val;
    showcasePersistentState.topItemIndex = 0;
    showcasePersistentState.dockedScrollTop = 0;
    showcasePersistentState.fullscreenScrollTop = 0;
    showcasePersistentState.groupedScrollTop = 0;
  }, []);

  const handleFolderFilterChange = useCallback((val: string) => {
    setFolderFilter(val);
    showcasePersistentState.folderFilter = val;
    showcasePersistentState.topItemIndex = 0;
    showcasePersistentState.dockedScrollTop = 0;
    showcasePersistentState.fullscreenScrollTop = 0;
    showcasePersistentState.groupedScrollTop = 0;
  }, []);

  const handleScrollerRef = useCallback(
    (el: HTMLElement | null) => {
      scrollerElRef.current = el;
      if (!el) return;

      const targetScrollTop = isFullscreenMode
        ? showcasePersistentState.fullscreenScrollTop
        : showcasePersistentState.dockedScrollTop;

      if (targetScrollTop > 0 && showcasePersistentState.topItemIndex === 0 && !currentPlayingPath) {
        el.scrollTop = targetScrollTop;
      }

      const onScroll = () => {
        if (isFullscreenMode) {
          showcasePersistentState.fullscreenScrollTop = el.scrollTop;
        } else {
          showcasePersistentState.dockedScrollTop = el.scrollTop;
        }
      };

      el.addEventListener("scroll", onScroll, { passive: true });
    },
    [isFullscreenMode, currentPlayingPath]
  );

  const handleGroupedRef = useCallback((el: HTMLDivElement | null) => {
    groupedContainerRef.current = el;
    if (!el) return;
    const target = showcasePersistentState.groupedScrollTop;
    if (target > 0) {
      el.scrollTop = target;
    }
  }, []);

  const minPx = CARD_SIZE_PX[cardSize] ?? CARD_SIZE_PX.medium;
  const gridComponents = useVideoGridComponents(minPx);

  // Ctrl/Cmd + mouse wheel over the grid cycles the card-size preset —
  // mirrors the Studio showcase's Ctrl+wheel tile zoom, so the gesture is
  // consistent across both windows, without needing a fully continuous
  // (and harder to keep in sync with the segmented buttons) size value.
  const handleWheelZoom = useCallback(
    (e: React.WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      const idx = CARD_SIZE_ORDER.indexOf(cardSize);
      if (idx === -1) return;
      const next = e.deltaY < 0 ? Math.min(CARD_SIZE_ORDER.length - 1, idx + 1) : Math.max(0, idx - 1);
      if (next !== idx) onCardSizeChange(CARD_SIZE_ORDER[next]);
    },
    [cardSize, onCardSizeChange]
  );

  // Build unified video list based on filter
  const baseItems = useMemo<ShowcaseItem[]>(() => {
    // Map recent videos by path for quick progress lookup
    const recentMap = new Map<string, RecentVideo>();
    for (const r of recentVideos) {
      recentMap.set(r.path, r);
    }

    let rawList: ShowcaseItem[] = [];

    const currentPlaylist = playlists.find((p) => p.id === filter);
    if (currentPlaylist) {
      const scannedMap = new Map<string, ScannedVideoItem>();
      for (const v of scannedVideos) {
        scannedMap.set(v.path, v);
      }
      rawList = currentPlaylist.paths.map((p) => {
        const sc = scannedMap.get(p);
        const recent = recentMap.get(p);
        const fileName = p.split(/[\\/]/).pop() || p;
        const title = sc ? sc.name : (recent ? recent.title : fileName);
        return {
          path: p,
          title,
          folder: sc?.folder,
          size_bytes: sc?.size_bytes,
          durationSec: recent?.durationSec,
          lastPositionSec: recent?.lastPositionSec,
          ext: p.split(".").pop()?.toLowerCase(),
          modifiedTs: sc?.modified_ts,
          lastPlayedAt: recent?.lastPlayedAt,
        };
      });
    } else if (filter === "recent") {
      rawList = recentVideos.map((r) => ({
        path: r.path,
        title: r.title,
        durationSec: r.durationSec,
        lastPositionSec: r.lastPositionSec,
        ext: r.path.split(".").pop()?.toLowerCase(),
        lastPlayedAt: r.lastPlayedAt,
      }));
    } else if (filter === "in_progress") {
      rawList = recentVideos
        .filter((r) => r.lastPositionSec > 10 && r.durationSec > 0 && r.lastPositionSec < r.durationSec - 10)
        .map((r) => ({
          path: r.path,
          title: r.title,
          durationSec: r.durationSec,
          lastPositionSec: r.lastPositionSec,
          ext: r.path.split(".").pop()?.toLowerCase(),
          lastPlayedAt: r.lastPlayedAt,
        }));
    } else {
      rawList = scannedVideos.map((v) => {
        const recent = recentMap.get(v.path);
        return {
          path: v.path,
          title: v.name,
          folder: v.folder,
          size_bytes: v.size_bytes,
          durationSec: recent?.durationSec,
          lastPositionSec: recent?.lastPositionSec,
          ext: v.ext,
          modifiedTs: v.modified_ts,
          lastPlayedAt: recent?.lastPlayedAt,
        };
      });

      // Also merge recent videos that might not be in scanned folders
      for (const r of recentVideos) {
        if (!rawList.some((i) => i.path === r.path)) {
          rawList.unshift({
            path: r.path,
            title: r.title,
            durationSec: r.durationSec,
            lastPositionSec: r.lastPositionSec,
            ext: r.path.split(".").pop()?.toLowerCase(),
            lastPlayedAt: r.lastPlayedAt,
          });
        }
      }
    }

    return rawList;
  }, [scannedVideos, recentVideos, filter, playlists]);

  // Distinct watched-folder values present in the current library — used
  // for the folder quick-filter and to decide whether it's worth showing
  // at all (a single-folder library gets nothing out of it).
  const folderOptions = useMemo(() => {
    const set = new Set<string>();
    for (const v of scannedVideos) {
      if (v.folder) set.add(v.folder);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));
  }, [scannedVideos]);

  const filteredItems = useMemo(() => {
    let list = baseItems;

    if (folderFilter && filter === "all") {
      list = list.filter((i) => i.folder === folderFilter);
    }

    const q = search.trim().toLowerCase();
    if (q) {
      const tokens = q.split(/\s+/).filter(Boolean);
      list = list.filter((i) => {
        const titleLow = (i.title || "").toLowerCase();
        const pathLow = (i.path || "").toLowerCase();
        const folderLow = (i.folder || "").toLowerCase();
        const extLow = (i.ext || "").toLowerCase();
        return tokens.every((tok) =>
          titleLow.includes(tok) || pathLow.includes(tok) || folderLow.includes(tok) || extLow.includes(tok)
        );
      });
    }

    return list;
  }, [baseItems, folderFilter, filter, search]);

  const items = useMemo(() => {
    if (sortBy === "default") return filteredItems;
    return [...filteredItems].sort((a, b) => compareShowcaseItems(a, b, sortBy, sortDir));
  }, [filteredItems, sortBy, sortDir]);

  const canGroupByFolder = filter === "all" && folderOptions.length > 1;

  const groupedSections = useMemo(() => {
    if (!groupByFolder || !canGroupByFolder) return null;
    const map = new Map<string, ShowcaseItem[]>();
    for (const it of items) {
      const key = it.folder || "";
      if (!map.get(key)) map.set(key, []);
      map.get(key)!.push(it);
    }
    const keys = Array.from(map.keys()).sort((a, b) => {
      if (!a) return 1;
      if (!b) return -1;
      return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
    });
    return keys.map((k) => ({ folder: k, items: map.get(k)! }));
  }, [groupByFolder, canGroupByFolder, items]);

  const currentPlayingFolder = useMemo(() => {
    if (!currentPlayingPath || !groupedSections) return null;
    return groupedSections.find((g) => g.items.some((i) => i.path === currentPlayingPath))?.folder ?? null;
  }, [currentPlayingPath, groupedSections]);

  const initialTopIndex = useMemo(() => {
    if (currentPlayingPath) {
      const idx = items.findIndex((i) => i.path === currentPlayingPath);
      if (idx >= 0) return idx;
    }
    return showcasePersistentState.topItemIndex < items.length
      ? showcasePersistentState.topItemIndex
      : 0;
  }, [currentPlayingPath, items]);

  useEffect(() => {
    isInitialRenderRef.current = false;
  }, []);

  const totalBytes = useMemo(() => {
    return scannedVideos.reduce((acc, v) => acc + (v.size_bytes || 0), 0);
  }, [scannedVideos]);

  const handleSortClick = useCallback(
    (key: Exclude<VideoShowcaseSortKey, "default">) => {
      if (sortBy !== key) {
        onSortChange(key, SORT_KEY_DEFAULT_DIR[key]);
      } else if (sortDir === SORT_KEY_DEFAULT_DIR[key]) {
        onSortChange(key, SORT_KEY_DEFAULT_DIR[key] === "asc" ? "desc" : "asc");
      } else {
        onSortChange("default", SORT_KEY_DEFAULT_DIR[key]);
      }
    },
    [sortBy, sortDir, onSortChange]
  );

  const handleScrollToTop = useCallback(() => {
    showcasePersistentState.topItemIndex = 0;
    showcasePersistentState.dockedScrollTop = 0;
    showcasePersistentState.fullscreenScrollTop = 0;
    showcasePersistentState.groupedScrollTop = 0;

    if (groupedContainerRef.current) {
      groupedContainerRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
    if (scrollerElRef.current) {
      scrollerElRef.current.scrollTo({ top: 0, behavior: "smooth" });
    }
    if (virtuosoGridRef.current) {
      virtuosoGridRef.current.scrollToIndex({ index: 0, align: "start", behavior: "smooth" });
    }
  }, []);

  const handleBackgroundClick = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest("button, input, select, textarea, [role='button'], .group, a")) return;
      if (selectedPaths.size > 0) {
        setSelectedPaths(new Set());
        lastClickedIndexRef.current = null;
      }
    },
    [selectedPaths.size]
  );

  const handleBackgroundContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      const target = e.target as HTMLElement | null;
      if (target && target.closest("button, input, select, textarea, [role='button'], .group, a")) return;
      if (selectedPaths.size > 0) {
        setSelectedPaths(new Set());
        lastClickedIndexRef.current = null;
      }
    },
    [selectedPaths.size]
  );

  const handleBackgroundDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) return;
      if (target.closest("button, input, select, textarea, [role='button'], .group, a")) return;
      if (onToggleFullscreen) {
        onToggleFullscreen();
      }
    },
    [onToggleFullscreen]
  );

  // Selection helpers
  const toggleItemSelection = useCallback((path: string) => {
    setSelectedPaths((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  const rangeSelectTo = useCallback(
    (targetIndex: number) => {
      let fromIndex = lastClickedIndexRef.current;
      if (fromIndex === null || fromIndex === undefined) {
        if (selectedPaths.size > 0) {
          const firstSel = items.findIndex((i) => selectedPaths.has(i.path));
          if (firstSel >= 0) fromIndex = firstSel;
        }
      }
      if (fromIndex === null || fromIndex === undefined) {
        fromIndex = 0;
      }
      const start = Math.min(fromIndex, targetIndex);
      const end = Math.max(fromIndex, targetIndex);
      setSelectedPaths((prev) => {
        const next = new Set(prev);
        for (let i = start; i <= end; i++) {
          if (items[i]) {
            next.add(items[i].path);
          }
        }
        return next;
      });
      lastClickedIndexRef.current = targetIndex;
    },
    [items, selectedPaths]
  );

  const handleCardClick = useCallback(
    (e: React.MouseEvent, item: ShowcaseItem, index: number) => {
      if (justDraggedRef.current) {
        justDraggedRef.current = false;
        return;
      }

      if (e.ctrlKey || e.metaKey) {
        e.stopPropagation();
        toggleItemSelection(item.path);
        lastClickedIndexRef.current = index;
        return;
      }

      if (e.shiftKey) {
        e.stopPropagation();
        rangeSelectTo(index);
        return;
      }

      // If in double-click mode ("double"):
      // 1 click only selects the item (like Windows Explorer), double-click plays it.
      if (cardClickMode === "double") {
        setSelectedPaths(new Set([item.path]));
        lastClickedIndexRef.current = index;
        return;
      }

      // Single-click mode ("single"):
      // If user is currently multi-selecting cards (selectedPaths.size > 0),
      // clicking a card without modifier selects just this card instead of abruptly playing and leaving showcase.
      if (selectedPaths.size > 0) {
        setSelectedPaths(new Set([item.path]));
        lastClickedIndexRef.current = index;
        return;
      }

      lastClickedIndexRef.current = index;
      onPlayVideo(item.path, item.title);
    },
    [cardClickMode, toggleItemSelection, rangeSelectTo, selectedPaths.size, onPlayVideo]
  );

  const handleCardDoubleClick = useCallback(
    (e: React.MouseEvent, item: ShowcaseItem) => {
      e.stopPropagation();
      onPlayVideo(item.path, item.title);
    },
    [onPlayVideo]
  );

  const handleFolderCardClick = useCallback(
    (e: React.MouseEvent, item: ShowcaseItem, path: string) => {
      const idx = items.findIndex((i) => i.path === path);
      handleCardClick(e, item, idx >= 0 ? idx : 0);
    },
    [items, handleCardClick]
  );

  const handleFolderCardDoubleClick = useCallback(
    (e: React.MouseEvent, item: ShowcaseItem) => {
      handleCardDoubleClick(e, item);
    },
    [handleCardDoubleClick]
  );

  const handleCardPointerDown = useCallback((e: React.PointerEvent, item: ShowcaseItem) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest("button, input, a")) return;

    pointerStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      item,
      time: Date.now(),
    };
  }, []);

  // Window pointer listeners for smooth, glitch-free card drag-and-drop to playlists
  useEffect(() => {
    const handlePointerMove = (e: PointerEvent) => {
      if (pointerStartRef.current && !dragState) {
        const dist = Math.hypot(
          e.clientX - pointerStartRef.current.x,
          e.clientY - pointerStartRef.current.y
        );
        if (dist > 6) {
          const lead = pointerStartRef.current.item;
          let paths: string[];
          if (selectedPaths.has(lead.path)) {
            paths = Array.from(selectedPaths);
          } else {
            paths = [lead.path];
            setSelectedPaths(new Set([lead.path]));
          }
          setDragState({
            paths,
            leadItem: lead,
            x: e.clientX,
            y: e.clientY,
          });
        }
      } else if (dragState) {
        setDragState((prev) => (prev ? { ...prev, x: e.clientX, y: e.clientY } : null));

        const el = document.elementFromPoint(e.clientX, e.clientY);
        const tabEl = el?.closest("[data-drop-playlist-tab]");
        const newPlEl = el?.closest("[data-drop-new-playlist]");

        const tabId = tabEl?.getAttribute("data-drop-playlist-tab") || null;
        setHoveredPlaylistId(tabId);
        setIsHoveredNewPlaylist(!!newPlEl);
      }
    };

    const handlePointerUp = async (e: PointerEvent) => {
      if (dragState) {
        justDraggedRef.current = true;
        setTimeout(() => {
          justDraggedRef.current = false;
        }, 120);

        const el = document.elementFromPoint(e.clientX, e.clientY);
        const tabEl = el?.closest("[data-drop-playlist-tab]");
        const newPlEl = el?.closest("[data-drop-new-playlist]");

        if (tabEl) {
          const targetPlId = tabEl.getAttribute("data-drop-playlist-tab");
          if (targetPlId) {
            addVideosToPlaylist(targetPlId, dragState.paths);
            const targetPl = playlists.find((p) => p.id === targetPlId);
            onShowToast?.(
              trf("Добавлено {0} видео в «{1}»", dragState.paths.length, targetPl?.name || tr("плейлист"))
            );
          }
        } else if (newPlEl) {
          const defaultName = trf("Плейлист {0}", playlists.length + 1);
          const name = await promptText({
            title: tr("Название нового плейлиста:"),
            defaultValue: defaultName,
            confirmLabel: tr("Создать"),
          });
          if (name) {
            const created = createVideoPlaylist(name, dragState.paths);
            onFilterChange(created.id);
            onShowToast?.(trf("Создан плейлист «{0}» с {1} видео", created.name, dragState.paths.length));
          }
        }

        setDragState(null);
        setHoveredPlaylistId(null);
        setIsHoveredNewPlaylist(false);
      }
      pointerStartRef.current = null;
    };

    window.addEventListener("pointermove", handlePointerMove);
    window.addEventListener("pointerup", handlePointerUp);
    window.addEventListener("pointercancel", handlePointerUp);

    return () => {
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("pointerup", handlePointerUp);
      window.removeEventListener("pointercancel", handlePointerUp);
    };
  }, [dragState, selectedPaths, playlists, onFilterChange, onShowToast, promptText]);

  // Global keyboard shortcuts (Ctrl+A, Escape, Delete, Enter)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || (e.target as HTMLElement)?.isContentEditable) {
        return;
      }

      if ((e.ctrlKey || e.metaKey) && (e.key === "a" || e.key === "A" || e.key === "ф" || e.key === "Ф")) {
        e.preventDefault();
        setSelectedPaths(new Set(items.map((i) => i.path)));
        return;
      }

      if (e.key === "Enter") {
        if (selectedPaths.size > 0) {
          e.preventDefault();
          const selArray = items.filter((i) => selectedPaths.has(i.path));
          if (selArray.length > 0) {
            onPlayVideo(selArray[0].path, selArray[0].title);
            for (let i = 1; i < selArray.length; i++) {
              onEnqueueVideo(selArray[i].path, selArray[i].title);
            }
          }
        }
        return;
      }

      if (e.key === "Escape") {
        if (selectedPaths.size > 0) {
          e.preventDefault();
          setSelectedPaths(new Set());
        }
        return;
      }

      if (e.key === "Delete" || e.key === "Del") {
        const isCustomPlaylist = playlists.some((p) => p.id === filter);
        if (isCustomPlaylist && selectedPaths.size > 0) {
          e.preventDefault();
          const count = selectedPaths.size;
          for (const p of selectedPaths) {
            removeVideoFromPlaylist(filter, p);
          }
          setSelectedPaths(new Set());
          onShowToast?.(trf("Удалено {0} видео из плейлиста", count));
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [items, selectedPaths, filter, playlists, onShowToast, onPlayVideo, onEnqueueVideo]);

  // Clear selection on filter tab switch
  useEffect(() => {
    setSelectedPaths(new Set());
    lastClickedIndexRef.current = null;
  }, [filter]);

  return (
    <div
      onClick={handleBackgroundClick}
      onDoubleClick={handleBackgroundDoubleClick}
      onContextMenu={handleBackgroundContextMenu}
      className="flex-1 flex flex-col h-full overflow-hidden text-[var(--text)]"
    >
      {/* Top Header */}
      <div className="p-3.5 border-0 flex flex-col gap-3 flex-none bg-[var(--panel-2)]/60 shadow-sm">
        {/* Row 1: Title/count (left) — view controls, grouped right */}
        <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0 flex-1 overflow-hidden">
            <svg className="w-5 h-5 text-[var(--accent)] flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="7" height="7"/>
              <rect x="14" y="3" width="7" height="7"/>
              <rect x="14" y="14" width="7" height="7"/>
              <rect x="3" y="14" width="7" height="7"/>
            </svg>
            <span className="text-[14px] font-bold text-white truncate">{tr("Витрина")}</span>
            <span className="text-[13px] text-zinc-400 font-mono tabular-nums flex-none">({items.length})</span>
          </div>

          <div className="flex items-center gap-1.5 flex-none">
            {/* Scroll to top / Reset position */}
            <button
              onClick={handleScrollToTop}
              className="h-8 w-8 bg-[var(--bg-surface-elevated)] hover:bg-[var(--panel-2)] text-zinc-300 hover:text-[var(--accent)] rounded-xl transition-all border-0 shadow-sm flex items-center justify-center flex-none cursor-pointer"
              title={tr("В самый верх (сбросить позицию)")}
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="19" x2="12" y2="5" />
                <polyline points="5 12 12 5 19 12" />
                <line x1="4" y1="2" x2="20" y2="2" />
              </svg>
            </button>

            {/* Play Target toggle (Fullscreen player vs Floating PiP) */}
            {onPlayTargetChange && (
              <button
                onClick={() => onPlayTargetChange(playTarget === "pip" ? "fullscreen" : "pip")}
                className={`h-8 ${isFullscreenMode ? "px-3" : "w-8"} rounded-xl text-[12.5px] font-semibold border-0 transition-all flex items-center justify-center gap-1.5 flex-none shadow-sm cursor-pointer ${
                  playTarget === "pip"
                    ? "bg-[var(--accent)]/25 text-[var(--accent)] font-bold shadow-[0_0_8px_var(--accent-glow)]/20"
                    : "bg-[var(--bg-surface-elevated)] text-zinc-300 hover:text-white"
                }`}
                title={
                  playTarget === "pip"
                    ? tr("При клике на видео: Мини-плеер (PiP). Нажмите для переключения на Полный экран")
                    : tr("При клике на видео: Полный экран. Нажмите для переключения на Мини-плеер (PiP)")
                }
              >
                {playTarget === "pip" ? (
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="2" y="3" width="20" height="14" rx="2" />
                    <rect x="12" y="9" width="8" height="6" rx="1" fill="currentColor" fillOpacity="0.3" />
                  </svg>
                ) : (
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="2" y="3" width="20" height="14" rx="2" />
                    <line x1="8" y1="21" x2="16" y2="21" />
                    <line x1="12" y1="17" x2="12" y2="21" />
                  </svg>
                )}
                {isFullscreenMode && <span>{playTarget === "pip" ? "PiP" : tr("Экран")}</span>}
              </button>
            )}

            {/* Group by folder */}
            {canGroupByFolder && (
              <button
                onClick={() => onGroupByFolderChange(!groupByFolder)}
                className={`h-8 ${isFullscreenMode ? "px-3" : "w-8"} rounded-xl text-[12.5px] font-semibold border-0 transition-all flex items-center justify-center gap-1.5 flex-none shadow-sm cursor-pointer ${
                  groupByFolder
                    ? "bg-[var(--accent)]/25 text-[var(--accent)] font-bold shadow-[0_0_8px_var(--accent-glow)]/20"
                    : "bg-[var(--bg-surface-elevated)] text-zinc-300 hover:text-white"
                }`}
                title={tr("Группировать по папкам")}
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
                </svg>
                {isFullscreenMode && <span>{tr("Папки")}</span>}
              </button>
            )}

            {/* Card size segmented control */}
            <div className="flex items-center h-8 rounded-xl border-0 bg-[var(--bg-surface-elevated)] overflow-hidden flex-none shadow-sm" title={tr("Размер значков (Ctrl+колесо мыши над сеткой)")}>
              {CARD_SIZE_ORDER.map((size) => (
                <button
                  key={size}
                  onClick={() => onCardSizeChange(size)}
                  className={`h-8 px-2.5 text-[12.5px] font-bold transition-colors cursor-pointer flex items-center justify-center ${
                    cardSize === size
                      ? "bg-[var(--accent)]/25 text-[var(--accent)] font-extrabold shadow-sm"
                      : "text-zinc-300 hover:text-white hover:bg-[var(--panel-2)]"
                  }`}
                  title={size === "small" ? tr("Мелкие значки") : size === "medium" ? tr("Средние значки") : tr("Крупные значки")}
                >
                  {size === "small" ? "S" : size === "medium" ? "M" : "L"}
                </button>
              ))}
            </div>

            {/* Click Mode toggle (Single vs Double click) */}
            {onCardClickModeChange && (
              <div
                className="flex items-center h-8 rounded-xl border-0 bg-[var(--bg-surface-elevated)] overflow-hidden flex-none shadow-sm"
                title={
                  cardClickMode === "double"
                    ? tr("Режим клика: Двойной клик запускает видео, 1 клик выбирает (как в Проводнике). Нажмите для переключения на 1 клик")
                    : tr("Режим клика: 1 клик сразу запускает видео. Нажмите для переключения на режим Проводника (2 клика)")
                }
              >
                <button
                  onClick={() => onCardClickModeChange("single")}
                  className={`h-8 px-2.5 text-[12.5px] font-mono font-bold transition-colors cursor-pointer flex items-center justify-center ${
                    cardClickMode === "single"
                      ? "bg-[var(--accent)]/25 text-[var(--accent)] font-extrabold shadow-sm"
                      : "text-zinc-300 hover:text-white hover:bg-[var(--panel-2)]"
                  }`}
                  title={tr("1 клик: запуск видео сразу")}
                >
                  1x
                </button>
                <button
                  onClick={() => onCardClickModeChange("double")}
                  className={`h-8 px-2.5 text-[12.5px] font-mono font-bold transition-colors cursor-pointer flex items-center justify-center ${
                    cardClickMode === "double"
                      ? "bg-[var(--accent)]/25 text-[var(--accent)] font-extrabold shadow-sm"
                      : "text-zinc-300 hover:text-white hover:bg-[var(--panel-2)]"
                  }`}
                  title={tr("2 клика: выбор по 1 клику, запуск по 2 кликам (как в Проводнике)")}
                >
                  2x
                </button>
              </div>
            )}

            {/* Fullscreen toggle */}
            {onToggleFullscreen && (
              <button
                onClick={onToggleFullscreen}
                className="h-8 w-8 bg-[var(--bg-surface-elevated)] hover:bg-[var(--panel-2)] text-white rounded-xl transition-all border-0 shadow-sm flex items-center justify-center flex-none cursor-pointer"
                title={isFullscreenMode ? tr("Свернуть витрину (Esc)") : tr("Витрина на весь экран")}
              >
                {isFullscreenMode ? (
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3"/>
                  </svg>
                ) : (
                  <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3"/>
                  </svg>
                )}
              </button>
            )}

            {/* Refresh */}
            <button
              onClick={onRescan}
              disabled={isScanning}
              className={`h-8 px-3.5 bg-[var(--bg-surface-elevated)] hover:bg-[var(--panel-2)] text-white rounded-xl text-[12.5px] font-semibold flex items-center justify-center gap-1.5 transition-all border-0 shadow-sm flex-none cursor-pointer ${
                isScanning ? "animate-pulse opacity-60" : ""
              }`}
              title={tr("Пересканировать видеотеку")}
            >
              <svg className={`w-3.5 h-3.5 ${isScanning ? "animate-spin" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="23 4 23 10 17 10"/>
                <polyline points="1 20 1 14 7 14"/>
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
              </svg>
              {isFullscreenMode && <span>{isScanning ? tr("Сканирование...") : tr("Обновить")}</span>}
            </button>

            {/* Close / Exit Showcase Button */}
            {(onClose || onToggleFullscreen) && (
              <button
                onClick={onClose || onToggleFullscreen}
                className="h-8 px-3.5 bg-[var(--accent)]/15 hover:bg-[var(--accent)]/30 text-[var(--accent)] hover:text-white rounded-xl text-[12.5px] font-bold flex items-center justify-center gap-1.5 transition-all border-0 shadow-sm flex-none cursor-pointer"
                title={isFullscreenMode ? tr("Закрыть витрину (Esc / F8)") : tr("Вернуться к списку (Esc)")}
              >
                <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
                <span>{isFullscreenMode ? tr("Закрыть") : tr("Назад")}</span>
                {isFullscreenMode && (
                  <kbd className="text-[12.5px] font-mono px-1.5 py-0.5 bg-black/30 rounded text-zinc-300">Esc</kbd>
                )}
              </button>
            )}
          </div>
        </div>

        {/* Row 2: Filter pills + custom playlists + folder quick-filter */}
        <div className="flex items-center gap-2 overflow-x-auto pb-0.5 text-[12.5px] scrollbar-none [&::-webkit-scrollbar]:hidden">
          <button
            onClick={() => onFilterChange("all")}
            className={`h-8 px-3.5 rounded-full font-semibold transition-all flex items-center gap-1 flex-none border-0 shadow-sm cursor-pointer ${
              filter === "all"
                ? "bg-[var(--accent)]/25 text-[var(--accent)] shadow-[0_0_8px_var(--accent-glow)]/20 font-bold"
                : "bg-[var(--bg-surface-elevated)] text-zinc-300 hover:text-white hover:bg-white/10"
            }`}
          >
            {tr("Все (")}{scannedVideos.length})
          </button>
          <button
            onClick={() => onFilterChange("in_progress")}
            className={`h-8 px-3.5 rounded-full font-semibold transition-all flex items-center gap-1 flex-none border-0 shadow-sm cursor-pointer ${
              filter === "in_progress"
                ? "bg-[var(--accent)]/25 text-[var(--accent)] shadow-[0_0_8px_var(--accent-glow)]/20 font-bold"
                : "bg-[var(--bg-surface-elevated)] text-zinc-300 hover:text-white hover:bg-white/10"
            }`}
          >
            {tr("Недосмотренные")}
          </button>
          <button
            onClick={() => onFilterChange("recent")}
            className={`h-8 px-3.5 rounded-full font-semibold transition-all flex items-center gap-1 flex-none border-0 shadow-sm cursor-pointer ${
              filter === "recent"
                ? "bg-[var(--accent)]/25 text-[var(--accent)] shadow-[0_0_8px_var(--accent-glow)]/20 font-bold"
                : "bg-[var(--bg-surface-elevated)] text-zinc-300 hover:text-white hover:bg-white/10"
            }`}
          >
            {tr("Недавние (")}{recentVideos.length})
          </button>

          {/* User Playlist Tabs */}
          {playlists.map((pl) => {
            const isActive = filter === pl.id;
            const isEditing = editingPlaylistId === pl.id;
            const isHoveredTarget = hoveredPlaylistId === pl.id;

            if (isEditing) {
              return (
                <div key={pl.id} className="flex-none flex items-center">
                  <input
                    type="text"
                    value={editingName}
                    autoFocus
                    onChange={(e) => setEditingName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        if (editingName.trim()) {
                          renameVideoPlaylist(pl.id, editingName.trim());
                        }
                        setEditingPlaylistId(null);
                      } else if (e.key === "Escape") {
                        setEditingPlaylistId(null);
                      }
                    }}
                    onBlur={() => {
                      if (editingName.trim()) {
                        renameVideoPlaylist(pl.id, editingName.trim());
                      }
                      setEditingPlaylistId(null);
                    }}
                    className="bg-[var(--bg-surface-elevated)] border-0 rounded-full px-3 py-1 text-[12.5px] text-[var(--text)] outline-none min-w-[90px] max-w-[160px] shadow-sm focus:bg-[var(--bg-surface)]"
                  />
                </div>
              );
            }

            return (
              <div
                key={pl.id}
                data-drop-playlist-tab={pl.id}
                onClick={() => onFilterChange(pl.id)}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setEditingPlaylistId(pl.id);
                  setEditingName(pl.name);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  handleTabContextMenu(e, pl);
                }}
                className={`group flex items-center gap-1.5 h-8 px-3.5 rounded-full text-[12.5px] font-semibold transition-all flex-none cursor-pointer select-none border-0 shadow-sm ${
                  isHoveredTarget
                    ? "bg-[var(--accent)]/35 text-[var(--accent)] scale-105 shadow-[0_0_12px_var(--accent-glow)]/40 font-bold"
                    : isActive
                    ? "bg-[var(--accent)]/25 text-[var(--accent)] shadow-[0_0_8px_var(--accent-glow)]/20 font-bold"
                    : "bg-[var(--bg-surface-elevated)] text-zinc-300 hover:text-white hover:bg-white/10"
                }`}
                title={trf("Плейлист: {0} (двойной клик — переименовать, ПКМ — меню, перетащите видео сюда)", pl.name)}
              >
                <span className="truncate max-w-[130px]">{pl.name}</span>
                <span className="text-[12.5px] opacity-80 font-mono tabular-nums">({pl.paths.length})</span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    deleteVideoPlaylist(pl.id);
                    if (filter === pl.id) onFilterChange("all");
                    onShowToast?.(trf("Плейлист «{0}» удален", pl.name));
                  }}
                  className="opacity-0 group-hover:opacity-100 hover:text-[var(--accent)] p-0.5 rounded transition-opacity text-[12.5px] leading-none ml-0.5 cursor-pointer"
                  title={tr("Удалить плейлист")}
                >
                  <CloseIcon className="w-3 h-3" />
                </button>
              </div>
            );
          })}

          {/* Add playlist button / inline input */}
          {isCreatingPlaylist ? (
            <div className="flex-none flex items-center">
              <input
                type="text"
                value={newPlaylistName}
                autoFocus
                placeholder={tr("Имя плейлиста...")}
                onChange={(e) => setNewPlaylistName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    if (newPlaylistName.trim()) {
                      const created = createVideoPlaylist(newPlaylistName.trim());
                      onFilterChange(created.id);
                      onShowToast?.(trf("Создан плейлист «{0}»", created.name));
                    }
                    setIsCreatingPlaylist(false);
                    setNewPlaylistName("");
                  } else if (e.key === "Escape") {
                    setIsCreatingPlaylist(false);
                    setNewPlaylistName("");
                  }
                }}
                onBlur={() => {
                  if (newPlaylistName.trim()) {
                    const created = createVideoPlaylist(newPlaylistName.trim());
                    onFilterChange(created.id);
                    onShowToast?.(trf("Создан плейлист «{0}»", created.name));
                  }
                  setIsCreatingPlaylist(false);
                  setNewPlaylistName("");
                }}
                className="bg-[var(--bg-surface-elevated)] border-0 rounded-full h-8 px-3.5 text-[12.5px] text-white outline-none min-w-[120px] max-w-[180px] shadow-sm focus:bg-[var(--bg-surface)]"
              />
            </div>
          ) : (
            <button
              data-drop-new-playlist="true"
              onClick={() => {
                setIsCreatingPlaylist(true);
                setNewPlaylistName(trf("Плейлист {0}", playlists.length + 1));
              }}
              className={`h-8 px-3.5 rounded-full text-[12.5px] font-semibold transition-all flex-none border-0 flex items-center gap-1.5 shadow-sm cursor-pointer ${
                isHoveredNewPlaylist
                  ? "bg-[var(--accent)]/35 text-[var(--accent)] scale-105 shadow-[0_0_12px_var(--accent-glow)]/40 font-bold"
                  : "bg-[var(--bg-surface-elevated)] text-zinc-300 hover:text-[var(--accent)] hover:bg-white/10"
              }`}
              title={tr("Создать новый плейлист видео (перетащите видео сюда для создания)")}
            >
              <PlusIcon className="w-3.5 h-3.5" />
              <span>{tr("Плейлист")}</span>
            </button>
          )}

          {filter === "all" && folderOptions.length > 1 && !groupByFolder && (
            <select
              value={folderFilter}
              onChange={(e) => handleFolderFilterChange(e.target.value)}
              className="ml-auto flex-none bg-[var(--bg-surface-elevated)] border-0 rounded-full h-8 px-3.5 text-[12.5px] text-zinc-300 hover:text-white font-medium focus:outline-none transition-all max-w-[160px] shadow-sm cursor-pointer"
              title={tr("Фильтр по папке")}
            >
              <option value="">{tr("Все папки")}</option>
              {folderOptions.map((f) => (
                <option key={f} value={f}>
                  {f.split(/[\\/]/).pop() || f}
                </option>
              ))}
            </select>
          )}
        </div>

        {/* Row 3: Search + sort toolbar (adaptive) */}
        <div className="flex items-center gap-2 min-w-0">
          <div className="relative flex-1 min-w-[140px]">
            <input
              type="text"
              placeholder={tr("Поиск...")}
              value={search}
              onChange={(e) => handleSearchChange(e.target.value)}
              className="w-full h-8.5 bg-[var(--bg-surface-elevated)] border-0 rounded-xl pl-8 pr-7 py-2 text-[13px] text-white placeholder-zinc-400 focus:outline-none transition-all shadow-sm"
            />
            <svg className="absolute left-2.5 top-2.5 w-4 h-4 text-zinc-400 pointer-events-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="11" cy="11" r="8"/>
              <line x1="21" y1="21" x2="16.65" y2="16.65"/>
            </svg>
            {search && (
              <button
                onClick={() => handleSearchChange("")}
                className="absolute right-2.5 top-2 text-zinc-400 hover:text-white text-[12.5px] flex items-center justify-center cursor-pointer"
                title={tr("Очистить поиск")}
              >
                <CloseIcon className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {!isFullscreenMode ? (
            <select
              value={`${sortBy}_${sortDir}`}
              onChange={(e) => {
                const [by, dir] = e.target.value.split("_") as [VideoShowcaseSortKey, VideoShowcaseSortDir];
                onSortChange(by, dir);
              }}
              className="h-8.5 bg-[var(--bg-surface-elevated)] border-0 rounded-xl px-3 py-1.5 text-[12.5px] text-zinc-200 hover:text-white font-medium focus:outline-none transition-all flex-none max-w-[150px] shadow-sm cursor-pointer"
              title={tr("Сортировка списка")}
            >
              <option value="default_desc">{tr("По умолчанию")}</option>
              <option value="date_desc">{tr("Сначала новые")}</option>
              <option value="date_asc">{tr("Сначала старые")}</option>
              <option value="name_asc">{tr("Имя (А - Я)")}</option>
              <option value="name_desc">{tr("Имя (Я - А)")}</option>
              <option value="duration_desc">{tr("Сначала длинные")}</option>
              <option value="duration_asc">{tr("Сначала короткие")}</option>
              <option value="size_desc">{tr("Сначала большие")}</option>
              <option value="size_asc">{tr("Сначала маленькие")}</option>
              {!groupByFolder && <option value="folder_asc">{tr("По папкам")}</option>}
            </select>
          ) : (
            <div className="flex items-center gap-1.5 flex-none">
              {SORT_KEY_LABELS.map(({ key, label }) => {
                const active = sortBy === key;
                const disabled = key === "folder" && groupByFolder;
                return (
                  <button
                    key={key}
                    onClick={() => !disabled && handleSortClick(key)}
                    disabled={disabled}
                    className={`h-8 px-3 rounded-xl text-[12.5px] font-semibold transition-all flex items-center gap-1.5 shadow-sm cursor-pointer ${
                      disabled
                        ? "text-zinc-600 opacity-40 cursor-not-allowed"
                        : active
                        ? "bg-[var(--accent)]/25 text-[var(--accent)] font-bold shadow-[0_0_8px_var(--accent-glow)]/20"
                        : "text-zinc-300 hover:text-white hover:bg-[var(--bg-surface-elevated)]"
                    }`}
                    title={disabled ? tr("Недоступно при группировке по папкам") : trf("Сортировать: {0}", tr(label))}
                  >
                    <span>{tr(label)}</span>
                    {active && (
                      sortDir === "asc" ? (
                        <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="18 15 12 9 6 15" />
                        </svg>
                      ) : (
                        <svg className="w-3 h-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="6 9 12 15 18 9" />
                        </svg>
                      )
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Grid of video cards */}
      <div
        data-drop-playlist-content={playlists.some((p) => p.id === filter) ? filter : undefined}
        className="flex-1 overflow-hidden"
        onWheel={handleWheelZoom}
      >
        {items.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-[var(--text-dim)] text-center p-6 gap-2">
            <div className="w-12 h-12 rounded-2xl bg-[var(--panel-2)] border-0 shadow-sm flex items-center justify-center text-[var(--accent)]">
              <svg className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="2" width="20" height="20" rx="2.18" ry="2.18"/>
                <line x1="7" y1="2" x2="7" y2="22"/>
                <line x1="17" y1="2" x2="17" y2="22"/>
                <line x1="2" y1="12" x2="22" y2="12"/>
                <line x1="2" y1="7" x2="7" y2="7"/>
                <line x1="2" y1="17" x2="7" y2="17"/>
                <line x1="17" y1="17" x2="22" y2="17"/>
                <line x1="17" y1="7" x2="22" y2="7"/>
              </svg>
            </div>
            {playlists.some((p) => p.id === filter) ? (
              <>
                <p className="text-[14px] font-bold text-white">
                  {tr("В плейлисте «")}{playlists.find((p) => p.id === filter)?.name}{tr("» пока нет видео")}
                </p>
                <p className="text-[12.5px] text-zinc-300 max-w-[320px] leading-relaxed">
                  {tr("Добавляйте видео в этот плейлист через контекстное меню (ПКМ) на любой карточке в каталоге")}
                </p>
              </>
            ) : (
              <>
                <p className="text-[14px] font-bold text-white">{tr("В витрине пока нет видео")}</p>
                <p className="text-[12.5px] text-zinc-300 max-w-[320px] leading-relaxed">
                  {tr("Добавьте каталоги во вкладке «Каталоги» для автоматического сканирования фильмов и роликов")}
                </p>
              </>
            )}
          </div>
        ) : groupedSections ? (
          <div
            ref={handleGroupedRef}
            onScroll={(e) => {
              showcasePersistentState.groupedScrollTop = e.currentTarget.scrollTop;
            }}
            className="h-full overflow-y-auto"
          >
            {groupedSections.map((section, idx) => (
              <FolderSection
                key={section.folder || " "}
                folder={section.folder}
                items={section.items}
                defaultExpanded={idx === 0 || section.folder === currentPlayingFolder}
                minPx={minPx}
                currentPlayingPath={currentPlayingPath}
                isPlaying={isPlaying}
                selectedPaths={selectedPaths}
                onPlay={onPlayVideo}
                onEnqueue={onEnqueueVideo}
                onContextMenu={handleCardContextMenu}
                onCardClick={handleFolderCardClick}
                onCardDoubleClick={handleFolderCardDoubleClick}
                onCardPointerDown={handleCardPointerDown}
                onToggleSelect={(path) => {
                  toggleItemSelection(path);
                  const foundIdx = items.findIndex((i) => i.path === path);
                  if (foundIdx >= 0) lastClickedIndexRef.current = foundIdx;
                }}
              />
            ))}
          </div>
        ) : (
          <VirtuosoGrid
            ref={virtuosoGridRef}
            scrollerRef={handleScrollerRef}
            className="h-full"
            totalCount={items.length}
            initialTopMostItemIndex={initialTopIndex}
            rangeChanged={(range) => {
              if (!isInitialRenderRef.current || range.startIndex > 0) {
                showcasePersistentState.topItemIndex = range.startIndex;
              }
              const prewarmSlice = items.slice(range.startIndex, range.endIndex + 24).map((it) => it.path);
              videoThumbnailService.prewarm(prewarmSlice);
            }}
            computeItemKey={(index) => items[index]?.path ?? index}
            increaseViewportBy={{ top: 800, bottom: 1200 }}
            components={gridComponents}
            itemContent={(index) => {
              const item = items[index];
              if (!item) return null;
              const isCurrent = currentPlayingPath === item.path;
              const isSelected = selectedPaths.has(item.path);
              return (
                <VideoCard
                  item={item}
                  isCurrentItem={isCurrent}
                  isPlaying={isCurrent && isPlaying}
                  isSelected={isSelected}
                  onPlay={() => onPlayVideo(item.path, item.title)}
                  onEnqueue={() => onEnqueueVideo(item.path, item.title)}
                  onContextMenu={(e) => handleCardContextMenu(e, item)}
                  onClick={(e) => handleCardClick(e, item, index)}
                  onDoubleClick={(e) => handleCardDoubleClick(e, item)}
                  onPointerDown={(e) => handleCardPointerDown(e, item)}
                  onToggleSelect={() => {
                    toggleItemSelection(item.path);
                    lastClickedIndexRef.current = index;
                  }}
                />
              );
            }}
          />
        )}
      </div>

      {/* Floating Drag Avatar */}
      {dragState && (
        <div
          className="fixed pointer-events-none z-[9999] flex items-center gap-3 px-3.5 py-2.5 rounded-2xl bg-[var(--bg-surface-elevated)] border-0 shadow-2xl -translate-x-4 -translate-y-4 animate-in fade-in zoom-in-95 duration-100 select-none backdrop-blur-md"
          style={{
            left: dragState.x,
            top: dragState.y,
          }}
        >
          <div className="w-10 h-7 rounded-xl bg-[var(--bg-canvas)] overflow-hidden flex items-center justify-center border-0 flex-none text-[var(--accent)] shadow-inner">
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="23 7 16 12 23 17 23 7"/>
              <rect x="1" y="5" width="15" height="14" rx="2" ry="2"/>
            </svg>
          </div>
          <div className="flex flex-col min-w-0 max-w-[180px]">
            <span className="text-[12.5px] font-semibold text-[var(--text)] truncate leading-tight">
              {dragState.leadItem.title}
            </span>
            <span className="text-[12.5px] text-[var(--accent)] font-mono font-medium tabular-nums">
              {dragState.paths.length > 1
                ? trf("Перемещение: {0} видео", dragState.paths.length)
                : tr("1 видео")}
            </span>
          </div>
        </div>
      )}

      {/* Floating Selection Action Bar */}
      {selectedPaths.size > 0 && !dragState && (
        <div className="fixed bottom-14 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2.5 px-4.5 py-3 rounded-2xl bg-[var(--bg-surface-elevated)] border-0 shadow-2xl backdrop-blur-2xl animate-in slide-in-from-bottom-3 duration-200 select-none">
          <div className="flex items-center gap-2 pr-3 border-r border-white/10">
            <span className="w-2.5 h-2.5 rounded-full bg-[var(--accent)] animate-pulse" />
            <span className="text-[13px] font-bold text-white whitespace-nowrap">
              {tr("Выбрано:")} <span className="text-[var(--accent)] tabular-nums">{selectedPaths.size}</span>
            </span>
          </div>

          {/* Play selected */}
          <button
            onClick={() => {
              const selArray = items.filter((i) => selectedPaths.has(i.path));
              if (selArray.length > 0) {
                onPlayVideo(selArray[0].path, selArray[0].title);
                for (let i = 1; i < selArray.length; i++) {
                  onEnqueueVideo(selArray[i].path, selArray[i].title);
                }
                onShowToast?.(trf("Воспроизведение {0} видео", selArray.length));
              }
            }}
            className="flex items-center gap-2 px-4 py-2 rounded-xl text-[13px] font-bold text-[#090a14] bg-[var(--accent)] hover:brightness-110 active:scale-95 transition-all shadow-md cursor-pointer"
            title={tr("Воспроизвести выбранные (первое сразу, остальные в очередь)")}
          >
            <svg className="w-4 h-4 fill-current" viewBox="0 0 24 24">
              <polygon points="5 3 19 12 5 21 5 3"/>
            </svg>
            <span>{tr("Смотреть")}</span>
          </button>

          {/* Enqueue selected */}
          <button
            onClick={() => {
              const selArray = items.filter((i) => selectedPaths.has(i.path));
              for (const it of selArray) {
                onEnqueueVideo(it.path, it.title);
              }
              onShowToast?.(trf("Добавлено {0} видео в очередь", selArray.length));
            }}
            className="flex items-center gap-2 px-4 py-2 rounded-xl text-[13px] font-semibold text-white bg-[var(--panel-2)] hover:bg-[var(--panel-3)] border-0 active:scale-95 transition-all shadow-sm cursor-pointer"
            title={tr("Добавить все выбранные в очередь")}
          >
            <PlusIcon className="w-4 h-4 text-[var(--accent)]" />
            <span>{tr("В очередь")}</span>
          </button>

          {/* Add to playlist dropdown */}
          <button
            onClick={(e) => {
              const menuItems: MenuItem[] = [
                ...playlists.map((pl) => ({
                  label: pl.name,
                  value: `add_to_pl:${pl.id}`,
                })),
                ...(playlists.length > 0 ? [{ label: "", value: "sep", sep: true }] : []),
                { label: tr("Новый плейлист..."), value: "create_new" },
              ];
              cardMenu.openAtPoint(e.clientX, e.clientY, menuItems, async (val) => {
                const sel = Array.from(selectedPaths);
                if (val.startsWith("add_to_pl:")) {
                  const plId = val.replace("add_to_pl:", "");
                  addVideosToPlaylist(plId, sel);
                  const pl = playlists.find((p) => p.id === plId);
                  onShowToast?.(trf("Добавлено {0} видео в «{1}»", sel.length, pl?.name || tr("плейлист")));
                } else if (val === "create_new") {
                  const defaultName = trf("Плейлист {0}", playlists.length + 1);
                  const name = await promptText({
                    title: tr("Название нового плейлиста:"),
                    defaultValue: defaultName,
                    confirmLabel: tr("Создать"),
                  });
                  if (name) {
                    const created = createVideoPlaylist(name, sel);
                    onShowToast?.(trf("Создан плейлист «{0}» с {1} видео", created.name, sel.length));
                  }
                }
              });
            }}
            className="flex items-center gap-2 px-4 py-2 rounded-xl text-[13px] font-semibold text-white bg-[var(--panel-2)] hover:bg-[var(--panel-3)] border-0 active:scale-95 transition-all shadow-sm cursor-pointer"
            title={tr("Добавить выбранные видео в плейлист")}
          >
            <svg className="w-4 h-4 text-[var(--accent)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
            </svg>
            <span>{tr("В плейлист")}</span>
          </button>

          {/* Remove from current playlist button if on a custom playlist */}
          {playlists.some((p) => p.id === filter) && (
            <button
              onClick={() => {
                const count = selectedPaths.size;
                for (const p of selectedPaths) {
                  removeVideoFromPlaylist(filter, p);
                }
                setSelectedPaths(new Set());
                onShowToast?.(trf("Удалено {0} видео из плейлиста", count));
              }}
              className="flex items-center gap-2 px-4 py-2 rounded-xl text-[13px] font-semibold text-[var(--accent)] bg-[var(--accent)]/15 hover:bg-[var(--accent)]/25 border-0 active:scale-95 transition-all shadow-sm cursor-pointer"
              title={tr("Удалить выбранные видео из этого плейлиста")}
            >
              <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="3 6 5 6 21 6"/>
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
              </svg>
              <span>{tr("Удалить")}</span>
            </button>
          )}

          {/* Clear selection */}
          <button
            onClick={() => setSelectedPaths(new Set())}
            className="p-1 rounded-lg text-[var(--text-dim)] hover:text-[var(--text)] hover:bg-[var(--panel-3)] transition-colors ml-1"
            title={tr("Снять выделение (Esc)")}
          >
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"/>
              <line x1="6" y1="6" x2="18" y2="18"/>
            </svg>
          </button>
        </div>
      )}

      {/* Footer info */}
      {scannedVideos.length > 0 && (
        <div className="px-4 py-2.5 border-0 bg-[var(--bg-surface)] text-[12.5px] text-zinc-300 font-mono tabular-nums flex items-center justify-between flex-none shadow-sm">
          <span>{scannedVideos.length} {tr("видео")}</span>
          <span>{formatBytes(totalBytes)}</span>
        </div>
      )}

      {/* Custom Context Menus */}
      <MenuPortal menu={cardMenu.menu} onClose={cardMenu.close} />
      <MenuPortal menu={tabMenu.menu} onClose={tabMenu.close} />
      {promptDialogElement}
    </div>
  );
};
