import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Virtuoso } from "react-virtuoso";
import type { Track } from "../types";
import { fmtTime, getFileStem } from "../lib/visual";
import { getEffectiveTrackNo, sortPlaylistTracks, type SortCol, type SortDir } from "../lib/albums";
import { useResizeGroup } from "../hooks/useResize";
import type { MenuItem } from "./Dropdown";
import { useDragDrop } from "../context/DragContext";
import { useSettings } from "../lib/settings";
import { tr, trf, useLanguage } from "../lib/i18n";
import { appStorage } from "../lib/appStorage";

interface Props {
  activeTabId?: string;
  tracks: Track[];
  currentTrackId: number | null;
  onPlay: (t: Track, customContext?: Track[]) => void;
  onRemoveFromPlaylist?: (trackId: number, index: number) => void;
  onRemoveTracksFromPlaylist?: (trackIds: number[]) => void;
  onClearPlaylist?: () => void;
  onRemoveDuplicates?: () => void;
  isCustomPlaylist?: boolean;
  sortCol?: SortCol | null;
  sortDir?: SortDir;
  onSortChange?: (col: SortCol, dir: SortDir) => void;
  openContextMenu: (x: number, y: number, items: MenuItem[], onPick: (v: string) => void) => void;
  trackContextItems: (t: Track, colKey?: string) => MenuItem[];
  onTrackContext: (t: Track, action: string, selectedTrackIds?: number[]) => void;
  onConvertTracks?: (tracks: Track[]) => void;
  onFilterArtist?: (artist: string, isAlbumArtist?: boolean, track?: Track) => void;
  onFilterAlbum?: (album: string, artist?: string) => void;
  /** Used by the Album column when albumClickAlsoSetsArtist is off — filters
   * by album alone, without also inferring/adding an artist filter the way
   * onFilterAlbum does. Falls back to onFilterAlbum if not given. */
  onFilterAlbumOnly?: (album: string) => void;
  onFilterGenre?: (genre: string) => void;
  onFilterYear?: (year: number | string) => void;
  /** Master switch — double-clicking Artist/Album sets the matching filter
   * at all. Off = double-click only plays. */
  columnClickFilters?: boolean;
  /** Only checked when columnClickFilters is on: does the Album column also
   * set the Artist filter, or just Album alone? */
  albumClickAlsoSetsArtist?: boolean;
  hideDuplicateArtist?: boolean;
  onToggleHideDuplicateArtist?: () => void;
  isModalOpen?: boolean;
  smartFilterUx?: boolean;
  hasActiveFilters?: boolean;
  onClearFilters?: () => void;
  search?: string;
  onClearSearch?: () => void;
}

export type { SortCol, SortDir };

// Columns here can be shown/hidden via right-click on the header —
// see COLS_STORAGE_KEY / DEFAULT_VISIBLE_COLS below.
// "Название" is metadata title (default ON).
// "Имя файла" is the file name in Explorer (default OFF; when enabled, positioned right of Название, or replaces it if Название is OFF).
// "Артист альбома" is album_artist + album in one field, distinct from the plain Артист column.
interface ColumnDef {
  key: SortCol;
  label: string;
  align?: "right" | "center";
  defaultWidth: number;
  minWidth?: number;
}
export const ALL_TOGGLEABLE_COLUMNS: ColumnDef[] = [
  { key: "title", label: "Название", defaultWidth: 22, minWidth: 90 },
  { key: "filename", label: "Имя файла", defaultWidth: 22, minWidth: 90 },
  { key: "album_artist", label: "Артист альбома", defaultWidth: 15, minWidth: 70 },
  { key: "album", label: "Альбом", defaultWidth: 15, minWidth: 70 },
  { key: "artist", label: "Артист", defaultWidth: 14, minWidth: 65 },
  { key: "year", label: "Год", defaultWidth: 7, minWidth: 44 },
  { key: "genre", label: "Жанр", defaultWidth: 10, minWidth: 55 },
  { key: "play_count", label: "Прослуш.", align: "right", defaultWidth: 8, minWidth: 58 },
  { key: "bitrate", label: "Битрейт", defaultWidth: 15, minWidth: 110 },
];
export const DEFAULT_VISIBLE_COLS: SortCol[] = [
  "title",
  "album_artist",
  "album",
  "artist",
  "year",
  "genre",
  "play_count",
  "bitrate",
];
const COLS_STORAGE_KEY = "wavedrift.plCols.visible.v6";
const PLAY_COUNT_COL_MIGRATED_KEY = "wavedrift.plCols.playCountMigrated.v1";

