import { forwardRef, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Virtuoso, VirtuosoGrid, type VirtuosoHandle, type VirtuosoGridHandle } from "react-virtuoso";
import { library } from "../api";
import type { FacetFilter, FacetKind, FacetValue, Track } from "../types";
import { fmtTime, getFolderDisplayName, gradFor, stepFacetTileSize } from "../lib/visual";
import { LazyArt } from "./LazyArt";
import { prewarmItemsArt } from "../lib/artCache";
import type { MenuItem } from "./Dropdown";
import { useDragDrop } from "../context/DragContext";
import { useFacetValues } from "../hooks/useFacetValues";
import { useAppendOnlyStream } from "../hooks/useAppendOnlyStream";
import { sortPlaylistTracks, stringCollator, type SortCol, type SortDir } from "../lib/albums";
import { useSettings } from "../lib/settings";
import { pluralForm , tr, trf, useLanguage} from "../lib/i18n";
import { appStorage } from "../lib/appStorage";
import { CheckIcon, CloseIcon } from "./icons";

export type ColFacet = FacetKind | "track";
export type FacetSortMode = "alpha_asc" | "alpha_desc" | "count_desc" | "count_asc";

export interface ColConfig {
  id: string;
  facet: ColFacet;
  view: "list" | "grid";
  sort?: FacetSortMode;
}

export const FACET_LABELS: Record<ColFacet, string> = {
  folder: "Папка",
  artist: "Артист",
  albumArtist: "Артист альбома",
  album: "Альбом",
  genre: "Жанр",
  year: "Год",
  track: "Трек",
};
export const FACET_KEYS: ColFacet[] = ["folder", "artist", "albumArtist", "album", "genre", "year", "track"];

export function AllTileGraphic() {
  useLanguage();
  return (
    <div className="tile-thumb-sq tile-all-graphic shadow-sm select-none" aria-label={tr("Все треки")}>
      <svg
        className="tile-all-note-icon"
        viewBox="0 0 48 48"
        fill="none"
        aria-hidden="true"
      >
        <path d="M17 32V14l18-4v18" stroke="#ffffff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
        <ellipse cx="14" cy="32" rx="6" ry="4.2" fill="#ffffff" transform="rotate(-18 14 32)" />
        <ellipse cx="32" cy="28" rx="6" ry="4.2" fill="#ffffff" transform="rotate(-18 32 28)" />
      </svg>
    </div>
  );
}

export function getFacetPlural(kind: string, count: number): string {
  if (kind === "folder") {
    return pluralForm(count, ["папка", "папки", "папок"], ["папка", "папки", "папок"], ["folder", "folders"]);
  }
  if (kind === "album") {
    return pluralForm(count, ["альбом", "альбома", "альбомов"], ["альбом", "альбоми", "альбомів"], ["album", "albums"]);
  }
  if (kind === "artist" || kind === "albumArtist") {
    return pluralForm(count, ["артист", "артиста", "артистов"], ["артист", "артисти", "артистів"], ["artist", "artists"]);
  }
  if (kind === "track") {
    return pluralForm(count, ["трек", "трека", "треков"], ["трек", "треки", "треків"], ["track", "tracks"]);
  }
  if (kind === "playlist") {
    return pluralForm(count, ["плейлист", "плейлиста", "плейлистов"], ["плейлист", "плейлисти", "плейлистів"], ["playlist", "playlists"]);
  }
  return pluralForm(count, ["элемент", "элемента", "элементов"], ["елемент", "елементи", "елементів"], ["item", "items"]);
}

interface Props {
  col: ColConfig;
  colIndex: number;
  cols: ColConfig[];
  filters: FacetFilter[];
  search: string;
  isScanning?: boolean;
  currentTrackId: number | null;
  currentTrack?: Track | null;
  selectedTrackId?: number | null;
  selectedTrackIds?: number[];
  onSelectTrack?: (id: number | null) => void;
  onSelectTracks?: (ids: number[]) => void;
  isMaximized: boolean;
  canRemove: boolean;
  onToggleFilter: (kind: FacetKind, value: string, isMulti?: boolean, colIndex?: number) => void;
  onSelectFilterValues?: (kind: FacetKind, values: string[], mode: "replace" | "add", colIndex?: number) => void;
  onClearFacet?: (kind: FacetKind) => void;
  onPlayTrack: (t: Track, context?: Track[]) => void;
  onPlayFacet?: (kind: FacetKind, value: string, leftFilters?: FacetFilter[]) => void;
  onPlayFacetAll?: (kind: FacetKind, leftFilters?: FacetFilter[]) => void;
  onFacetChange: (id: string, facet: ColFacet) => void;
  onViewChange: (id: string, view: "list" | "grid") => void;
  onSortChange?: (id: string, sort: FacetSortMode) => void;
  onAdd: () => void;
  onRemove: () => void;
  onMaximizeToggle: () => void;
  onResetWidth: () => void;
  openMenu: (anchor: HTMLElement, items: MenuItem[], onPick: (v: string) => void) => void;
  openContextMenu: (x: number, y: number, items: MenuItem[], onPick: (v: string) => void) => void;
  trackContextItems: (t: Track) => MenuItem[];
  onTrackContext: (t: Track, action: string) => void;
  facetContextItems: (kind: FacetKind, value: string, isSelected: boolean) => MenuItem[];
  onFacetContext: (kind: FacetKind, value: string, action: string) => void;
  widthPercent: number;
  libraryVersion?: number;
  onExpandToShowcase?: (facet: ColFacet) => void;
  autoScroll?: boolean;
  scrollRequestId?: number;
  tableSortCol?: SortCol | null;
  tableSortDir?: SortDir;
  onTableSortChange?: (col: SortCol, dir: SortDir) => void;
}

function getSavedSortMode(col: ColConfig): FacetSortMode {
  if (col.sort && ["alpha_asc", "alpha_desc", "count_desc", "count_asc"].includes(col.sort)) {
    return col.sort;
  }
  try {
    const saved =
      appStorage.getItem(`wavedrift_facet_sort_mode_v2_${col.id}_${col.facet}`) ||
      appStorage.getItem(`wavedrift_facet_sort_mode_v2_${col.facet}`);
    if (saved && ["alpha_asc", "alpha_desc", "count_desc", "count_asc"].includes(saved)) {
      return saved as FacetSortMode;
    }
  } catch {}
  return "alpha_asc";
}

export const DEFAULT_FACET_TILE_SIZE = 96;

/**
 * INVARIANT 84 (VirtuosoGrid Uniform Height Contract):
 * react-virtuoso VirtuosoGrid measures a single item to compute row offsets (offsetTop = row * (height + gap)).
 * If items have variable heights (e.g. 1-line vs 2-line title wrapping), Virtuoso's internal offset calculation
 * oscillates on scroll, causing infinite ResizeObserver loops, violent flickering, and overlapping/duplicate rows.
 * ALL grid items (.art-tile-card) MUST have strictly identical, deterministic height.
 * Titles and subtitles MUST be single-line with ellipsis (truncate / white-space: nowrap).
 */
const gridComponents = {
  List: forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ style, children, className, ...props }, ref) => (
    <div
      ref={ref}
      {...props}
      className={`facet-col-tiles-grid ${className || ""}`}
      style={{
        display: "grid",
        gridTemplateColumns: `repeat(auto-fill, minmax(var(--grid-tile-size, ${DEFAULT_FACET_TILE_SIZE}px), 1fr))`,
        gap: "8px",
        alignContent: "flex-start",
        ...style,
        padding: "8px",
        overflow: "visible",
      }}
    >
      {children}
    </div>
  )),
  Item: forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ children, className, style, ...props }, ref) => (
    <div
      ref={ref}
      {...props}
      className={`min-w-0 ${className || ""}`}
      style={{
        minWidth: 0,
        ...style,
        overflow: "visible",
      }}
    >
      {children}
    </div>
  )),
};

