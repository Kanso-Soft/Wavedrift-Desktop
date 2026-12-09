import { memo, useMemo, useState, useEffect, useRef, useCallback, forwardRef } from "react";
import { VirtuosoGrid, type VirtuosoGridHandle } from "react-virtuoso";
import { listen } from "@tauri-apps/api/event";
import { player } from "../api";
import type { PlaylistTab } from "../App";
import type { FacetFilter, FacetKind, FacetValue, Track } from "../types";
import { LazyArt } from "./LazyArt";
import { LyricsView } from "./LyricsView";
import { fmtTime, getNextGridTileSize, getFolderDisplayName, getParentFolderPath } from "../lib/visual";
import { prewarmItemsArt } from "../lib/artCache";
import { useAppendOnlyStream } from "../hooks/useAppendOnlyStream";
import { compareAlbumTracks, findAlbum, getEffectiveTrackNo, groupAlbums, groupFacetItems, matchesFilters, sortAlbums, stringCollator, type AlbumItem, type AlbumSort } from "../lib/albums";
import { useFavorites } from "../lib/favorites";
import { useDragDrop } from "../context/DragContext";
import { getFacetPlural } from "./FacetColumn";
import { matchesSearchTokens } from "../lib/normalize";
import { tr, trf, useLanguage } from "../lib/i18n";
import { appStorage } from "../lib/appStorage";


const albumGridComponents = {
  List: forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ style, children, className, ...props }, ref) => (
    <div
      ref={ref}
      {...props}
      className={className}
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fill, minmax(var(--showcase-tile-size, 160px), 1fr))",
        gap: "16px",
        padding: "16px",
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
};

const entityGridComponents = {
  List: forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ style, children, className, ...props }, ref) => (
    <div
      ref={ref}
      {...props}
      className={className}
      style={{
        display: "grid",
        gridTemplateColumns: "repeat(auto-fill, minmax(var(--showcase-tile-size, 150px), 1fr))",
        gap: "12px",
        padding: "16px",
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
};

export type ShowcaseEntity = "album" | "artist" | "albumArtist" | "genre" | "folder" | "year";

export function EntityIcon({ entity, className = "h-3.5 w-3.5 flex-none" }: { entity: ShowcaseEntity | string; className?: string }) {
  useLanguage();
  switch (entity) {
    case "album":
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="10" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      );
    case "artist":
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2" />
          <circle cx="12" cy="7" r="4" />
        </svg>
      );
    case "albumArtist":
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    case "genre":
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" />
          <line x1="7" y1="7" x2="7.01" y2="7" />
        </svg>
      );
    case "folder":
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
        </svg>
      );
    case "year":
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="4" width="18" height="18" rx="2" ry="2" />
          <line x1="16" y1="2" x2="16" y2="6" />
          <line x1="8" y1="2" x2="8" y2="6" />
          <line x1="3" y1="10" x2="21" y2="10" />
        </svg>
      );
    default:
      return (
        <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 18V5l12-2v13" />
          <circle cx="6" cy="18" r="3" />
          <circle cx="18" cy="16" r="3" />
        </svg>
      );
  }
}

function FilterStatusBadge({ active }: { active: boolean }) {
  useLanguage();
  return active ? (
    <span className="inline-flex items-center gap-1 font-bold text-[12.5px] text-[#0b0f19]">
      <svg className="h-3 w-3 stroke-current stroke-[3] fill-none flex-none" viewBox="0 0 24 24">
        <polyline points="20 6 9 17 4 12" />
      </svg>
      <span>{tr("В фильтре")}</span>
    </span>
  ) : (
    <svg className="h-3.5 w-3.5 stroke-current stroke-[2] fill-none flex-none" viewBox="0 0 24 24">
      <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
    </svg>
  );
}

export type EntitySort = "name_asc" | "name_desc" | "count_desc" | "count_asc" | "year_desc" | "year_asc";

export const ENTITY_TABS: { key: ShowcaseEntity; label: string }[] = [
  { key: "album", label: "Альбомы" },
  { key: "artist", label: "Исполнители" },
  { key: "albumArtist", label: "Исполнители альбома" },
  { key: "genre", label: "Жанры" },
  { key: "folder", label: "Папки" },
  { key: "year", label: "Годы" },
];

interface Props {
  isScanning?: boolean;
  currentTrack: Track | null;
  tracks: Track[];
  folders: string[];
  folderStats?: Record<string, { track_count: number; total_bytes: number }>;
  activeTab: PlaylistTab;
  tabs: PlaylistTab[];
  dragOverTabId?: string | null;
  isDragOverNewTab?: boolean;
  isDraggingFiles?: boolean;
  onSelectTab: (tabId: string) => void;
  onAddTab: () => void;
  onClearTab: (tabId: string) => void;
  onRemoveDuplicates?: (tabId: string) => void;
  onTabContextMenu?: (e: React.MouseEvent, tab: PlaylistTab) => void;
  onCloseTab: (tabId: string) => void;
  displayedTracks: Track[];
  selectedTrackId?: number | null;
  onSelectTrack?: (id: number | null) => void;
  onPlayTrack: (t: Track, context?: Track[]) => void;
  /** Used for album/entity detail-panel plays — those lists aren't backed
   * by any real playlist tab (unlike onPlayTrack's "playlist" sidebar mode,
   * which plays the actually-selected tab's own tracks), so they always
   * snapshot into the dedicated Library-selection-playing tab regardless
   * of which tab was active before. Falls back to onPlayTrack if not given. */
  onPlayEphemeral?: (t: Track, context: Track[]) => void;
  onPlayAlbum: (album: AlbumItem) => void;
  onFilterAlbum: (album: string, artist?: string) => void;
  onTrackContextMenu: (t: Track, e: React.MouseEvent, selectedIds?: number[]) => void;
  onFacetContextMenu?: (kind: FacetKind, value: string, e: React.MouseEvent, selectedValues?: string[]) => void;
  isPlaying: boolean;
  onSelectFolder?: (folder: string | null) => void;
  selectedFolder?: string | null;
  expandedAlbumKey?: string | null;
  onExpandedAlbumChange?: (key: string | null, albumItem?: AlbumItem) => void;
  activeFilters?: FacetFilter[];
  onClearFilters?: () => void;
  onRemoveFilter?: (kind: FacetKind, value: string) => void;
  search?: string;
  onSearchChange?: (val: string) => void;
  // Entity tab switcher
  showcaseEntity?: ShowcaseEntity;
  onEntityChange?: (entity: ShowcaseEntity) => void;
  onEntityFilterClick?: (kind: FacetKind, value: string) => void;
  onEntityPlayClick?: (kind: FacetKind, value: string) => void;
  smartFilterUx?: boolean;
  onEnqueueAlbum?: (album: AlbumItem) => void;
  returnPlaylistName?: string | null;
  onReturnToPlaylist?: () => void;
}

function fmtDurationLong(ms: number): string {
  if (!ms || ms <= 0) return tr("0 мин");
  const totalSec = Math.floor(ms / 1000);
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  if (hours > 0) {
    return trf("{0} ч {1} мин", hours, mins);
  }
  return trf("{0} мин", mins);
}