const ChevronUpIcon = ({ className = "" }: { className?: string }) => (
  <svg width="10" height="10" className={`inline-block flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="18 15 12 9 6 15" />
  </svg>
);

const ChevronDownIcon = ({ className = "" }: { className?: string }) => (
  <svg width="10" height="10" className={`inline-block flex-none ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
    <polyline points="6 9 12 15 18 9" />
  </svg>
);

function loadVisibleCols(): SortCol[] {
  try {
    const rawV6 = appStorage.getItem(COLS_STORAGE_KEY);
    if (rawV6) {
      const parsed: SortCol[] = JSON.parse(rawV6);
      const valid = new Set(ALL_TOGGLEABLE_COLUMNS.map((c) => c.key));
      let filtered = parsed.filter((k) => valid.has(k));
      if (filtered.length > 0) {
        if (!appStorage.getItem(PLAY_COUNT_COL_MIGRATED_KEY)) {
          if (!filtered.includes("play_count")) {
            const bitrateIdx = filtered.indexOf("bitrate");
            if (bitrateIdx >= 0) {
              filtered = [...filtered.slice(0, bitrateIdx), "play_count", ...filtered.slice(bitrateIdx)];
            } else {
              filtered = [...filtered, "play_count"];
            }
            appStorage.setItem(COLS_STORAGE_KEY, JSON.stringify(filtered));
          }
          appStorage.setItem(PLAY_COUNT_COL_MIGRATED_KEY, "1");
        }
        return filtered;
      }
    }
  } catch {
    /* ignore */
  }
  return DEFAULT_VISIBLE_COLS;
}

export const PlaylistTable = memo(function PlaylistTable({
  activeTabId = "default",
  tracks,
  currentTrackId,
  onPlay,
  onRemoveFromPlaylist,
  onRemoveTracksFromPlaylist,
  onClearPlaylist,
  onRemoveDuplicates,
  isCustomPlaylist,
  openContextMenu,
  trackContextItems,
  onTrackContext,
  onConvertTracks,
  onFilterArtist,
  onFilterAlbum,
  onFilterAlbumOnly,
  onFilterGenre,
  onFilterYear,
  columnClickFilters = true,
  albumClickAlsoSetsArtist = false,
  hideDuplicateArtist = false,
  onToggleHideDuplicateArtist,
  isModalOpen = false,
  smartFilterUx = false,
  hasActiveFilters = false,
  onClearFilters,
  search,
  onClearSearch,
  sortCol: propSortCol,
  sortDir: propSortDir,
  onSortChange,
}: Props) {
  useLanguage();
  // Which of the toggleable columns are shown — right-click the header to
  // change column visibility.
  const [visibleColKeys, setVisibleColKeys] = useState<SortCol[]>(loadVisibleCols);
  const colDefMap = useMemo(() => new Map(ALL_TOGGLEABLE_COLUMNS.map((c) => [c.key, c])), []);
  const visibleDefs = useMemo(
    () => visibleColKeys.map((k) => colDefMap.get(k)).filter(Boolean) as ColumnDef[],
    [visibleColKeys, colDefMap],
  );
  const COLS = useMemo(() => visibleDefs.map((c) => c.label), [visibleDefs]);
  const COL_KEYS = useMemo<SortCol[]>(() => visibleDefs.map((c) => c.key), [visibleDefs]);
  const defaultRatios = useMemo(() => {
    const totalDef = visibleDefs.reduce((sum, c) => sum + c.defaultWidth, 0);
    if (totalDef <= 0) return visibleDefs.map(() => 100 / Math.max(1, visibleDefs.length));
    return visibleDefs.map((c) => (c.defaultWidth / totalDef) * 100);
  }, [visibleDefs]);

  const toggleColumn = useCallback((key: SortCol) => {
    setVisibleColKeys((prev) => {
      if (prev.includes(key) && prev.length <= 1) {
        return prev;
      }
      let next: SortCol[];
      if (prev.includes(key)) {
        next = prev.filter((k) => k !== key);
      } else {
        const canonicalIndex = ALL_TOGGLEABLE_COLUMNS.findIndex((c) => c.key === key);
        const insertBeforeIdx = prev.findIndex((k) => {
          const idx = ALL_TOGGLEABLE_COLUMNS.findIndex((c) => c.key === k);
          return idx > canonicalIndex;
        });
        if (insertBeforeIdx === -1) {
          next = [...prev, key];
        } else {
          next = [...prev.slice(0, insertBeforeIdx), key, ...prev.slice(insertBeforeIdx)];
        }
      }
      try {
        appStorage.setItem(COLS_STORAGE_KEY, JSON.stringify(next));
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const { sizes, setSizes, syncCount, startDrag, resetPair, resetAll } = useResizeGroup("wavedrift.plCols.v12", 3, defaultRatios);

  useEffect(() => {
    syncCount(visibleDefs.length, defaultRatios);
  }, [visibleDefs.length, syncCount, defaultRatios]);
  const { isDragging, activePayload, isTableHovered, hoveredTableInsertIndex, startDrag: startPointerDrag } = useDragDrop();
  const containerRef = useRef<HTMLDivElement>(null);
  const colsHeaderRef = useRef<HTMLDivElement>(null);
  const [selectedIndices, setSelectedIndices] = useState<Set<number>>(new Set());
  const lastClickedIdxRef = useRef<number | null>(null);

  const [scrollbarWidth, setScrollbarWidth] = useState<number>(10);

  const isControlled = propSortCol !== undefined;
  const [internalSortCol, setInternalSortCol] = useState<SortCol | null>(() => (isCustomPlaylist ? null : "track_number"));
  const [internalSortDir, setInternalSortDir] = useState<SortDir>("asc");

  const sortCol = isControlled ? propSortCol : internalSortCol;
  const sortDir = isControlled ? (propSortDir ?? "asc") : internalSortDir;

  // Reset multi-selection when switching tabs (sorting is preserved!)
  useEffect(() => {
    if (!isControlled && isCustomPlaylist) {
      setInternalSortCol(null);
      setInternalSortDir("asc");
    }
    setSelectedIndices(new Set());
    lastClickedIdxRef.current = null;
  }, [activeTabId, isCustomPlaylist, isControlled]);

  // Drag-reordering a custom playlist only makes sense against its natural
  // (unsorted) order — dropping "between visual rows" of a column-sorted
  // view wouldn't map onto a sensible array position. But this must only
  // clear the user's chosen sort once a reorder drag has genuinely started
  // (pointer moved past DragContext's 5px threshold), not on every
  // mousedown — `handleRowPointerDown` used to call `setSortCol(null)`
  // unconditionally on pointerdown, so a plain click to select/play a track
  // silently discarded a column sort the user had just set.
  useEffect(() => {
    if (isCustomPlaylist && isDragging && activePayload?.type === "reorder" && activePayload.tabId === activeTabId) {
      if (!isControlled) {
        setInternalSortCol(null);
      }
    }
  }, [isCustomPlaylist, isDragging, activePayload, activeTabId, isControlled]);

  const handleSort = useCallback(
    (col: SortCol) => {
      const defaultDir: SortDir = col === "play_count" ? "desc" : "asc";
      let nextCol: SortCol | null = col;
      let nextDir: SortDir = defaultDir;

      if (sortCol === col) {
        if (sortDir === defaultDir) {
          nextDir = defaultDir === "desc" ? "asc" : "desc";
        } else {
          nextCol = isCustomPlaylist ? null : "track_number";
          nextDir = "asc";
        }
      }

      if (!isControlled) {
        setInternalSortCol(nextCol);
        setInternalSortDir(nextDir);
      }
      onSortChange?.(nextCol ?? "track_number", nextDir);
    },
    [sortCol, sortDir, isControlled, isCustomPlaylist, onSortChange],
  );

  interface ColDragVisual {
    fromIndex: number;
    colKey: SortCol;
    label: string;
    currentX: number;
    currentY: number;
    targetDropIndex: number;
    dropLineLeft: number;
  }

  const colDragVisualRef = useRef<ColDragVisual | null>(null);
  const [colDragVisual, setColDragVisual] = useState<ColDragVisual | null>(null);
  const cleanupColDragRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupColDragRef.current?.();
    };
  }, []);

  const handleColHeaderPointerDown = useCallback(
    (e: React.PointerEvent, colKey: SortCol, label: string, index: number) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest("[data-resizer]")) return;

      const startX = e.clientX;
      const startY = e.clientY;
      let dragging = false;

      const handleMove = (ev: PointerEvent) => {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;

        if (!dragging) {
          if (Math.hypot(dx, dy) >= 6) {
            dragging = true;
            document.body.style.cursor = "grabbing";
            document.body.style.userSelect = "none";
          } else {
            return;
          }
        }

        const headerContainer = colsHeaderRef.current;
        if (!headerContainer) return;

        const colElements = Array.from(
          headerContainer.querySelectorAll<HTMLElement>("[data-col-index]"),
        );
        if (colElements.length === 0) return;

        const cursorX = ev.clientX;

        let dropIdx = colElements.length;
        let lineLeft = colElements[colElements.length - 1].offsetLeft + colElements[colElements.length - 1].offsetWidth;

        for (let j = 0; j < colElements.length; j++) {
          const el = colElements[j];
          const rect = el.getBoundingClientRect();
          const midX = rect.left + rect.width / 2;
          if (cursorX < midX) {
            dropIdx = j;
            lineLeft = el.offsetLeft;
            break;
          }
        }

        const visual: ColDragVisual = {
          fromIndex: index,
          colKey,
          label,
          currentX: ev.clientX,
          currentY: ev.clientY,
          targetDropIndex: dropIdx,
          dropLineLeft: lineLeft,
        };
        colDragVisualRef.current = visual;
        setColDragVisual(visual);
      };

      const handleUp = () => {
        cleanupColDragRef.current?.();

        const finalVisual = colDragVisualRef.current;
        colDragVisualRef.current = null;
        setColDragVisual(null);

        if (!dragging) {
          handleSort(colKey);
          return;
        }

        if (!finalVisual) return;
        const fromIdx = finalVisual.fromIndex;
        const targetDropIdx = finalVisual.targetDropIndex;

        if (targetDropIdx === fromIdx || targetDropIdx === fromIdx + 1) {
          return;
        }

        const toIdx = targetDropIdx > fromIdx ? targetDropIdx - 1 : targetDropIdx;
        if (toIdx === fromIdx) return;

        setVisibleColKeys((prev) => {
          const next = [...prev];
          const [moved] = next.splice(fromIdx, 1);
          next.splice(toIdx, 0, moved);
          try {
            appStorage.setItem(COLS_STORAGE_KEY, JSON.stringify(next));
          } catch {
            /* ignore */
          }
          return next;
        });

        const baseSizes = sizes.length === visibleDefs.length ? sizes : defaultRatios;
        if (baseSizes.length === visibleDefs.length) {
          const nextSizes = [...baseSizes];
          const [movedSize] = nextSizes.splice(fromIdx, 1);
          nextSizes.splice(toIdx, 0, movedSize);
          setSizes(nextSizes);
        }
      };

      cleanupColDragRef.current = () => {
        window.removeEventListener("pointermove", handleMove);
        window.removeEventListener("pointerup", handleUp);
        window.removeEventListener("pointercancel", handleUp);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        cleanupColDragRef.current = null;
      };

      window.addEventListener("pointermove", handleMove);
      window.addEventListener("pointerup", handleUp);
      window.addEventListener("pointercancel", handleUp);
    },
    [handleSort, visibleDefs.length, sizes, defaultRatios, setSizes],
  );

  const sortedTracks = useMemo(() => {
    if (!sortCol) return tracks;
    return sortPlaylistTracks(tracks, sortCol, sortDir);
  }, [tracks, sortCol, sortDir]);

  // When sortedTracks change (e.g. playlist replaced, reordered, tracks deleted),
  // prune indices that no longer exist or clear selection completely if the tracks were replaced
  const prevSortedTrackIdsRef = useRef<number[]>([]);
  useEffect(() => {
    const currentIds = sortedTracks.map((t) => t.id);
    const prevIds = prevSortedTrackIdsRef.current;
    prevSortedTrackIdsRef.current = currentIds;

    if (prevIds.length === 0) return;

    if (currentIds.length === 0) {
      setSelectedIndices(new Set());
      lastClickedIdxRef.current = null;
      return;
    }

    // If tracks were completely replaced with different tracks (no overlap), clear selection
    const prevSet = new Set(prevIds);
    const hasOverlap = currentIds.some((id) => prevSet.has(id));
    if (!hasOverlap) {
      setSelectedIndices(new Set());
      lastClickedIdxRef.current = null;
      return;
    }

    // If tracks changed but have overlap (e.g. sorted, filtered, tracks deleted/reordered),
    // remap the selected tracks to their new indices, or remove those that were deleted.
    // Build an O(1) lookup map from id to new index instead of O(N) indexOf in a loop.
    const idToNewIdx = new Map<number, number>();
    for (let i = 0; i < currentIds.length; i++) {
      idToNewIdx.set(currentIds[i], i);
    }

    setSelectedIndices((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set<number>();
      prev.forEach((oldIdx) => {
        const oldId = prevIds[oldIdx];
        if (oldId != null) {
          const newIdx = idToNewIdx.get(oldId);
          if (newIdx !== undefined) {
            next.add(newIdx);
          }
        }
      });
      return next;
    });
  }, [sortedTracks]);

  // Dynamic scrollbar width detection matching the virtualized list scroller gutter
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const updateScrollbar = () => {
      const scroller = container.querySelector<HTMLElement>("[data-virtuoso-scroller]");
      if (scroller) {
        const sw = scroller.offsetWidth - scroller.clientWidth;
        if (sw >= 0 && sw !== scrollbarWidth) {
          setScrollbarWidth(sw);
        }
      }
    };
    updateScrollbar();
    const ro = new ResizeObserver(updateScrollbar);
    const scroller = container.querySelector<HTMLElement>("[data-virtuoso-scroller]");
    if (scroller) ro.observe(scroller);
    ro.observe(container);
    return () => ro.disconnect();
  }, [sortedTracks.length, scrollbarWidth]);

  // Dynamic track number column width:
  // Normal tracks (1-99) use standard 32px (matching previous w-8).
  // Large track numbers (e.g. 7 digits like 4562426) dynamically expand
  // so all digits fit comfortably without overflowing or clipping.
  const trackNoColWidth = useMemo(() => {
    let maxDigits = 2;
    for (const t of sortedTracks) {
      const no = getEffectiveTrackNo(t);
      if (no != null) {
        const len = String(no).length;
        if (len > maxDigits) {
          maxDigits = len;
        }
      }
    }
    // 1-2 digits: 32px (default w-8)
    // For >2 digits, allocate 16px base padding + 8px per digit.
    // e.g. 3 digits -> 40px, 4 digits -> 48px, 7 digits -> 72px, 8 digits -> 80px
    // Capped at 96px, with truncate and overflow-hidden guaranteeing zero spill.
    return Math.min(96, Math.max(32, 16 + maxDigits * 8));
  }, [sortedTracks]);

  useEffect(() => syncCount(COLS.length, defaultRatios), [syncCount, COLS.length, defaultRatios]);

  const [settings] = useSettings();

  // Keyboard shortcuts (Delete, Backspace, Ctrl+A, Escape, Arrows, Enter)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (isModalOpen) return;
      const activeTag = (document.activeElement?.tagName || "").toLowerCase();
      if (activeTag === "input" || activeTag === "textarea" || (document.activeElement as HTMLElement)?.isContentEditable) return;

      const customHotkeys = settings.customHotkeys || {};

      // Select all: custom hotkey or Ctrl+A
      const matchesSelectAll = customHotkeys.selectAll
        ? e.code === customHotkeys.selectAll
        : (e.ctrlKey || e.metaKey) && (e.key === "a" || e.key === "A" || e.key === "ф" || e.key === "Ф");

      // Delete selected: custom hotkey or Delete / Backspace
      const matchesDelete = customHotkeys.deleteTracks
        ? e.code === customHotkeys.deleteTracks
        : e.key === "Delete" || e.key === "Backspace";

      // Clear selection: custom hotkey or Escape
      const matchesEscape = customHotkeys.clearSelection
        ? e.code === customHotkeys.clearSelection
        : e.key === "Escape";

      // Play selected: custom hotkey or Enter
      const matchesEnter = customHotkeys.playSelected
        ? e.code === customHotkeys.playSelected
        : e.key === "Enter";

      if (matchesSelectAll) {
        e.preventDefault();
        setSelectedIndices(new Set(sortedTracks.map((_, i) => i)));
      } else if (matchesDelete) {
        if (selectedIndices.size > 0 && isCustomPlaylist) {
          e.preventDefault();
          if (onRemoveTracksFromPlaylist) {
            const ids = Array.from(selectedIndices)
              .map((i) => sortedTracks[i]?.id)
              .filter((id): id is number => id != null);
            onRemoveTracksFromPlaylist(ids);
          } else if (onRemoveFromPlaylist) {
            const indicesDesc = Array.from(selectedIndices).sort((a, b) => b - a);
            indicesDesc.forEach((idx) => {
              const track = sortedTracks[idx];
              if (!track) return;
              const originalIndex = tracks.indexOf(track);
              onRemoveFromPlaylist(track.id, originalIndex >= 0 ? originalIndex : idx);
            });
          }
          setSelectedIndices(new Set());
          lastClickedIdxRef.current = null;
        }
      } else if (matchesEscape) {
        setSelectedIndices(new Set());
        lastClickedIdxRef.current = null;
      } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        if (sortedTracks.length === 0) return;
        e.preventDefault();
        const curIdx = lastClickedIdxRef.current ?? (selectedIndices.size === 1 ? Array.from(selectedIndices)[0] : -1);
        let nextIdx = e.key === "ArrowDown" ? curIdx + 1 : curIdx - 1;
        if (curIdx === -1) nextIdx = e.key === "ArrowDown" ? 0 : sortedTracks.length - 1;
        nextIdx = Math.max(0, Math.min(sortedTracks.length - 1, nextIdx));
        const nextTrack = sortedTracks[nextIdx];
        if (!nextTrack) return;

        if (e.shiftKey) {
          const anchor = lastClickedIdxRef.current ?? (curIdx !== -1 ? curIdx : 0);
          const start = Math.min(anchor, nextIdx);
          const end = Math.max(anchor, nextIdx);
          const range: number[] = [];
          for (let i = start; i <= end; i++) range.push(i);
          setSelectedIndices(new Set(range));
        } else {
          setSelectedIndices(new Set([nextIdx]));
          lastClickedIdxRef.current = nextIdx;
        }
      } else if (matchesEnter) {
        const curIdx = lastClickedIdxRef.current ?? (selectedIndices.size > 0 ? Array.from(selectedIndices)[0] : -1);
        if (curIdx >= 0 && curIdx < sortedTracks.length) {
          const trackToPlay = sortedTracks[curIdx];
          if (trackToPlay) {
            e.preventDefault();
            if (selectedIndices.size > 1) {
              const selectedQueue = Array.from(selectedIndices).sort((a, b) => a - b).map((i) => sortedTracks[i]).filter(Boolean);
              onPlay(trackToPlay, selectedQueue);
            } else {
              onPlay(trackToPlay, sortedTracks);
            }
          }
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isCustomPlaylist, isModalOpen, onPlay, onRemoveFromPlaylist, onRemoveTracksFromPlaylist, selectedIndices, sortedTracks, tracks, settings.customHotkeys]);

  // Clear selection when clicking on empty space anywhere
  useEffect(() => {
    const handleDocumentPointerDown = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (isModalOpen) return;

      const target = e.target as HTMLElement | null;
      if (!target) return;

      // Do not clear if clicking on a track row or interactive UI element
      if (
        target.closest("[data-track-index]") ||
        target.closest("button") ||
        target.closest("input") ||
        target.closest("textarea") ||
        target.closest("select") ||
        target.closest("[data-menu-item]") ||
        target.closest("[data-modal]") ||
        target.closest("[data-dropdown]") ||
        target.closest("[data-header-col]") ||
        target.closest(".group\\/col") ||
        target.closest("[data-resizer]")
      ) {
        return;
      }

      setSelectedIndices((prev) => {
        if (prev.size === 0) return prev;
        return new Set();
      });
      lastClickedIdxRef.current = null;
    };

    window.addEventListener("pointerdown", handleDocumentPointerDown);
    return () => {
      window.removeEventListener("pointerdown", handleDocumentPointerDown);
    };
  }, [isModalOpen]);

  if (sizes.length !== COLS.length) return <div className="h-full bg-[var(--panel-2)]" ref={containerRef} />;

  const getContextItems = (t: Track, index: number, colKey?: string): MenuItem[] => {
    const base = trackContextItems(t, colKey);
    const extra: MenuItem[] = [];

    if (selectedIndices.size > 1 && selectedIndices.has(index)) {
      extra.push({ label: "", value: "", sep: true });
      extra.push({
        label: trf("Воспроизвести выбранные ({0})", selectedIndices.size),
        value: "play_selected",
      });
      extra.push({
        label: trf("Конвертировать выбранные ({0})…", selectedIndices.size),
        value: "convert_selected",
      });
      extra.push({
        label: trf("Пересчитать ReplayGain ({0})", selectedIndices.size),
        value: "recheck_rg_tracks",
      });
    }

    if (isCustomPlaylist && (onRemoveFromPlaylist || onRemoveTracksFromPlaylist)) {
      extra.push({ label: "", value: "", sep: true });
      if (selectedIndices.size > 1 && selectedIndices.has(index)) {
        extra.push({
          label: trf("Удалить выбранные треки ({0})", selectedIndices.size),
          value: "remove_selected",
          danger: true,
        });
      } else {
        extra.push({ label: tr("Удалить из этого плейлиста"), value: `remove_pl_${index}`, danger: true });
      }
    }
    if (onRemoveDuplicates && (isCustomPlaylist || tracks.length > 1)) {
      extra.push({ label: tr("Удалить дубликаты"), value: "remove_duplicates" });
    }
    if (onClearPlaylist && tracks.length > 0) {
      extra.push({ label: tr("Очистить плейлист"), value: "clear_playlist", danger: true });
    }
    return [...base, ...extra];
  };

  const handleContextAction = (t: Track, index: number, action: string) => {
    const getSelectedTracks = () =>
      Array.from(selectedIndices)
        .sort((a, b) => a - b)
        .map((i) => sortedTracks[i])
        .filter(Boolean);

    if (action === "play_selected") {
      const selectedQueue = getSelectedTracks();
      if (selectedQueue.length > 0) {
        onPlay(selectedQueue[0], selectedQueue);
      }
    } else if (action === "convert_selected") {
      const selectedQueue = getSelectedTracks();
      if (selectedQueue.length > 0) {
        onConvertTracks?.(selectedQueue);
      }
    } else if (action === "convert") {
      if (selectedIndices.size > 1 && selectedIndices.has(index)) {
        const selectedQueue = getSelectedTracks();
        onConvertTracks?.(selectedQueue);
      } else {
        onConvertTracks?.([t]);
      }
    } else if (action === "remove_selected") {
      if (isCustomPlaylist) {
        if (onRemoveTracksFromPlaylist) {
          const ids = Array.from(selectedIndices)
            .map((i) => sortedTracks[i]?.id)
            .filter((id): id is number => id != null);
          onRemoveTracksFromPlaylist(ids);
        } else if (onRemoveFromPlaylist) {
          const indicesDesc = Array.from(selectedIndices).sort((a, b) => b - a);
          indicesDesc.forEach((idx) => {
            const track = sortedTracks[idx];
            if (!track) return;
            const originalIndex = tracks.indexOf(track);
            onRemoveFromPlaylist(track.id, originalIndex >= 0 ? originalIndex : idx);
          });
        }
        setSelectedIndices(new Set());
        lastClickedIdxRef.current = null;
      }
    } else if (action === "remove_duplicates") {
      onRemoveDuplicates?.();
    } else if (action === "clear_playlist") {
      onClearPlaylist?.();
    } else if (action.startsWith("remove_pl_")) {
      if (onRemoveTracksFromPlaylist) {
        onRemoveTracksFromPlaylist([t.id]);
      } else if (onRemoveFromPlaylist) {
        const originalIndex = tracks.indexOf(t);
        onRemoveFromPlaylist(t.id, originalIndex >= 0 ? originalIndex : index);
      }
      setSelectedIndices(new Set());
      lastClickedIdxRef.current = null;
    } else {
      if (selectedIndices.size > 1 && selectedIndices.has(index)) {
        const ids = Array.from(selectedIndices)
          .map((i) => sortedTracks[i]?.id)
          .filter((id): id is number => id != null);
        onTrackContext(t, action, ids);
      } else {
        onTrackContext(t, action);
      }
    }
  };

  const handleRowPointerDown = (e: React.PointerEvent, t: Track, index: number) => {
    if ((e.target as HTMLElement).closest("button")) return;

    // Right click selection synchronization
    if (e.button === 2) {
      if (!selectedIndices.has(index)) {
        setSelectedIndices(new Set([index]));
        lastClickedIdxRef.current = index;
      }
      return;
    }

    if (e.button !== 0) return;

    const isAlreadySelected = selectedIndices.has(index);

    if (e.shiftKey) {
      const anchor = lastClickedIdxRef.current ?? index;
      const start = Math.min(anchor, index);
      const end = Math.max(anchor, index);
      const range: number[] = [];
      for (let i = start; i <= end; i++) range.push(i);

      if (e.ctrlKey || e.metaKey) {
        setSelectedIndices((prev) => {
          const next = new Set(prev);
          range.forEach((i) => next.add(i));
          return next;
        });
      } else {
        setSelectedIndices(new Set(range));
      }
      return;
    }

    if (e.ctrlKey || e.metaKey) {
      setSelectedIndices((prev) => {
        const next = new Set(prev);
        if (next.has(index)) {
          next.delete(index);
        } else {
          next.add(index);
        }
        return next;
      });
      lastClickedIdxRef.current = index;
      return;
    }

    // Normal click without modifiers
    if (!isAlreadySelected) {
      setSelectedIndices(new Set([index]));
      lastClickedIdxRef.current = index;
    }

    // Pointer drag initialization
    const willBeBatch = isAlreadySelected && selectedIndices.size > 1;
    if (willBeBatch) {
      const selectedTracks = Array.from(selectedIndices)
        .sort((a, b) => a - b)
        .map((i) => sortedTracks[i])
        .filter(Boolean);
      const ids = selectedTracks.map((x) => x.id);
      startPointerDrag(
        e,
        { type: "tracks", ids, count: ids.length },
        trf("{0} треков", ids.length),
        tr("Выбранные треки"),
      );
    } else if (isCustomPlaylist) {
      startPointerDrag(
        e,
        { type: "reorder", tabId: activeTabId, trackId: t.id, title: t.title, fromIndex: index },
        t.title,
        trf("Строка {0}", index + 1),
      );
    } else {
      startPointerDrag(
        e,
        { type: "track", id: t.id, title: t.title, artist: t.artist },
        t.title,
        t.artist,
      );
    }
  };

  const handleRowClick = (e: React.MouseEvent, _t: Track, index: number) => {
    if (e.shiftKey || e.ctrlKey || e.metaKey) return;

    // If row was already selected and was part of a multi-selection, clicking without dragging collapses to this single item
    if (selectedIndices.size > 1 && selectedIndices.has(index)) {
      setSelectedIndices(new Set([index]));
      lastClickedIdxRef.current = index;
    }
  };

  const handleEmptyArea = (e: React.MouseEvent | React.PointerEvent) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    if (
      target.closest("[data-track-index]") ||
      target.closest("button") ||
      target.closest("input") ||
      target.closest("textarea") ||
      target.closest("select") ||
      target.closest("[data-menu-item]") ||
      target.closest("[data-modal]") ||
      target.closest("[data-dropdown]") ||
      target.closest("[data-header-col]") ||
      target.closest(".group\\/col") ||
      target.closest("[data-resizer]")
    ) {
      return;
    }
    setSelectedIndices(new Set());
    lastClickedIdxRef.current = null;
  };

  return (
    <div
      className="playlist-table-container relative flex h-full flex-col overflow-hidden bg-[var(--bg-surface)]"
      ref={containerRef}
      data-drop-table="true"
      onPointerDown={handleEmptyArea}
      onClick={handleEmptyArea}
    >
      {isTableHovered && activePayload?.type !== "reorder" && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center border-0 bg-[color-mix(in_srgb,var(--accent)_14%,var(--panel-2))] backdrop-blur-sm">
          <span className="rounded-xl border-0 bg-[var(--accent)] text-[#0b0f19] px-4 py-2 text-xs font-bold shadow-2xl">
            {tr("Отпустите для добавления в плейлист")}
          </span>
        </div>
      )}

      {/* Table header with indicator and track number columns —
          right-click anywhere on it to show/hide columns */}
      <div
        onContextMenu={(e) => {
          e.preventDefault();
          openContextMenu(
            e.clientX,
            e.clientY,
            [
              ...ALL_TOGGLEABLE_COLUMNS.map((c) => ({
                label: tr(c.label),
                value: c.key,
                selected: visibleColKeys.includes(c.key),
              })),
              { label: "", value: "sep", sep: true },
              ...(onToggleHideDuplicateArtist
                ? [
                    {
                      label: tr("Скрывать артиста при совпадении с альбомом"),
                      value: "toggle_hide_duplicate",
                      selected: hideDuplicateArtist,
                    },
                    { label: "", value: "sep_dup", sep: true },
                  ]
                : []),
              { label: tr("Сбросить ширину колонок"), value: "reset_widths" },
              { label: tr("Сбросить порядок колонок"), value: "reset_order" },
              { label: tr("Сбросить колонки по умолчанию"), value: "reset_cols" },
            ],
            (value) => {
              if (value === "toggle_hide_duplicate") {
                onToggleHideDuplicateArtist?.();
              } else if (value === "reset_widths") {
                resetAll(defaultRatios);
              } else if (value === "reset_order") {
                const ordered = ALL_TOGGLEABLE_COLUMNS.map((c) => c.key).filter((k) => visibleColKeys.includes(k));
                setVisibleColKeys(ordered);
                try {
                  appStorage.setItem(COLS_STORAGE_KEY, JSON.stringify(ordered));
                } catch {
                  /* ignore */
                }
                const totalDef = ordered.reduce((sum, k) => {
                  const def = ALL_TOGGLEABLE_COLUMNS.find((c) => c.key === k);
                  return sum + (def?.defaultWidth ?? 15);
                }, 0);
                const defRatios = ordered.map((k) => {
                  const def = ALL_TOGGLEABLE_COLUMNS.find((c) => c.key === k);
                  return ((def?.defaultWidth ?? 15) / totalDef) * 100;
                });
                resetAll(defRatios);
              } else if (value === "reset_cols") {
                try {
                  appStorage.removeItem(COLS_STORAGE_KEY);
                  appStorage.removeItem("wavedrift.plCols.visible.v5");
                  appStorage.removeItem("wavedrift.plCols.visible.v4");
                  appStorage.removeItem("wavedrift.plCols.visible.v3");
                  appStorage.removeItem("wavedrift.plCols.visible.v2");
                  appStorage.removeItem("wavedrift.plCols.visible.v1");
                  appStorage.removeItem("wavedrift.plCols.v12");
                  appStorage.removeItem("wavedrift.plCols.v11");
                  appStorage.removeItem("wavedrift.plCols.v10");
                  appStorage.removeItem("wavedrift.plCols.v9");
                  appStorage.removeItem("wavedrift.plCols.v8");
                  appStorage.removeItem("wavedrift.plCols.v7");
                  appStorage.removeItem("wavedrift.plCols.v6");
                  appStorage.removeItem("wavedrift.plCols.v5");
                  appStorage.removeItem("wavedrift.plCols.v4");
                  appStorage.removeItem("wavedrift.plCols.v3");
                } catch {
                  /* ignore */
                }
                setVisibleColKeys(DEFAULT_VISIBLE_COLS);
                const totalDef = DEFAULT_VISIBLE_COLS.reduce((sum, k) => {
                  const def = ALL_TOGGLEABLE_COLUMNS.find((c) => c.key === k);
                  return sum + (def?.defaultWidth ?? 15);
                }, 0);
                const defRatios = DEFAULT_VISIBLE_COLS.map((k) => {
                  const def = ALL_TOGGLEABLE_COLUMNS.find((c) => c.key === k);
                  return ((def?.defaultWidth ?? 15) / totalDef) * 100;
                });
                resetAll(defRatios);
              } else if (value !== "sep") {
                toggleColumn(value as SortCol);
              }
            },
          );
        }}
        title={tr("ПКМ — показать/скрыть колонки")}
        className="flex flex-none items-center border-b border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] font-bold uppercase tracking-wider text-[var(--text-primary)] select-none h-[36px] min-h-[36px]"
      >
        <div
          data-header-col="true"
          onClick={() => handleSort("track_number")}
          title={tr("Сортировать по номеру трека (клик для смены порядка)")}
          style={{ width: `${Math.max(trackNoColWidth, 58)}px` }}
          className={`flex-none flex items-center justify-center cursor-pointer hover:text-white transition-colors truncate pl-3.5 pr-1.5 overflow-hidden ${
            sortCol === "track_number" ? "text-[var(--accent)] font-bold" : ""
          }`}
        >
          <span>#</span>
          {sortCol === "track_number" && (
            <span className="ml-0.5 text-[var(--accent)] flex-none">
              {sortDir === "asc" ? <ChevronUpIcon /> : <ChevronDownIcon />}
            </span>
          )}
        </div>
        <div ref={colsHeaderRef} className="relative flex min-w-0 flex-1 items-center overflow-hidden">
          {COLS.map((label, i) => {
            const colKey = COL_KEYS[i];
            const isSorted = sortCol === colKey;
            const colDef = ALL_TOGGLEABLE_COLUMNS.find((c) => c.key === colKey);
            const isRight = colDef?.align === "right";
            const isCenter = colDef?.align === "center";
            const isBeingDragged = colDragVisual?.fromIndex === i;
            return (
              <div
                key={colKey}
                data-header-col="true"
                data-col-index={i}
                onPointerDown={(e) => handleColHeaderPointerDown(e, colKey, tr(label), i)}
                title={
                  colKey === "filename"
                    ? tr("Сортировать по «Имя файла» (клик для смены порядка, зажмите и тяните для перемещения)")
                    : trf("Сортировать по «{0}» (клик для смены порядка, зажмите и тяните для перемещения)", tr(label))
                }
                className={`relative flex min-w-0 items-center overflow-visible px-2.5 py-1.5 cursor-grab active:cursor-grabbing hover:text-white transition-colors group/col select-none ${
                  isCenter ? "justify-center text-center" : isRight ? "justify-end text-right" : "justify-start text-left"
                } ${
                  isBeingDragged
                    ? "opacity-30 bg-[var(--accent)]/15 shadow-inner"
                    : ""
                }`}
                style={{
                  flex: `0 0 ${sizes[i] ?? defaultRatios[i]}%`,
                  minWidth: colDef?.minWidth ? `${colDef.minWidth}px` : undefined,
                }}
              >
                {isRight && isSorted && (
                  <span className="mr-1 text-[var(--accent)] flex-none">
                    {sortDir === "asc" ? <ChevronUpIcon /> : <ChevronDownIcon />}
                  </span>
                )}
                <span className={`truncate min-w-0 ${isSorted ? "text-[var(--accent)] font-bold" : ""}`} title={tr(label)}>{tr(label)}</span>
                {!isRight && isSorted && (
                  <span className="ml-1 text-[var(--accent)] flex-none">
                    {sortDir === "asc" ? <ChevronUpIcon /> : <ChevronDownIcon />}
                  </span>
                )}
                {i < COLS.length - 1 && (
                  <div
                    data-resizer="true"
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      startDrag(i, e, colsHeaderRef.current ?? containerRef.current!);
                    }}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      resetPair(i);
                    }}
                    className="group absolute -right-2 top-0 h-full w-4 z-20 cursor-col-resize flex items-center justify-center"
                    title={tr("Потяните для изменения ширины (двойной клик — сброс)")}
                  >
                    <span className="h-3/5 w-px bg-[var(--border)] group-hover:bg-[var(--accent)] group-hover:w-[2px] transition-all pointer-events-none" />
                  </div>
                )}
              </div>
            );
          })}

          {/* Insertion guide line when reordering columns */}
          {colDragVisual && (
            <div
              className="pointer-events-none absolute top-0 bottom-0 z-30 w-0.5 -ml-[1px] bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]"
              style={{ left: `${colDragVisual.dropLineLeft}px` }}
            >
              <div className="absolute top-0 -left-1 w-2.5 h-1 bg-[var(--accent)] rounded-b-sm" />
              <div className="absolute bottom-0 -left-1 w-2.5 h-1 bg-[var(--accent)] rounded-t-sm" />
            </div>
          )}
        </div>

        {/* Floating badge following cursor during column drag */}
        {colDragVisual && (
          <div
            className="pointer-events-none fixed z-50 flex items-center gap-1.5 rounded-xl bg-[var(--panel-1)]/95 border-0 px-3 py-1.5 text-xs font-bold uppercase tracking-wider text-[var(--accent)] shadow-2xl backdrop-blur select-none"
            style={{
              left: `${colDragVisual.currentX + 12}px`,
              top: `${colDragVisual.currentY + 12}px`,
            }}
          >
            <svg className="w-3.5 h-3.5 opacity-70 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="16 3 21 8 16 13" />
              <line x1="21" y1="8" x2="3" y2="8" />
              <polyline points="8 21 3 16 8 11" />
              <line x1="3" y1="16" x2="21" y2="16" />
            </svg>
            <span className="text-xs font-semibold">{colDragVisual.label}</span>
          </div>
        )}
        <div
          data-header-col="true"
          onClick={() => handleSort("duration")}
          title={tr("Сортировать по длительности (клик для смены порядка)")}
          className={`w-16 flex-none px-1 py-1.5 flex items-center justify-center cursor-pointer hover:text-white transition-colors truncate overflow-hidden ${
            sortCol === "duration" ? "text-[var(--accent)] font-bold" : ""
          }`}
        >
          <span className="truncate">{tr("Время")}</span>
          {sortCol === "duration" && (
            <span className="ml-1 text-[var(--accent)] flex-none">
              {sortDir === "asc" ? <ChevronUpIcon /> : <ChevronDownIcon />}
            </span>
          )}
        </div>
        {/* Scrollbar spacer matching the virtualized list scroller gutter */}
        <div
          style={{ width: `${scrollbarWidth}px` }}
          className="flex-none pointer-events-none"
          aria-hidden="true"
        />
      </div>

      <div
        className="relative min-h-0 flex-1"
        onPointerDown={handleEmptyArea}
        onClick={handleEmptyArea}
      >
        {sortedTracks.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center p-6 text-center text-xs text-[var(--text-faint)] select-none">
            {activeTabId === "favorites" ? (
              <>
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-amber-500/10 text-amber-300 mb-2">
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                    <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                  </svg>
                </div>
                <div className="font-semibold text-white/90">{tr("В избранном пока нет треков")}</div>
                <div className="mt-1 text-xs text-[var(--text-dim)]">
                  {tr("Нажмите ПКМ на треке в библиотеке для добавления в избранное или перетащите его сюда")}
                </div>
              </>
            ) : isCustomPlaylist ? (
              <>
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="mb-2 opacity-50">
                  <path d="M9 18V5l12-2v13M9 9l12-2M6 21a3 3 0 100-6 3 3 0 000 6zM18 19a3 3 0 100-6 3 3 0 000 6z" />
                </svg>
                <div className="font-semibold text-[var(--text-dim)]">{tr("Плейлист пуст")}</div>
                <div className="mt-1 text-xs text-[var(--text-dim)]">{tr("Перетащите сюда курсором треки или альбомы из нижних колонок")}</div>
              </>
            ) : (
              <div className="flex flex-col items-center gap-2">
                <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="mb-1 opacity-50 text-[var(--text-dim)]">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                {search ? (
                  <>
                    <div className="font-semibold text-[var(--text-dim)]">{tr("Ничего не найдено по запросу «")}{search}»</div>
                    {hasActiveFilters && (
                      <div className="text-xs text-[var(--text-dim)]">{tr("с учётом выбранных фильтров в колонках")}</div>
                    )}
                    <div className="flex items-center gap-2 mt-2">
                      {onClearSearch && (
                        <button
                          type="button"
                          onClick={onClearSearch}
                          className="rounded-xl bg-[var(--accent)]/15 px-3.5 py-2 text-[12.5px] font-semibold text-[var(--accent)] hover:bg-[var(--accent)]/25 transition-colors border-0 shadow-sm"
                        >
                          {tr("Очистить поиск")}
                        </button>
                      )}
                      {hasActiveFilters && onClearFilters && (
                        <button
                          type="button"
                          onClick={onClearFilters}
                          className="rounded-xl bg-white/10 px-3.5 py-2 text-[12.5px] font-semibold text-white/90 hover:bg-white/15 transition-colors border-0 shadow-sm"
                        >
                          {tr("Сбросить фильтры")}
                        </button>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <div>{tr("Ничего не найдено")}</div>
                    {smartFilterUx && hasActiveFilters && onClearFilters && (
                      <button
                        type="button"
                        onClick={onClearFilters}
                        className="mt-1 rounded-xl bg-[var(--accent)]/15 px-3.5 py-2 text-[12.5px] font-semibold text-[var(--accent)] hover:bg-[var(--accent)]/25 transition-colors border-0 shadow-sm"
                      >
                        {tr("Сбросить активные фильтры")}
                      </button>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
        ) : (
          <Virtuoso
            data={sortedTracks}
            className="h-full"
            computeItemKey={(index, t) => (t ? `${t.id}_${index}` : index)}
            increaseViewportBy={{ top: 200, bottom: 300 }}
            defaultItemHeight={38}
            itemContent={(index, t) => {
              const isSelected = selectedIndices.has(index);
              const isCurrent = t.id === currentTrackId;
              const effectiveTrackNo = getEffectiveTrackNo(t);
              return (
                <div
                  key={`${t.id}_${index}`}
                  data-track-index={index}
                  data-track-id={t.id}
                  onPointerDown={(e) => handleRowPointerDown(e, t, index)}
                  onClick={(e) => handleRowClick(e, t, index)}
                  onDoubleClick={() => {
                    // Starting playback collapses selection to just this row
                    setSelectedIndices(new Set([index]));
                    lastClickedIdxRef.current = index;
                    onPlay(t, sortedTracks);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (!selectedIndices.has(index)) {
                      setSelectedIndices(new Set([index]));
                      lastClickedIdxRef.current = index;
                    }
                    openContextMenu(e.clientX, e.clientY, getContextItems(t, index), (a) => handleContextAction(t, index, a));
                  }}
                  style={{ contain: "content" }}
                  className={`track-row relative flex cursor-pointer items-center border-b border-[var(--border-hairline)] text-[13px] select-none transition-colors duration-100 h-[38px] min-h-[38px] ${
                    isCurrent
                      ? "now-playing bg-[var(--status-accent-bg)] text-[var(--text-primary)] font-medium border-l-[3px] border-l-[var(--accent)]"
                      : isSelected
                      ? "bg-[var(--bg-surface-elevated)] text-white font-medium border-l-[3px] border-l-[var(--border-accent)]"
                      : "hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)]"
                  }`}
                  title={tr("Клик — выбор, Shift/Ctrl+клик — выбор диапазона/нескольких, двойной клик — играть, перетащите курсором")}
                >
                  {/* Visual reordering insertion indicator line */}
                  {isDragging && activePayload?.type === "reorder" && hoveredTableInsertIndex === index && (
                    <div className="pointer-events-none absolute top-0 left-0 right-0 h-[2px] bg-[var(--accent)] shadow-[0_0_8px_var(--accent)] z-20" />
                  )}
                  {isDragging && activePayload?.type === "reorder" && hoveredTableInsertIndex === sortedTracks.length && index === sortedTracks.length - 1 && (
                    <div className="pointer-events-none absolute bottom-0 left-0 right-0 h-[2px] bg-[var(--accent)] shadow-[0_0_8px_var(--accent)] z-20" />
                  )}

                  <div
                    style={{ width: `${Math.max(trackNoColWidth, 58)}px` }}
                    className={`flex-none flex items-center justify-center font-mono text-[13px] tabular-nums font-semibold truncate pl-3.5 pr-1.5 overflow-hidden ${
                      isCurrent ? "text-[var(--accent)]" : isSelected ? "text-white" : "text-[var(--text-dim)]"
                    }`}
                    title={effectiveTrackNo != null ? String(effectiveTrackNo) : undefined}
                  >
                    <span className="truncate flex items-center justify-center gap-1.5">
                      {isCurrent ? (
                        <>
                          <svg className="w-2.5 h-2.5 flex-none fill-current text-[var(--accent)]" viewBox="0 0 24 24">
                            <polygon points="5 3 19 12 5 21 5 3" />
                          </svg>
                          <span>{effectiveTrackNo ?? ""}</span>
                        </>
                      ) : (
                        effectiveTrackNo ?? "—"
                      )}
                    </span>
                  </div>
                  <div className="flex min-w-0 flex-1 items-center overflow-hidden">
                    {visibleDefs.map((col, i) => {
                      const isCenter = col.align === "center";
                      const isRight = col.align === "right";
                      const isAlbumArtistVisible = visibleColKeys.includes("album_artist");
                      const normAlbumArtist = (t.album_artist || t.artist || "").trim().toLowerCase();
                      const normTrackArtist = (t.artist || "").trim().toLowerCase();
                      const isDuplicateArtist =
                        Boolean(hideDuplicateArtist) &&
                        isAlbumArtistVisible &&
                        normAlbumArtist.length > 0 &&
                        normTrackArtist === normAlbumArtist;

                      const filterOnClick = !columnClickFilters
                        ? null
                        : col.key === "artist" && t.artist && !isDuplicateArtist
                        ? () => {
                            onFilterArtist?.(t.artist, false, t);
                          }
                        : col.key === "album_artist" && (t.album_artist || t.artist)
                        ? () => {
                            onFilterArtist?.(t.album_artist || t.artist, true, t);
                          }
                        : col.key === "album" && t.album && t.album !== "Без альбома"
                        ? () => {
                            if (albumClickAlsoSetsArtist) {
                              onFilterAlbum?.(t.album, t.album_artist || t.artist);
                            } else {
                              (onFilterAlbumOnly ?? onFilterAlbum)?.(t.album);
                            }
                          }
                        : col.key === "genre" && t.genre
                        ? () => {
                            onFilterGenre?.(t.genre);
                          }
                        : col.key === "year" && t.year != null
                        ? () => {
                            if (t.year != null) onFilterYear?.(t.year);
                          }
                        : null;

                      let content: React.ReactNode;
                      let tooltip: string | undefined;
                      const isTitleLike = col.key === "title" || col.key === "filename";

                      if (col.key === "title") {
                        content = t.title || "—";
                        tooltip = t.title ? trf("{0}\nДвойной клик — играть", t.title) : tr("Двойной клик — играть");
                      } else if (col.key === "filename") {
                        const fileStem = getFileStem(t.path);
                        content = fileStem || "—";
                        tooltip = t.path ? `${fileStem}\n${t.path}` : tr("Двойной клик — играть");
                      } else if (col.key === "artist") {
                        if (isDuplicateArtist) {
                          content = "";
                          tooltip = undefined;
                        } else {
                          content = t.artist;
                          tooltip = t.artist
                            ? columnClickFilters
                              ? trf("{0}\nКлик — фильтровать\nДвойной клик — играть\nПКМ — добавить в фильтры", t.artist)
                              : trf("{0}\nПКМ — добавить в фильтры", t.artist)
                            : undefined;
                        }
                      } else if (col.key === "album") {
                        content = t.album;
                        tooltip = t.album ? (columnClickFilters ? trf("{0}\nКлик — фильтровать\nДвойной клик — играть\nПКМ — добавить в фильтры", t.album) : trf("{0}\nПКМ — добавить в фильтры", t.album)) : undefined;
                      } else if (col.key === "album_artist") {
                        content = t.album_artist || t.artist || "";
                        tooltip = content ? (columnClickFilters ? trf("{0}\nКлик — фильтровать\nДвойной клик — играть\nПКМ — добавить в фильтры", content) : trf("{0}\nПКМ — добавить в фильтры", content)) : undefined;
                      } else if (col.key === "year") {
                        content = t.year ?? "";
                        tooltip = t.year != null
                          ? columnClickFilters
                            ? trf("{0}\nКлик — фильтровать\nДвойной клик — играть\nПКМ — добавить в фильтры", t.year)
                            : trf("{0}\nПКМ — добавить в фильтры", t.year)
                          : undefined;
                      } else if (col.key === "genre") {
                        content = t.genre;
                        tooltip = t.genre
                          ? columnClickFilters
                            ? trf("{0}\nКлик — фильтровать\nДвойной клик — играть\nПКМ — добавить в фильтры", t.genre)
                            : trf("{0}\nПКМ — добавить в фильтры", t.genre)
                          : undefined;
                      } else if (col.key === "play_count") {
                        const plays = t.play_count ?? 0;
                        content = plays > 0 ? String(plays) : "0";
                        tooltip = t.last_played_at
                          ? trf("Прослушиваний: {0} • Последний раз: {1}", plays, new Date(t.last_played_at * 1000).toLocaleString())
                          : trf("Прослушиваний: {0}", plays);
                      } else if (col.key === "bitrate") {
                        content = t.bitrate_kbps ? `${t.bitrate_kbps}k` : t.codec ?? "";
                        tooltip = content ? String(content) : undefined;
                      }

                      return (
                        <div
                          key={col.key}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            if (!selectedIndices.has(index)) {
                              setSelectedIndices(new Set([index]));
                              lastClickedIdxRef.current = index;
                            }
                            openContextMenu(
                              e.clientX,
                              e.clientY,
                              getContextItems(t, index, col.key),
                              (a) => handleContextAction(t, index, a),
                            );
                          }}
                          className={`min-w-0 flex items-center px-2.5 py-2 overflow-hidden transition-colors ${
                            isCenter
                              ? "justify-center text-center font-mono"
                              : isRight
                              ? "justify-end text-right font-mono"
                              : "justify-start text-left"
                          }`}
                          style={{
                            flex: `0 0 ${sizes[i] ?? defaultRatios[i]}%`,
                            minWidth: col.minWidth ? `${col.minWidth}px` : undefined,
                          }}
                        >
                          {filterOnClick ? (
                            <span
                              onClick={(e) => {
                                if (e.shiftKey || e.ctrlKey || e.metaKey) return;
                                e.stopPropagation();
                                setSelectedIndices(new Set([index]));
                                lastClickedIdxRef.current = index;
                                filterOnClick();
                              }}
                              onDoubleClick={(e) => {
                                e.stopPropagation();
                                onPlay(t, sortedTracks);
                                filterOnClick();
                              }}
                              title={tooltip}
                              className={`truncate cursor-pointer hover:text-[var(--accent)] hover:underline transition-colors text-[13px] ${
                                isCenter ? "text-center" : isRight ? "text-right" : "text-left pr-2"
                              } ${
                                isSelected ? "text-white/90" : "text-[var(--text-secondary)]"
                              }`}
                            >
                              {content}
                            </span>
                          ) : isTitleLike ? (
                            <span
                              className={`truncate font-semibold text-[14px] hover:text-white transition-colors pr-2 ${
                                isCurrent
                                  ? "text-[var(--text-primary)]"
                                  : isSelected
                                  ? "text-white"
                                  : "text-[var(--text-primary)]"
                              }`}
                              title={tooltip}
                            >
                              {content}
                            </span>
                          ) : (
                            <span
                              className={`truncate transition-colors text-[13px] ${
                                isCenter ? "text-center" : isRight ? "text-right pl-2" : "text-left pr-2"
                              } ${
                                isSelected
                                  ? "text-[var(--accent)] font-medium"
                                  : isCurrent
                                  ? "text-white"
                                  : "text-[var(--text-secondary)]"
                              }`}
                              title={tooltip}
                            >
                              {content}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                  <div
                    className={`w-16 flex-none px-2 py-1 flex items-center justify-end font-mono text-[12.5px] tabular-nums font-semibold truncate overflow-hidden ${
                      isCurrent ? "text-[var(--text-primary)] font-semibold" : isSelected ? "text-white font-semibold" : "text-[var(--text-secondary)]"
                    }`}
                    title={fmtTime(t.duration_ms)}
                  >
                    <span className="truncate">{fmtTime(t.duration_ms)}</span>
                  </div>
                </div>
              );
            }}
          />
        )}
      </div>
    </div>
  );
});