export const FacetColumn = memo(function FacetColumn(props: Props) {
  useLanguage();
  const { col, colIndex, cols, filters, search, autoScroll = true, scrollRequestId } = props;
  const { startDrag } = useDragDrop();
  const [rawTracks, setRawTracks] = useState<Track[]>([]);
  const headBtnRef = useRef<HTMLButtonElement>(null);
  const menuBtnRef = useRef<HTMLButtonElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const titleSpanRef = useRef<HTMLSpanElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);

  const isArtistFacet = col.facet === "artist" || col.facet === "albumArtist";

  // Columns cascade from left to right:
  // A column at colIndex is narrowed by:
  // 1. All filters from columns strictly to its left (0 .. colIndex - 1).
  //    (artist and albumArtist are treated as equivalent positions: if either artist facet is to the left, all artist filters cascade).
  // 2. Global / external filters that do NOT belong to any column in `cols` (e.g. genre, year, or artist if not in cols).
  // A column is NOT narrowed by:
  // 1. Its own facet kind (a column never filters itself).
  // 2. Filters from columns strictly to its right (colIndex + 1 .. cols.length - 1).
  const cascadedFilters = useMemo(() => {
    const rightCols = cols.slice(colIndex + 1);
    const rightFacets = new Set(rightCols.map((c) => c.facet));
    const hasArtistColToRight = rightCols.some((c) => c.facet === "artist" || c.facet === "albumArtist");

    return filters.filter((f) => {
      // Never filter a column by its own facet
      if (f.kind === col.facet) return false;

      // If this is an artist column and the other artist column is NOT present in cols,
      // this column is the sole artist column in Studio, so it should not filter itself by the other artist kind
      if (isArtistFacet && (f.kind === "artist" || f.kind === "albumArtist")) {
        const otherFacet = col.facet === "artist" ? "albumArtist" : "artist";
        const hasOtherCol = cols.some((c) => c.facet === otherFacet);
        if (!hasOtherCol) return false;
      }

      // If this filter belongs to a column strictly to the right, do not filter by it
      if (rightFacets.has(f.kind)) return false;
      if ((f.kind === "artist" || f.kind === "albumArtist") && hasArtistColToRight) {
        return false;
      }

      return true;
    });
  }, [col.facet, colIndex, cols, filters, isArtistFacet]);

  const { items: rawItems } = useFacetValues(
    col.facet === "track" ? null : col.facet,
    search,
    cascadedFilters,
    props.libraryVersion,
  );

  const [colSearch, setColSearch] = useState("");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [shouldCollapseSearch, setShouldCollapseSearch] = useState(false);
  const [sortMode, setSortMode] = useState<FacetSortMode>(() => getSavedSortMode(col));

  useEffect(() => {
    const headerEl = headerRef.current;
    const titleEl = titleSpanRef.current;
    if (!headerEl || !titleEl) return;

    const checkFit = () => {
      if (colSearch.trim().length > 0) {
        setShouldCollapseSearch(false);
        return;
      }
      const titleNaturalWidth = titleEl.scrollWidth;
      const headerWidth = headerEl.clientWidth;
      const toolsWidth = toolsRef.current?.scrollWidth ?? 220;
      const curSearchW = searchWrapRef.current?.offsetWidth ?? 24;
      const otherToolsWidth = Math.max(0, toolsWidth - curSearchW);
      // Reserve full title + chevron (~36px) + non-search tools + expanded search (78px) + buffer (16px)
      const EXPANDED_SEARCH_MIN_HEADER = titleNaturalWidth + 36 + otherToolsWidth + 78 + 16;
      setShouldCollapseSearch(headerWidth < EXPANDED_SEARCH_MIN_HEADER);
    };

    checkFit();
    const ro = new ResizeObserver(checkFit);
    ro.observe(headerEl);
    return () => ro.disconnect();
  }, [col.facet, col.view, colSearch]);

  const handleSortChange = useCallback(
    (newSort: FacetSortMode) => {
      setSortMode(newSort);
      try {
        appStorage.setItem(`wavedrift_facet_sort_mode_v2_${col.id}_${col.facet}`, newSort);
        appStorage.setItem(`wavedrift_facet_sort_mode_v2_${col.facet}`, newSort);
      } catch {}
      props.onSortChange?.(col.id, newSort);
    },
    [col.id, col.facet, props.onSortChange],
  );

  const prevFacetRef = useRef(col.facet);
  useEffect(() => {
    if (prevFacetRef.current !== col.facet) {
      prevFacetRef.current = col.facet;
      setSortMode(getSavedSortMode(col));
      setColSearch("");
    }
  }, [col.facet, col]);

  useEffect(() => {
    if (col.sort && col.sort !== sortMode) {
      setSortMode(col.sort);
    }
  }, [col.sort, sortMode]);

  const sortedItems = useMemo(() => {
    if (rawItems.length <= 1) return rawItems;
    return [...rawItems].sort((a, b) => {
      if (sortMode === "count_desc") return b.count - a.count || stringCollator.compare(a.value, b.value);
      if (sortMode === "count_asc") return a.count - b.count || stringCollator.compare(a.value, b.value);
      if (sortMode === "alpha_desc") return stringCollator.compare(b.value, a.value);
      return stringCollator.compare(a.value, b.value);
    });
  }, [rawItems, sortMode]);

  const filteredSortedItems = useMemo(() => {
    if (!colSearch.trim()) return sortedItems;
    const q = colSearch.trim().toLowerCase();
    return sortedItems.filter((it) => {
      if (col.facet === "folder") {
        return (
          it.value.toLowerCase().includes(q) ||
          getFolderDisplayName(it.value).toLowerCase().includes(q)
        );
      }
      return it.value.toLowerCase().includes(q);
    });
  }, [sortedItems, colSearch, col.facet]);

  const filtersKey = useMemo(() => cascadedFilters.map((f) => `${f.kind}:${f.value}`).join(","), [cascadedFilters]);
  const { displayedData: items } = useAppendOnlyStream(filteredSortedItems, {
    getKey: (it) => it.value,
    isStreaming: props.isScanning,
    resetKey: `${col.facet}:${search}:${colSearch}:${filtersKey}:${sortMode}`,
  });

  const trackQueryKey = `${search || ""}:${filtersKey}`;
  const prevTrackQueryKeyRef = useRef(trackQueryKey);
  useEffect(() => {
    if (col.facet !== "track") return;
    let active = true;
    if (prevTrackQueryKeyRef.current !== trackQueryKey) {
      prevTrackQueryKeyRef.current = trackQueryKey;
    }
    library.query({ search: search || undefined, filters: cascadedFilters, limit: 100000 }).then((p) => {
      if (active) setRawTracks(p.items);
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [col.facet, colIndex, cols, filters, search, props.libraryVersion, trackQueryKey]);

  const effectiveSortCol = props.tableSortCol ?? "track_number";
  const effectiveSortDir = props.tableSortDir ?? "asc";

  const filteredTracks = useMemo(() => {
    let list = rawTracks;
    if (colSearch.trim()) {
      const q = colSearch.trim().toLowerCase();
      list = rawTracks.filter(
        (t) =>
          t.title.toLowerCase().includes(q) ||
          t.artist.toLowerCase().includes(q) ||
          (t.album || "").toLowerCase().includes(q),
      );
    }
    return sortPlaylistTracks(list, effectiveSortCol, effectiveSortDir);
  }, [rawTracks, colSearch, effectiveSortCol, effectiveSortDir]);

  const { displayedData: tracks } = useAppendOnlyStream(filteredTracks, {
    getKey: (t) => t.id,
    isStreaming: props.isScanning,
    resetKey: `${col.facet}:${search}:${colSearch}:${filtersKey}:${effectiveSortCol}:${effectiveSortDir}`,
  });

  const activeValues = useMemo(() => {
    if (col.facet === "track") return new Set<string>();
    const matching = filters.filter((f) => {
      if (f.kind === col.facet) return true;
      // If this is an artist column, also match the alternate artist filter kind
      // when the other artist column is not present in cols
      if (isArtistFacet && (f.kind === "artist" || f.kind === "albumArtist")) {
        const otherFacet = col.facet === "artist" ? "albumArtist" : "artist";
        const hasOtherCol = cols.some((c) => c.facet === otherFacet);
        if (!hasOtherCol) return true;
      }
      return false;
    });
    return new Set(matching.map((f) => f.value));
  }, [col.facet, cols, filters, isArtistFacet]);

  const normalizedActiveValues = useMemo(() => {
    if (col.facet === "folder") {
      return new Set(
        Array.from(activeValues).map((v) =>
          v.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase(),
        ),
      );
    }
    return activeValues;
  }, [col.facet, activeValues]);

  const isValueSelected = useCallback(
    (val: string) => {
      if (col.facet === "folder") {
        const norm = val.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        return normalizedActiveValues.has(norm);
      }
      return activeValues.has(val);
    },
    [col.facet, activeValues, normalizedActiveValues],
  );

  const selectedTrackIdSet = useMemo<Set<number>>(
    () => new Set<number>(props.selectedTrackIds ?? (props.selectedTrackId != null ? [props.selectedTrackId] : [])),
    [props.selectedTrackIds, props.selectedTrackId],
  );
  const hasActiveFilter = activeValues.size > 0;
  const hasTrackSelection = col.facet === "track" && tracks.some((t) => selectedTrackIdSet.has(t.id));
  const count = col.facet === "track" ? tracks.length : items.length;

  const containerRef = useRef<HTMLDivElement>(null);
  const virtuosoRef = useRef<VirtuosoHandle>(null);
  const virtuosoGridRef = useRef<VirtuosoGridHandle>(null);
  const lastClickedIndexRef = useRef<number | null>(null);
  const lastClickedTrackIndexRef = useRef<number | null>(null);
  const [focusedIndex, setFocusedIndex] = useState<number>(0);
  const [isColFocused, setIsColFocused] = useState<boolean>(false);
  const [marquee, setMarquee] = useState<{ startX: number; startY: number; curX: number; curY: number } | null>(null);

  const [tileSize, setTileSize] = useState<number>(() => {
    try {
      const saved = appStorage.getItem(`wavedrift_facet_tile_size_v3_${col.facet}`) ?? appStorage.getItem(`wavedrift_facet_tile_size_v2_${col.facet}`);
      if (saved) {
        const val = Number(saved);
        if (!isNaN(val) && val >= 44 && val <= 240) {
          return val === 76 ? DEFAULT_FACET_TILE_SIZE : val;
        }
      }
      const globalSaved = appStorage.getItem("wavedrift_facet_tile_size_v3") ?? appStorage.getItem("wavedrift_facet_tile_size_v2");
      if (globalSaved) {
        const val = Number(globalSaved);
        if (!isNaN(val) && val >= 44 && val <= 240) {
          return val === 76 ? DEFAULT_FACET_TILE_SIZE : val;
        }
      }
    } catch {}
    return DEFAULT_FACET_TILE_SIZE;
  });

  const [settings] = useSettings();
  const adaptiveTileScale = settings.adaptiveFacetTileScale ?? true;

  const [windowWidth, setWindowWidth] = useState<number>(() =>
    typeof window !== "undefined" ? window.innerWidth : 1920,
  );

  useEffect(() => {
    let animId = 0;
    const onResize = () => {
      cancelAnimationFrame(animId);
      animId = requestAnimationFrame(() => {
        setWindowWidth(window.innerWidth);
      });
    };
    window.addEventListener("resize", onResize, { passive: true });
    return () => {
      cancelAnimationFrame(animId);
      window.removeEventListener("resize", onResize);
    };
  }, []);

  const effectiveTileSize = useMemo(() => {
    // В режиме развёрнутой на весь экран колонки (props.isMaximized) ВСЕГДА используем точный ручной таргет tileSize!
    if (!adaptiveTileScale || props.isMaximized) return tileSize;
    // Breakpoints для обычного многоколоночного режима:
    // >= 1600px (FHD fullscreen / QHD / 4K): full size (1.0x)
    // 1366px - 1599px (compact FHD): 0.88x (e.g. 96px -> 84px)
    // 1180px - 1365px (720p 1280px or narrow window): 0.75x (e.g. 96px -> 72px)
    // < 1180px (narrow window): 0.68x (e.g. 96px -> 65px)
    let factor = 1.0;
    if (windowWidth < 1180) factor = 0.68;
    else if (windowWidth < 1366) factor = 0.75;
    else if (windowWidth < 1600) factor = 0.88;

    return Math.max(48, Math.round(tileSize * factor));
  }, [tileSize, adaptiveTileScale, props.isMaximized, windowWidth]);

  useEffect(() => {
    try {
      appStorage.setItem(`wavedrift_facet_tile_size_v3_${col.facet}`, String(tileSize));
      appStorage.setItem("wavedrift_facet_tile_size_v3", String(tileSize));
    } catch {}
  }, [col.facet, tileSize]);

  // Ctrl + MouseWheel tile zoom: Only attaches non-passive listener when Ctrl is physically pressed
  // This keeps all standard scrolling 100% passive & threaded in Chromium compositor for 144+ FPS.
  const lastWheelTimeRef = useRef(0);
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let isListening = false;

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const now = performance.now();
        if (now - lastWheelTimeRef.current < 60) return;
        lastWheelTimeRef.current = now;

        const dir = e.deltaY < 0 ? "in" : "out";
        setTileSize((prev) => stepFacetTileSize(prev, dir));
      }
    };

    const attach = () => {
      if (!isListening) {
        isListening = true;
        el.addEventListener("wheel", onWheel, { passive: false });
      }
    };

    const detach = () => {
      if (isListening) {
        isListening = false;
        el.removeEventListener("wheel", onWheel);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Control" || e.key === "Meta" || e.ctrlKey || e.metaKey) {
        attach();
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey) {
        detach();
      }
    };

    window.addEventListener("keydown", onKeyDown, { passive: true });
    window.addEventListener("keyup", onKeyUp, { passive: true });
    window.addEventListener("blur", detach, { passive: true });

    return () => {
      detach();
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", detach);
    };
  }, []);

  // Sync focusedIndex and automatically scroll to selected/filtered items
  const lastScrolledKeyRef = useRef<string>("");
  const skipNextScrollRef = useRef<boolean>(false);
  const lastScrollRequestIdRef = useRef<number>(0);

  // Clear lastScrolledKey on user manual scroll so clicking the same element again will re-scroll to it
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const onUserScroll = (e: Event) => {
      if ((e as WheelEvent).ctrlKey || (e as WheelEvent).metaKey) return;
      lastScrolledKeyRef.current = "";
    };
    el.addEventListener("wheel", onUserScroll, { passive: true });
    el.addEventListener("touchmove", onUserScroll, { passive: true });
    return () => {
      el.removeEventListener("wheel", onUserScroll);
      el.removeEventListener("touchmove", onUserScroll);
    };
  }, []);

  const prevItemsRef = useRef(items);
  useEffect(() => {
    if (items !== prevItemsRef.current) {
      prevItemsRef.current = items;
      skipNextScrollRef.current = false;
      lastScrolledKeyRef.current = "";
    }
  }, [items]);

  const prevTracksRef = useRef(tracks);
  useEffect(() => {
    if (tracks !== prevTracksRef.current) {
      prevTracksRef.current = tracks;
      skipNextScrollRef.current = false;
      lastScrolledKeyRef.current = "";
    }
  }, [tracks]);

  useEffect(() => {
    const isExplicitScrollRequest = Boolean(
      scrollRequestId && scrollRequestId !== lastScrollRequestIdRef.current,
    );
    if (isExplicitScrollRequest) {
      lastScrollRequestIdRef.current = scrollRequestId!;
      skipNextScrollRef.current = false;
      lastScrolledKeyRef.current = "";
    }

    if (col.facet === "track") {
      const selKey = Array.from(selectedTrackIdSet).sort().join(",");
      let idx = -1;
      let scrollKey = selKey;
      const targetTrackId = props.currentTrack?.id ?? props.currentTrackId;

      if (isExplicitScrollRequest && targetTrackId != null) {
        idx = tracks.findIndex((t) => t.id === targetTrackId);
        scrollKey = `playing_track_${targetTrackId}`;
      }
      if (idx === -1 && selKey) {
        idx = tracks.findIndex((t) => selectedTrackIdSet.has(t.id));
      } else if (idx === -1 && targetTrackId != null) {
        idx = tracks.findIndex((t) => t.id === targetTrackId);
        scrollKey = `playing_track_${targetTrackId}`;
      }

      if (idx === -1) {
        setFocusedIndex(0);
        lastScrolledKeyRef.current = "";
        return;
      }

      const targetIdx = idx + 1;
      setFocusedIndex(targetIdx);
      if (skipNextScrollRef.current && lastClickedTrackIndexRef.current === idx) {
        skipNextScrollRef.current = false;
        lastScrolledKeyRef.current = scrollKey;
        return;
      }
      skipNextScrollRef.current = false;
      if (autoScroll && isExplicitScrollRequest) {
        lastScrolledKeyRef.current = scrollKey;
        const scroller = (containerRef.current?.querySelector("[data-virtuoso-scroller]") ||
          containerRef.current?.querySelector("[style*='overflow']") ||
          containerRef.current?.querySelector(".h-full")) as HTMLElement | null;
        const el = containerRef.current?.querySelector(`[data-facet-index="${idx}"]`);
        if (scroller && el) {
          const sRect = scroller.getBoundingClientRect();
          const eRect = el.getBoundingClientRect();
          if (eRect.top >= sRect.top + 8 && eRect.bottom <= sRect.bottom - 8) {
            return;
          }
        }
        if (col.view === "grid") {
          virtuosoGridRef.current?.scrollToIndex({ index: targetIdx, align: "center", behavior: "smooth" });
        } else {
          virtuosoRef.current?.scrollIntoView({ index: targetIdx, align: "center", behavior: "smooth" });
        }
      }
    } else {
      const activeVals = Array.from(activeValues);
      const activeKey = activeVals.sort().join(";");
      let idx = -1;
      let scrollKey = activeKey;

      if (isExplicitScrollRequest && (props.currentTrack || props.currentTrackId != null)) {
        const curTrack = props.currentTrack || tracks.find((t) => t.id === props.currentTrackId);
        if (curTrack) {
          let targetVal = "";
          if (col.facet === "album") targetVal = curTrack.album;
          else if (col.facet === "albumArtist") targetVal = curTrack.album_artist || curTrack.artist || "";
          else if (col.facet === "artist") targetVal = curTrack.artist || "";
          else if (col.facet === "genre") targetVal = curTrack.genre || "";
          else if (col.facet === "year") targetVal = curTrack.year != null ? String(curTrack.year) : "";
          else if (col.facet === "folder") targetVal = curTrack.folder || "";

          if (targetVal) {
            idx = items.findIndex((it) => it.value.toLowerCase() === targetVal.toLowerCase());
            scrollKey = `playing_${col.facet}_${targetVal}`;
          }
        }
      }
      if (idx === -1 && activeKey) {
        idx = items.findIndex((it) => isValueSelected(it.value));
      } else if (idx === -1 && (props.currentTrack || props.currentTrackId != null)) {
        const curTrack = props.currentTrack || tracks.find((t) => t.id === props.currentTrackId);
        if (curTrack) {
          let targetVal = "";
          if (col.facet === "album") targetVal = curTrack.album;
          else if (col.facet === "albumArtist") targetVal = curTrack.album_artist || curTrack.artist || "";
          else if (col.facet === "artist") targetVal = curTrack.artist || "";
          else if (col.facet === "genre") targetVal = curTrack.genre || "";
          else if (col.facet === "year") targetVal = curTrack.year != null ? String(curTrack.year) : "";
          else if (col.facet === "folder") targetVal = curTrack.folder || "";

          if (targetVal) {
            idx = items.findIndex((it) => it.value.toLowerCase() === targetVal.toLowerCase());
            scrollKey = `playing_${col.facet}_${targetVal}`;
          }
        }
      }

      if (idx === -1) {
        setFocusedIndex(0);
        lastScrolledKeyRef.current = "";
        return;
      }

      const targetIdx = idx + 1;
      setFocusedIndex(targetIdx);
      if (skipNextScrollRef.current && lastClickedIndexRef.current === idx) {
        skipNextScrollRef.current = false;
        lastScrolledKeyRef.current = scrollKey;
        return;
      }
      skipNextScrollRef.current = false;
      if (autoScroll && isExplicitScrollRequest) {
        lastScrolledKeyRef.current = scrollKey;
        const scroller = (containerRef.current?.querySelector("[data-virtuoso-scroller]") ||
          containerRef.current?.querySelector("[style*='overflow']") ||
          containerRef.current?.querySelector(".h-full")) as HTMLElement | null;
        const el = containerRef.current?.querySelector(`[data-facet-index="${idx}"]`);
        if (scroller && el) {
          const sRect = scroller.getBoundingClientRect();
          const eRect = el.getBoundingClientRect();
          if (eRect.top >= sRect.top + 8 && eRect.bottom <= sRect.bottom - 8) {
            return;
          }
        }
        if (col.view === "grid") {
          virtuosoGridRef.current?.scrollToIndex({ index: targetIdx, align: "center", behavior: "smooth" });
        } else {
          virtuosoRef.current?.scrollIntoView({ index: targetIdx, align: "center", behavior: "smooth" });
        }
      }
    }
  }, [autoScroll, col.facet, col.view, filtersKey, tracks, items, isValueSelected, activeValues, selectedTrackIdSet, scrollRequestId, props.currentTrackId, props.currentTrack]);

  // Idle ahead-of-time pre-warming for cover art
  useEffect(() => {
    if (col.view === "grid") {
      if (col.facet === "track" && tracks.length > 0) {
        prewarmItemsArt(tracks.slice(0, 100));
      } else if (col.facet !== "track" && items.length > 0) {
        prewarmItemsArt(items.slice(0, 100));
      }
    }
  }, [col.facet, col.view, tracks, items]);

  const getColsPerRow = () => {
    if (!containerRef.current) return 3;
    const availableWidth = containerRef.current.clientWidth - 16;
    return Math.max(1, Math.floor((availableWidth + 6) / (effectiveTileSize + 6)));
  };

  const applyIndex = (nextIdx: number, isShift: boolean) => {
    skipNextScrollRef.current = true;
    setFocusedIndex(nextIdx);
    if (col.view === "grid") {
      virtuosoGridRef.current?.scrollToIndex({ index: nextIdx });
    } else {
      virtuosoRef.current?.scrollIntoView({ index: nextIdx });
    }

    if (col.facet === "track") {
      if (nextIdx === 0) {
        props.onSelectTrack?.(null);
        props.onSelectTracks?.([]);
        lastClickedTrackIndexRef.current = null;
      } else {
        const trackIdx = nextIdx - 1;
        const t = tracks[trackIdx];
        if (!t) return;
        if (isShift && props.onSelectTracks) {
          const anchor = lastClickedTrackIndexRef.current ?? 0;
          const start = Math.min(anchor, trackIdx);
          const end = Math.max(anchor, trackIdx);
          const rangeIds = tracks.slice(start, end + 1).map((x) => x.id);
          props.onSelectTracks(rangeIds);
        } else {
          if (props.onSelectTracks) {
            props.onSelectTracks([t.id]);
          } else {
            props.onSelectTrack?.(t.id);
          }
          lastClickedTrackIndexRef.current = trackIdx;
        }
      }
    } else {
      if (nextIdx === 0) {
        props.onClearFacet?.(col.facet as FacetKind);
        lastClickedIndexRef.current = null;
      } else {
        const itemIdx = nextIdx - 1;
        const it = items[itemIdx];
        if (!it) return;
        if (isShift && props.onSelectFilterValues) {
          const anchor = lastClickedIndexRef.current ?? 0;
          const start = Math.min(anchor, itemIdx);
          const end = Math.max(anchor, itemIdx);
          const rangeVals = items.slice(start, end + 1).map((x) => x.value);
          props.onSelectFilterValues(col.facet as FacetKind, rangeVals, "replace", colIndex);
        } else {
          props.onToggleFilter(col.facet as FacetKind, it.value, false, colIndex);
          lastClickedIndexRef.current = itemIdx;
        }
      }
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;

    const total = col.facet === "track" ? tracks.length + 1 : items.length + 1;
    if (total <= 0) return;

    const colsPerRow = col.view === "grid" ? getColsPerRow() : 1;

    if (e.key === "ArrowDown") {
      e.preventDefault();
      let next = focusedIndex + colsPerRow;
      if (next >= total) next = total - 1;
      applyIndex(next, e.shiftKey);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      let next = focusedIndex - colsPerRow;
      if (next < 0) next = 0;
      applyIndex(next, e.shiftKey);
    } else if (e.key === "ArrowRight") {
      if (col.view === "grid") {
        e.preventDefault();
        let next = focusedIndex + 1;
        if (next >= total) next = total - 1;
        applyIndex(next, e.shiftKey);
      } else {
        // In list mode, switch focus to adjacent column on the right
        e.preventDefault();
        const nextCol = document.querySelector<HTMLElement>(`[data-facet-col-index="${colIndex + 1}"]`);
        if (nextCol) nextCol.focus();
      }
    } else if (e.key === "ArrowLeft") {
      if (col.view === "grid") {
        e.preventDefault();
        let next = focusedIndex - 1;
        if (next < 0) next = 0;
        applyIndex(next, e.shiftKey);
      } else {
        // In list mode, switch focus to adjacent column on the left
        e.preventDefault();
        const prevCol = document.querySelector<HTMLElement>(`[data-facet-col-index="${colIndex - 1}"]`);
        if (prevCol) prevCol.focus();
      }
    } else if (e.key === "Home") {
      e.preventDefault();
      applyIndex(0, e.shiftKey);
    } else if (e.key === "End") {
      e.preventDefault();
      applyIndex(total - 1, e.shiftKey);
    } else if (e.key === "PageDown") {
      e.preventDefault();
      let next = focusedIndex + colsPerRow * 6;
      if (next >= total) next = total - 1;
      applyIndex(next, e.shiftKey);
    } else if (e.key === "PageUp") {
      e.preventDefault();
      let next = focusedIndex - colsPerRow * 6;
      if (next < 0) next = 0;
      applyIndex(next, e.shiftKey);
    } else if (e.key === "Escape") {
      e.preventDefault();
      if (col.facet === "track") {
        props.onSelectTrack?.(null);
        props.onSelectTracks?.([]);
        lastClickedTrackIndexRef.current = null;
      } else {
        props.onClearFacet?.(col.facet as FacetKind);
        lastClickedIndexRef.current = null;
      }
      setFocusedIndex(0);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (col.facet === "track") {
        if (focusedIndex === 0) {
          if (tracks.length > 0) props.onPlayTrack(tracks[0], tracks);
        } else {
          const t = tracks[focusedIndex - 1];
          if (t) {
            if (selectedTrackIdSet.size > 1) {
              const queue = tracks.filter((x) => selectedTrackIdSet.has(x.id));
              props.onPlayTrack(t, queue);
            } else {
              props.onPlayTrack(t, tracks);
            }
          }
        }
      } else {
        if (focusedIndex === 0) {
          props.onPlayFacetAll?.(col.facet as FacetKind, cascadedFilters);
        } else {
          const it = items[focusedIndex - 1];
          if (it) {
            props.onPlayFacet?.(col.facet as FacetKind, it.value, cascadedFilters);
          }
        }
      }
    } else if (e.key === " " || e.key === "Spacebar") {
      e.preventDefault();
      if (col.facet === "track") {
        if (focusedIndex === 0) {
          if (tracks.length > 0) props.onPlayTrack(tracks[0], tracks);
        } else {
          const t = tracks[focusedIndex - 1];
          if (t) props.onPlayTrack(t, tracks);
        }
      } else {
        if (focusedIndex === 0) {
          props.onClearFacet?.(col.facet as FacetKind);
        } else {
          const it = items[focusedIndex - 1];
          if (it) {
            props.onToggleFilter(col.facet as FacetKind, it.value, e.ctrlKey || e.metaKey, colIndex);
          }
        }
      }
    }
  };

  const handleFacetClick = (e: React.MouseEvent, it: FacetValue, itemIdx: number) => {
    containerRef.current?.focus({ preventScroll: true });
    skipNextScrollRef.current = true;
    setFocusedIndex(itemIdx + 1);
    if (e.detail > 1) return;
    if (e.shiftKey && lastClickedIndexRef.current !== null && props.onSelectFilterValues) {
      const start = Math.min(lastClickedIndexRef.current, itemIdx);
      const end = Math.max(lastClickedIndexRef.current, itemIdx);
      const range = items.slice(start, end + 1).map((x) => x.value);
      props.onSelectFilterValues(col.facet as FacetKind, range, e.ctrlKey || e.metaKey ? "add" : "replace", colIndex);
    } else {
      const isMulti = e.ctrlKey || e.metaKey;
      props.onToggleFilter(col.facet as FacetKind, it.value, isMulti, colIndex);
      lastClickedIndexRef.current = itemIdx;
    }
  };

  const handleTrackClick = (e: React.MouseEvent, t: Track, trackIdx: number) => {
    containerRef.current?.focus({ preventScroll: true });
    skipNextScrollRef.current = true;
    setFocusedIndex(trackIdx + 1);
    if (e.detail > 1) return;
    if (e.shiftKey && lastClickedTrackIndexRef.current !== null && props.onSelectTracks) {
      const start = Math.min(lastClickedTrackIndexRef.current, trackIdx);
      const end = Math.max(lastClickedTrackIndexRef.current, trackIdx);
      const rangeIds = tracks.slice(start, end + 1).map((x) => x.id);
      props.onSelectTracks(rangeIds);
    } else if ((e.ctrlKey || e.metaKey) && props.onSelectTracks) {
      const current = new Set<number>(selectedTrackIdSet);
      if (current.has(t.id)) current.delete(t.id);
      else current.add(t.id);
      props.onSelectTracks(Array.from(current));
      lastClickedTrackIndexRef.current = trackIdx;
    } else {
      if (selectedTrackIdSet.has(t.id) && selectedTrackIdSet.size === 1) {
        // Repeated single click on already selected track does nothing (keeps selection active)
        return;
      }
      if (props.onSelectTracks) {
        props.onSelectTracks([t.id]);
      } else {
        props.onSelectTrack?.(t.id);
      }
      lastClickedTrackIndexRef.current = trackIdx;
    }
  };

  const handlePointerDownContainer = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    const isInteractive = target.closest("button") || target.closest("[data-facet-item]");
    if (isInteractive && !e.shiftKey) return;

    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    // Ignore pointerdown if clicked in the scrollbar gutter area or on any scroller's scrollbar
    if (e.clientX >= rect.right - 18) {
      return;
    }
    const scroller = (target.closest("[data-virtuoso-scroller]") ||
      target.closest(".overflow-y-auto") ||
      target.closest(".overflow-auto") ||
      containerRef.current?.querySelector("[data-virtuoso-scroller]")) as HTMLElement | null;

    if (scroller) {
      const sRect = scroller.getBoundingClientRect();
      const isOnVScrollbar = e.clientX >= sRect.left + scroller.clientLeft + scroller.clientWidth - 2;
      const isOnHScrollbar = e.clientY >= sRect.top + scroller.clientTop + scroller.clientHeight - 2;
      if (isOnVScrollbar || isOnHScrollbar) {
        return;
      }
    }

    const startX = e.clientX - rect.left;
    const startY = e.clientY - rect.top;

    setMarquee({ startX, startY, curX: startX, curY: startY });

    const onPointerMove = (ev: PointerEvent) => {
      const curX = ev.clientX - rect.left;
      const curY = ev.clientY - rect.top;
      setMarquee((m) => (m ? { ...m, curX, curY } : null));
    };

    const onPointerUp = (ev: PointerEvent) => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);

      const endX = ev.clientX - rect.left;
      const endY = ev.clientY - rect.top;
      const minX = Math.min(startX, endX);
      const maxX = Math.max(startX, endX);
      const minY = Math.min(startY, endY);
      const maxY = Math.max(startY, endY);

      if (Math.abs(endX - startX) > 6 || Math.abs(endY - startY) > 6) {
        if (!containerRef.current) {
          setMarquee(null);
          return;
        }
        const itemEls = containerRef.current.querySelectorAll<HTMLElement>("[data-facet-index]");
        const selectedIndices: number[] = [];
        itemEls.forEach((el) => {
          const r = el.getBoundingClientRect();
          const elMinX = r.left - rect.left;
          const elMaxX = r.right - rect.left;
          const elMinY = r.top - rect.top;
          const elMaxY = r.bottom - rect.top;
          const intersects = minX <= elMaxX && maxX >= elMinX && minY <= elMaxY && maxY >= elMinY;
          if (intersects) {
            const idx = Number(el.getAttribute("data-facet-index"));
            if (!isNaN(idx)) selectedIndices.push(idx);
          }
        });

        if (selectedIndices.length > 0) {
          if (col.facet === "track" && props.onSelectTracks) {
            const ids = selectedIndices.map((i) => tracks[i]?.id).filter(Boolean);
            props.onSelectTracks(ids);
          } else if (props.onSelectFilterValues) {
            const vals = selectedIndices.map((i) => items[i]?.value).filter(Boolean);
            props.onSelectFilterValues(col.facet as FacetKind, vals, ev.ctrlKey || ev.metaKey ? "add" : "replace", colIndex);
          }
        }
      } else if (!isInteractive) {
        // Single click on empty container space / background clears selection
        if (col.facet === "track") {
          props.onSelectTrack?.(null);
          props.onSelectTracks?.([]);
        } else {
          props.onClearFacet?.(col.facet as FacetKind);
        }
      }
      setMarquee(null);
    };

    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
  };

  return (
    <div
      className="facet-column-unit flex min-w-0 flex-col bg-[var(--bg-surface)] transition-colors"
      style={{ flex: props.isMaximized ? "1 1 100%" : `${props.widthPercent} 1 0%`, minWidth: 0 }}
    >
      <div
        ref={headerRef}
        className="facet-col-header flex flex-none items-center justify-between gap-1.5 border-b bg-[var(--bg-surface)] px-2 py-1 h-[32px] min-h-[32px] min-w-0 overflow-hidden select-none transition-colors border-[var(--border-hairline)]"
        onScroll={(e) => {
          (e.currentTarget as HTMLElement).scrollLeft = 0;
        }}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          props.onMaximizeToggle();
        }}
      >
        <button
          ref={headBtnRef}
          onClick={(e) => {
            e.stopPropagation();
            props.openMenu(
              headBtnRef.current!,
              FACET_KEYS.map((k) => ({ label: tr(FACET_LABELS[k]), value: k, selected: k === col.facet })),
              (v) => props.onFacetChange(col.id, v as ColFacet),
            );
          }}
          className="facet-col-title-dropdown flex min-w-0 items-center gap-1 rounded px-1 py-0.5 font-display text-[13px] font-bold text-[var(--text-primary)] uppercase tracking-wider hover:text-[var(--accent)] transition-colors cursor-pointer overflow-hidden flex-shrink-1"
          title={tr(FACET_LABELS[col.facet])}
        >
          <span ref={titleSpanRef} className="facet-col-title-text min-w-0">{tr(FACET_LABELS[col.facet])}</span>
          <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" className="flex-none text-[var(--text-muted)]">
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>

        <div ref={toolsRef} className="facet-col-tools flex items-center gap-1 min-w-0 flex-shrink-0 justify-end">
          {/* Search: full size when room permits, shrinks to single magnifying glass when text needs room until clicked */}
          <div
            ref={searchWrapRef}
            onClick={(e) => {
              e.stopPropagation();
              searchInputRef.current?.focus();
            }}
            className={`facet-search-wrap ${shouldCollapseSearch ? "is-collapsed" : ""} ${colSearch ? "has-query" : ""}`}
            title={shouldCollapseSearch ? tr("Поиск в колонке (клик для ввода)") : tr("Поиск в колонке")}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" className="facet-search-icon">
              <circle cx="11" cy="11" r="8" />
              <path d="m21 21-4.3-4.3" />
            </svg>
            <input
              ref={searchInputRef}
              type="text"
              value={colSearch}
              onChange={(e) => setColSearch(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === "Escape") {
                  setColSearch("");
                  (e.target as HTMLElement).blur();
                }
              }}
              placeholder={tr("Поиск...")}
              className="facet-mini-search min-w-0"
            />
            {colSearch && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setColSearch("");
                  searchInputRef.current?.focus();
                }}
                title={tr("Очистить поиск")}
                className="flex-none text-xs text-[var(--text-muted)] hover:text-white px-0.5 cursor-pointer flex items-center justify-center"
              >
                <CloseIcon className="h-3 w-3" />
              </button>
            )}
          </div>

          {(hasActiveFilter || hasTrackSelection) && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                if (col.facet === "track") {
                  props.onSelectTrack?.(null);
                  props.onSelectTracks?.([]);
                } else {
                  props.onClearFacet?.(col.facet as FacetKind);
                }
              }}
              title={tr("Снять выделение (клик для сброса)")}
              className="flex h-[24px] items-center gap-1 rounded-lg bg-[color-mix(in_srgb,var(--accent)_20%,transparent)] px-2 text-xs font-semibold text-[var(--accent)] hover:bg-[var(--accent)]/30 hover:text-white transition-colors flex-none shadow-sm tabular-nums"
            >
              <span>{col.facet === "track" ? selectedTrackIdSet.size : activeValues.size}</span>
              <svg className="w-2.5 h-2.5 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
            </button>
          )}

          <span className="flex-none font-mono text-xs font-semibold text-[var(--text-dim)] tabular-nums px-0.5">{count}</span>

          {col.facet !== "track" && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                const next =
                  sortMode === "alpha_asc" ? "count_desc" : sortMode === "count_desc" ? "alpha_desc" : "alpha_asc";
                handleSortChange(next);
              }}
              title={trf("Сортировка: {0}", sortMode === "alpha_asc"
                  ? tr("По алфавиту (А–Я)")
                  : sortMode === "count_desc"
                  ? tr("По количеству (убыв.)")
                  : sortMode === "count_asc"
                  ? tr("По количеству (возр.)")
                  : tr("По алфавиту (Я–А)"))}
              className={`facet-icon-btn ${
                sortMode !== "alpha_asc" ? "!text-[var(--accent)] !bg-[color-mix(in_srgb,var(--accent)_15%,transparent)]" : ""
              }`}
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M3 6h18M6 12h12M9 18h6" />
              </svg>
            </button>
          )}

          {props.onExpandToShowcase && col.facet !== "track" && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                props.onExpandToShowcase!(col.facet);
              }}
              title={tr("Развернуть в Витрину")}
              className="facet-icon-btn hover:!text-[var(--accent)]"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
                <rect x="14" y="14" width="7" height="7" rx="1" />
              </svg>
            </button>
          )}

          <button
            onClick={props.onMaximizeToggle}
            title={props.isMaximized ? tr("Свернуть (двойной клик по шапке)") : tr("Развернуть на всю ширину (двойной клик по шапке)")}
            className="facet-icon-btn"
          >
            {props.isMaximized ? (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M9 5v3a1 1 0 01-1 1H5M15 5v3a1 1 0 001 1h3M9 19v-3a1 1 0 00-1-1H5M15 19v-3a1 1 0 011-1h3" />
              </svg>
            ) : (
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                <path d="M8 3H5a2 2 0 00-2 2v3M16 3h3a2 2 0 012 2v3M8 21H5a2 2 0 01-2-2v-3M16 21h3a2 2 0 002-2v-3" />
              </svg>
            )}
          </button>

          {col.view === "grid" && (
            <div className="facet-size-stepper">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setTileSize((prev) => stepFacetTileSize(prev, "out"));
                }}
                title={trf("Уменьшить размер обложек: {0}px (Ctrl + колесо вниз)", tileSize)}
                className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-secondary)] hover:text-[var(--accent)] hover:bg-white/[0.08] font-mono text-[13px] font-bold leading-none cursor-pointer transition-colors"
              >
                −
              </button>
              <span
                onClick={(e) => {
                  e.stopPropagation();
                  setTileSize(DEFAULT_FACET_TILE_SIZE);
                }}
                title={trf("Сбросить к размеру по умолчанию ({0}px)", DEFAULT_FACET_TILE_SIZE)}
                className="cursor-pointer px-1.5 text-[12.5px] font-mono font-semibold text-[var(--text-primary)] hover:text-[var(--accent)] select-none inline-flex items-center gap-0.5"
              >
                {tileSize}
              </span>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setTileSize((prev) => stepFacetTileSize(prev, "in"));
                }}
                title={trf("Увеличить размер обложек: {0}px (Ctrl + колесо вверх)", tileSize)}
                className="flex h-5 w-5 items-center justify-center rounded text-[var(--text-secondary)] hover:text-[var(--accent)] hover:bg-white/[0.08] font-mono text-[13px] font-bold leading-none cursor-pointer transition-colors"
              >
                +
              </button>
            </div>
          )}

          <button
            ref={menuBtnRef}
            onClick={(e) => {
              e.stopPropagation();
              props.openMenu(
                menuBtnRef.current!,
                [
                  { label: tr("Список"), value: "list", selected: col.view === "list" },
                  { label: tr("Сетка обложек"), value: "grid", selected: col.view === "grid" },
                  ...(col.view === "grid"
                    ? [
                        { label: "", value: "", sep: true },
                        { label: trf("Сбросить размер ({0}px)", DEFAULT_FACET_TILE_SIZE), value: "size_reset" },
                      ]
                    : []),
                  { label: "", value: "", sep: true },
                  ...(col.facet === "track" && props.onTableSortChange
                    ? [
                        {
                          label: tr("Сортировка: По номеру / альбому"),
                          value: "tsort_track_number_asc",
                          selected: effectiveSortCol === "track_number",
                        },
                        {
                          label: tr("Сортировка: По названию (А → Я)"),
                          value: "tsort_title_asc",
                          selected: effectiveSortCol === "title" && effectiveSortDir === "asc",
                        },
                        {
                          label: tr("Сортировка: По прослушиваниям (убыв.)"),
                          value: "tsort_play_count_desc",
                          selected: effectiveSortCol === "play_count" && effectiveSortDir === "desc",
                        },
                        {
                          label: tr("Сортировка: По прослушиваниям (возр.)"),
                          value: "tsort_play_count_asc",
                          selected: effectiveSortCol === "play_count" && effectiveSortDir === "asc",
                        },
                        {
                          label: tr("Сортировка: По длительности (убыв.)"),
                          value: "tsort_duration_desc",
                          selected: effectiveSortCol === "duration" && effectiveSortDir === "desc",
                        },
                      ]
                    : [
                        { label: tr("Сортировка: А → Я"), value: "sort_alpha_asc", selected: sortMode === "alpha_asc" },
                        { label: tr("Сортировка: Я → А"), value: "sort_alpha_desc", selected: sortMode === "alpha_desc" },
                        { label: tr("Сортировка: По количеству (убыв.)"), value: "sort_count_desc", selected: sortMode === "count_desc" },
                        { label: tr("Сортировка: По количеству (возр.)"), value: "sort_count_asc", selected: sortMode === "count_asc" },
                      ]),
                  { label: "", value: "", sep: true },
                  { label: tr("Сбросить ширину"), value: "__reset" },
                ],
                (v) => {
                  if (v === "__reset") props.onResetWidth();
                  else if (v === "size_reset") setTileSize(DEFAULT_FACET_TILE_SIZE);
                  else if (v.startsWith("tsort_") && props.onTableSortChange) {
                    const lastUnderscore = v.lastIndexOf("_");
                    const colKey = v.slice(6, lastUnderscore) as SortCol;
                    const dir = v.slice(lastUnderscore + 1) as SortDir;
                    props.onTableSortChange(colKey, dir);
                  } else if (v.startsWith("sort_")) handleSortChange(v.replace("sort_", "") as FacetSortMode);
                  else props.onViewChange(col.id, v as "list" | "grid");
                },
              );
            }}
            title={tr("Вид и сортировка")}
            className="facet-icon-btn"
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
              <circle cx="5" cy="12" r="2.3" />
              <circle cx="12" cy="12" r="2.3" />
              <circle cx="19" cy="12" r="2.3" />
            </svg>
          </button>

          {!props.isMaximized && (
            <>
              <button
                onClick={props.onAdd}
                title={tr("Добавить колонку")}
                className="facet-icon-btn"
              >
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
              {props.canRemove && (
                <button
                  onClick={props.onRemove}
                  title={tr("Удалить колонку")}
                  className="facet-icon-btn hover:!text-[var(--accent)]"
                >
                  <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <path d="M5 12h14" />
                  </svg>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <div
        ref={containerRef}
        tabIndex={0}
        data-facet-col-index={colIndex}
        onFocus={() => setIsColFocused(true)}
        onBlur={(e) => {
          if (!containerRef.current?.contains(e.relatedTarget as Node)) {
            setIsColFocused(false);
          }
        }}
        onKeyDown={handleKeyDown}
        onPointerDown={(e) => {
          containerRef.current?.focus({ preventScroll: true });
          handlePointerDownContainer(e);
        }}
        style={{ ["--grid-tile-size" as any]: `${effectiveTileSize}px` }}
        className="relative min-h-0 flex-1 select-none outline-none pr-1.5"
      >
        {marquee && (
          <div
            className="pointer-events-none absolute border-0 ring-1 ring-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_18%,transparent)] z-30 rounded shadow-[0_0_10px_var(--accent)]/25"
            style={{
              left: Math.min(marquee.startX, marquee.curX),
              top: Math.min(marquee.startY, marquee.curY),
              width: Math.abs(marquee.curX - marquee.startX),
              height: Math.abs(marquee.curY - marquee.startY),
            }}
          />
        )}
        {col.facet === "track" ? (
          tracks.length === 0 ? (
            <div className="p-4 text-center text-xs text-[var(--text-faint)]">{tr("Нет результатов")}</div>
          ) : col.view === "grid" ? (
            <VirtuosoGrid
              ref={virtuosoGridRef}
              className="h-full"
              totalCount={tracks.length + 1}
              computeItemKey={(index) => (index === 0 ? "__all__" : `track_${tracks[index - 1]?.id ?? index}`)}
              increaseViewportBy={{ top: 300, bottom: 500 }}
              rangeChanged={({ startIndex, endIndex }) => {
                prewarmItemsArt(tracks.slice(startIndex, endIndex + 40));
              }}
              components={gridComponents}
              itemContent={(index) => {
                const isFocusedItem = isColFocused && focusedIndex === index;
                if (index === 0) {
                  return (
                    <div
                      key="__all__"
                      onClick={() => {
                        containerRef.current?.focus({ preventScroll: true });
                        setFocusedIndex(0);
                        props.onSelectTrack?.(null);
                        props.onSelectTracks?.([]);
                      }}
                      onDoubleClick={() => {
                        if (tracks.length > 0) props.onPlayTrack(tracks[0], tracks);
                      }}
                      onPointerDown={(e) => {
                        startDrag(e, { type: "tracks", ids: tracks.map((x) => x.id), count: tracks.length }, trf("Все треки ({0})", tracks.length), tr("Треки из колонки"));
                      }}
                      className={`art-tile-card select-none cursor-grab active:cursor-grabbing ${
                        isFocusedItem ? "ring-2 ring-[var(--accent)] shadow-[0_0_12px_var(--accent)]/35 " : ""
                      }${
                        selectedTrackIdSet.size === 0
                          ? "selected"
                          : ""
                      }`}
                      title={tr("Все треки (двойной клик — включить, перетащите в плейлист)")}
                    >
                      <AllTileGraphic />
                      <div className="tile-title-label truncate">{tr("Все (")}{tracks.length})</div>
                      <div className="tile-count-label truncate">{tr("все треки")}</div>
                    </div>
                  );
                }
                const t = tracks[index - 1];
                const isTrackSelected = selectedTrackIdSet.has(t.id);
                const isBatchTrackDrag = isTrackSelected && selectedTrackIdSet.size > 1;
                return (
                  <div
                    key={t.id}
                    data-facet-item="true"
                    data-facet-index={index - 1}
                    onClick={(e) => handleTrackClick(e, t, index - 1)}
                    onDoubleClick={() => props.onPlayTrack(t, tracks)}
                    onPointerDown={(e) => {
                      if (isBatchTrackDrag) {
                        const ids = Array.from(selectedTrackIdSet);
                        startDrag(
                          e,
                          { type: "tracks", ids, count: ids.length },
                          `${ids.length} ${getFacetPlural("track", ids.length)}`,
                          tr("Выбранные треки"),
                        );
                      } else {
                        startDrag(e, { type: "track", id: t.id, title: t.title, artist: t.artist }, t.title, t.artist);
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      props.openContextMenu(e.clientX, e.clientY, props.trackContextItems(t), (a) => props.onTrackContext(t, a));
                    }}
                    className={`art-tile-card select-none cursor-grab active:cursor-grabbing ${
                      isFocusedItem ? "ring-2 ring-[var(--accent)] shadow-[0_0_12px_var(--accent)]/35 " : ""
                    }${
                      isTrackSelected || (selectedTrackIdSet.size === 0 && t.id === props.currentTrackId)
                        ? "selected"
                        : t.id === props.currentTrackId
                        ? "bg-[var(--bg-surface-elevated)] shadow-md"
                        : ""
                    }`}
                    title={trf("{0} (двойной клик — играть, Shift/Ctrl+клик — выбор нескольких, перетащите в плейлист)", t.title)}
                  >
                    <div className="tile-thumb-sq">
                      <LazyArt
                        trackId={t.id}
                        artHash={t.art_hash}
                        hasArt={t.has_art}
                        fallbackLabel={t.album || t.title}
                        className="h-full w-full object-cover font-display text-sm font-extrabold text-white/85"
                      />
                    </div>
                    <div className="tile-title-label truncate" title={t.title}>{t.title}</div>
                    <div className="tile-count-label truncate" title={t.artist}>{t.artist}</div>
                  </div>
                );
              }}
            />
          ) : (
            <Virtuoso
              ref={virtuosoRef}
              className="h-full"
              totalCount={tracks.length + 1}
              computeItemKey={(index) => (index === 0 ? "__all__" : tracks[index - 1]?.id ?? index)}
              increaseViewportBy={{ top: 300, bottom: 500 }}
              defaultItemHeight={28}
              itemContent={(index) => {
                const isFocusedItem = isColFocused && focusedIndex === index;
                if (index === 0) {
                  return (
                    <div className="p-0.5">
                      <div
                        key="__all__"
                        onClick={() => {
                          containerRef.current?.focus({ preventScroll: true });
                          setFocusedIndex(0);
                          props.onSelectTrack?.(null);
                          props.onSelectTracks?.([]);
                        }}
                        onDoubleClick={() => {
                          if (tracks.length > 0) props.onPlayTrack(tracks[0], tracks);
                        }}
                        onPointerDown={(e) => {
                          startDrag(e, { type: "tracks", ids: tracks.map((x) => x.id), count: tracks.length }, trf("Все треки ({0})", tracks.length), tr("Треки из колонки"));
                        }}
                        style={{ contain: "content" }}
                        className={`flex cursor-grab active:cursor-grabbing items-center gap-2 rounded-md px-1.5 py-1.5 text-xs transition-all ${
                          isFocusedItem ? "ring-2 ring-[var(--accent)] shadow-[0_0_10px_var(--accent)]/30 " : ""
                        }${
                          selectedTrackIdSet.size === 0
                            ? "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] text-[var(--accent)] font-semibold shadow-sm"
                            : "hover:bg-[var(--panel-3)] text-[var(--text-dim)]"
                        }`}
                        title={tr("Все треки (двойной клик — включить, перетащите в плейлист)")}
                      >
                        <span className="flex h-4 w-4 flex-none items-center justify-center rounded bg-[color-mix(in_srgb,var(--accent)_20%,transparent)] text-[var(--accent)]">
                          <svg className="h-2.5 w-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                            <line x1="4" y1="6" x2="20" y2="6" />
                            <line x1="4" y1="12" x2="20" y2="12" />
                            <line x1="4" y1="18" x2="20" y2="18" />
                          </svg>
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium">{tr("Все (")}{tracks.length} {getFacetPlural("track", tracks.length)})</span>
                        <span className="flex-none font-mono text-xs font-medium text-[var(--text-dim)] tabular-nums">{tracks.length}</span>
                      </div>
                    </div>
                  );
                }
                const t = tracks[index - 1];
                const isTrackSelected = selectedTrackIdSet.has(t.id);
                const isBatchTrackDrag = isTrackSelected && selectedTrackIdSet.size > 1;
                return (
                  <div className="p-0.5">
                    <div
                      key={t.id}
                      data-facet-item="true"
                      data-facet-index={index - 1}
                      onClick={(e) => handleTrackClick(e, t, index - 1)}
                      onDoubleClick={() => props.onPlayTrack(t, tracks)}
                      onPointerDown={(e) => {
                        if (isBatchTrackDrag) {
                          const ids = Array.from(selectedTrackIdSet);
                          startDrag(
                            e,
                            { type: "tracks", ids, count: ids.length },
                            `${ids.length} ${getFacetPlural("track", ids.length)}`,
                            tr("Выбранные треки"),
                          );
                        } else {
                          startDrag(e, { type: "track", id: t.id, title: t.title, artist: t.artist }, t.title, t.artist);
                        }
                      }}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        props.openContextMenu(e.clientX, e.clientY, props.trackContextItems(t), (a) => props.onTrackContext(t, a));
                      }}
                      className={`flex cursor-grab active:cursor-grabbing items-center gap-2 rounded-md px-1.5 py-1.5 text-xs transition-all ${
                        isFocusedItem ? "ring-2 ring-[var(--accent)] shadow-[0_0_10px_var(--accent)]/30 " : ""
                      }${
                        isTrackSelected || (selectedTrackIdSet.size === 0 && t.id === props.currentTrackId)
                          ? "bg-[color-mix(in_srgb,var(--accent)_18%,transparent)] text-[var(--accent)] font-medium shadow-sm ring-1 ring-[var(--accent)]/30"
                          : t.id === props.currentTrackId
                          ? "bg-[color-mix(in_srgb,var(--accent)_10%,transparent)] text-[var(--accent)]"
                          : "hover:bg-[var(--panel-3)]"
                      }`}
                      title={trf("{0} (двойной клик — играть, Shift/Ctrl+клик — выбор нескольких)", t.title)}
                    >
                      <span className="h-2 w-2 flex-none rounded-sm" style={{ background: gradFor(t.album || t.title) }} />
                      <span className="min-w-0 flex-1 truncate">{t.title}</span>
                      <span className="flex-none font-mono text-xs font-medium text-[var(--text-dim)] tabular-nums">{fmtTime(t.duration_ms)}</span>
                    </div>
                  </div>
                );
              }}
            />
          )
        ) : items.length === 0 ? (
          <div className="p-4 text-center text-xs text-[var(--text-faint)]">{tr("Нет результатов")}</div>
        ) : col.view === "grid" ? (
          <VirtuosoGrid
            ref={virtuosoGridRef}
            className="h-full"
            totalCount={items.length + 1}
            computeItemKey={(index) => (index === 0 ? "__all__" : `item_${items[index - 1]?.value || `empty_${index}`}`)}
            increaseViewportBy={{ top: 300, bottom: 500 }}
            rangeChanged={({ startIndex, endIndex }) => {
              prewarmItemsArt(items.slice(startIndex, endIndex + 40));
            }}
            components={gridComponents}
            itemContent={(index) => {
              const isFocusedItem = isColFocused && focusedIndex === index;
              if (index === 0) {
                const totalTracks = items.reduce((acc, it) => acc + it.count, 0);
                return (
                  <div
                    key="__all__"
                    onClick={() => {
                      containerRef.current?.focus({ preventScroll: true });
                      setFocusedIndex(0);
                      props.onClearFacet?.(col.facet as FacetKind);
                    }}
                    onDoubleClick={() => props.onPlayFacetAll?.(col.facet as FacetKind, cascadedFilters)}
                    onPointerDown={(e) => {
                      const totalTracks = items.reduce((acc, it) => acc + it.count, 0);
                      startDrag(e, { type: "facet_all", kind: col.facet as FacetKind, values: items.map((x) => x.value), contextFilters: cascadedFilters }, trf("Все: {0} ({1})", tr(FACET_LABELS[col.facet]), items.length), trf("{0} треков", totalTracks));
                    }}
                    className={`art-tile-card select-none cursor-pointer ${
                      isFocusedItem ? "ring-2 ring-[var(--accent)] shadow-[0_0_12px_var(--accent)]/35 " : ""
                    }${
                      !hasActiveFilter
                        ? "selected"
                        : ""
                    }`}
                    title={tr("Все элементы (клик для сброса фильтра этой колонки, двойной клик — воспроизвести всё)")}
                  >
                    <AllTileGraphic />
                    <div className="tile-title-label truncate">{tr("Все (")}{items.length})</div>
                    <div className="tile-count-label truncate">{totalTracks} {getFacetPlural("track", totalTracks)}</div>
                  </div>
                );
              }
              const it = items[index - 1];
              const isSelected = isValueSelected(it.value);
              const isBatchDrag = isSelected && activeValues.size > 1;
              return (
                <div
                  key={it.value}
                  data-facet-item="true"
                  data-facet-index={index - 1}
                  onClick={(e) => handleFacetClick(e, it, index - 1)}
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    props.onPlayFacet?.(col.facet as FacetKind, it.value, cascadedFilters);
                  }}
                  onPointerDown={(e) => {
                    if (isBatchDrag) {
                      const selectedValues = Array.from(activeValues);
                      const totalTracks = items
                        .filter((x) => isValueSelected(x.value))
                        .reduce((acc, x) => acc + x.count, 0);
                      startDrag(
                        e,
                        {
                          type: "facet_multiple",
                          kind: col.facet as FacetKind,
                          values: selectedValues,
                          contextFilters: cascadedFilters,
                        },
                        `${selectedValues.length} ${getFacetPlural(col.facet, selectedValues.length)}`,
                        trf("{0} трек.", totalTracks),
                      );
                    } else {
                      startDrag(e, { type: "facet", kind: col.facet as FacetKind, value: it.value, contextFilters: cascadedFilters }, it.value, trf("{0} трек.", it.count));
                    }
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    props.openContextMenu(e.clientX, e.clientY, props.facetContextItems(col.facet as FacetKind, it.value, isSelected), (a) =>
                      props.onFacetContext(col.facet as FacetKind, it.value, a),
                    );
                  }}
                  className={`art-tile-card select-none cursor-grab active:cursor-grabbing ${
                    isFocusedItem ? "ring-2 ring-[var(--accent)] shadow-[0_0_12px_var(--accent)]/35 " : ""
                  }${
                    isSelected
                      ? "selected"
                      : ""
                  }`}
                  title={trf("{0} ({1} трек.) — клик: выбрать, Shift+клик: блок, Ctrl+клик: добавить (+), перетащите курсором", it.value, it.count)}
                >
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onToggleFilter(col.facet as FacetKind, it.value, true);
                    }}
                    title={isSelected ? tr("Убрать из фильтра") : tr("Добавить к текущему фильтру (Ctrl+клик)")}
                    className={`absolute right-2 top-2 z-10 flex h-5 w-5 items-center justify-center rounded-full text-xs font-bold shadow-md transition-all ${
                      isSelected
                        ? "bg-[var(--accent)] text-black"
                        : "opacity-0 group-hover:opacity-100 bg-[var(--panel-2)]/90 text-[var(--accent)] hover:bg-[var(--accent)] hover:text-black"
                    }`}
                  >
                    {isSelected ? <CheckIcon className="h-3 w-3" /> : "+"}
                  </button>
                  <div className="tile-thumb-sq">
                    <LazyArt
                      trackId={it.sample_track_id}
                      artHash={it.art_hash}
                      hasArt={it.has_art}
                      fallbackLabel={it.value}
                      className="h-full w-full object-cover font-display text-sm font-extrabold text-white/85"
                    />
                  </div>
                  <div className="tile-title-label truncate" title={it.value}>
                    {col.facet === "folder" ? getFolderDisplayName(it.value) : it.value}
                  </div>
                  <div className="tile-count-label truncate">{it.count} {getFacetPlural("track", it.count)}</div>
                </div>
              );
            }}
          />
        ) : (
          <Virtuoso
            ref={virtuosoRef}
            className="h-full"
            totalCount={items.length + 1}
            computeItemKey={(index) => (index === 0 ? "__all__" : items[index - 1]?.value ?? index)}
            increaseViewportBy={{ top: 300, bottom: 500 }}
            defaultItemHeight={28}
            itemContent={(index) => {
              const isFocusedItem = isColFocused && focusedIndex === index;
              if (index === 0) {
                const totalTracks = items.reduce((acc, it) => acc + it.count, 0);
                return (
                  <div className="p-0.5">
                    <div
                      key="__all__"
                      onClick={() => {
                        containerRef.current?.focus({ preventScroll: true });
                        setFocusedIndex(0);
                        props.onClearFacet?.(col.facet as FacetKind);
                      }}
                      onDoubleClick={() => props.onPlayFacetAll?.(col.facet as FacetKind, cascadedFilters)}
                      onPointerDown={(e) => {
                        const totalTracks = items.reduce((acc, it) => acc + it.count, 0);
                        startDrag(e, { type: "facet_all", kind: col.facet as FacetKind, values: items.map((x) => x.value), contextFilters: cascadedFilters }, `All (${items.length})`, trf("{0} треков", totalTracks));
                      }}
                      style={{ contain: "content" }}
                      className={`flex cursor-pointer select-none items-center gap-2 rounded-md px-1.5 py-1.5 text-xs transition-all ${
                        isFocusedItem ? "ring-2 ring-[var(--accent)] shadow-[0_0_10px_var(--accent)]/30 " : ""
                      }${
                        !hasActiveFilter
                          ? "bg-[color-mix(in_srgb,var(--accent)_16%,transparent)] text-[var(--accent)] font-semibold shadow-sm"
                          : "hover:bg-[var(--panel-3)] text-[var(--text-dim)]"
                      }`}
                      title={tr("Все элементы (клик для сброса фильтра этой колонки, двойной клик — воспроизвести всё)")}
                    >
                      <span className="flex h-4 w-4 flex-none items-center justify-center rounded bg-[color-mix(in_srgb,var(--accent)_20%,transparent)] text-[var(--accent)]">
                        <svg className="h-2.5 w-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
                          <line x1="4" y1="6" x2="20" y2="6" />
                          <line x1="4" y1="12" x2="20" y2="12" />
                          <line x1="4" y1="18" x2="20" y2="18" />
                        </svg>
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium">{tr("Все (")}{items.length})</span>
                      <span className="flex-none font-mono text-xs font-medium text-[var(--text-dim)] tabular-nums">{totalTracks}</span>
                    </div>
                  </div>
                );
              }
              const it = items[index - 1];
              const isSelected = isValueSelected(it.value);
              const isBatchDrag = isSelected && activeValues.size > 1;
              return (
                <div className="p-0.5">
                  <div
                    key={it.value}
                    data-facet-item="true"
                    data-facet-index={index - 1}
                    onClick={(e) => handleFacetClick(e, it, index - 1)}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      props.onPlayFacet?.(col.facet as FacetKind, it.value, cascadedFilters);
                    }}
                    onPointerDown={(e) => {
                      if (isBatchDrag) {
                        const selectedValues = Array.from(activeValues);
                        const totalTracks = items
                          .filter((x) => isValueSelected(x.value))
                          .reduce((acc, x) => acc + x.count, 0);
                        startDrag(
                          e,
                          {
                            type: "facet_multiple",
                            kind: col.facet as FacetKind,
                            values: selectedValues,
                            contextFilters: cascadedFilters,
                          },
                          `${selectedValues.length} ${getFacetPlural(col.facet, selectedValues.length)}`,
                          trf("{0} трек.", totalTracks),
                        );
                      } else {
                        startDrag(e, { type: "facet", kind: col.facet as FacetKind, value: it.value, contextFilters: cascadedFilters }, it.value, trf("{0} трек.", it.count));
                      }
                    }}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      props.openContextMenu(e.clientX, e.clientY, props.facetContextItems(col.facet as FacetKind, it.value, isSelected), (a) =>
                        props.onFacetContext(col.facet as FacetKind, it.value, a),
                      );
                    }}
                    style={{ contain: "content" }}
                    className={`group flex cursor-grab active:cursor-grabbing items-center gap-2 rounded-md px-1.5 py-1.5 text-xs select-none transition-all ${
                      isFocusedItem ? "ring-2 ring-[var(--accent)] shadow-[0_0_10px_var(--accent)]/30 " : ""
                    }${
                      isSelected
                        ? "bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] text-[var(--accent)] font-medium shadow-sm"
                        : "hover:bg-[var(--panel-3)] text-[var(--text)]"
                    }`}
                    title={trf("{0} ({1} трек.) — клик: выбрать, Shift+клик: блок, Ctrl+клик: добавить (+), перетащите курсором", it.value, it.count)}
                  >
                    <span className="h-2 w-2 flex-none rounded-sm" style={{ background: gradFor(it.value) }} />
                    <span className="min-w-0 flex-1 truncate" title={it.value}>
                      {col.facet === "folder" ? getFolderDisplayName(it.value) : it.value}
                    </span>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onToggleFilter(col.facet as FacetKind, it.value, true);
                      }}
                      title={isSelected ? tr("Убрать из фильтра") : tr("Добавить к текущему фильтру (Ctrl+клик)")}
                      className={`flex h-5 w-5 flex-none items-center justify-center rounded text-xs font-bold transition-opacity ${
                        isSelected
                          ? "opacity-100 text-[var(--accent)] hover:bg-[var(--accent)]/20 hover:text-white"
                          : "opacity-0 group-hover:opacity-100 text-[var(--text-faint)] hover:bg-[var(--accent)] hover:text-black"
                      }`}
                    >
                      {isSelected ? <CheckIcon className="h-3 w-3" /> : "+"}
                    </button>
                    <span className="flex-none font-mono text-xs font-semibold text-[var(--text-dim)] tabular-nums">{it.count}</span>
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
