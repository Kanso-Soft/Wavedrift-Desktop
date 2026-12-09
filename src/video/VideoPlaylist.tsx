import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { system, videoApi, type ScannedVideoItem } from "../api";
import { useMenu, MenuPortal, type MenuItem } from "../components/Dropdown";
import { usePromptDialog } from "../components/PromptDialog";
import type {
  RecentVideo,
  VideoSidebarTab,
  VideoShowcaseFilter,
  VideoShowcaseCardSize,
  VideoShowcasePlayTarget,
  VideoShowcaseSortKey,
  VideoShowcaseSortDir,
  VideoCardClickMode,
} from "./videoSettings";
import {
  getVideoPlaylists,
  addVideosToPlaylist,
  removeVideoFromPlaylist,
  createVideoPlaylist,
} from "./videoSettings";
import { VideoShowcase } from "./VideoShowcase";
import { VideoFolders } from "./VideoFolders";
import { tr, trf, useLanguage } from "../lib/i18n";
import { CloseIcon } from "../components/icons";

export interface VideoQueueItem {
  id: string;
  path: string;
  title: string;
  durationSec?: number;
}

interface VideoSidebarProps {
  isOpen: boolean;
  onClose: () => void;
  width: number;
  onWidthChange: (w: number) => void;
  activeTab: VideoSidebarTab;
  onTabChange: (tab: VideoSidebarTab) => void;
  queue: VideoQueueItem[];
  currentIndex: number;
  onSelectQueueItem: (index: number) => void;
  onRemoveQueueItem: (index: number) => void;
  onClearQueue: () => void;
  onOpenFiles: () => void;
  onOpenFolder: () => void;
  onShuffleQueue: () => void;
  onSortQueue: (by: "title" | "duration") => void;
  recentVideos: RecentVideo[];
  // Watched Folders & Library
  watchedFolders: string[];
  scannedVideos: ScannedVideoItem[];
  onAddFolder: (path: string) => void;
  onRemoveFolder: (path: string) => void;
  onRescanFolders: () => void;
  isScanningFolders: boolean;
  onPlayVideos: (paths: string[], startPath?: string) => void;
  onPlayPiP?: (path: string, title?: string) => void;
  onEnqueueVideos: (paths: string[]) => void;
  onOpenNewWindow?: (paths: string[]) => void;
  onOpenConverter?: (path: string) => void;
  onShowToast?: (msg: string) => void;
  showcaseFilter: VideoShowcaseFilter;
  onShowcaseFilterChange: (f: VideoShowcaseFilter) => void;
  showcaseCardSize: VideoShowcaseCardSize;
  onShowcaseCardSizeChange: (s: VideoShowcaseCardSize) => void;
  showcasePlayTarget?: VideoShowcasePlayTarget;
  onShowcasePlayTargetChange?: (t: VideoShowcasePlayTarget) => void;
  showcaseCardClickMode?: VideoCardClickMode;
  onShowcaseCardClickModeChange?: (m: VideoCardClickMode) => void;
  showcaseSortBy: VideoShowcaseSortKey;
  showcaseSortDir: VideoShowcaseSortDir;
  onShowcaseSortChange: (by: VideoShowcaseSortKey, dir: VideoShowcaseSortDir) => void;
  showcaseGroupByFolder: boolean;
  onShowcaseGroupByFolderChange: (v: boolean) => void;
  isShowcaseFullscreen: boolean;
  onToggleShowcaseFullscreen: () => void;
  isPlaying?: boolean;
  onPlayPause?: () => void;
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

const PlusIcon = ({ className = "" }: { className?: string }) => (
  <svg width="14" height="14" style={{ minWidth: 14, minHeight: 14 }} className={`w-3.5 h-3.5 flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
    <line x1="12" y1="5" x2="12" y2="19" />
    <line x1="5" y1="12" x2="19" y2="12" />
  </svg>
);

export const VideoPlaylistDrawer: React.FC<VideoSidebarProps> = ({
  isOpen,
  onClose,
  width,
  onWidthChange,
  activeTab,
  onTabChange,
  queue,
  currentIndex,
  onSelectQueueItem,
  onRemoveQueueItem,
  onClearQueue,
  onOpenFiles,
  onOpenFolder,
  onShuffleQueue,
  onSortQueue,
  recentVideos,
  watchedFolders,
  scannedVideos,
  onAddFolder,
  onRemoveFolder,
  onRescanFolders,
  isScanningFolders,
  onPlayVideos,
  onPlayPiP,
  onEnqueueVideos,
  onOpenNewWindow,
  onOpenConverter,
  onShowToast,
  showcaseFilter,
  onShowcaseFilterChange,
  showcaseCardSize,
  onShowcaseCardSizeChange,
  showcasePlayTarget,
  onShowcasePlayTargetChange,
  showcaseCardClickMode,
  onShowcaseCardClickModeChange,
  showcaseSortBy,
  showcaseSortDir,
  onShowcaseSortChange,
  showcaseGroupByFolder,
  onShowcaseGroupByFolderChange,
  isShowcaseFullscreen,
  onToggleShowcaseFullscreen,
  isPlaying,
  onPlayPause,
}) => {
  useLanguage();
  const [search, setSearch] = useState("");
  const trackMenu = useMenu();
  // Note: this whole drawer unmounts when isOpen goes false (see the early
  // `if (!isOpen) return null` below); if that happens while a promptText()
  // call is pending its promise is simply abandoned, which is harmless here.
  const { promptText, dialogElement: promptDialogElement } = usePromptDialog();

  const handleTrackContextMenu = useCallback(
    (e: React.MouseEvent, item: VideoQueueItem, idx: number) => {
      e.preventDefault();
      e.stopPropagation();

      const playlists = getVideoPlaylists();
      const playlistChildren: MenuItem[] = [
        ...playlists.map((pl) => {
          const inPl = pl.paths.includes(item.path);
          return {
            label: pl.name,
            value: `toggle_pl:${pl.id}`,
            selected: inPl,
          };
        }),
        ...(playlists.length > 0 ? [{ label: "", value: "sep_pl", sep: true }] : []),
        { label: tr("Новый плейлист..."), value: "create_pl_for_item" },
      ];

      const items: MenuItem[] = [
        { label: tr("Воспроизвести"), value: "play" },
        { label: tr("Открыть в новом окне"), value: "open_in_new_window" },
        { label: tr("Добавить в плейлист"), value: "pl_sub", children: playlistChildren },
        { label: "", value: "sep0", sep: true },
        { label: tr("Показать в Проводнике"), value: "reveal" },
        { label: tr("Скопировать путь к файлу"), value: "copy_path" },
      ];

      if (onOpenConverter) {
        items.push(
          { label: "", value: "sep1", sep: true },
          { label: tr("Конвертировать видео..."), value: "convert" }
        );
      }

      items.push(
        { label: "", value: "sep2", sep: true },
        { label: tr("Удалить из очереди"), value: "remove", danger: true }
      );

      trackMenu.openAtPoint(e.clientX, e.clientY, items, async (val) => {
        if (val.startsWith("toggle_pl:")) {
          const plId = val.replace("toggle_pl:", "");
          const targetPl = playlists.find((p) => p.id === plId);
          if (targetPl) {
            if (targetPl.paths.includes(item.path)) {
              removeVideoFromPlaylist(plId, item.path);
              onShowToast?.(trf("Удалено из «{0}»", targetPl.name));
            } else {
              addVideosToPlaylist(plId, [item.path]);
              onShowToast?.(trf("Добавлено в «{0}»", targetPl.name));
            }
          }
          return;
        }

        switch (val) {
          case "create_pl_for_item": {
            const name = await promptText({
              title: tr("Название нового плейлиста:"),
              defaultValue: trf("Плейлист {0}", playlists.length + 1),
              confirmLabel: tr("Создать"),
            });
            if (name) {
              const created = createVideoPlaylist(name, [item.path]);
              onShowToast?.(trf("Создан плейлист «{0}»", created.name));
            }
            break;
          }
          case "play":
            onSelectQueueItem(idx);
            break;
          case "open_in_new_window":
            if (onOpenNewWindow) {
              onOpenNewWindow([item.path]);
            } else {
              videoApi.openVideoWindow([item.path], true).catch(() => {});
              onShowToast?.(tr("Видео открыто в новом окне Cinema"));
            }
            break;
          case "reveal":
            system.revealPath(item.path).catch(() => {});
            break;
          case "copy_path":
            navigator.clipboard.writeText(item.path).then(() => {
              onShowToast?.(tr("Путь к файлу скопирован"));
            }).catch(() => {});
            break;
          case "convert":
            onOpenConverter?.(item.path);
            break;
          case "remove":
            onRemoveQueueItem(idx);
            break;
        }
      });
    },
    [trackMenu, onSelectQueueItem, onRemoveQueueItem, onOpenConverter, onShowToast]
  );
  const asideRef = useRef<HTMLElement>(null);
  const isDraggingRef = useRef(false);
  const startXRef = useRef(0);
  const startWidthRef = useRef(width);
  const finalWidthRef = useRef(width);
  const rafIdRef = useRef<number | null>(null);

  // Clean up any in-flight animation frames on unmount
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        cancelAnimationFrame(rafIdRef.current);
      }
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, []);

  // Butter-smooth 144/240Hz RAF direct DOM resize:
  // Completely eliminates React re-renders and virtualized recalculations
  // during active dragging. The DOM width is mutated directly in sync with
  // the monitor's V-Sync, and `onWidthChange` is committed once at drag-end.
  const handleMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      isDraggingRef.current = true;
      startXRef.current = e.clientX;
      const currentPx = asideRef.current?.getBoundingClientRect().width ?? width;
      startWidthRef.current = currentPx;
      finalWidthRef.current = currentPx;

      document.body.style.cursor = "col-resize";
      document.body.style.userSelect = "none";
      if (asideRef.current) {
        asideRef.current.style.transition = "none";
        asideRef.current.style.pointerEvents = "none";
      }

      const handleMouseMove = (ev: MouseEvent) => {
        if (!isDraggingRef.current) return;
        const delta = startXRef.current - ev.clientX;
        const maxWidth = Math.max(640, window.innerWidth * 0.5);
        const newWidth = Math.max(400, Math.min(maxWidth, startWidthRef.current + delta));
        finalWidthRef.current = newWidth;

        if (rafIdRef.current === null) {
          rafIdRef.current = requestAnimationFrame(() => {
            if (asideRef.current) {
              asideRef.current.style.width = `${finalWidthRef.current}px`;
            }
            rafIdRef.current = null;
          });
        }
      };

      const handleMouseUp = () => {
        isDraggingRef.current = false;
        if (rafIdRef.current !== null) {
          cancelAnimationFrame(rafIdRef.current);
          rafIdRef.current = null;
        }
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        if (asideRef.current) {
          asideRef.current.style.pointerEvents = "";
          asideRef.current.style.transition = "";
        }
        onWidthChange(finalWidthRef.current);
        window.removeEventListener("mousemove", handleMouseMove);
        window.removeEventListener("mouseup", handleMouseUp);
      };

      window.addEventListener("mousemove", handleMouseMove);
      window.addEventListener("mouseup", handleMouseUp);
    },
    [width, onWidthChange]
  );

  const filteredQueue = useMemo(() => {
    const q = search.trim().toLowerCase();
    const mapped = queue.map((item, originalIndex) => ({ item, originalIndex }));
    if (!q) return mapped;
    const tokens = q.split(/\s+/).filter(Boolean);
    return mapped.filter(({ item }) => {
      const titleLow = (item.title || "").toLowerCase();
      const pathLow = (item.path || "").toLowerCase();
      return tokens.every((tok) => titleLow.includes(tok) || pathLow.includes(tok));
    });
  }, [queue, search]);

  if (!isOpen) return null;

  return (
    <aside
      ref={asideRef}
      style={{ width: `${Math.max(400, width)}px` }}
      onContextMenu={(e) => e.preventDefault()}
      className="max-[960px]:absolute max-[960px]:right-0 max-[960px]:top-0 max-[960px]:bottom-0 max-[960px]:z-[45] relative h-full max-w-[90vw] bg-[var(--bg-surface)] border-0 z-30 flex flex-col flex-none select-none shadow-2xl animate-in slide-in-from-right duration-200 text-[var(--text-primary)]"
    >
      {/* Left Resize Handle */}
      <div
        onMouseDown={handleMouseDown}
        className="absolute left-0 top-0 bottom-0 w-2 cursor-col-resize hover:bg-[var(--accent)] active:bg-[var(--accent)] transition-colors z-40 -translate-x-1/2"
        title={tr("Перетащите для изменения ширины панели")}
      />

      {/* Top Header & Navigation Tabs */}
      <div className="flex items-center justify-between px-3 py-2.5 border-0 bg-[var(--bg-surface-elevated)] flex-none gap-2">
        {/* Tabs */}
        <div className="flex flex-wrap gap-1.5 min-w-0 flex-1 overflow-hidden">
          <button
            onClick={() => onTabChange("playlist")}
            className={`h-8 px-2.5 rounded-xl text-[12px] transition-all flex items-center gap-1.5 flex-none border-0 cursor-pointer ${
              activeTab === "playlist"
                ? "bg-[var(--accent)] text-[#0b0f19] font-bold shadow-sm"
                : "text-zinc-300 hover:text-white hover:bg-white/10 font-semibold"
            }`}
          >
            <svg className="w-3.5 h-3.5 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <line x1="8" y1="6" x2="21" y2="6"/>
              <line x1="8" y1="12" x2="21" y2="12"/>
              <line x1="8" y1="18" x2="21" y2="18"/>
              <line x1="3" y1="6" x2="3.01" y2="6"/>
              <line x1="3" y1="12" x2="3.01" y2="12"/>
              <line x1="3" y1="18" x2="3.01" y2="18"/>
            </svg>
            <span className="whitespace-nowrap">{tr("Очередь (")}{queue.length})</span>
          </button>
          <button
            onClick={() => {
              onToggleShowcaseFullscreen();
              onClose();
            }}
            className="h-8 px-2.5 rounded-xl text-[12px] font-semibold transition-all flex items-center gap-1.5 text-zinc-300 hover:text-white hover:bg-white/10 flex-none border-0 cursor-pointer"
            title={tr("Открыть полноэкранную витрину (P)")}
          >
            <svg className="w-3.5 h-3.5 text-[var(--accent)] flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="3" width="7" height="7"/>
              <rect x="14" y="3" width="7" height="7"/>
              <rect x="14" y="14" width="7" height="7"/>
              <rect x="3" y="14" width="7" height="7"/>
            </svg>
            <span className="whitespace-nowrap">{tr("Витрина")}</span>
            <span className="text-[12px] font-mono font-bold px-1.5 py-0.5 bg-white/10 rounded-lg border-0 text-[var(--accent)] shadow-sm">P</span>
          </button>
          <button
            onClick={() => onTabChange("folders")}
            className={`h-8 px-2.5 rounded-xl text-[12px] transition-all flex items-center gap-1.5 flex-none border-0 cursor-pointer ${
              activeTab === "folders"
                ? "bg-[var(--accent)] text-[#0b0f19] font-bold shadow-sm"
                : "text-zinc-300 hover:text-white hover:bg-white/10 font-semibold"
            }`}
          >
            <svg className="w-3.5 h-3.5 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
            </svg>
            <span className="whitespace-nowrap">{tr("Каталоги (")}{watchedFolders.length})</span>
          </button>
        </div>

        {/* Close Button */}
        <button
          onClick={onClose}
          className="w-8 h-8 flex items-center justify-center text-zinc-400 hover:text-white rounded-xl hover:bg-white/10 transition-colors border-0 cursor-pointer flex-none ml-1"
          title={tr("Скрыть боковую панель (F8)")}
        >
          <CloseIcon className="w-4 h-4" />
        </button>
      </div>

      {/* Main Tab Content */}
      <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
        {activeTab === "playlist" && (
          <div className="flex-1 flex flex-col h-full overflow-hidden">
            {/* Search & Actions Bar */}
            <div className="p-3 border-0 flex flex-col gap-2.5 bg-[var(--bg-well)] flex-none">
              <div className="flex gap-2">
                <input
                  type="text"
                  placeholder={tr("Поиск по очереди...")}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  className="flex-1 bg-[var(--bg-surface)] border-0 rounded-xl px-4 py-2 text-[13px] text-white placeholder-zinc-400 focus:outline-none focus:ring-2 focus:ring-[var(--accent)] transition-all shadow-inner"
                />
                <button
                  onClick={onOpenFiles}
                  className="h-8.5 px-3 bg-[var(--accent)] hover:brightness-110 text-[#0b0f19] rounded-xl text-[12.5px] font-semibold flex items-center gap-1.5 flex-none shadow-sm active:scale-95 transition-all border-0 cursor-pointer"
                  title={tr("Добавить видеофайлы")}
                >
                  <PlusIcon /> <span>{tr("Файл")}</span>
                </button>
                <button
                  onClick={onOpenFolder}
                  className="h-8.5 px-3 bg-white/5 hover:bg-white/10 text-white rounded-xl text-[12.5px] font-semibold flex items-center gap-1.5 flex-none transition-colors border-0 cursor-pointer"
                  title={tr("Добавить папку")}
                >
                  <PlusIcon /> <span>{tr("Папка")}</span>
                </button>
              </div>

              {/* Sub Actions Toolbar */}
              <div className="flex items-center justify-between text-[12.5px] text-zinc-300 font-medium">
                <div className="flex gap-3">
                  <button
                    onClick={onShuffleQueue}
                    disabled={queue.length <= 1}
                    className="hover:text-[var(--accent)] disabled:opacity-40 transition-colors flex items-center gap-1.5 border-0"
                    title={tr("Перемешать очередь")}
                  >
                    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="16 3 21 3 21 8"/>
                      <line x1="4" y1="20" x2="21" y2="3"/>
                      <polyline points="21 16 21 21 16 21"/>
                      <line x1="15" y1="15" x2="21" y2="21"/>
                      <line x1="4" y1="4" x2="9" y2="9"/>
                    </svg>
                    <span>{tr("Перемешать")}</span>
                  </button>
                  <button
                    onClick={() => onSortQueue("title")}
                    disabled={queue.length <= 1}
                    className="hover:text-[var(--accent)] disabled:opacity-40 transition-colors flex items-center gap-1.5 border-0"
                    title={tr("Сортировать по названию")}
                  >
                    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M7 15l5 5 5-5"/>
                      <path d="M7 9l5-5 5 5"/>
                    </svg>
                    <span>{tr("По имени")}</span>
                  </button>
                </div>

                {queue.length > 0 && (
                  <button
                    onClick={onClearQueue}
                    className="hover:text-[var(--accent)] text-zinc-400 transition-colors border-0 cursor-pointer text-[12.5px] font-medium"
                    title={tr("Очистить всю очередь")}
                  >
                    {tr("Очистить")}
                  </button>
                )}
              </div>
            </div>

            {/* Queue Items List */}
            <div className="flex-1 overflow-y-auto p-2.5 space-y-1.5 text-[12.5px]">
              {filteredQueue.length === 0 ? (
                queue.length === 0 ? (
                  <div className="h-full flex flex-col items-center justify-center text-[var(--text-dim)] text-center p-6 gap-3">
                    <div className="w-12 h-12 rounded-2xl bg-white/5 border-0 flex items-center justify-center text-[var(--accent)] shadow-sm">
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
                    <p className="text-[13px] font-medium text-zinc-300">{tr("Очередь воспроизведения пуста")}</p>
                    <div className="flex gap-2 mt-2">
                      <button
                        onClick={onOpenFiles}
                        className="px-4 py-2 bg-[var(--accent)] hover:brightness-110 text-[#0b0f19] rounded-xl font-bold text-[12.5px] transition-transform active:scale-95 shadow-sm border-0"
                      >
                        {tr("Открыть видео...")}
                      </button>
                      <button
                        onClick={() => onTabChange("showcase")}
                        className="px-4 py-2 bg-white/5 hover:bg-white/10 text-white rounded-xl font-semibold text-[12.5px] transition-colors border-0"
                      >
                        {tr("Из витрины")}
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="h-full flex flex-col items-center justify-center text-[var(--text-dim)] text-center p-6 gap-2.5">
                    <p className="text-[13px] text-white">{tr("Ничего не найдено по запросу «")}{search}»</p>
                    <button
                      onClick={() => setSearch("")}
                      className="px-3.5 py-1.5 bg-white/5 hover:bg-white/10 text-[var(--accent)] rounded-xl font-semibold text-[12.5px] transition-colors border-0"
                    >
                      {tr("Сбросить поиск")}
                    </button>
                  </div>
                )
              ) : (
                filteredQueue.map(({ item, originalIndex }) => {
                  const isActive = originalIndex === currentIndex;
                  return (
                    <div
                      key={item.id || `${item.path}_${originalIndex}`}
                      onClick={() => onSelectQueueItem(originalIndex)}
                      onContextMenu={(e) => handleTrackContextMenu(e, item, originalIndex)}
                      className={`group px-3.5 py-2.5 rounded-xl transition-all flex items-center justify-between gap-2.5 cursor-pointer border-0 ${
                        isActive
                          ? "bg-[var(--accent)]/15 text-[var(--accent)] shadow-sm font-semibold"
                          : "bg-[var(--bg-surface-elevated)]/60 text-[var(--text-primary)] hover:bg-[var(--bg-surface-elevated)]"
                      }`}
                    >
                      {/* Track Number & Title */}
                      <div className="flex items-center gap-2.5 flex-1 min-w-0">
                        {isActive ? (
                          <div className="flex items-end gap-[3px] h-3.5 w-4 flex-none">
                            <span className="w-1 bg-[var(--accent)] animate-[bounce_0.8s_infinite] h-full rounded-sm shadow-sm" />
                            <span className="w-1 bg-[var(--accent)] animate-[bounce_1.1s_infinite_0.2s] h-2/3 rounded-sm shadow-sm" />
                            <span className="w-1 bg-[var(--accent)] animate-[bounce_0.9s_infinite_0.4s] h-4/5 rounded-sm shadow-sm" />
                          </div>
                        ) : (
                          <span className="text-[12.5px] text-zinc-400 font-mono tabular-nums w-5 flex-none">
                            {originalIndex + 1}.
                          </span>
                        )}
                        <span className="truncate text-[13px]" title={item.path}>
                          {item.title}
                        </span>
                      </div>

                      {/* Duration & Delete */}
                      <div className="flex items-center gap-2 flex-none">
                        {item.durationSec ? (
                          <span className="text-[12.5px] font-mono tabular-nums text-zinc-300 px-2.5 py-0.5 rounded-lg bg-white/5 border-0 shadow-sm">
                            {formatDuration(item.durationSec)}
                          </span>
                        ) : null}
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemoveQueueItem(originalIndex);
                          }}
                          className="opacity-0 group-hover:opacity-100 text-[var(--text-dim)] hover:text-[var(--accent)] p-1 rounded-lg transition-all hover:bg-[var(--accent)]/15 border-0 cursor-pointer"
                          title={tr("Удалить из очереди")}
                        >
                          <CloseIcon className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Queue Footer */}
            {queue.length > 0 && (
              <div className="px-4 py-3 border-0 bg-[var(--bg-surface-elevated)] text-[12.5px] text-zinc-300 font-mono tabular-nums flex items-center justify-between flex-none shadow-sm">
                <span>
                  {search.trim() ? (
                    trf("Найдено: {0} из {1} файлов", filteredQueue.length, queue.length)
                  ) : (
                    <>
                      {currentIndex >= 0 ? trf("{0} из ", currentIndex + 1) : ""}
                      {queue.length} {tr("файлов")}
                    </>
                  )}
                </span>
                <span>{tr("F8 — скрыть")}</span>
              </div>
            )}
          </div>
        )}

        {/* While the fullscreen Showcase overlay is open, a second copy of
            it renders standalone in VideoPlayerApp — skip mounting this
            docked one too (it's fully covered anyway, and a second live
            VirtuosoGrid over the same library is pure waste). */}
        {activeTab === "showcase" && !isShowcaseFullscreen && (
          <VideoShowcase
            scannedVideos={scannedVideos}
            recentVideos={recentVideos}
            currentPlayingPath={
              currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex].path : null
            }
            isPlaying={isPlaying}
            onPlayVideo={(path) => {
              if (currentIndex >= 0 && currentIndex < queue.length && queue[currentIndex].path === path) {
                onPlayPause?.();
                return;
              }
              const allPaths = scannedVideos.length > 0 ? scannedVideos.map((v) => v.path) : [path];
              if (showcasePlayTarget === "pip") {
                onPlayPiP?.(path);
              } else {
                onPlayVideos(allPaths, path);
              }
            }}
            onPlayPiP={onPlayPiP}
            onEnqueueVideo={(path) => {
              onEnqueueVideos([path]);
            }}
            onOpenNewWindow={onOpenNewWindow}
            onOpenConverter={onOpenConverter}
            onShowToast={onShowToast}
            onRescan={onRescanFolders}
            isScanning={isScanningFolders}
            filter={showcaseFilter}
            onFilterChange={onShowcaseFilterChange}
            cardSize={showcaseCardSize}
            onCardSizeChange={onShowcaseCardSizeChange}
            playTarget={showcasePlayTarget}
            onPlayTargetChange={onShowcasePlayTargetChange}
            cardClickMode={showcaseCardClickMode}
            onCardClickModeChange={onShowcaseCardClickModeChange}
            sortBy={showcaseSortBy}
            sortDir={showcaseSortDir}
            onSortChange={onShowcaseSortChange}
            groupByFolder={showcaseGroupByFolder}
            onGroupByFolderChange={onShowcaseGroupByFolderChange}
            isFullscreenMode={false}
            onToggleFullscreen={onToggleShowcaseFullscreen}
            onClose={() => onTabChange("playlist")}
          />
        )}

        {activeTab === "folders" && (
          <VideoFolders
            watchedFolders={watchedFolders}
            scannedVideos={scannedVideos}
            onAddFolder={onAddFolder}
            onRemoveFolder={onRemoveFolder}
            onRescan={onRescanFolders}
            isScanning={isScanningFolders}
            onPlayVideos={onPlayVideos}
            onEnqueueVideos={onEnqueueVideos}
          />
        )}
      </div>

      {/* Track Context Menu */}
      <MenuPortal menu={trackMenu.menu} onClose={trackMenu.close} />
      {promptDialogElement}
    </aside>
  );
};