export const ShowcaseView = memo(function ShowcaseView({
  isScanning = false,
  currentTrack,
  tracks,
  folders,
  folderStats,
  activeTab,
  tabs,
  dragOverTabId,
  isDragOverNewTab,
  isDraggingFiles,
  onSelectTab,
  onAddTab,
  onClearTab,
  onRemoveDuplicates,
  onTabContextMenu,
  onCloseTab,
  displayedTracks,
  selectedTrackId,
  onSelectTrack,
  onPlayTrack,
  onPlayEphemeral,
  onPlayAlbum,
  onFilterAlbum,
  onTrackContextMenu,
  onFacetContextMenu,
  isPlaying,
  onSelectFolder,
  selectedFolder,
  expandedAlbumKey: propExpandedAlbumKey,
  onExpandedAlbumChange,
  activeFilters,
  onClearFilters,
  onRemoveFilter,
  search: propSearch,
  onSearchChange,
  showcaseEntity: propEntity,
  onEntityChange,
  onEntityFilterClick,
  onEntityPlayClick,
  smartFilterUx = false,
  onEnqueueAlbum,
  returnPlaylistName,
  onReturnToPlaylist,
}: Props) {
  useLanguage();
  const playEphemeral = onPlayEphemeral ?? onPlayTrack;
  const activeEntity = propEntity || "album";
  const { isFavoriteAlbum, toggleAlbum: toggleFavoriteAlbum } = useFavorites();
  const [internalAlbumSearch, setInternalAlbumSearch] = useState("");
  const albumSearch = propSearch !== undefined ? propSearch : internalAlbumSearch;
  const setAlbumSearch = useCallback(
    (val: string) => {
      setInternalAlbumSearch(val);
      onSearchChange?.(val);
    },
    [onSearchChange],
  );
  const [sortBy, setSortBy] = useState<AlbumSort>("artist");
  const [entitySortBy, setEntitySortBy] = useState<EntitySort>("name_asc");
  const [folderDisplayMode, setFolderDisplayMode] = useState<"name" | "full">(() => {
    try {
      const saved = appStorage.getItem("wavedrift.showcase.folderDisplayMode");
      if (saved === "name" || saved === "full") return saved;
    } catch {}
    return "name";
  });

  useEffect(() => {
    try {
      appStorage.setItem("wavedrift.showcase.folderDisplayMode", folderDisplayMode);
    } catch {}
  }, [folderDisplayMode]);
  const [playlistSearch, setPlaylistSearch] = useState("");
  const [internalExpandedAlbumKey, setInternalExpandedAlbumKey] = useState<string | null>(null);
  const expandedAlbumKey = propExpandedAlbumKey !== undefined ? propExpandedAlbumKey : internalExpandedAlbumKey;
  const setExpandedAlbumKey = useCallback(
    (key: string | null, item?: AlbumItem) => {
      setInternalExpandedAlbumKey(key);
      onExpandedAlbumChange?.(key, item);
    },
    [onExpandedAlbumChange],
  );
  const [expandedEntity, setExpandedEntity] = useState<{
    kind: ShowcaseEntity;
    value: string;
    label: string;
    sampleTrackId?: number;
    hasArt?: boolean;
    count?: number;
    icon?: string;
  } | null>(null);
  const [entityTrackSearch, setEntityTrackSearch] = useState("");

  const [rightSidebarMode, setRightSidebarMode] = useState<"album" | "entity" | "playlist">("playlist");
  const [sourcesExpanded, setSourcesExpanded] = useState(false);
  const [albumTrackSearch, setAlbumTrackSearch] = useState("");
  const [sidebarSelectedIds, setSidebarSelectedIds] = useState<Set<number>>(new Set());
  const sidebarAnchorRef = useRef<number | null>(null);

  const { startDrag, hoveredTabId, isNewTabHovered, isTableHovered } = useDragDrop();
  const [gridSelectedKeys, setGridSelectedKeys] = useState<Set<string>>(new Set());
  const gridAnchorIndexRef = useRef<number | null>(null);

  useEffect(() => {
    setGridSelectedKeys(new Set());
    gridAnchorIndexRef.current = null;
  }, [activeEntity, albumSearch, selectedFolder, activeFilters]);

  const albumGridRef = useRef<VirtuosoGridHandle>(null);
  const entityGridRef = useRef<VirtuosoGridHandle>(null);
  const gridContainerRef = useRef<HTMLDivElement>(null);
  const sidebarContainerRef = useRef<HTMLDivElement>(null);
  const [gridFocusedIndex, setGridFocusedIndex] = useState<number>(-1);
  const [focusSection, setFocusSection] = useState<"grid" | "sidebar">("grid");

  const [showcaseTileSize, setShowcaseTileSize] = useState<number>(() => {
    try {
      const saved = appStorage.getItem("wavedrift_showcase_tile_size");
      if (saved) {
        const val = Number(saved);
        if (!isNaN(val) && val >= 90 && val <= 320) return val;
      }
    } catch {}
    return 160;
  });

  useEffect(() => {
    try {
      appStorage.setItem("wavedrift_showcase_tile_size", String(showcaseTileSize));
    } catch {}
  }, [showcaseTileSize]);

  const [showcaseLyricsOpen, setShowcaseLyricsOpen] = useState(false);
  const [showcasePositionMs, setShowcasePositionMs] = useState(0);

  useEffect(() => {
    let active = true;
    player.snapshot().then((s) => {
      if (active) setShowcasePositionMs(s.position_ms);
    });
    const unlistenProgress = listen<{ position_ms: number }>("player:progress", (e) => {
      if (active) setShowcasePositionMs(e.payload.position_ms);
    });
    return () => {
      active = false;
      unlistenProgress.then((u) => u());
    };
  }, []);

  // Ctrl + MouseWheel tile zoom: Only attaches non-passive listener when Ctrl is physically pressed
  // This keeps all standard scrolling 100% passive & threaded in Chromium compositor for 144+ FPS.
  const lastWheelTimeRef = useRef(0);
  useEffect(() => {
    const el = gridContainerRef.current;
    if (!el) return;

    let isListening = false;

    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        const now = performance.now();
        if (now - lastWheelTimeRef.current < 60) return;
        lastWheelTimeRef.current = now;

        const dir = e.deltaY < 0 ? "in" : "out";
        const width = (gridContainerRef.current?.clientWidth ?? 1200) - 32;
        setShowcaseTileSize((prev) => getNextGridTileSize(prev, width, dir, 90, 320, 16));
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
  }, [activeEntity]);

  useEffect(() => {
    setExpandedEntity(null);
    setExpandedAlbumKey(null);
    setSidebarSelectedIds(new Set());
    sidebarAnchorRef.current = null;
    setRightSidebarMode("playlist");
    if (activeEntity === "year") {
      setEntitySortBy("year_desc");
    } else {
      setEntitySortBy("name_asc");
    }
  }, [activeEntity, setExpandedAlbumKey]);

  useEffect(() => {
    if (propExpandedAlbumKey) {
      setRightSidebarMode("album");
    }
  }, [propExpandedAlbumKey]);

  // Filtered slice of tracks matching Studio active filters + Showcase selected folder
  const filteredTracks = useMemo(() => {
    let result = tracks;
    if (activeFilters && activeFilters.length > 0) {
      result = result.filter((t) => matchesFilters(t, activeFilters));
    }
    if (selectedFolder) {
      const normFolder = selectedFolder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
      result = result.filter((t) => {
        const tf = (t.folder || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        return tf === normFolder || tf.startsWith(normFolder + "/");
      });
    }
    return result;
  }, [tracks, activeFilters, selectedFolder]);

  // Facet items for non-album entities (artists, genres, folders, years) —
  // grouped in-memory directly from `filteredTracks` so that any filter from Studio
  // (e.g. genre or folder or artist) immediately and accurately filters all tabs in Showcase.
  const facetItems = useMemo(() => {
    if (activeEntity === "album") return [];
    return groupFacetItems(filteredTracks, activeEntity as FacetKind);
  }, [activeEntity, filteredTracks]);

  const sortedFacetItems = useMemo(() => {
    let list = facetItems;
    if (albumSearch.trim()) {
      const q = albumSearch.toLowerCase();
      list = list.filter((item) => {
        if (activeEntity === "folder" && folderDisplayMode === "name") {
          return (
            item.value.toLowerCase().includes(q) ||
            getFolderDisplayName(item.value).toLowerCase().includes(q)
          );
        }
        return item.value.toLowerCase().includes(q);
      });
    }
    return [...list].sort((a, b) => {
      if (entitySortBy === "name_asc") {
        const valA = activeEntity === "folder" && folderDisplayMode === "name" ? getFolderDisplayName(a.value) : a.value;
        const valB = activeEntity === "folder" && folderDisplayMode === "name" ? getFolderDisplayName(b.value) : b.value;
        return stringCollator.compare(valA, valB);
      }
      if (entitySortBy === "name_desc") {
        const valA = activeEntity === "folder" && folderDisplayMode === "name" ? getFolderDisplayName(a.value) : a.value;
        const valB = activeEntity === "folder" && folderDisplayMode === "name" ? getFolderDisplayName(b.value) : b.value;
        return stringCollator.compare(valB, valA);
      }
      if (entitySortBy === "count_desc") {
        return b.count - a.count;
      }
      if (entitySortBy === "count_asc") {
        return a.count - b.count;
      }
      if (entitySortBy === "year_desc") {
        return (Number(b.value) || 0) - (Number(a.value) || 0);
      }
      if (entitySortBy === "year_asc") {
        return (Number(a.value) || 0) - (Number(b.value) || 0);
      }
      return 0;
    });
  }, [facetItems, albumSearch, entitySortBy, activeEntity, folderDisplayMode]);

  const { displayedData: filteredFacetItems } = useAppendOnlyStream(sortedFacetItems, {
    getKey: (item) => item.value,
    isStreaming: isScanning,
    resetKey: `${activeEntity}:${albumSearch}:${entitySortBy}:${folderDisplayMode}:${activeFilters?.length}:${selectedFolder}`,
  });

  const allAlbums = useMemo(() => groupAlbums(filteredTracks), [filteredTracks]);

  // Filter & sort albums
  const sortedAlbums = useMemo(() => {
    let list = allAlbums;
    if (albumSearch.trim()) {
      list = list.filter(
        (a) =>
          matchesSearchTokens(a.name, albumSearch) ||
          matchesSearchTokens(a.artist, albumSearch) ||
          (a.searchTokens ? matchesSearchTokens(a.searchTokens, albumSearch) : false),
      );
    }
    return sortAlbums(list, sortBy);
  }, [allAlbums, albumSearch, sortBy]);

  const { displayedData: displayedAlbums } = useAppendOnlyStream(sortedAlbums, {
    getKey: (a) => a.key,
    isStreaming: isScanning,
    resetKey: `${albumSearch}:${sortBy}:${activeFilters?.length}:${selectedFolder}`,
  });

  // Idle ahead-of-time pre-warming for cover art
  useEffect(() => {
    if (activeEntity === "album" && displayedAlbums.length > 0) {
      prewarmItemsArt(displayedAlbums.slice(0, 80));
    } else if (activeEntity !== "album" && filteredFacetItems.length > 0) {
      prewarmItemsArt(filteredFacetItems.slice(0, 80));
    }
  }, [activeEntity, displayedAlbums, filteredFacetItems]);

  // Currently expanded album details & tracks
  const expandedAlbum = useMemo(() => {
    if (!expandedAlbumKey) return null;
    const exact =
      findAlbum(allAlbums, expandedAlbumKey) ||
      allAlbums.find((a) => a.key.toLowerCase() === expandedAlbumKey.toLowerCase());
    if (exact) return exact;

    const parts = expandedAlbumKey.split(":::");
    const targetAlb = parts[0]?.trim().toLowerCase();
    const targetSecond = parts[1]?.trim().toLowerCase();

    if (targetAlb) {
      if (targetSecond) {
        // First check if targetSecond matches the album's folder suffix
        const byFolder = allAlbums.find((a) => {
          const aFolder = (a.key.split(":::")[1] || "").toLowerCase();
          return (
            a.name.toLowerCase() === targetAlb &&
            (aFolder === targetSecond || aFolder.endsWith("/" + targetSecond))
          );
        });
        if (byFolder) return byFolder;

        // Then check if targetSecond matches artist
        if (!targetSecond.startsWith("folder:")) {
          const byNameAndArt = allAlbums.find(
            (a) =>
              a.name.toLowerCase() === targetAlb &&
              a.artist.toLowerCase() === targetSecond,
          );
          if (byNameAndArt) return byNameAndArt;
        }
      }
      return allAlbums.find((a) => a.name.toLowerCase() === targetAlb) || null;
    }
    return null;
  }, [expandedAlbumKey, allAlbums]);

  const expandedAlbumTracks = useMemo(() => {
    if (!expandedAlbum) return [];
    const idSet = new Set(expandedAlbum.trackIds);
    const matched = tracks.filter((t) => idSet.has(t.id));
    return matched.sort(compareAlbumTracks);
  }, [expandedAlbum, tracks]);

  const expandedAlbumTotalDurationMs = useMemo(() => {
    return expandedAlbumTracks.reduce((acc, t) => acc + (t.duration_ms || 0), 0);
  }, [expandedAlbumTracks]);

  // Search within expanded album tracks, shown in the sidebar's album view
  const filteredAlbumTracks = useMemo(() => {
    if (!albumTrackSearch.trim()) return expandedAlbumTracks;
    const q = albumTrackSearch.toLowerCase();
    return expandedAlbumTracks.filter(
      (t) => t.title.toLowerCase().includes(q) || t.artist.toLowerCase().includes(q),
    );
  }, [expandedAlbumTracks, albumTrackSearch]);

  // Tracks for expanded non-album entity (folder, artist, genre, year)
  const expandedEntityTracks = useMemo(() => {
    if (!expandedEntity) return [];
    const { kind, value } = expandedEntity;
    const valLower = value.trim().toLowerCase();
    const matched = filteredTracks.filter((t) => {
      if (kind === "folder") {
        const normVal = value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        const normTrack = (t.folder || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        return normTrack === normVal || normTrack.startsWith(normVal + "/");
      }
      if (kind === "artist") {
        return (t.artist || "").trim().toLowerCase() === valLower;
      }
      if (kind === "albumArtist") {
        const trackArt = (t.album_artist || t.artist || "").trim().toLowerCase();
        return trackArt === valLower;
      }
      if (kind === "genre") {
        return (t.genre || "").trim().toLowerCase() === valLower;
      }
      if (kind === "year") {
        return String(t.year) === String(value);
      }
      return false;
    });
    return matched.sort((a, b) => {
      const albCmp = stringCollator.compare(a.album || "", b.album || "");
      if (albCmp !== 0) return albCmp;
      return compareAlbumTracks(a, b);
    });
  }, [expandedEntity, filteredTracks]);

  const expandedEntityTotalDurationMs = useMemo(() => {
    return expandedEntityTracks.reduce((acc, t) => acc + (t.duration_ms || 0), 0);
  }, [expandedEntityTracks]);

  const filteredEntityTracks = useMemo(() => {
    if (!entityTrackSearch.trim()) return expandedEntityTracks;
    return expandedEntityTracks.filter(
      (t) =>
        matchesSearchTokens(t.title, entityTrackSearch) ||
        matchesSearchTokens(t.artist, entityTrackSearch) ||
        matchesSearchTokens(t.album || "", entityTrackSearch),
    );
  }, [expandedEntityTracks, entityTrackSearch]);

  // Filtered playlist tracks
  const filteredPlaylistTracks = useMemo(() => {
    if (!playlistSearch.trim()) return displayedTracks;
    return displayedTracks.filter(
      (t) =>
        matchesSearchTokens(t.title, playlistSearch) ||
        matchesSearchTokens(t.artist, playlistSearch) ||
        matchesSearchTokens(t.album || "", playlistSearch),
    );
  }, [displayedTracks, playlistSearch]);

  // Dynamic track number column widths for sidebar lists
  const albumTrackNoWidth = useMemo(() => {
    let maxDigits = 2;
    for (const t of filteredAlbumTracks) {
      const no = getEffectiveTrackNo(t);
      if (no != null) {
        const len = String(no).length;
        if (len > maxDigits) maxDigits = len;
      }
    }
    return Math.min(68, Math.max(20, 8 + maxDigits * 7));
  }, [filteredAlbumTracks]);

  const entityTrackNoWidth = useMemo(() => {
    const maxDigits = Math.max(2, String(filteredEntityTracks.length).length);
    return Math.min(56, Math.max(20, 8 + maxDigits * 7));
  }, [filteredEntityTracks.length]);

  const playlistTrackNoWidth = useMemo(() => {
    const maxDigits = Math.max(2, String(filteredPlaylistTracks.length).length);
    return Math.min(56, Math.max(20, 8 + maxDigits * 7));
  }, [filteredPlaylistTracks.length]);

  // Toggle album expansion — detail renders in the right sidebar
  const toggleAlbum = useCallback((albItem: AlbumItem, e?: React.MouseEvent) => {
    const isTarget = expandedAlbumKey === albItem.key || (expandedAlbum != null && expandedAlbum.key === albItem.key);
    if (isTarget) {
      if (e && e.detail >= 2) return;
      setExpandedAlbumKey(null);
      setSidebarSelectedIds(new Set());
      sidebarAnchorRef.current = null;
    } else {
      setExpandedAlbumKey(albItem.key, albItem);
      setSidebarSelectedIds(new Set());
      sidebarAnchorRef.current = null;
      setRightSidebarMode("album");
      setAlbumTrackSearch("");
    }
  }, [expandedAlbum, expandedAlbumKey, setExpandedAlbumKey]);

  const handleAlbumCardClick = useCallback((e: React.MouseEvent, alb: AlbumItem, index: number) => {
    setGridFocusedIndex(index);
    setFocusSection("grid");
    if (e.shiftKey) {
      const anchor = gridAnchorIndexRef.current ?? index;
      const start = Math.min(anchor, index);
      const end = Math.max(anchor, index);
      const rangeKeys = displayedAlbums.slice(start, end + 1).map((a) => a.key);
      if (e.ctrlKey || e.metaKey) {
        setGridSelectedKeys((prev) => {
          const next = new Set(prev);
          rangeKeys.forEach((k) => next.add(k));
          return next;
        });
      } else {
        setGridSelectedKeys(new Set(rangeKeys));
      }
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setGridSelectedKeys((prev) => {
        const next = new Set(prev);
        if (next.has(alb.key)) next.delete(alb.key);
        else next.add(alb.key);
        return next;
      });
      gridAnchorIndexRef.current = index;
      return;
    }
    setGridSelectedKeys(new Set([alb.key]));
    gridAnchorIndexRef.current = index;
    toggleAlbum(alb, e);
  }, [displayedAlbums, toggleAlbum]);

  const handleEntityCardClick = useCallback((e: React.MouseEvent, item: FacetValue, index: number, displayName: string) => {
    setGridFocusedIndex(index);
    setFocusSection("grid");
    if (e.shiftKey) {
      const anchor = gridAnchorIndexRef.current ?? index;
      const start = Math.min(anchor, index);
      const end = Math.max(anchor, index);
      const rangeKeys = filteredFacetItems.slice(start, end + 1).map((x) => x.value);
      if (e.ctrlKey || e.metaKey) {
        setGridSelectedKeys((prev) => {
          const next = new Set(prev);
          rangeKeys.forEach((k) => next.add(k));
          return next;
        });
      } else {
        setGridSelectedKeys(new Set(rangeKeys));
      }
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setGridSelectedKeys((prev) => {
        const next = new Set(prev);
        if (next.has(item.value)) next.delete(item.value);
        else next.add(item.value);
        return next;
      });
      gridAnchorIndexRef.current = index;
      return;
    }
    setGridSelectedKeys(new Set([item.value]));
    gridAnchorIndexRef.current = index;

    const isExpanded = expandedEntity?.kind === activeEntity && expandedEntity?.value === item.value;
    if (isExpanded) {
      if (e.detail >= 2) return;
      setExpandedEntity(null);
      setSidebarSelectedIds(new Set());
      sidebarAnchorRef.current = null;
      setRightSidebarMode("playlist");
    } else {
      setExpandedEntity({
        kind: activeEntity,
        value: item.value,
        label: displayName,
        sampleTrackId: item.sample_track_id,
        hasArt: item.has_art,
        count: item.count,
      });
      setSidebarSelectedIds(new Set());
      sidebarAnchorRef.current = null;
      setRightSidebarMode("entity");
      setEntityTrackSearch("");
    }
  }, [activeEntity, expandedEntity, filteredFacetItems]);

  const getGridColsPerRow = useCallback(() => {
    if (!gridContainerRef.current) return 4;
    const availableWidth = gridContainerRef.current.clientWidth - 32;
    if (activeEntity === "album") {
      return Math.max(1, Math.floor((availableWidth + 16) / (160 + 16)));
    } else {
      return Math.max(1, Math.floor((availableWidth + 12) / (150 + 12)));
    }
  }, [activeEntity]);

  const scrollGridToIndex = useCallback((index: number) => {
    if (activeEntity === "album") {
      albumGridRef.current?.scrollToIndex({ index });
    } else {
      entityGridRef.current?.scrollToIndex({ index });
    }
  }, [activeEntity]);

  const scrollSidebarTrackIntoView = useCallback((trackId: number) => {
    const el = sidebarContainerRef.current?.querySelector(`[data-sidebar-track-id="${trackId}"]`);
    el?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, []);

  // Keyboard navigation across albums/entities grid and sidebar tracks
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const activeTag = (document.activeElement?.tagName || "").toLowerCase();
      if (activeTag === "input" || activeTag === "textarea") {
        if (e.key === "Escape") {
          (document.activeElement as HTMLElement).blur();
        }
        return;
      }

      if (e.key === "Escape") {
        if (sidebarSelectedIds.size > 0) {
          setSidebarSelectedIds(new Set());
          sidebarAnchorRef.current = null;
          onSelectTrack?.(null);
        } else if (gridSelectedKeys.size > 0) {
          setGridSelectedKeys(new Set());
          gridAnchorIndexRef.current = null;
        } else if (expandedAlbumKey) {
          setExpandedAlbumKey(null);
          setFocusSection("grid");
        } else if (expandedEntity) {
          setExpandedEntity(null);
          setFocusSection("grid");
        } else if (albumSearch) {
          setAlbumSearch("");
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && (e.key === "a" || e.key === "A" || e.key === "ф" || e.key === "Ф")) {
        if (focusSection === "grid") {
          e.preventDefault();
          if (activeEntity === "album") {
            setGridSelectedKeys(new Set(displayedAlbums.map((a) => a.key)));
          } else {
            setGridSelectedKeys(new Set(filteredFacetItems.map((x) => x.value)));
          }
          return;
        }
        if (expandedAlbumKey && rightSidebarMode === "album" && expandedAlbumTracks.length > 0) {
          e.preventDefault();
          setSidebarSelectedIds(new Set(expandedAlbumTracks.map((x) => x.id)));
        } else if (expandedEntity && rightSidebarMode === "entity" && expandedEntityTracks.length > 0) {
          e.preventDefault();
          setSidebarSelectedIds(new Set(expandedEntityTracks.map((x) => x.id)));
        } else if (rightSidebarMode === "playlist" && displayedTracks.length > 0) {
          e.preventDefault();
          setSidebarSelectedIds(new Set(displayedTracks.map((x) => x.id)));
        }
        return;
      }

      const currentSidebarTracks =
        rightSidebarMode === "album"
          ? filteredAlbumTracks
          : rightSidebarMode === "entity"
          ? filteredEntityTracks
          : filteredPlaylistTracks;

      if (e.key === "Tab") {
        if (currentSidebarTracks.length > 0) {
          e.preventDefault();
          setFocusSection((prev) => (prev === "grid" ? "sidebar" : "grid"));
          return;
        }
      }

      // 1. SIDEBAR TRACK NAVIGATION
      if (focusSection === "sidebar" && currentSidebarTracks.length > 0) {
        const curTrackIdx = currentSidebarTracks.findIndex((t) => sidebarSelectedIds.has(t.id));

        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          let nextIdx = e.key === "ArrowDown" ? curTrackIdx + 1 : curTrackIdx - 1;
          if (curTrackIdx === -1) nextIdx = e.key === "ArrowDown" ? 0 : currentSidebarTracks.length - 1;
          nextIdx = Math.max(0, Math.min(currentSidebarTracks.length - 1, nextIdx));
          const nextTrack = currentSidebarTracks[nextIdx];
          if (!nextTrack) return;

          if (e.shiftKey) {
            const anchor = sidebarAnchorRef.current ?? (curTrackIdx !== -1 ? curTrackIdx : 0);
            const start = Math.min(anchor, nextIdx);
            const end = Math.max(anchor, nextIdx);
            const rangeIds = currentSidebarTracks.slice(start, end + 1).map((x) => x.id);
            setSidebarSelectedIds(new Set(rangeIds));
          } else {
            setSidebarSelectedIds(new Set([nextTrack.id]));
            sidebarAnchorRef.current = nextIdx;
          }
          scrollSidebarTrackIntoView(nextTrack.id);
          return;
        } else if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
          e.preventDefault();
          const targetIdx = curTrackIdx !== -1 ? curTrackIdx : 0;
          const trackToPlay = currentSidebarTracks[targetIdx];
          if (trackToPlay) {
            const context =
              rightSidebarMode === "album"
                ? expandedAlbumTracks
                : rightSidebarMode === "entity"
                ? expandedEntityTracks
                : displayedTracks;
            playEphemeral(trackToPlay, context);
          }
          return;
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          setFocusSection("grid");
          return;
        }
      }

      // 2. GRID CARDS NAVIGATION
      const gridTotal = activeEntity === "album" ? displayedAlbums.length : filteredFacetItems.length;
      if (gridTotal === 0) return;

      const colsPerRow = getGridColsPerRow();

      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusSection("grid");
        let next = gridFocusedIndex === -1 ? 0 : gridFocusedIndex + colsPerRow;
        if (next >= gridTotal) next = gridTotal - 1;
        setGridFocusedIndex(next);
        scrollGridToIndex(next);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusSection("grid");
        let next = gridFocusedIndex === -1 ? 0 : gridFocusedIndex - colsPerRow;
        if (next < 0) next = 0;
        setGridFocusedIndex(next);
        scrollGridToIndex(next);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setFocusSection("grid");
        let next = gridFocusedIndex === -1 ? 0 : gridFocusedIndex + 1;
        if (next >= gridTotal) {
          if ((expandedAlbumKey || expandedEntity) && currentSidebarTracks.length > 0) {
            setFocusSection("sidebar");
            if (sidebarSelectedIds.size === 0) {
              setSidebarSelectedIds(new Set([currentSidebarTracks[0].id]));
              sidebarAnchorRef.current = 0;
              scrollSidebarTrackIntoView(currentSidebarTracks[0].id);
            }
            return;
          }
          next = gridTotal - 1;
        }
        setGridFocusedIndex(next);
        scrollGridToIndex(next);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setFocusSection("grid");
        let next = gridFocusedIndex === -1 ? 0 : gridFocusedIndex - 1;
        if (next < 0) next = 0;
        setGridFocusedIndex(next);
        scrollGridToIndex(next);
      } else if (e.key === "Home") {
        e.preventDefault();
        setFocusSection("grid");
        setGridFocusedIndex(0);
        scrollGridToIndex(0);
      } else if (e.key === "End") {
        e.preventDefault();
        setFocusSection("grid");
        setGridFocusedIndex(gridTotal - 1);
        scrollGridToIndex(gridTotal - 1);
      } else if (e.key === "PageDown") {
        e.preventDefault();
        setFocusSection("grid");
        let next = (gridFocusedIndex === -1 ? 0 : gridFocusedIndex) + colsPerRow * 4;
        if (next >= gridTotal) next = gridTotal - 1;
        setGridFocusedIndex(next);
        scrollGridToIndex(next);
      } else if (e.key === "PageUp") {
        e.preventDefault();
        setFocusSection("grid");
        let next = (gridFocusedIndex === -1 ? 0 : gridFocusedIndex) - colsPerRow * 4;
        if (next < 0) next = 0;
        setGridFocusedIndex(next);
        scrollGridToIndex(next);
      } else if (e.key === "Enter") {
        e.preventDefault();
        const idx = gridFocusedIndex !== -1 ? gridFocusedIndex : 0;
        if (activeEntity === "album") {
          const alb = displayedAlbums[idx];
          if (alb) {
            const isExpanded = expandedAlbumKey === alb.key || (expandedAlbum != null && expandedAlbum.key === alb.key);
            if (!isExpanded) {
              toggleAlbum(alb);
            } else {
              onPlayAlbum(alb);
            }
          }
        } else {
          const item = filteredFacetItems[idx];
          if (item) {
            const isExpanded = expandedEntity?.kind === activeEntity && expandedEntity?.value === item.value;
            const isFolderShort = activeEntity === "folder" && folderDisplayMode === "name";
            const itemLabel = isFolderShort ? getFolderDisplayName(item.value) : item.value;
            if (!isExpanded) {
              setExpandedEntity({
                kind: activeEntity,
                value: item.value,
                label: itemLabel,
                sampleTrackId: item.sample_track_id,
                hasArt: item.has_art,
                count: item.count,
              });
              setSidebarSelectedIds(new Set());
              sidebarAnchorRef.current = null;
              setRightSidebarMode("entity");
              setEntityTrackSearch("");
            } else {
              onEntityPlayClick?.(activeEntity as FacetKind, item.value);
            }
          }
        }
      } else if (e.key === " " || e.key === "Spacebar") {
        e.preventDefault();
        const idx = gridFocusedIndex !== -1 ? gridFocusedIndex : 0;
        if (activeEntity === "album") {
          const alb = displayedAlbums[idx];
          if (alb) {
            setExpandedAlbumKey(alb.key, alb);
            setSidebarSelectedIds(new Set());
            sidebarAnchorRef.current = null;
            setRightSidebarMode("album");
            setAlbumTrackSearch("");
            onPlayAlbum(alb);
          }
        } else {
          const item = filteredFacetItems[idx];
          if (item) {
            const isFolderShort = activeEntity === "folder" && folderDisplayMode === "name";
            const itemLabel = isFolderShort ? getFolderDisplayName(item.value) : item.value;
            setExpandedEntity({
              kind: activeEntity,
              value: item.value,
              label: itemLabel,
              sampleTrackId: item.sample_track_id,
              hasArt: item.has_art,
              count: item.count,
            });
            setSidebarSelectedIds(new Set());
            sidebarAnchorRef.current = null;
            setRightSidebarMode("entity");
            setEntityTrackSearch("");
            onEntityPlayClick?.(activeEntity as FacetKind, item.value);
          }
        }
      }
    };

    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    activeEntity,
    albumSearch,
    displayedAlbums,
    displayedTracks,
    expandedAlbum,
    expandedAlbumKey,
    expandedAlbumTracks,
    expandedEntity,
    expandedEntityTracks,
    filteredAlbumTracks,
    filteredEntityTracks,
    filteredFacetItems,
    filteredPlaylistTracks,
    focusSection,
    folderDisplayMode,
    getGridColsPerRow,
    gridFocusedIndex,
    onEntityPlayClick,
    onPlayAlbum,
    onSelectTrack,
    playEphemeral,
    rightSidebarMode,
    scrollGridToIndex,
    scrollSidebarTrackIntoView,
    setAlbumSearch,
    setExpandedAlbumKey,
    sidebarSelectedIds,
    toggleAlbum,
  ]);

  const handleSidebarTrackClick = (e: React.MouseEvent, t: Track, idx: number, list: Track[]) => {
    setFocusSection("sidebar");
    if (e.shiftKey) {
      const anchor = sidebarAnchorRef.current ?? idx;
      const start = Math.min(anchor, idx);
      const end = Math.max(anchor, idx);
      const rangeIds = list.slice(start, end + 1).map((x) => x.id);
      if (e.ctrlKey || e.metaKey) {
        setSidebarSelectedIds((prev) => {
          const next = new Set(prev);
          rangeIds.forEach((id) => next.add(id));
          return next;
        });
      } else {
        setSidebarSelectedIds(new Set(rangeIds));
      }
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      setSidebarSelectedIds((prev) => {
        const next = new Set(prev);
        if (next.has(t.id)) next.delete(t.id);
        else next.add(t.id);
        return next;
      });
      sidebarAnchorRef.current = idx;
      return;
    }
    setSidebarSelectedIds(new Set([t.id]));
    sidebarAnchorRef.current = idx;
  };

  // Filter toggling & locating handlers for playing track in Showcase
  const handleToggleEntityFilter = useCallback(
    (kind: FacetKind, value?: string) => {
      if (!value) return;
      if (onEntityFilterClick) {
        onEntityFilterClick(kind, value);
      } else if (kind === "album" && onFilterAlbum) {
        onFilterAlbum(value, currentTrack?.artist);
      }
    },
    [onEntityFilterClick, onFilterAlbum, currentTrack?.artist],
  );

  const isEntityFilterActive = useCallback(
    (kind: FacetKind, value?: string) => {
      if (!activeFilters || !value) return false;
      const valLower = value.trim().toLowerCase();
      return activeFilters.some((f) => {
        if (f.kind !== kind) return false;
        if (kind === "folder") {
          const normF = f.value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
          const normVal = valLower.replace(/\\/g, "/").replace(/\/+$/, "");
          return normF === normVal;
        }
        return f.value.trim().toLowerCase() === valLower;
      });
    },
    [activeFilters],
  );

  const handleShowcaseLocate = useCallback(
    (entity: ShowcaseEntity, value?: string) => {
      if (!value) return;
      onEntityChange?.(entity);
      const valLower = value.trim().toLowerCase();
      if (entity === "album") {
        const alb = allAlbums.find(
          (a) => a.name.toLowerCase() === valLower,
        );
        if (alb) {
          setExpandedAlbumKey(alb.key, alb);
          setRightSidebarMode("album");
        }
      } else {
        const item = facetItems.find((f) => {
          if (entity === "folder") {
            const normF = f.value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
            const normVal = valLower.replace(/\\/g, "/").replace(/\/+$/, "");
            return normF === normVal;
          }
          return f.value.trim().toLowerCase() === valLower;
        });
        const isFolderShort = entity === "folder" && folderDisplayMode === "name";
        const itemLabel = isFolderShort ? getFolderDisplayName(value) : value;
        setExpandedEntity({
          kind: entity,
          value: value,
          label: itemLabel,
          count:
            item?.count ??
            tracks.filter((t) => {
              if (entity === "artist") return (t.artist || "").toLowerCase() === valLower;
              if (entity === "albumArtist") return (t.album_artist || t.artist || "").toLowerCase() === valLower;
              if (entity === "genre") return (t.genre || "").toLowerCase() === valLower;
              if (entity === "year") return String(t.year) === value;
              if (entity === "folder") {
                const normVal = valLower.replace(/\\/g, "/").replace(/\/+$/, "");
                const normTrack = (t.folder || "").toLowerCase().replace(/\\/g, "/").replace(/\/+$/, "");
                return normTrack === normVal || normTrack.startsWith(normVal + "/");
              }
              return false;
            }).length,
        });
        setRightSidebarMode("entity");
      }
    },
    [allAlbums, facetItems, folderDisplayMode, onEntityChange, setExpandedAlbumKey, tracks],
  );

  return (
    <div className="flex flex-1 min-h-0 w-full overflow-hidden bg-[#070812]">
      {/* 1. LEFT SIDEBAR: NOW PLAYING, INTERACTIVE METADATA & FILTERS (~288px) */}
      <div className="flex w-64 lg:w-72 flex-none flex-col border-r border-white/5 bg-[var(--panel-2)] p-3.5 overflow-y-auto no-scrollbar select-none">
        {/* Poster Album Art with hover locate button */}
        <div className="relative aspect-square w-full shrink-0 overflow-hidden rounded-2xl bg-[var(--panel-3)] shadow-2xl border-0 group">
          {currentTrack ? (
            <LazyArt
              trackId={currentTrack.id}
              artHash={currentTrack.art_hash}
              hasArt={currentTrack.has_art}
              fallbackLabel={currentTrack.album || currentTrack.title}
              format={currentTrack.codec || (currentTrack.path ? currentTrack.path.split(".").pop() : undefined)}
              className="h-full w-full object-cover object-center transition-transform duration-500 group-hover:scale-105"
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center text-[var(--text-faint)] gap-2 bg-[#090b14]">
              <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="opacity-40">
                <circle cx="12" cy="12" r="10" />
                <polygon points="10 8 16 12 10 16 10 8" />
              </svg>
              <span className="text-[12.5px] font-medium text-zinc-300">{tr("Ничего не играет")}</span>
            </div>
          )}

          {/* Playing glow effect */}
          {isPlaying && (
            <div className="pointer-events-none absolute inset-0 shadow-[inset_0_0_25px_var(--accent-glow),0_0_20px_var(--accent-glow)]" />
          )}

          {/* Quick Actions overlay on cover hover */}
          {currentTrack && (
            <div className="absolute bottom-2 right-2 flex items-center gap-1.5 opacity-0 group-hover:opacity-100 transition-opacity">
              <button
                type="button"
                onClick={() => setShowcaseLyricsOpen(!showcaseLyricsOpen)}
                title={showcaseLyricsOpen ? tr("Скрыть текст песни") : tr("Показать текст песни")}
                className={`flex items-center gap-1.5 rounded-xl backdrop-blur-md px-2.5 py-1.5 text-[12.5px] font-bold border-0 shadow-lg transition-all ${
                  showcaseLyricsOpen
                    ? "bg-[var(--accent)] text-[#0b0f19]"
                    : "bg-black/80 text-white hover:text-[var(--accent)]"
                }`}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-none">
                  <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                  <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                  <line x1="12" y1="19" x2="12" y2="23" />
                  <line x1="8" y1="23" x2="16" y2="23" />
                </svg>
                <span>{tr("Текст")}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  if (activeEntity === "album" && currentTrack.album) {
                    handleShowcaseLocate("album", currentTrack.album);
                  } else if (activeEntity === "artist" && currentTrack.artist) {
                    handleShowcaseLocate("artist", currentTrack.artist);
                  } else if (activeEntity === "albumArtist" && (currentTrack.album_artist || currentTrack.artist)) {
                    handleShowcaseLocate("albumArtist", currentTrack.album_artist || currentTrack.artist);
                  } else if (activeEntity === "genre" && currentTrack.genre) {
                    handleShowcaseLocate("genre", currentTrack.genre);
                  } else if (activeEntity === "year" && currentTrack.year) {
                    handleShowcaseLocate("year", String(currentTrack.year));
                  } else if (activeEntity === "folder" && currentTrack.folder) {
                    handleShowcaseLocate("folder", currentTrack.folder);
                  } else if (currentTrack.album) {
                    handleShowcaseLocate("album", currentTrack.album);
                  }
                }}
                title={tr("Найти текущий альбом/артиста в витрине")}
                className="flex items-center gap-1.5 rounded-xl bg-black/80 backdrop-blur-md px-2.5 py-1.5 text-[12.5px] font-bold text-white border-0 hover:text-[var(--accent)] shadow-lg"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-none">
                  <circle cx="12" cy="12" r="10" />
                  <circle cx="12" cy="12" r="6" />
                  <circle cx="12" cy="12" r="2" />
                </svg>
                <span>{tr("В витрину")}</span>
              </button>
            </div>
          )}
        </div>

        {/* Current Track Info & Interactive Filter Controls */}
        <div className="mt-3.5 flex flex-col min-w-0">
          <div className="font-display text-[15px] font-bold text-white tracking-tight leading-snug line-clamp-2" title={currentTrack?.title || "Wavedrift"}>
            {currentTrack?.title || "Wavedrift Music"}
          </div>

          {currentTrack ? (
            <>
              {/* Interactive Metadata & Filters Inspector */}
              <div className="mt-3.5 space-y-2">
                <div className="flex items-center justify-between text-[13px] font-bold uppercase tracking-wider text-zinc-300 px-1">
                  <span>{tr("Метаданные трека")}</span>
                  {activeFilters && activeFilters.length > 0 && (
                    <button
                      onClick={() => onClearFilters?.()}
                      title={tr("Сбросить все фильтры")}
                      className="text-[12.5px] font-semibold text-[var(--accent)] hover:underline capitalize cursor-pointer border-0 bg-transparent"
                    >
                      {tr("Сброс (")}{activeFilters.length})
                    </button>
                  )}
                </div>

                <div className="space-y-1 rounded-2xl border-0 bg-[var(--panel-3)]/60 p-2 text-[12.5px] shadow-sm">
                  {/* 1. Artist */}
                  {currentTrack.artist && (
                    <div className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 hover:bg-white/5 transition-colors group/row">
                      <button
                        onClick={() => handleShowcaseLocate("artist", currentTrack.artist)}
                        title={trf("Показать в витрине артиста: {0}", currentTrack.artist)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer border-0 bg-transparent"
                      >
                        <EntityIcon entity="artist" className="h-4 w-4 text-[var(--accent)] flex-none" />
                        <span className="truncate text-[13px] font-bold text-[var(--accent)] hover:underline">
                          {currentTrack.artist}
                        </span>
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleEntityFilter("artist", currentTrack.artist);
                        }}
                        title={
                          isEntityFilterActive("artist", currentTrack.artist)
                            ? tr("Снять фильтр по артисту")
                            : trf("Фильтровать библиотеку по артисту: {0}", currentTrack.artist)
                        }
                        className={`flex h-7 items-center justify-center rounded-lg transition-all flex-none cursor-pointer border-0 ${
                          isEntityFilterActive("artist", currentTrack.artist)
                            ? "bg-[var(--accent)] text-[#0b0f19] px-2 font-bold shadow-md"
                            : "w-7 text-zinc-400 bg-white/5 hover:bg-[var(--accent)]/20 hover:text-[var(--accent)] p-0"
                        }`}
                      >
                        <FilterStatusBadge active={isEntityFilterActive("artist", currentTrack.artist)} />
                      </button>
                    </div>
                  )}

                  {/* 2. Album */}
                  {currentTrack.album && (
                    <div className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 hover:bg-white/5 transition-colors group/row">
                      <button
                        onClick={() => handleShowcaseLocate("album", currentTrack.album)}
                        title={trf("Показать в витрине альбом: {0}", currentTrack.album)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer border-0 bg-transparent"
                      >
                        <EntityIcon entity="album" className="h-4 w-4 text-[var(--accent)] flex-none" />
                        <span className="truncate text-[13px] font-semibold text-white hover:text-[var(--accent)] hover:underline">
                          {currentTrack.album}
                        </span>
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleEntityFilter("album", currentTrack.album);
                        }}
                        title={
                          isEntityFilterActive("album", currentTrack.album)
                            ? tr("Снять фильтр по альбому")
                            : trf("Фильтровать библиотеку по альбому: {0}", currentTrack.album)
                        }
                        className={`flex h-7 items-center justify-center rounded-lg transition-all flex-none cursor-pointer border-0 ${
                          isEntityFilterActive("album", currentTrack.album)
                            ? "bg-[var(--accent)] text-[#0b0f19] px-2 font-bold shadow-md"
                            : "w-7 text-zinc-400 bg-white/5 hover:bg-[var(--accent)]/20 hover:text-[var(--accent)] p-0"
                        }`}
                      >
                        <FilterStatusBadge active={isEntityFilterActive("album", currentTrack.album)} />
                      </button>
                    </div>
                  )}

                  {/* 3. Album Artist */}
                  {currentTrack.album_artist && (
                    <div className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 hover:bg-white/5 transition-colors group/row">
                      <button
                        onClick={() => handleShowcaseLocate("albumArtist", currentTrack.album_artist)}
                        title={trf("Показать в витрине артиста альбома: {0}", currentTrack.album_artist)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer border-0 bg-transparent"
                      >
                        <EntityIcon entity="albumArtist" className="h-4 w-4 text-[var(--accent)] flex-none" />
                        <span className="truncate text-[12.5px] text-zinc-300 hover:text-white hover:underline">
                          {currentTrack.album_artist}
                        </span>
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleEntityFilter("albumArtist", currentTrack.album_artist);
                        }}
                        title={
                          isEntityFilterActive("albumArtist", currentTrack.album_artist)
                            ? tr("Снять фильтр")
                            : trf("Фильтровать по артисту альбома: {0}", currentTrack.album_artist)
                        }
                        className={`flex h-7 items-center justify-center rounded-lg transition-all flex-none cursor-pointer border-0 ${
                          isEntityFilterActive("albumArtist", currentTrack.album_artist)
                            ? "bg-[var(--accent)] text-[#0b0f19] px-2 font-bold shadow-md"
                            : "w-7 text-zinc-400 bg-white/5 hover:bg-[var(--accent)]/20 hover:text-[var(--accent)] p-0"
                        }`}
                      >
                        <FilterStatusBadge active={isEntityFilterActive("albumArtist", currentTrack.album_artist)} />
                      </button>
                    </div>
                  )}

                  {/* 4. Genre */}
                  {currentTrack.genre && (
                    <div className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 hover:bg-white/5 transition-colors group/row">
                      <button
                        onClick={() => handleShowcaseLocate("genre", currentTrack.genre)}
                        title={trf("Показать в витрине жанр: {0}", currentTrack.genre)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer border-0 bg-transparent"
                      >
                        <EntityIcon entity="genre" className="h-4 w-4 text-[var(--accent)] flex-none" />
                        <span className="truncate text-[12.5px] text-zinc-300 hover:text-white hover:underline">
                          {currentTrack.genre}
                        </span>
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleEntityFilter("genre", currentTrack.genre);
                        }}
                        title={
                          isEntityFilterActive("genre", currentTrack.genre)
                            ? tr("Снять фильтр")
                            : trf("Фильтровать по жанру: {0}", currentTrack.genre)
                        }
                        className={`flex h-7 items-center justify-center rounded-lg transition-all flex-none cursor-pointer border-0 ${
                          isEntityFilterActive("genre", currentTrack.genre)
                            ? "bg-[var(--accent)] text-[#0b0f19] px-2 font-bold shadow-md"
                            : "w-7 text-zinc-400 bg-white/5 hover:bg-[var(--accent)]/20 hover:text-[var(--accent)] p-0"
                        }`}
                      >
                        <FilterStatusBadge active={isEntityFilterActive("genre", currentTrack.genre)} />
                      </button>
                    </div>
                  )}

                  {/* 5. Year */}
                  {currentTrack.year && (
                    <div className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 hover:bg-white/5 transition-colors group/row">
                      <button
                        onClick={() => handleShowcaseLocate("year", String(currentTrack.year))}
                        title={trf("Показать в витрине {0} год", currentTrack.year)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer border-0 bg-transparent"
                      >
                        <EntityIcon entity="year" className="h-4 w-4 text-[var(--accent)] flex-none" />
                        <span className="truncate text-[12.5px] text-zinc-300 hover:text-white hover:underline">
                          {currentTrack.year} {tr("год")}
                        </span>
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleEntityFilter("year", String(currentTrack.year));
                        }}
                        title={
                          isEntityFilterActive("year", String(currentTrack.year))
                            ? tr("Снять фильтр")
                            : trf("Фильтровать по {0} году", currentTrack.year)
                        }
                        className={`flex h-7 items-center justify-center rounded-lg transition-all flex-none cursor-pointer border-0 ${
                          isEntityFilterActive("year", String(currentTrack.year))
                            ? "bg-[var(--accent)] text-[#0b0f19] px-2 font-bold shadow-md"
                            : "w-7 text-zinc-400 bg-white/5 hover:bg-[var(--accent)]/20 hover:text-[var(--accent)] p-0"
                        }`}
                      >
                        <FilterStatusBadge active={isEntityFilterActive("year", String(currentTrack.year))} />
                      </button>
                    </div>
                  )}

                  {/* 6. Folder */}
                  {currentTrack.folder && (
                    <div className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 hover:bg-white/5 transition-colors group/row">
                      <button
                        onClick={() => handleShowcaseLocate("folder", currentTrack.folder)}
                        title={trf("Показать в витрине папку: {0}", currentTrack.folder)}
                        className="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer border-0 bg-transparent"
                      >
                        <EntityIcon entity="folder" className="h-4 w-4 text-[var(--accent)] flex-none" />
                        <span className="truncate text-[12.5px] text-zinc-300 hover:text-white hover:underline">
                          {currentTrack.folder.replace(/\\/g, "/").split("/").filter(Boolean).pop() || currentTrack.folder}
                        </span>
                      </button>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          handleToggleEntityFilter("folder", currentTrack.folder);
                        }}
                        title={
                          isEntityFilterActive("folder", currentTrack.folder)
                            ? tr("Снять фильтр")
                            : trf("Фильтровать по папке: {0}", currentTrack.folder)
                        }
                        className={`flex h-7 items-center justify-center rounded-lg transition-all flex-none cursor-pointer border-0 ${
                          isEntityFilterActive("folder", currentTrack.folder)
                            ? "bg-[var(--accent)] text-[#0b0f19] px-2 font-bold shadow-md"
                            : "w-7 text-zinc-400 bg-white/5 hover:bg-[var(--accent)]/20 hover:text-[var(--accent)] p-0"
                        }`}
                      >
                        <FilterStatusBadge active={isEntityFilterActive("folder", currentTrack.folder)} />
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {/* Audio Format Technical Badges */}
              <div className="mt-3.5 flex flex-wrap gap-1.5">
                {currentTrack.codec && (
                  <span className="rounded-xl border-0 bg-white/[0.06] px-3 py-1 font-mono text-[12.5px] font-bold text-zinc-200 shadow-sm">
                    {currentTrack.codec.toUpperCase()}
                  </span>
                )}
                {currentTrack.sample_rate && (
                  <span className="rounded-xl border-0 bg-white/[0.06] px-3 py-1 font-mono text-[12.5px] font-bold text-zinc-200 shadow-sm">
                    {(currentTrack.sample_rate / 1000).toFixed(1)} kHz
                  </span>
                )}
                {currentTrack.bitrate_kbps && (
                  <span className="rounded-xl border-0 bg-white/[0.06] px-3 py-1 font-mono text-[12.5px] font-bold text-zinc-200 shadow-sm">
                    {currentTrack.bitrate_kbps} kbps
                  </span>
                )}
              </div>

              {/* Collapsible Lyrics Section */}
              <div className="mt-3.5 border-0 pt-1">
                <button
                  type="button"
                  onClick={() => setShowcaseLyricsOpen(!showcaseLyricsOpen)}
                  className="w-full flex items-center justify-between text-[13px] text-zinc-300 hover:text-white transition-colors py-2 cursor-pointer border-0 bg-transparent"
                >
                  <span className="flex items-center gap-2 font-bold uppercase tracking-wider text-[13px] text-zinc-300">
                    <svg className="h-4 w-4 text-[var(--accent)] flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
                      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                      <line x1="12" y1="19" x2="12" y2="23" />
                      <line x1="8" y1="23" x2="16" y2="23" />
                    </svg>
                    <span>{tr("Текст песни")}</span>
                  </span>
                  <span className="flex items-center gap-1 font-mono text-[12.5px] text-zinc-300">
                    <svg className="h-3.5 w-3.5 transition-transform flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      {showcaseLyricsOpen ? <polyline points="18 15 12 9 6 15" /> : <polyline points="6 9 12 15 18 9" />}
                    </svg>
                    <span>{showcaseLyricsOpen ? tr("Скрыть") : tr("Раскрыть")}</span>
                  </span>
                </button>

                {showcaseLyricsOpen && (
                  <div className="mt-2 h-72 rounded-2xl border-0 overflow-hidden bg-[var(--panel-3)]/60 animate-in fade-in duration-150 shadow-inner">
                    <LyricsView track={currentTrack} positionMs={showcasePositionMs} compact={true} />
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="mt-2 text-[12.5px] text-zinc-400">
              {tr("Выберите альбом или трек для воспроизведения")}
            </div>
          )}
        </div>

        {/* Compact Collapsible Sources & Folders Drawer */}
        <div className="mt-auto pt-3.5 border-0">
          <button
            type="button"
            onClick={() => setSourcesExpanded(!sourcesExpanded)}
            className="w-full flex items-center justify-between text-[13px] text-zinc-300 hover:text-white transition-colors py-2 cursor-pointer border-0 bg-transparent"
          >
            <span className="flex items-center gap-2 font-bold uppercase tracking-wider text-[13px] text-zinc-300">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="text-[var(--accent)] flex-none">
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
              </svg>
              {tr("Источники (")}{folders.length + 1})
            </span>
            <span className="font-mono text-[12.5px] text-zinc-300 flex items-center gap-1">
              <svg className="w-3.5 h-3.5 flex-none transition-transform" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                {sourcesExpanded ? <polyline points="18 15 12 9 6 15" /> : <polyline points="6 9 12 15 18 9" />}
              </svg>
              <span>{sourcesExpanded ? tr("Скрыть") : tr("Раскрыть")}</span>
            </span>
          </button>

          {sourcesExpanded && (
            <div className="mt-2 space-y-1 animate-in fade-in duration-150 max-h-48 overflow-y-auto pr-0.5">
              <button
                onClick={() => onSelectFolder?.(null)}
                className={`w-full flex items-center justify-between rounded-xl px-3 py-2 text-[12.5px] transition-colors cursor-pointer border-0 ${
                  selectedFolder === null
                    ? "bg-[var(--accent)]/15 text-[var(--accent)] font-bold shadow-sm"
                    : "text-zinc-300 hover:bg-[var(--panel-3)] hover:text-white"
                }`}
              >
                <span className="flex items-center gap-2 truncate">
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <circle cx="12" cy="12" r="10" />
                    <polygon points="10 8 16 12 10 16 10 8" />
                  </svg>
                  {tr("Вся библиотека")}
                </span>
                <span className="font-mono text-[12.5px] font-bold opacity-80">{tracks.length}</span>
              </button>

              {folders.map((f) => {
                const parts = f.replace(/\\/g, "/").split("/").filter(Boolean);
                const name = parts[parts.length - 1] || f;
                const normF = f.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
                const normSel = selectedFolder ? selectedFolder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() : null;
                const isSel = normSel !== null && normSel === normF;
                const stat = folderStats?.[f];
                return (
                  <button
                    key={f}
                    onClick={() => onSelectFolder?.(isSel ? null : f)}
                    title={f}
                    className={`w-full flex items-center justify-between rounded-xl px-3 py-2 text-[12.5px] truncate transition-colors cursor-pointer border-0 ${
                      isSel
                        ? "bg-[var(--accent)]/15 text-[var(--accent)] font-bold shadow-sm"
                        : "text-zinc-300 hover:bg-[var(--panel-3)] hover:text-white"
                    }`}
                  >
                    <span className="flex items-center gap-2 truncate">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                      </svg>
                      {name}
                    </span>
                    {stat && (
                      <span className="font-mono text-[12.5px] opacity-70">
                        {stat.track_count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* 2. CENTER PANEL: ALBUM SHOWCASE GRID (flex-1) */}
      <div className="flex flex-1 flex-col min-w-[280px] overflow-hidden bg-[#070810]">
        {/* Album Toolbar */}
        <div className="flex flex-none items-center justify-between border-0 bg-[var(--panel-2)] px-3 sm:px-4 py-2.5 gap-2 sm:gap-4 flex-wrap shadow-sm">
          <div className="flex items-center gap-2.5 min-w-0 flex-wrap">
            <span className="font-display text-[15px] font-bold text-white flex-none">{tr("Витрина")}</span>
            <div className="flex items-center gap-1 rounded-xl border-0 bg-[var(--panel-3)] p-0.5 sm:p-1 overflow-x-auto no-scrollbar max-w-full shadow-sm shrink-0">
              {ENTITY_TABS.map((tab) => {
                const isActive = activeEntity === tab.key;
                return (
                  <button
                    key={tab.key}
                    onClick={() => onEntityChange?.(tab.key)}
                    title={tr(tab.label)}
                    className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-[12px] font-semibold transition-all flex-none cursor-pointer border-0 ${
                      isActive
                        ? "bg-[var(--accent)] font-bold text-[#0b0f19] shadow-sm"
                        : "text-zinc-300 hover:text-white hover:bg-white/10"
                    }`}
                  >
                    <EntityIcon entity={tab.key} className="h-4 w-4 flex-none" />
                    <span className={isActive ? "inline" : "hidden xl:inline"}>{tr(tab.label)}</span>
                  </button>
                );
              })}
            </div>
            <span className="rounded-full bg-[var(--panel-3)] px-3 py-1 font-mono text-[12.5px] font-bold text-zinc-300 border-0 flex-none shadow-sm">
              {activeEntity === "album" ? displayedAlbums.length : filteredFacetItems.length}
            </span>
            {currentTrack && (
              <button
                type="button"
                onClick={() => {
                  if (activeEntity === "album" && currentTrack.album) {
                    handleShowcaseLocate("album", currentTrack.album);
                  } else if (activeEntity === "artist" && currentTrack.artist) {
                    handleShowcaseLocate("artist", currentTrack.artist);
                  } else if (activeEntity === "albumArtist" && (currentTrack.album_artist || currentTrack.artist)) {
                    handleShowcaseLocate("albumArtist", currentTrack.album_artist || currentTrack.artist);
                  } else if (activeEntity === "genre" && currentTrack.genre) {
                    handleShowcaseLocate("genre", currentTrack.genre);
                  } else if (activeEntity === "year" && currentTrack.year) {
                    handleShowcaseLocate("year", String(currentTrack.year));
                  } else if (activeEntity === "folder" && currentTrack.folder) {
                    handleShowcaseLocate("folder", currentTrack.folder);
                  } else if (currentTrack.album) {
                    handleShowcaseLocate("album", currentTrack.album);
                  }
                }}
                title={tr("Найти текущий трек / альбом в витрине")}
                className="flex items-center gap-2 rounded-xl border-0 bg-[var(--accent)]/15 px-3 py-1.5 text-[12.5px] font-bold text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[#0b0f19] transition-all flex-none shadow-sm cursor-pointer"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-none">
                  <circle cx="12" cy="12" r="10" />
                  <circle cx="12" cy="12" r="6" />
                  <circle cx="12" cy="12" r="2" />
                </svg>
                <span className="hidden sm:inline">{tr("К играющему")}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2.5 sm:gap-3 flex-wrap min-w-0">
            {/* Folder Display Mode Switcher (Folder Name vs Full Path) */}
            {activeEntity === "folder" && (
              <div className="flex items-center gap-1 rounded-xl border-0 bg-[var(--panel-3)] p-1 text-[12.5px] flex-none shadow-sm">
                <button
                  type="button"
                  onClick={() => setFolderDisplayMode("name")}
                  title={tr("Показывать только имя папки")}
                  className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12.5px] font-semibold transition-all cursor-pointer border-0 ${
                    folderDisplayMode === "name"
                      ? "bg-[var(--accent)] font-bold text-[#0b0f19] shadow-sm"
                      : "text-zinc-300 hover:text-white hover:bg-white/10"
                  }`}
                >
                  <EntityIcon entity="folder" className="h-4 w-4 flex-none" />
                  <span>{tr("Имя папки")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setFolderDisplayMode("full")}
                  title={tr("Показывать полный путь к папке")}
                  className={`flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12.5px] font-semibold transition-all cursor-pointer border-0 ${
                    folderDisplayMode === "full"
                      ? "bg-[var(--accent)] font-bold text-[#0b0f19] shadow-sm"
                      : "text-zinc-300 hover:text-white hover:bg-white/10"
                  }`}
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-none">
                    <path d="M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.93a2 2 0 0 1-1.66-.9l-.82-1.2A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13c0 1.1.9 2 2 2Z" />
                    <path d="M2 10h20" />
                  </svg>
                  <span>{tr("Полный путь")}</span>
                </button>
              </div>
            )}

            {/* Sort Selector */}
            <div className="flex items-center gap-1.5 text-[12.5px] text-zinc-300 flex-none font-medium">
              <span className="hidden md:inline">{tr("Сортировка:")}</span>
              {activeEntity === "album" ? (
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as AlbumSort)}
                  className="rounded-xl border-0 bg-[var(--panel-3)] px-2.5 py-1.5 text-[12.5px] font-medium text-white outline-none focus:ring-1 focus:ring-[var(--accent)] shadow-sm cursor-pointer"
                >
                  <option value="artist">{tr("По артисту")}</option>
                  <option value="album">{tr("По названию альбома")}</option>
                  <option value="year_desc">{tr("По году (сначала новые)")}</option>
                  <option value="year_asc">{tr("По году (сначала старые)")}</option>
                </select>
              ) : activeEntity === "year" ? (
                <select
                  value={entitySortBy}
                  onChange={(e) => setEntitySortBy(e.target.value as EntitySort)}
                  className="rounded-xl border-0 bg-[var(--panel-3)] px-2.5 py-1.5 text-[12.5px] font-medium text-white outline-none focus:ring-1 focus:ring-[var(--accent)] shadow-sm cursor-pointer"
                >
                  <option value="year_desc">{tr("По году (сначала новые)")}</option>
                  <option value="year_asc">{tr("По году (сначала старые)")}</option>
                  <option value="count_asc">{tr("По числу треков (возр.)")}</option>
                  <option value="count_desc">{tr("По числу треков (убыв.)")}</option>
                </select>
              ) : activeEntity === "folder" ? (
                <select
                  value={entitySortBy}
                  onChange={(e) => setEntitySortBy(e.target.value as EntitySort)}
                  className="rounded-xl border-0 bg-[var(--panel-3)] px-2.5 py-1.5 text-[12.5px] font-medium text-white outline-none focus:ring-1 focus:ring-[var(--accent)] shadow-sm cursor-pointer"
                >
                  <option value="name_asc">
                    {folderDisplayMode === "name" ? tr("По имени папки (А-Я)") : tr("По пути (А-Я)")}
                  </option>
                  <option value="name_desc">
                    {folderDisplayMode === "name" ? tr("По имени папки (Я-А)") : tr("По пути (Я-А)")}
                  </option>
                  <option value="count_asc">{tr("По числу треков (возр.)")}</option>
                  <option value="count_desc">{tr("По числу треков (убыв.)")}</option>
                </select>
              ) : (
                <select
                  value={entitySortBy}
                  onChange={(e) => setEntitySortBy(e.target.value as EntitySort)}
                  className="rounded-xl border-0 bg-[var(--panel-3)] px-2.5 py-1.5 text-[12.5px] font-medium text-white outline-none focus:ring-1 focus:ring-[var(--accent)] shadow-sm cursor-pointer"
                >
                  <option value="name_asc">{tr("По названию (А-Я)")}</option>
                  <option value="name_desc">{tr("По названию (Я-А)")}</option>
                  <option value="count_asc">{tr("По числу треков (возр.)")}</option>
                  <option value="count_desc">{tr("По числу треков (убыв.)")}</option>
                </select>
              )}
            </div>

            {/* Quick Album Search */}
            <div className="relative flex items-center min-w-0">
              <input
                type="text"
                value={albumSearch}
                onChange={(e) => setAlbumSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") setAlbumSearch("");
                }}
                placeholder={tr("Быстрый поиск…")}
                className="w-32 sm:w-40 md:w-52 rounded-xl border-0 bg-[var(--panel-3)] pl-8 pr-8 py-1.5 text-[12.5px] text-white placeholder-zinc-400 outline-none focus:ring-1 focus:ring-[var(--accent)] focus:w-44 sm:focus:w-56 transition-[width] shadow-inner"
              />
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="absolute left-2.5 top-2.5 text-zinc-400 pointer-events-none">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              {albumSearch.length > 0 && (
                <button
                  type="button"
                  onClick={() => setAlbumSearch("")}
                  title={tr("Очистить поиск (Esc)")}
                  className="absolute right-2 top-2 flex h-4 w-4 items-center justify-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-white transition-colors border-0 bg-transparent cursor-pointer"
                >
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                    <line x1="18" y1="6" x2="6" y2="18" />
                    <line x1="6" y1="6" x2="18" y2="18" />
                  </svg>
                </button>
              )}
            </div>
            {/* Tile Zoom Controls */}
            <div className="flex items-center gap-1 rounded-xl border-0 bg-[var(--panel-3)] p-1 flex-none shadow-sm">
              <button
                type="button"
                onClick={() => {
                  const width = (gridContainerRef.current?.clientWidth ?? 1200) - 32;
                  setShowcaseTileSize((prev) => getNextGridTileSize(prev, width, "out", 90, 320, 16));
                }}
                title={trf("Уменьшить карточки: {0}px (Ctrl + колесо вниз)", showcaseTileSize)}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-300 hover:bg-white/10 hover:text-white border-0 bg-transparent cursor-pointer transition-colors"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="flex-none">
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
              </button>
              <button
                type="button"
                onClick={() => setShowcaseTileSize(160)}
                title={tr("Сбросить масштаб (160px)")}
                className="px-1.5 text-[12.5px] font-mono font-semibold text-zinc-300 hover:text-[var(--accent)] border-0 bg-transparent cursor-pointer"
              >
                {showcaseTileSize}px
              </button>
              <button
                type="button"
                onClick={() => {
                  const width = (gridContainerRef.current?.clientWidth ?? 1200) - 32;
                  setShowcaseTileSize((prev) => getNextGridTileSize(prev, width, "in", 90, 320, 16));
                }}
                title={trf("Увеличить карточки: {0}px (Ctrl + колесо вверх)", showcaseTileSize)}
                className="flex h-7 w-7 items-center justify-center rounded-lg text-zinc-300 hover:bg-white/10 hover:text-white border-0 bg-transparent cursor-pointer transition-colors"
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="flex-none">
                  <line x1="12" y1="5" x2="12" y2="19" />
                  <line x1="5" y1="12" x2="19" y2="12" />
                </svg>
              </button>
            </div>
          </div>
        </div>

        {/* Active filters carried over from Studio mode */}
        {activeFilters && activeFilters.length > 0 && (
          <div className="flex flex-none items-center flex-wrap gap-2 border-0 bg-[var(--accent)]/10 px-3 sm:px-4 py-2 text-[12.5px] min-w-0 shadow-sm">
            {smartFilterUx && returnPlaylistName && onReturnToPlaylist && (
              <button
                onClick={onReturnToPlaylist}
                title={trf("Вернуться в плейлист «{0}» и сбросить фильтры", returnPlaylistName)}
                className="flex items-center gap-1.5 rounded-full border-0 bg-[var(--accent)]/20 px-3 py-1 text-[12.5px] font-semibold text-white hover:bg-[var(--accent)]/30 transition-colors shadow-sm cursor-pointer mr-1"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="19" y1="12" x2="5" y2="12" />
                  <polyline points="12 19 5 12 12 5" />
                </svg>
                <span className="max-w-[160px] truncate" title={returnPlaylistName}>{tr("Назад к «")}{returnPlaylistName}»</span>
              </button>
            )}
            <span className="flex items-center gap-1.5 text-[12.5px] font-bold uppercase tracking-wider text-[var(--accent)] flex-none">
              <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
              </svg>
              <span className="hidden sm:inline">{tr("Активные фильтры:")}</span>
            </span>
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              {activeFilters.map((f, i) => (
                <span
                  key={`${f.kind}-${f.value}-${i}`}
                  className="flex items-center gap-1.5 rounded-xl bg-[var(--panel-3)] border-0 px-3 py-1.5 text-[13px] text-white shadow-sm min-w-0 max-w-[260px] sm:max-w-[320px]"
                >
                  <span className="text-zinc-300 font-medium flex-none text-[12.5px]">
                    {f.kind === "folder"
                      ? tr("Папка:")
                      : f.kind === "albumArtist"
                      ? tr("Артист:")
                      : f.kind === "album"
                      ? tr("Альбом:")
                      : f.kind === "genre"
                      ? tr("Жанр:")
                      : f.kind === "year"
                      ? tr("Год:")
                      : `${f.kind}:`}
                  </span>
                  <span className="font-bold text-[var(--accent)] truncate min-w-0 text-[13px]" title={f.value}>
                    {f.kind === "folder" && folderDisplayMode === "name"
                      ? getFolderDisplayName(f.value)
                      : f.value}
                  </span>
                  {onRemoveFilter && (
                    <button
                      onClick={() => onRemoveFilter(f.kind, f.value)}
                      title={tr("Удалить этот фильтр")}
                      className="ml-1 text-zinc-400 hover:text-[var(--accent)] transition-colors flex-none flex items-center justify-center p-0.5 border-0 bg-transparent cursor-pointer"
                    >
                      <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  )}
                </span>
              ))}
              {onClearFilters && (
                <button
                  onClick={onClearFilters}
                  title={tr("Сбросить все фильтры и показать всю библиотеку")}
                  className="rounded-xl border-0 bg-[var(--accent)]/15 px-3.5 py-1.5 text-[13px] font-bold text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[#0b0f19] transition-all ml-1 flex-none shadow-sm cursor-pointer"
                >
                  {tr("Сбросить все (")}{activeFilters.length})
                </button>
              )}
            </div>
          </div>
        )}

        {/* Content Grid */}
        {activeEntity !== "album" ? (
          /* Entity facet grid (Artists, Genres, Folders, Years) — virtualized,
             same as the album grid below, for the same reason (a large
             artist/genre list is exactly as many DOM nodes as an album grid) */
          <div ref={gridContainerRef} data-drop-showcase="true" style={{ ["--showcase-tile-size" as any]: `${showcaseTileSize}px` }} className="flex-1 min-h-0">
            {filteredFacetItems.length === 0 ? (
              <div className="flex h-64 flex-col items-center justify-center text-center text-[var(--text-faint)] gap-2">
                <EntityIcon entity={activeEntity} className="h-10 w-10 opacity-30 text-[var(--accent)]" />
                <div className="text-sm font-semibold text-white">{tr("Ничего не найдено")}</div>
                <div className="text-[12.5px] text-zinc-300">{tr("Попробуйте изменить поисковый запрос или добавить папки")}</div>
                {smartFilterUx && ((activeFilters && activeFilters.length > 0) || Boolean(albumSearch) || Boolean(selectedFolder)) && (
                  <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                    {onClearFilters && activeFilters && activeFilters.length > 0 && (
                      <button
                        onClick={onClearFilters}
                        className="rounded-xl bg-[var(--accent)]/15 px-3.5 py-2 text-[12.5px] font-bold text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[#0b0f19] transition-all border-0 shadow-sm cursor-pointer"
                      >
                        {tr("Сбросить фильтры (")}{activeFilters.length})
                      </button>
                    )}
                    {selectedFolder && onSelectFolder && (
                      <button
                        onClick={() => onSelectFolder(null)}
                        className="rounded-xl bg-[var(--accent)]/15 px-3.5 py-2 text-[12.5px] font-bold text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[#0b0f19] transition-all border-0 shadow-sm cursor-pointer"
                      >
                        {tr("Сбросить фильтр папки")}
                      </button>
                    )}
                    {albumSearch && (
                      <button
                        onClick={() => {
                          setAlbumSearch("");
                          onSearchChange?.("");
                        }}
                        className="rounded-xl bg-white/10 px-3.5 py-2 text-[12.5px] font-semibold text-white hover:bg-white/15 transition-colors border-0 shadow-sm cursor-pointer"
                      >
                        {tr("Очистить поиск")}
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <VirtuosoGrid
                ref={entityGridRef}
                className="h-full"
                totalCount={filteredFacetItems.length}
                computeItemKey={(index) => `entity_${filteredFacetItems[index]?.value || `empty_${index}`}`}
                increaseViewportBy={{ top: 300, bottom: 500 }}
                rangeChanged={({ startIndex, endIndex }) => {
                  prewarmItemsArt(filteredFacetItems.slice(startIndex, endIndex + 40));
                }}
                components={entityGridComponents}
                itemContent={(index) => {
                  const item = filteredFacetItems[index];
                  const isFolder = activeEntity === "folder";
                  const isFolderShort = isFolder && folderDisplayMode === "name";
                  const displayName = isFolderShort ? getFolderDisplayName(item.value) : (item.value || "—");
                  const parentPath = isFolderShort ? getParentFolderPath(item.value) : null;
                  const isExpanded =
                    expandedEntity?.kind === activeEntity && expandedEntity?.value === item.value;
                  const isCardFocused = focusSection === "grid" && gridFocusedIndex === index;

                  const toggleEntity = (e?: React.MouseEvent) => {
                    if (isExpanded) {
                      if (e && e.detail >= 2) return;
                      setExpandedEntity(null);
                      setSidebarSelectedIds(new Set());
                      sidebarAnchorRef.current = null;
                      setRightSidebarMode("playlist");
                    } else {
                      setExpandedEntity({
                        kind: activeEntity,
                        value: item.value,
                        label: displayName,
                        sampleTrackId: item.sample_track_id,
                        hasArt: item.has_art,
                        count: item.count,
                      });
                      setSidebarSelectedIds(new Set());
                      sidebarAnchorRef.current = null;
                      setRightSidebarMode("entity");
                      setEntityTrackSearch("");
                    }
                  };

                  const isSelectedInGrid = gridSelectedKeys.has(item.value);

                  return (
                    <div
                      key={item.value}
                      onClick={(e) => handleEntityCardClick(e, item, index, displayName)}
                      onContextMenu={(e) => onFacetContextMenu?.(activeEntity as FacetKind, item.value, e)}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        if ((e.target as HTMLElement).closest("button")) return;
                        const isAlreadySelected = gridSelectedKeys.has(item.value);
                        if (isAlreadySelected && gridSelectedKeys.size > 1) {
                          const selectedItems = filteredFacetItems.filter((x) => gridSelectedKeys.has(x.value));
                          const values = selectedItems.map((x) => x.value);
                          startDrag(
                            e,
                            { type: "facet_multiple", kind: activeEntity as FacetKind, values },
                            `${values.length} ${getFacetPlural("track", values.length)}`,
                            tr("Выбранные элементы"),
                          );
                        } else {
                          startDrag(
                            e,
                            { type: "facet", kind: activeEntity as FacetKind, value: item.value },
                            displayName,
                            trf("{0} тр.", item.count),
                          );
                        }
                      }}
                      onDoubleClick={() => {
                        setGridFocusedIndex(index);
                        setFocusSection("grid");
                        setExpandedEntity({
                          kind: activeEntity,
                          value: item.value,
                          label: displayName,
                          sampleTrackId: item.sample_track_id,
                          hasArt: item.has_art,
                          count: item.count,
                        });
                        setSidebarSelectedIds(new Set());
                        sidebarAnchorRef.current = null;
                        setRightSidebarMode("entity");
                        setEntityTrackSearch("");
                        onEntityPlayClick?.(activeEntity as FacetKind, item.value);
                      }}
                      className={`group relative flex w-full flex-col rounded-xl border-0 p-2.5 transition-[transform,background-color,box-shadow] cursor-pointer select-none ${
                        isSelectedInGrid
                          ? "ring-2 ring-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_12%,var(--panel-2))] shadow-[0_0_18px_var(--accent-glow)] -translate-y-1"
                          : isCardFocused
                          ? "ring-2 ring-[var(--accent)] shadow-[0_0_20px_var(--accent-glow)] -translate-y-1"
                          : isExpanded
                          ? "bg-[var(--panel-3)] ring-2 ring-[var(--accent)]/40 shadow-[0_0_20px_var(--accent-glow)] -translate-y-1"
                          : "bg-[var(--panel-2)] shadow-md hover:-translate-y-1 hover:bg-[var(--panel-3)] hover:shadow-[0_8px_20px_rgba(0,0,0,0.4)]"
                      }`}
                    >
                      {/* Art Cover with hover Play button */}
                      <div className="relative aspect-square w-full overflow-hidden rounded-lg bg-[var(--panel-3)] shadow-lg">
                        {item.has_art ? (
                          <LazyArt
                            trackId={item.sample_track_id}
                            artHash={item.art_hash}
                            hasArt={true}
                            fallbackLabel={displayName}
                            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center bg-[var(--panel-2)] text-[var(--text-faint)]">
                            <EntityIcon entity={activeEntity} className="h-10 w-10 opacity-30 text-[var(--accent)]" />
                          </div>
                        )}

                        {/* Play Button Overlay */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedEntity({
                              kind: activeEntity,
                              value: item.value,
                              label: displayName,
                              sampleTrackId: item.sample_track_id,
                              hasArt: item.has_art,
                              count: item.count,
                            });
                            setSidebarSelectedIds(new Set());
                            sidebarAnchorRef.current = null;
                            setRightSidebarMode("entity");
                            setEntityTrackSearch("");
                            onEntityPlayClick?.(activeEntity as FacetKind, item.value);
                          }}
                          title={trf("Воспроизвести «{0}»", displayName)}
                          className="absolute bottom-2 right-2 flex h-9 w-9 items-center justify-center rounded-full bg-[var(--accent)] text-[#0b0f19] shadow-lg opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 transition-[opacity,transform] duration-200 hover:scale-110 active:scale-95 z-10"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                            <polygon points="5 3 19 12 5 21 5 3" />
                          </svg>
                        </button>
                      </div>

                      {/* Meta info */}
                      <div className="mt-2.5 flex flex-col min-w-0">
                        <div
                          className={`truncate text-[13.5px] font-bold transition-colors ${
                            isExpanded ? "text-[var(--accent)]" : "text-white group-hover:text-[var(--accent)]"
                          }`}
                          title={item.value}
                        >
                          {displayName}
                        </div>
                        {parentPath && (
                          <div
                            className="truncate text-[12.5px] text-zinc-300 font-medium mt-0.5"
                            title={item.value}
                          >
                            {parentPath}
                          </div>
                        )}
                        <div className="mt-2 flex items-center justify-between gap-1.5 min-w-0 text-[12.5px] text-zinc-200 font-mono font-bold">
                          <span className="truncate min-w-0">{item.count} {tr("тр.")}</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleEntity();
                            }}
                            className={`flex h-6 items-center justify-center rounded-md px-2 py-0.5 text-[12.5px] font-bold shrink-0 whitespace-nowrap transition-colors cursor-pointer border-0 ${
                              isExpanded
                                ? "bg-[var(--accent)] text-[#0b0f19] font-bold shadow-sm"
                                : "bg-white/10 text-zinc-200 hover:bg-[var(--accent)]/25 hover:text-[var(--accent)]"
                            }`}
                            title={isExpanded ? tr("Скрыть треки") : tr("Показать треки")}
                          >
                            <svg className="w-3 h-3 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                              <polyline points={isExpanded ? "18 15 12 9 6 15" : "6 9 12 15 18 9"} />
                            </svg>
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                }}
              />
            )}
          </div>
        ) : (
        <div ref={gridContainerRef} data-drop-showcase="true" style={{ ["--showcase-tile-size" as any]: `${showcaseTileSize}px` }} className="flex-1 min-h-0">
          {displayedAlbums.length === 0 ? (
            <div className="flex h-64 flex-col items-center justify-center text-center text-[var(--text-faint)] gap-2">
              <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="opacity-40">
                <rect x="2" y="2" width="20" height="20" rx="5" />
                <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
              </svg>
              <div className="text-sm font-semibold text-white">{tr("Альбомы не найдены")}</div>
              <div className="text-[12.5px] text-zinc-300">{tr("Попробуйте изменить поисковый запрос или добавить папки")}</div>
              {smartFilterUx && ((activeFilters && activeFilters.length > 0) || Boolean(albumSearch) || Boolean(selectedFolder)) && (
                <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
                  {onClearFilters && activeFilters && activeFilters.length > 0 && (
                    <button
                      onClick={onClearFilters}
                      className="rounded-xl bg-[var(--accent)]/15 px-3.5 py-2 text-[12.5px] font-bold text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[#0b0f19] transition-all border-0 shadow-sm cursor-pointer"
                    >
                      {tr("Сбросить фильтры (")}{activeFilters.length})
                    </button>
                  )}
                  {selectedFolder && onSelectFolder && (
                    <button
                      onClick={() => onSelectFolder(null)}
                      className="rounded-xl bg-[var(--accent)]/15 px-3.5 py-2 text-[12.5px] font-bold text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[#0b0f19] transition-all border-0 shadow-sm cursor-pointer"
                    >
                      {tr("Сбросить фильтр папки")}
                    </button>
                  )}
                  {albumSearch && (
                    <button
                      onClick={() => {
                        setAlbumSearch("");
                        onSearchChange?.("");
                      }}
                      className="rounded-xl bg-white/10 px-3.5 py-2 text-[12.5px] font-semibold text-white hover:bg-white/15 transition-colors border-0 shadow-sm"
                    >
                      {tr("Очистить поиск")}
                    </button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <VirtuosoGrid
              ref={albumGridRef}
              className="h-full"
              totalCount={displayedAlbums.length}
              computeItemKey={(index) => `album_${displayedAlbums[index]?.key || `empty_${index}`}`}
              increaseViewportBy={{ top: 300, bottom: 500 }}
              rangeChanged={({ startIndex, endIndex }) => {
                prewarmItemsArt(displayedAlbums.slice(startIndex, endIndex + 40));
              }}
              components={albumGridComponents}
              itemContent={(index) => {
                const alb = displayedAlbums[index];
                const isCurrentPlayingAlbum = currentTrack && (currentTrack.album || "").trim().toLowerCase() === alb.name.trim().toLowerCase();
                const isExpanded = expandedAlbumKey === alb.key || (expandedAlbum != null && expandedAlbum.key === alb.key);
                const isCardFocused = focusSection === "grid" && gridFocusedIndex === index;

                const isSelectedInGrid = gridSelectedKeys.has(alb.key);

                return (
                  <div
                    onClick={(e) => handleAlbumCardClick(e, alb, index)}
                    onContextMenu={(e) => onFacetContextMenu?.("album", alb.name, e)}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      if ((e.target as HTMLElement).closest("button")) return;
                      const isAlreadySelected = gridSelectedKeys.has(alb.key);
                      if (isAlreadySelected && gridSelectedKeys.size > 1) {
                        const selectedAlbums = displayedAlbums.filter((a) => gridSelectedKeys.has(a.key));
                        const albNames = selectedAlbums.map((a) => a.name);
                        startDrag(
                          e,
                          { type: "facet_multiple", kind: "album", values: albNames },
                          trf("{0} альбомов", albNames.length),
                          tr("Выбранные альбомы"),
                        );
                      } else {
                        startDrag(
                          e,
                          { type: "facet", kind: "album", value: alb.name },
                          alb.name,
                          alb.artist,
                        );
                      }
                    }}
                    onDoubleClick={() => {
                      setGridFocusedIndex(index);
                      setFocusSection("grid");
                      setExpandedAlbumKey(alb.key, alb);
                      setSidebarSelectedIds(new Set());
                      sidebarAnchorRef.current = null;
                      setRightSidebarMode("album");
                      setAlbumTrackSearch("");
                      onPlayAlbum(alb);
                    }}
                    className={`group relative flex flex-col rounded-xl border-0 p-2.5 transition-[transform,background-color,box-shadow] cursor-pointer select-none ${
                      isSelectedInGrid
                        ? "ring-2 ring-[var(--accent)] bg-[color-mix(in_srgb,var(--accent)_12%,var(--panel-2))] shadow-[0_0_18px_var(--accent-glow)] -translate-y-1"
                        : isCardFocused
                        ? "ring-2 ring-[var(--accent)] shadow-[0_0_20px_var(--accent-glow)] -translate-y-1 "
                        : isExpanded
                        ? "bg-[var(--panel-3)] ring-2 ring-[var(--accent)]/40 shadow-[0_0_20px_var(--accent-glow)] -translate-y-1"
                        : "bg-[var(--panel-2)] shadow-md hover:-translate-y-1 hover:bg-[var(--panel-3)] hover:shadow-[0_8px_20px_rgba(0,0,0,0.4)]"
                    }`}
                  >
                    {/* Album Art Cover with action button(s) hover overlay */}
                    <div className="relative aspect-square w-full overflow-hidden rounded-lg bg-[var(--panel-3)] shadow-md">
                      <LazyArt
                        trackId={alb.sampleTrackId}
                        artHash={alb.artHash}
                        hasArt={alb.hasArt}
                        fallbackLabel={alb.name}
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                      />

                      {/* Action Button(s) Overlay */}
                      <div className="absolute bottom-2 right-2 flex items-center gap-1.5 opacity-0 translate-y-2 group-hover:opacity-100 group-hover:translate-y-0 transition-[opacity,transform] duration-200 z-10">
                        {smartFilterUx && onEnqueueAlbum && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onEnqueueAlbum(alb);
                            }}
                            title={trf("Добавить альбом «{0}» в очередь воспроизведения", alb.name)}
                            className="flex h-8 w-8 items-center justify-center rounded-full bg-black/85 text-white border-0 shadow-lg hover:bg-[var(--accent)] hover:text-[#0b0f19] hover:scale-110 active:scale-95 transition-all"
                          >
                            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                              <line x1="12" y1="5" x2="12" y2="19" />
                              <line x1="5" y1="12" x2="19" y2="12" />
                            </svg>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setExpandedAlbumKey(alb.key, alb);
                            setSidebarSelectedIds(new Set());
                            sidebarAnchorRef.current = null;
                            setRightSidebarMode("album");
                            setAlbumTrackSearch("");
                            onPlayAlbum(alb);
                          }}
                          title={trf("Воспроизвести альбом «{0}»", alb.name)}
                          className="flex h-9 w-9 items-center justify-center rounded-full bg-[var(--accent)] text-[#0b0f19] shadow-lg hover:scale-110 active:scale-95 transition-all"
                        >
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor">
                            <polygon points="5 3 19 12 5 21 5 3" />
                          </svg>
                        </button>
                      </div>

                      {/* Favorite Button */}
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleFavoriteAlbum(alb);
                        }}
                        title={isFavoriteAlbum(alb.key, alb.artist) ? tr("Удалить альбом из избранного") : tr("Добавить альбом в избранное")}
                        className={`absolute top-2 right-2 flex h-7 w-7 items-center justify-center rounded-full shadow-md transition-all z-10 text-[12.5px] ${
                          isFavoriteAlbum(alb.key, alb.artist)
                            ? "bg-black/80 text-amber-300 border-0 shadow-md scale-100 opacity-100"
                            : "bg-black/60 text-white/80 border-0 shadow-sm opacity-0 group-hover:opacity-100 hover:text-amber-300 hover:scale-110"
                        }`}
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill={isFavoriteAlbum(alb.key, alb.artist) ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                        </svg>
                      </button>

                      {/* Playing indicator badge */}
                      {isCurrentPlayingAlbum && (
                        <div className="absolute top-2 left-2 flex items-center gap-1 rounded-md bg-black/85 px-1.5 py-0.5 text-[12.5px] font-bold text-[var(--accent)] border-0 shadow-sm">
                          <span className="flex h-1.5 w-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                          <span>PLAYING</span>
                        </div>
                      )}
                    </div>

                    {/* Meta info */}
                    <div className="mt-2.5 flex flex-col min-w-0">
                      <div
                        className={`truncate text-[13.5px] font-bold transition-colors ${
                          isExpanded ? "text-[var(--accent)]" : "text-white group-hover:text-[var(--accent)]"
                        }`}
                        title={alb.name}
                      >
                        {alb.name}
                      </div>
                      <div className="truncate text-[12.5px] text-zinc-300 font-medium mt-0.5" title={alb.artist}>
                        {alb.artist}
                      </div>
                      <div className="mt-2 flex items-center justify-between gap-1.5 min-w-0 text-[12.5px] text-zinc-200 font-mono font-medium">
                        <div className="flex items-center gap-1.5 min-w-0 overflow-hidden">
                          <span className="shrink-0">{alb.year || "—"}</span>
                          {smartFilterUx && alb.formatBadge && (
                            <span
                              className={`truncate max-w-[90px] rounded-md px-2 py-0.5 text-[12.5px] font-bold tracking-tight uppercase border-0 shadow-sm shrink-0 ${
                                alb.formatBadge.startsWith("Hi-Res") || alb.formatBadge === "DSD"
                                  ? "bg-amber-500/20 text-amber-300"
                                  : alb.formatBadge === "Lossless" || alb.formatBadge === "WAV"
                                  ? "bg-[var(--accent)]/20 text-[var(--accent)]"
                                  : "bg-white/10 text-zinc-200"
                              }`}
                              title={alb.formatBadge}
                            >
                              {alb.formatBadge}
                            </span>
                          )}
                        </div>

                        {/* Expand button badge */}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            toggleAlbum(alb);
                          }}
                          className={`flex h-6 items-center gap-1.5 rounded-md px-2 py-0.5 text-[12.5px] font-bold shrink-0 whitespace-nowrap transition-colors cursor-pointer border-0 ${
                            isExpanded
                              ? "bg-[var(--accent)] text-[#0b0f19] font-bold shadow-sm"
                              : "bg-white/10 text-zinc-200 hover:bg-[var(--accent)]/25 hover:text-[var(--accent)]"
                          }`}
                          title={isExpanded ? tr("Скрыть треки альбома") : tr("Показать треки альбома")}
                        >
                          <span className="whitespace-nowrap font-mono">{alb.trackCount} {tr("тр.")}</span>
                          <svg className="w-3 h-3 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points={isExpanded ? "18 15 12 9 6 15" : "6 9 12 15 18 9"} />
                          </svg>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              }}
            />
          )}
        </div>
        )}
      </div>

      {/* 3. RIGHT SIDEBAR: VERTICAL TRACKLIST / PLAYLIST (~340px) */}
      <div
        ref={sidebarContainerRef}
        onClick={() => setFocusSection("sidebar")}
        className={`flex w-[335px] lg:w-[355px] xl:w-[385px] flex-none flex-col border-l bg-[var(--panel-2)] overflow-hidden transition-colors ${
          focusSection === "sidebar" && (rightSidebarMode === "album" || rightSidebarMode === "entity")
            ? "border-l-[var(--accent)]"
            : "border-[var(--border)]"
        }`}
      >
        {/* Top switcher: Album or Entity vs Playlists */}
        {(expandedAlbum || expandedEntity) && (
          <div className="flex items-center justify-between border-0 bg-[#0c0e1e]/90 px-3 py-2 text-[12.5px] gap-2 min-w-0 shadow-sm">
            <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
              {expandedAlbum && (
                <button
                  type="button"
                  onClick={() => setRightSidebarMode("album")}
                  className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12.5px] font-semibold transition-colors truncate min-w-0 border-0 cursor-pointer ${
                    rightSidebarMode === "album"
                      ? "bg-[var(--accent)] text-[#0b0f19] font-bold shadow-sm"
                      : "text-zinc-300 hover:bg-white/10 hover:text-white"
                  }`}
                  title={trf("Треки альбома «{0}»", expandedAlbum.name)}
                >
                  <EntityIcon entity="album" className="h-4 w-4 flex-none" />
                  <span className="truncate max-w-[180px]">{expandedAlbum.name}</span>
                  <span className="font-mono text-[12.5px] opacity-80 flex-none font-bold">({expandedAlbum.trackCount})</span>
                </button>
              )}

              {expandedEntity && (
                <button
                  type="button"
                  onClick={() => setRightSidebarMode("entity")}
                  className={`flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-[12.5px] font-semibold transition-colors truncate min-w-0 border-0 cursor-pointer ${
                    rightSidebarMode === "entity"
                      ? "bg-[var(--accent)] text-[#0b0f19] font-bold shadow-sm"
                      : "text-zinc-300 hover:bg-white/10 hover:text-white"
                  }`}
                  title={trf("Треки: «{0}»", expandedEntity.label)}
                >
                  <EntityIcon entity={expandedEntity.kind} className="h-4 w-4 flex-none" />
                  <span className="truncate max-w-[180px]">{expandedEntity.label}</span>
                  <span className="font-mono text-[12.5px] opacity-80 flex-none font-bold">({expandedEntityTracks.length})</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setRightSidebarMode("playlist")}
                className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-[12.5px] font-semibold transition-colors flex-none border-0 cursor-pointer ${
                  rightSidebarMode === "playlist"
                    ? "bg-white/15 text-white shadow-sm"
                    : "text-zinc-400 hover:bg-white/10 hover:text-white"
                }`}
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="8" y1="6" x2="21" y2="6" />
                  <line x1="8" y1="12" x2="21" y2="12" />
                  <line x1="8" y1="18" x2="21" y2="18" />
                  <line x1="3" y1="6" x2="3.01" y2="6" />
                  <line x1="3" y1="12" x2="3.01" y2="12" />
                  <line x1="3" y1="18" x2="3.01" y2="18" />
                </svg>
                <span className="hidden sm:inline">{tr("Плейлисты")}</span>
              </button>
            </div>

            {(rightSidebarMode === "album" || rightSidebarMode === "entity") && (
              <button
                type="button"
                onClick={() => {
                  if (rightSidebarMode === "album") {
                    setExpandedAlbumKey(null);
                  } else {
                    setExpandedEntity(null);
                  }
                  setRightSidebarMode("playlist");
                }}
                title={tr("Закрыть")}
                className="flex-none rounded-lg p-1.5 text-[12.5px] text-zinc-400 hover:bg-white/10 hover:text-white transition-colors border-0 bg-transparent cursor-pointer"
              >
                <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            )}
          </div>
        )}

        {/* Sidebar Content: ENTITY TRACKS MODE (Folder, Artist, Genre, Year) */}
        {rightSidebarMode === "entity" && expandedEntity ? (
          <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
            {/* Entity details header */}
            <div className="flex flex-none flex-col border-b border-white/5 bg-[var(--panel-3)] p-3 gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  <div className="flex h-10 w-10 flex-none items-center justify-center rounded-lg bg-[var(--panel-2)] border-0 shadow-sm">
                    <EntityIcon entity={expandedEntity.kind} className="h-5 w-5 text-[var(--accent)]" />
                  </div>
                  <div className="flex flex-col min-w-0">
                    <div
                      className="truncate text-[13.5px] font-bold text-white"
                      title={expandedEntity.kind === "folder" ? expandedEntity.value : expandedEntity.label}
                    >
                      {expandedEntity.label}
                    </div>
                    {expandedEntity.kind === "folder" && getParentFolderPath(expandedEntity.value) && (
                      <div
                        className="truncate text-[12.5px] text-zinc-300 font-medium"
                        title={expandedEntity.value}
                      >
                        {getParentFolderPath(expandedEntity.value)}
                      </div>
                    )}
                    <div className="truncate text-[12.5px] text-[var(--accent)] font-semibold">
                      {tr(ENTITY_TABS.find((t) => t.key === expandedEntity.kind)?.label || "Сущность")} • {expandedEntityTracks.length} {tr("треков")}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      if (expandedEntityTracks.length > 0) {
                        playEphemeral(expandedEntityTracks[0], expandedEntityTracks);
                      }
                    }}
                    title={tr("Воспроизвести всё")}
                    className="flex h-7 w-7 items-center justify-center rounded-xl bg-[var(--accent)] text-[#0b0f19] shadow hover:brightness-110 active:opacity-80 transition-[opacity,filter] duration-150 cursor-pointer border-0"
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (expandedEntityTracks.length > 0) {
                        const shuffled = [...expandedEntityTracks].sort(() => Math.random() - 0.5);
                        playEphemeral(shuffled[0], shuffled);
                      }
                    }}
                    title={tr("Слушать вперемешку")}
                    className="flex h-7 w-7 items-center justify-center rounded-xl border-0 shadow-sm bg-white/5 text-zinc-300 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polyline points="16 3 21 3 21 8" />
                      <line x1="4" y1="20" x2="21" y2="3" />
                      <polyline points="21 16 21 21 16 21" />
                      <line x1="15" y1="15" x2="21" y2="21" />
                      <line x1="4" y1="4" x2="9" y2="9" />
                    </svg>
                  </button>
                </div>
              </div>

              {/* Quick filter in entity tracks */}
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={entityTrackSearch}
                  onChange={(e) => setEntityTrackSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setEntityTrackSearch("");
                  }}
                  placeholder={tr("Поиск по трекам…")}
                  className="w-full rounded-xl border-0 shadow-inner bg-[var(--panel)] pl-8 pr-8 py-1.5 text-[12.5px] text-white placeholder-zinc-400 outline-none focus:ring-1 focus:ring-[var(--accent)]"
                />
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="absolute left-2.5 top-2.5 text-zinc-400 pointer-events-none">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                {entityTrackSearch.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setEntityTrackSearch("")}
                    className="absolute right-2 top-2 flex h-4 w-4 items-center justify-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-white transition-colors border-0 bg-transparent cursor-pointer"
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                )}
              </div>
            </div>

            {/* Vertical Entity Track List */}
            <div className="flex-1 overflow-y-auto divide-y divide-white/5 no-scrollbar">
              {filteredEntityTracks.length === 0 ? (
                <div className="flex h-32 items-center justify-center text-[12.5px] text-zinc-400">
                  {entityTrackSearch ? tr("Ничего не найдено") : tr("Треки отсутствуют")}
                </div>
              ) : (
                filteredEntityTracks.map((t, idx) => {
                  const isPlayingThis = currentTrack?.id === t.id && isPlaying;
                  const isSelected = sidebarSelectedIds.has(t.id);

                  return (
                    <div
                      key={`${t.id}-${idx}`}
                      data-sidebar-track-id={t.id}
                      onClick={(e) => handleSidebarTrackClick(e, t, idx, filteredEntityTracks)}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        const isAlreadySelected = sidebarSelectedIds.has(t.id);
                        if (isAlreadySelected && sidebarSelectedIds.size > 1) {
                          const selectedTracks = filteredEntityTracks.filter((x) => sidebarSelectedIds.has(x.id));
                          const ids = selectedTracks.map((x) => x.id);
                          startDrag(
                            e,
                            { type: "tracks", ids, count: ids.length },
                            `${ids.length} ${getFacetPlural("track", ids.length)}`,
                            expandedEntity?.label || tr("Выбранные треки"),
                          );
                        } else {
                          startDrag(
                            e,
                            { type: "track", id: t.id, title: t.title, artist: t.artist },
                            t.title,
                            t.artist,
                          );
                        }
                      }}
                      onDoubleClick={() => playEphemeral(t, expandedEntityTracks)}
                      onContextMenu={(e) => {
                        if (sidebarSelectedIds.size > 1 && sidebarSelectedIds.has(t.id)) {
                          onTrackContextMenu(t, e, Array.from(sidebarSelectedIds));
                        } else {
                          onTrackContextMenu(t, e, [t.id]);
                        }
                      }}
                      className={`group flex items-center gap-2.5 px-3 py-2 text-[12.5px] transition-colors cursor-pointer select-none ${
                        isPlayingThis
                          ? isSelected
                            ? "bg-[color-mix(in_srgb,var(--accent)_24%,var(--panel-3))] text-white font-semibold shadow-[inset_3px_0_0_var(--accent)]"
                            : "bg-[var(--accent)]/15 text-[var(--accent)] font-semibold"
                          : isSelected
                          ? "bg-[color-mix(in_srgb,var(--accent)_18%,var(--panel-3))] text-white font-medium shadow-[inset_3px_0_0_var(--accent)]"
                          : "text-zinc-200 hover:bg-[var(--panel-3)]"
                      }`}
                    >
                      <div
                        style={{ width: `${entityTrackNoWidth}px` }}
                        className="flex-none font-mono text-[12.5px] text-zinc-400 font-semibold text-center truncate px-0.5 overflow-hidden"
                        title={String(idx + 1)}
                      >
                        {isPlayingThis ? (
                          <svg className="w-2.5 h-2.5 mx-auto text-[var(--accent)] fill-current animate-pulse flex-none" viewBox="0 0 24 24">
                            <polygon points="5 3 19 12 5 21 5 3" />
                          </svg>
                        ) : (
                          idx + 1
                        )}
                      </div>

                      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
                        <span className="truncate text-[13px] font-semibold text-white group-hover:text-[var(--accent)] transition-colors" title={t.title}>
                          {t.title}
                        </span>
                        <span className="truncate text-[12.5px] text-zinc-300 font-medium" title={`${t.artist || "—"}${t.album ? ` • ${t.album}` : ""}`}>
                          {t.artist || "—"}{t.album ? ` • ${t.album}` : ""}
                        </span>
                      </div>

                      <div className="flex-none font-mono text-[12.5px] font-semibold text-zinc-300 truncate overflow-hidden" title={fmtTime(t.duration_ms)}>
                        {fmtTime(t.duration_ms)}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Entity Footer Stats */}
            <div className="flex flex-none items-center justify-between border-0 bg-[var(--panel-3)] px-3.5 py-2 text-[12.5px] font-mono font-semibold text-zinc-300 shadow-sm">
              <span>{filteredEntityTracks.length} {tr("треков")}</span>
              <span>{fmtDurationLong(expandedEntityTotalDurationMs)}</span>
            </div>
          </div>
        ) : rightSidebarMode === "album" && expandedAlbum ? (
          <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
            {/* Album details header */}
            <div className="flex flex-none flex-col border-0 bg-[var(--panel-3)] p-3 gap-2.5 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <div className="flex flex-col min-w-0">
                  <div className="truncate text-[13.5px] font-bold text-white" title={expandedAlbum.name}>
                    {expandedAlbum.name}
                  </div>
                  <div className="truncate text-[12.5px] text-[var(--accent)] font-semibold" title={expandedAlbum.artist}>
                    {expandedAlbum.artist}
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => toggleFavoriteAlbum(expandedAlbum)}
                    title={isFavoriteAlbum(expandedAlbum.key, expandedAlbum.artist) ? tr("Удалить альбом из избранного") : tr("Добавить альбом в избранное")}
                    className={`flex h-7 w-7 items-center justify-center rounded-lg border-0 transition-colors text-[12.5px] shadow-sm cursor-pointer ${
                      isFavoriteAlbum(expandedAlbum.key, expandedAlbum.artist)
                        ? "bg-amber-400/25 text-amber-300 shadow-sm"
                        : "bg-white/10 text-[var(--text-dim)] hover:text-amber-300 hover:bg-white/15"
                    }`}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill={isFavoriteAlbum(expandedAlbum.key, expandedAlbum.artist) ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (expandedAlbumTracks.length > 0) {
                        playEphemeral(expandedAlbumTracks[0], expandedAlbumTracks);
                      }
                    }}
                    title={tr("Воспроизвести альбом")}
                    className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--accent)] text-[#0b0f19] shadow hover:brightness-110 active:opacity-80 transition-[opacity,filter] duration-150 cursor-pointer border-0"
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                      <polygon points="5 3 19 12 5 21 5 3" />
                    </svg>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (expandedAlbumTracks.length > 0) {
                        const shuffled = [...expandedAlbumTracks].sort(() => Math.random() - 0.5);
                        playEphemeral(shuffled[0], shuffled);
                      }
                    }}
                    title={tr("Слушать вперемешку")}
                    className="flex h-7 w-7 items-center justify-center rounded-lg border-0 shadow-sm bg-white/5 text-[var(--text-dim)] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polyline points="16 3 21 3 21 8" />
                      <line x1="4" y1="20" x2="21" y2="3" />
                      <polyline points="21 16 21 21 16 21" />
                      <line x1="15" y1="15" x2="21" y2="21" />
                      <line x1="4" y1="4" x2="9" y2="9" />
                    </svg>
                  </button>
                </div>
              </div>

              {/* Quick filter in album */}
              <div className="relative flex items-center">
                <input
                  type="text"
                  value={albumTrackSearch}
                  onChange={(e) => setAlbumTrackSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setAlbumTrackSearch("");
                  }}
                  placeholder={tr("Поиск по трекам альбома…")}
                  className="w-full rounded-xl border-0 shadow-inner bg-[var(--panel)] pl-8 pr-8 py-1.5 text-[12.5px] text-white placeholder-zinc-400 outline-none focus:ring-1 focus:ring-[var(--accent)]"
                />
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="absolute left-2.5 top-2.5 text-zinc-400 pointer-events-none">
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                {albumTrackSearch.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setAlbumTrackSearch("")}
                    title={tr("Очистить поиск (Esc)")}
                    className="absolute right-2 top-2 flex h-4 w-4 items-center justify-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-white transition-colors border-0 bg-transparent cursor-pointer"
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                )}
              </div>
            </div>

            {/* Vertical Album Track List */}
            <div className="flex-1 overflow-y-auto divide-y divide-white/5">
              {filteredAlbumTracks.length === 0 ? (
                <div className="flex h-48 flex-col items-center justify-center text-center text-[12.5px] text-zinc-400 p-4">
                  <span>{tr("Треки не найдены")}</span>
                </div>
              ) : (
                filteredAlbumTracks.map((t, idx) => {
                  const isPlayingThis = currentTrack?.id === t.id && isPlaying;
                  const isSelected = sidebarSelectedIds.has(t.id) || (sidebarSelectedIds.size === 0 && selectedTrackId === t.id);
                  const effectiveNo = getEffectiveTrackNo(t);
                  const trackNum = effectiveNo ? String(effectiveNo).padStart(2, "0") : String(idx + 1).padStart(2, "0");

                  return (
                    <div
                      key={`${t.id}-${idx}`}
                      data-sidebar-track-id={t.id}
                      onClick={(e) => handleSidebarTrackClick(e, t, idx, filteredAlbumTracks)}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        const isAlreadySelected = sidebarSelectedIds.has(t.id);
                        if (isAlreadySelected && sidebarSelectedIds.size > 1) {
                          const selectedTracks = filteredAlbumTracks.filter((x) => sidebarSelectedIds.has(x.id));
                          const ids = selectedTracks.map((x) => x.id);
                          startDrag(
                            e,
                            { type: "tracks", ids, count: ids.length },
                            `${ids.length} ${getFacetPlural("track", ids.length)}`,
                            expandedAlbum?.name || tr("Выбранные треки"),
                          );
                        } else {
                          startDrag(
                            e,
                            { type: "track", id: t.id, title: t.title, artist: t.artist },
                            t.title,
                            t.artist,
                          );
                        }
                      }}
                      onDoubleClick={() => playEphemeral(t, expandedAlbumTracks)}
                      onContextMenu={(e) => {
                        if (sidebarSelectedIds.size > 1 && sidebarSelectedIds.has(t.id)) {
                          onTrackContextMenu(t, e, Array.from(sidebarSelectedIds));
                        } else {
                          onTrackContextMenu(t, e, [t.id]);
                        }
                      }}
                      className={`group flex items-center gap-2 px-3 py-2 text-[12.5px] transition-colors cursor-pointer select-none ${
                        isPlayingThis
                          ? isSelected
                            ? "bg-[color-mix(in_srgb,var(--accent)_24%,var(--panel-3))] text-white font-semibold shadow-[inset_3px_0_0_var(--accent)]"
                            : "bg-[var(--accent)]/15 text-[var(--accent)] font-semibold"
                          : isSelected
                          ? "bg-[color-mix(in_srgb,var(--accent)_18%,var(--panel-3))] text-white font-medium shadow-[inset_3px_0_0_var(--accent)]"
                          : "text-zinc-200 hover:bg-[var(--panel-3)]"
                      }`}
                    >
                      {/* Track number / playing animation */}
                      <div
                        style={{ width: `${albumTrackNoWidth}px` }}
                        className="flex-none font-mono text-[12.5px] text-zinc-400 font-semibold text-center truncate px-0.5 overflow-hidden"
                        title={trackNum}
                      >
                        {isPlayingThis ? (
                          <svg className="w-2.5 h-2.5 mx-auto text-[var(--accent)] fill-current animate-pulse flex-none" viewBox="0 0 24 24">
                            <polygon points="5 3 19 12 5 21 5 3" />
                          </svg>
                        ) : (
                          trackNum
                        )}
                      </div>

                      {/* Title & Artist */}
                      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
                        <span className="truncate text-[13px] font-semibold text-white group-hover:text-[var(--accent)] transition-colors" title={t.title}>
                          {t.title}
                        </span>
                        <span className="truncate text-[12.5px] text-zinc-300 font-medium" title={t.artist}>
                          {t.artist}
                        </span>
                      </div>

                      {/* Duration */}
                      <div className="flex-none font-mono text-[12.5px] font-semibold text-zinc-300 truncate overflow-hidden" title={fmtTime(t.duration_ms)}>
                        {fmtTime(t.duration_ms)}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Album Footer Stats */}
            <div className="flex flex-none items-center justify-between border-0 bg-[var(--panel-3)] px-3.5 py-2 text-[12.5px] font-mono font-semibold text-zinc-300 shadow-sm">
              <span>{filteredAlbumTracks.length} {tr("треков")}</span>
              <span>{fmtDurationLong(expandedAlbumTotalDurationMs)}</span>
            </div>
          </div>
        ) : (
          /* Sidebar Content: STANDARD PLAYLIST TABS MODE */
          <div className="flex flex-1 flex-col min-h-0 overflow-hidden">
            {/* Playlist Header & Tabs */}
            <div className="flex flex-none flex-col border-0 bg-[var(--panel-3)] p-2 gap-2 shadow-sm">
              {/* Tabs row */}
              <div
                className="flex items-center gap-1 overflow-x-auto no-scrollbar"
                onWheel={(e) => {
                  if (e.deltaY !== 0) {
                    e.currentTarget.scrollLeft += e.deltaY;
                  }
                }}
              >
                {tabs.map((t) => {
                  const isActive = t.id === activeTab.id;
                  const isHovered = hoveredTabId === t.id || dragOverTabId === t.id;
                  return (
                    <button
                      key={t.id}
                      ref={(el) => {
                        if (isActive && el) {
                          el.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "nearest" });
                        }
                      }}
                      data-drop-tab-id={t.id}
                      onClick={() => onSelectTab(t.id)}
                      onContextMenu={(e) => onTabContextMenu?.(e, t)}
                      title={t.name}
                      className={`relative flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[12px] min-w-0 shrink transition-all select-none border-0 cursor-pointer ${
                        isHovered
                          ? "bg-[var(--accent)]/30 text-white font-bold ring-2 ring-[var(--accent)] shadow-[0_0_12px_var(--accent-glow)] scale-105"
                          : isActive
                          ? "bg-[var(--accent)]/20 text-[var(--accent)] font-bold border-0 shadow-sm"
                          : "text-zinc-400 hover:bg-[var(--panel)] hover:text-white"
                      }`}
                    >
                      {isHovered && (
                        <span className="absolute -top-1 -right-1 h-2 w-2 rounded-full bg-[var(--accent)] animate-ping" />
                      )}
                      <span className="truncate min-w-0 max-w-[180px]" title={t.name}>{t.name}</span>
                      {!t.isDefault && !t.isFavorites && !t.isSelection && (
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            onCloseTab(t.id);
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" || e.key === " ") {
                              e.stopPropagation();
                              onCloseTab(t.id);
                            }
                          }}
                          title={t.isPlayingSelection ? tr("Закрыть «Сейчас играет»") : tr("Удалить плейлист")}
                          className="flex-none rounded-md p-0.5 text-zinc-400 hover:bg-rose-500/20 hover:text-rose-300 transition-colors cursor-pointer"
                        >
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="flex-none pointer-events-none">
                            <line x1="18" y1="6" x2="6" y2="18" />
                            <line x1="6" y1="6" x2="18" y2="18" />
                          </svg>
                        </span>
                      )}
                    </button>
                  );
                })}
                <button
                  data-drop-new-tab="true"
                  onClick={onAddTab}
                  title={tr("Создать новый плейлист")}
                  className={`flex h-7 w-7 flex-none items-center justify-center rounded-lg border-0 bg-white/5 transition-all cursor-pointer ${
                    isNewTabHovered || isDragOverNewTab
                      ? "bg-[var(--accent)]/25 text-[var(--accent)] scale-110 shadow-[0_0_10px_var(--accent-glow)]"
                      : "text-zinc-400 hover:bg-white/10 hover:text-[var(--accent)]"
                  }`}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="flex-none">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                </button>
              </div>

              {/* Search in playlist and clear button */}
              <div className="flex items-center gap-1.5">
                <div className="relative flex-1 flex items-center">
                  <input
                    type="text"
                    value={playlistSearch}
                    onChange={(e) => setPlaylistSearch(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Escape") setPlaylistSearch("");
                    }}
                    placeholder={tr("Поиск в плейлисте…")}
                    className="w-full rounded-xl border-0 shadow-inner bg-[var(--panel)] pl-8 pr-8 py-1.5 text-[12.5px] text-white placeholder-zinc-400 outline-none focus:ring-1 focus:ring-[var(--accent)]"
                  />
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="absolute left-2.5 top-2.5 text-zinc-400 pointer-events-none">
                    <circle cx="11" cy="11" r="8" />
                    <line x1="21" y1="21" x2="16.65" y2="16.65" />
                  </svg>
                  {playlistSearch.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setPlaylistSearch("")}
                      title={tr("Очистить поиск (Esc)")}
                      className="absolute right-2 top-2 flex h-4 w-4 items-center justify-center rounded-full text-zinc-400 hover:bg-white/10 hover:text-white transition-colors border-0 bg-transparent cursor-pointer"
                    >
                      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                        <line x1="18" y1="6" x2="6" y2="18" />
                        <line x1="6" y1="6" x2="18" y2="18" />
                      </svg>
                    </button>
                  )}
                </div>
                {onRemoveDuplicates && (
                  <button
                    onClick={() => onRemoveDuplicates(activeTab.id)}
                    title={tr("Удалить дубликаты в плейлисте")}
                    className="flex h-7 w-7 flex-none items-center justify-center rounded-xl border-0 text-zinc-400 hover:bg-[var(--accent)]/15 hover:text-[var(--accent)] transition-colors shadow-sm cursor-pointer"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <rect x="9" y="9" width="13" height="13" rx="2" />
                      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                      <line x1="13" y1="15.5" x2="18" y2="15.5" />
                    </svg>
                  </button>
                )}
                <button
                  onClick={() => onClearTab(activeTab.id)}
                  title={tr("Очистить текущий плейлист")}
                  className="flex h-7 w-7 flex-none items-center justify-center rounded-xl border-0 text-zinc-400 hover:bg-[var(--accent)]/15 hover:text-[var(--accent)] transition-colors shadow-sm cursor-pointer"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Vertical Playlist Track List */}
            <div
              data-drop-table="true"
              className={`flex-1 overflow-y-auto divide-y divide-white/5 transition-colors ${
                (isTableHovered || isDraggingFiles) && rightSidebarMode === "playlist"
                  ? "bg-[var(--accent)]/10 ring-1 ring-inset ring-[var(--accent)]/30"
                  : ""
              }`}
            >
              {filteredPlaylistTracks.length === 0 ? (
                <div className="flex h-48 flex-col items-center justify-center text-center text-[12.5px] text-zinc-400 p-4">
                  <span>{tr("Плейлист пуст")}</span>
                  <span className="text-[12.5px] mt-1 text-[var(--text-faint)]/70">
                    {tr("Кликните по альбому в витрине, чтобы раскрыть его треки")}
                  </span>
                </div>
              ) : (
                filteredPlaylistTracks.map((t, idx) => {
                  const isPlayingThis = currentTrack?.id === t.id && isPlaying;
                  const isSelected = sidebarSelectedIds.has(t.id) || (sidebarSelectedIds.size === 0 && selectedTrackId === t.id);

                  return (
                    <div
                      key={`${t.id}-${idx}`}
                      data-sidebar-track-id={t.id}
                      onClick={(e) => handleSidebarTrackClick(e, t, idx, filteredPlaylistTracks)}
                      onPointerDown={(e) => {
                        if (e.button !== 0) return;
                        const isAlreadySelected = sidebarSelectedIds.has(t.id);
                        if (isAlreadySelected && sidebarSelectedIds.size > 1) {
                          const selectedTracks = filteredPlaylistTracks.filter((x) => sidebarSelectedIds.has(x.id));
                          const ids = selectedTracks.map((x) => x.id);
                          startDrag(
                            e,
                            { type: "tracks", ids, count: ids.length },
                            `${ids.length} ${getFacetPlural("track", ids.length)}`,
                            activeTab.name,
                          );
                        } else if (!activeTab.isSelection && !activeTab.isPlayingSelection) {
                          startDrag(
                            e,
                            { type: "reorder", tabId: activeTab.id, trackId: t.id, title: t.title, fromIndex: idx },
                            t.title,
                            trf("Строка {0}", idx + 1),
                          );
                        } else {
                          startDrag(
                            e,
                            { type: "track", id: t.id, title: t.title, artist: t.artist },
                            t.title,
                            t.artist,
                          );
                        }
                      }}
                      onDoubleClick={() => onPlayTrack(t, displayedTracks)}
                      onContextMenu={(e) => {
                        if (sidebarSelectedIds.size > 1 && sidebarSelectedIds.has(t.id)) {
                          onTrackContextMenu(t, e, Array.from(sidebarSelectedIds));
                        } else {
                          onTrackContextMenu(t, e, [t.id]);
                        }
                      }}
                      className={`group flex items-center gap-2.5 px-3 py-2 text-[12.5px] transition-colors cursor-pointer select-none ${
                        isPlayingThis
                          ? isSelected
                            ? "bg-[color-mix(in_srgb,var(--accent)_24%,var(--panel-3))] text-white font-semibold shadow-[inset_3px_0_0_var(--accent)]"
                            : "bg-[var(--accent)]/15 text-[var(--accent)] font-semibold"
                          : isSelected
                          ? "bg-[color-mix(in_srgb,var(--accent)_18%,var(--panel-3))] text-white font-medium shadow-[inset_3px_0_0_var(--accent)]"
                          : "text-zinc-200 hover:bg-[var(--panel-3)]"
                      }`}
                    >
                      {/* Track number / playing animation */}
                      <div
                        style={{ width: `${playlistTrackNoWidth}px` }}
                        className="flex-none font-mono text-[12.5px] text-zinc-400 font-semibold text-center truncate px-0.5 overflow-hidden"
                        title={String(idx + 1)}
                      >
                        {isPlayingThis ? (
                          <svg className="w-2.5 h-2.5 mx-auto text-[var(--accent)] fill-current animate-pulse flex-none" viewBox="0 0 24 24">
                            <polygon points="5 3 19 12 5 21 5 3" />
                          </svg>
                        ) : (
                          idx + 1
                        )}
                      </div>

                      {/* Title & Artist */}
                      <div className="flex-1 min-w-0 flex flex-col overflow-hidden">
                        <span className="truncate text-[13px] font-semibold text-white group-hover:text-[var(--accent)] transition-colors" title={t.title}>
                          {t.title}
                        </span>
                        <span className="truncate text-[12.5px] text-zinc-300 font-medium" title={t.artist}>
                          {t.artist}
                        </span>
                      </div>

                      {/* Duration */}
                      <div className="flex-none font-mono text-[12.5px] font-semibold text-zinc-300 truncate overflow-hidden" title={fmtTime(t.duration_ms)}>
                        {fmtTime(t.duration_ms)}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Playlist Footer Stats */}
            <div className="flex flex-none items-center justify-between border-0 bg-[var(--panel-3)] px-3.5 py-2 text-[12.5px] font-mono font-semibold text-zinc-300 shadow-sm">
              <span>{filteredPlaylistTracks.length} {tr("треков")}</span>
              <span>
                {fmtTime(filteredPlaylistTracks.reduce((acc, x) => acc + x.duration_ms, 0))}
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

