import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { formatError } from "./lib/errors";
import { open as openFolderDialog } from "@tauri-apps/plugin-dialog";
import { library, player, queue, replaygainApi, system, videoApi, watch } from "./api";
import type { ColFacet, ColConfig } from "./components/FacetColumn";
import { FACET_KEYS, FacetColumn, getFacetPlural } from "./components/FacetColumn";
import { MenuPortal, useMenu, type MenuItem } from "./components/Dropdown";
import { PreviewPanel } from "./components/PreviewPanel";
import { PlaylistTable } from "./components/PlaylistTable";
import { TransportBar } from "./components/TransportBar";
import { SlimNavRail } from "./components/SlimNavRail";
import { TagEditorModal } from "./components/TagEditorModal";
import { UpNextModal } from "./components/UpNextModal";
import { SettingsModal, type SettingsTabKey } from "./components/SettingsModal";
import { FavoritesModal } from "./components/FavoritesModal";
import { ConverterModal } from "./components/ConverterModal";
import { TitleBar } from "./components/TitleBar";
import { CommandPalette, type CommandPaletteItem } from "./components/CommandPalette";
import { CinemaIcon } from "./components/CinemaIcon";
import { QueueListIcon } from "./components/icons";
import { applyAppTheme } from "./lib/themes";
import { cloneDspChain } from "./lib/dsp";
import {
  AlbumIcon,
  buildLanguageCommandItems,
  buildThemeCommandItems,
  CpCompassIcon,
  CpDatabaseIcon,
  CpLyricsIcon,
  CpSettingsIcon,
  CpWaveformIcon,
  FolderOpenIcon,
  HeadphonesIcon,
  MusicNoteIcon,
  PlayIcon,
  RefreshIcon,
  SearchIcon,
  SlidersIcon,
  StarIcon,
} from "./lib/commandIcons";
import { FoldersPopover, LibraryPopover } from "./components/NavRailPopovers";
import { SafeModeModal } from "./components/SafeModeModal";
import { usePromptDialog } from "./components/PromptDialog";
import { AppDialogHost } from "./components/AppDialogHost";
import { appDialog } from "./lib/appDialog";
import { ShowcaseView, type ShowcaseEntity } from "./components/ShowcaseView";
import { isCompilationArtist, matchesFilters, sortPlaylistTracks, type AlbumItem, type SortCol, type SortDir } from "./lib/albums";
import { useFavorites } from "./lib/favorites";
import { useSettings } from "./lib/settings";
import { appStorage } from "./lib/appStorage";
import { Visualizer } from "./components/Visualizer";
import { useResizeGroup, useSingleResize } from "./hooks/useResize";
import { useDspDeviceRouting } from "./hooks/useDspDeviceRouting";
import { useSystemSettingsSync } from "./hooks/useSystemSettingsSync";
import { useGlobalShortcuts } from "./hooks/useGlobalShortcuts";
import { clearArtCacheAll, clearArtCacheIds } from "./lib/artCache";
import {
  exportSinglePlaylistToFile,
  exportAllPlaylistsToFile,
  promptAndImportPlaylists,
} from "./lib/playlistExport";
import {
  DEFAULT_TAB_ID,
  FAVORITES_TAB_ID,
  SELECTION_TAB_ID,
  SELECTION_PLAYING_TAB_ID,
  getCustomPlaylistTrackIds,
  deriveDropName,
  deriveOpenFilesName,
  deriveTabNameFromPayload,
  loadTabs,
  FACET_LABEL_SHORT,
  clampButtonText,
  shortenDisplayValue,
  DEFAULT_COLS,
  loadCols,
  type PlaylistTab,
} from "./lib/playlistHelpers";
import type { FacetFilter, FacetKind, PlayerSnapshot, ScanProgressPayload, Track } from "./types";
import { DragProvider, useDragDrop } from "./context/DragContext";
import { tr, trf, getIntlLocale, useLanguage } from "./lib/i18n";

export {
  DEFAULT_TAB_ID,
  FAVORITES_TAB_ID,
  SELECTION_TAB_ID,
  SELECTION_PLAYING_TAB_ID,
  getCustomPlaylistTrackIds,
  clampButtonText,
  DEFAULT_COLS,
  type PlaylistTab,
};

function AppContent() {
  const appLang = useLanguage();
  const { setDropHandler, hoveredTabId, startDrag, isDragging, isShowcaseHovered, isNewTabHovered } = useDragDrop();
  const isDraggingRef = useRef(isDragging);
  useEffect(() => {
    isDraggingRef.current = isDragging;
  }, [isDragging]);
  const [tabs, setTabs] = useState<PlaylistTab[]>(loadTabs);
  const [activeTabId, setActiveTabId] = useState<string>(() => {
    try {
      const saved = appStorage.getItem("wavedrift.activeTabId.v1");
      if (saved === DEFAULT_TAB_ID) return FAVORITES_TAB_ID;
      if (saved) return saved;
    } catch {}
    return SELECTION_TAB_ID;
  });
  const [previousPlaylistTabId, setPreviousPlaylistTabId] = useState<string | null>(null);

  // Clean up legacy persisted key and auto-clear return button if user navigates away from the Selection tab
  useEffect(() => {
    try {
      appStorage.removeItem("wavedrift.previousPlaylistTabId.v1");
    } catch {}
  }, []);

  // One-time sync of the Cinema Beta toggle into Rust's `ui_state` at
  // startup — self-heals an existing install's localStorage value into the
  // Rust-side mirror the tray menu and file-association routing read (added
  // alongside this toggle, so pre-existing installs otherwise stay at the
  // Rust default of "disabled" until the checkbox is touched once).
  useEffect(() => {
    videoApi.setEnabled(settings.cinemaEnabled).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (activeTabId !== SELECTION_TAB_ID) {
      setPreviousPlaylistTabId(null);
    }
  }, [activeTabId]);
  const [selectedTrackId, setSelectedTrackId] = useState<number | null>(() => {
    try {
      const saved = appStorage.getItem("wavedrift.selectedTrackId.v1");
      if (saved) return JSON.parse(saved);
    } catch {}
    return null;
  });
  const [selectedTrackIds, setSelectedTrackIds] = useState<number[]>(() => {
    try {
      const saved = appStorage.getItem("wavedrift.selectedTrackIds.v1");
      if (saved) return JSON.parse(saved);
    } catch {}
    return [];
  });
  const [sendTargetTabId, setSendTargetTabId] = useState<string>(FAVORITES_TAB_ID);
  const [dragOverTabId, setDragOverTabId] = useState<string | null>(null);
  const [isDragOverNewTab, setIsDragOverNewTab] = useState(false);
  const [isDraggingFiles, setIsDraggingFiles] = useState(false);
  const [customTracks, setCustomTracks] = useState<Track[]>([]);
  const [librarySelectionQueue, setLibrarySelectionQueue] = useState<Track[] | null>(null);
  const [playingContextTabId, setPlayingContextTabId] = useState<string | null>(() => {
    try {
      return appStorage.getItem("wavedrift.playingContextTabId.v1");
    } catch {}
    return null;
  });
  const playingSelectionTrackIdsRef = useRef<number[]>(
    (() => {
      try {
        const saved = appStorage.getItem("wavedrift.playingSelectionTrackIds.v1");
        if (saved) return JSON.parse(saved);
      } catch {}
      return loadTabs().find((t) => t.id === SELECTION_PLAYING_TAB_ID)?.trackIds ?? [];
    })()
  );
  const activeTabIdRef = useRef(activeTabId);
  useEffect(() => {
    activeTabIdRef.current = activeTabId;
  }, [activeTabId]);

  const activeTabIdMountedRef = useRef(false);
  useEffect(() => {
    if (!activeTabIdMountedRef.current) {
      activeTabIdMountedRef.current = true;
      return;
    }
    try {
      appStorage.setItem("wavedrift.activeTabId.v1", activeTabId);
    } catch {}
  }, [activeTabId]);

  const playingContextMountedRef = useRef(false);
  useEffect(() => {
    if (!playingContextMountedRef.current) {
      playingContextMountedRef.current = true;
      return;
    }
    try {
      if (playingContextTabId) {
        appStorage.setItem("wavedrift.playingContextTabId.v1", playingContextTabId);
      } else {
        appStorage.removeItem("wavedrift.playingContextTabId.v1");
      }
    } catch {}
  }, [playingContextTabId]);

  const selectedTrackIdMountedRef = useRef(false);
  useEffect(() => {
    if (!selectedTrackIdMountedRef.current) {
      selectedTrackIdMountedRef.current = true;
      return;
    }
    try {
      if (selectedTrackId != null) {
        appStorage.setItem("wavedrift.selectedTrackId.v1", JSON.stringify(selectedTrackId));
      } else {
        appStorage.removeItem("wavedrift.selectedTrackId.v1");
      }
    } catch {}
  }, [selectedTrackId]);

  const selectedTrackIdsMountedRef = useRef(false);
  useEffect(() => {
    if (!selectedTrackIdsMountedRef.current) {
      selectedTrackIdsMountedRef.current = true;
      return;
    }
    try {
      if (selectedTrackIds.length > 0) {
        appStorage.setItem("wavedrift.selectedTrackIds.v1", JSON.stringify(selectedTrackIds));
      } else {
        appStorage.removeItem("wavedrift.selectedTrackIds.v1");
      }
    } catch {}
  }, [selectedTrackIds]);

  const queueInitializedRef = useRef(false);
  useEffect(() => {
    try {
      const raw = appStorage.getItem("wavedrift.selectionQueueIds.v1");
      if (raw) {
        const ids: number[] = JSON.parse(raw);
        if (Array.isArray(ids) && ids.length > 0) {
          library
            .tracksByIds(ids)
            .then((loaded) => {
              queueInitializedRef.current = true;
              if (loaded.length > 0) {
                setLibrarySelectionQueue(loaded);
              }
            })
            .catch(() => {
              queueInitializedRef.current = true;
            });
          return;
        }
      }
    } catch {}
    queueInitializedRef.current = true;
  }, []);

  useEffect(() => {
    if (!queueInitializedRef.current) return;
    try {
      if (librarySelectionQueue && librarySelectionQueue.length > 0) {
        appStorage.setItem(
          "wavedrift.selectionQueueIds.v1",
          JSON.stringify(librarySelectionQueue.map((t) => t.id)),
        );
      } else {
        appStorage.removeItem("wavedrift.selectionQueueIds.v1");
      }
    } catch {}
  }, [librarySelectionQueue]);

  const [playlistSortCol, setPlaylistSortCol] = useState<SortCol>(() => {
    try {
      const saved = appStorage.getItem("wavedrift.playlistSortCol.v1");
      if (
        saved &&
        [
          "track_number",
          "title",
          "filename",
          "artist",
          "album",
          "album_artist",
          "bitrate",
          "play_count",
          "year",
          "genre",
          "duration",
        ].includes(saved)
      ) {
        return saved as SortCol;
      }
    } catch {}
    return "track_number";
  });

  const [playlistSortDir, setPlaylistSortDir] = useState<SortDir>(() => {
    try {
      const saved = appStorage.getItem("wavedrift.playlistSortDir.v1");
      if (saved === "asc" || saved === "desc") {
        return saved as SortDir;
      }
    } catch {}
    return "asc";
  });

  const handlePlaylistSortChange = useCallback((col: SortCol, dir: SortDir) => {
    setPlaylistSortCol(col);
    setPlaylistSortDir(dir);
    try {
      appStorage.setItem("wavedrift.playlistSortCol.v1", col);
      appStorage.setItem("wavedrift.playlistSortDir.v1", dir);
    } catch {}
  }, []);

  const [playlistNotice, setPlaylistNotice] = useState<string | null>(null);
  const playlistNoticeTimerRef = useRef<number | null>(null);
  const showPlaylistNotice = useCallback((msg: string) => {
    if (playlistNoticeTimerRef.current) {
      window.clearTimeout(playlistNoticeTimerRef.current);
    }
    setPlaylistNotice(msg);
    playlistNoticeTimerRef.current = window.setTimeout(() => {
      setPlaylistNotice(null);
      playlistNoticeTimerRef.current = null;
    }, 2500);
  }, []);

  useEffect(() => {
    return () => {
      if (playlistNoticeTimerRef.current) {
        window.clearTimeout(playlistNoticeTimerRef.current);
      }
    };
  }, []);

  const activeTab = tabs.find((t) => t.id === activeTabId) ?? tabs[1] ?? tabs[0];
  const isSelectionActive = activeTab.id === SELECTION_TAB_ID;
  // search is always stored on SELECTION_TAB — even while SELECTION_PLAYING_TAB
  // is the activeTabId (after clicking a track in library mode).  Reading
  // activeTab.search was the bug: if the user cleared the search box while
  // SELECTION_PLAYING_TAB was active, setActiveSearch wrote "" into
  // SELECTION_PLAYING_TAB while SELECTION_TAB kept the old text, which
  // reappeared the next time the user clicked anything that switched back to
  // SELECTION_TAB.
  const selectionTab = tabs.find((t) => t.id === SELECTION_TAB_ID);
  const search = (activeTabId === SELECTION_PLAYING_TAB_ID
    ? selectionTab?.search
    : activeTab.search) ?? "";
  const [filters, setFilters] = useState<FacetFilter[]>(() => {
    try {
      const saved = appStorage.getItem("wavedrift.selectionFilters.v1");
      if (saved) return JSON.parse(saved);
    } catch {}
    return [];
  });

  const filtersMountedRef = useRef(false);
  useEffect(() => {
    if (!filtersMountedRef.current) {
      filtersMountedRef.current = true;
      return;
    }
    try {
      if (filters.length > 0) {
        appStorage.setItem("wavedrift.selectionFilters.v1", JSON.stringify(filters));
      } else {
        appStorage.removeItem("wavedrift.selectionFilters.v1");
      }
    } catch {}
  }, [filters]);

  const [tracks, setTracks] = useState<Track[]>([]);
  const [allLibraryTracks, setAllLibraryTracks] = useState<Track[]>([]);
  const [total, setTotal] = useState(0);
  const [currentTrack, setCurrentTrack] = useState<Track | null>(null);

  const {
    favorites,
    totalCount: favoritesTotalCount,
    toggleTrack: toggleFavTrack,
    toggleAlbum: toggleFavAlbum,
    removeTrack: removeFavTrack,
    clearAll: clearAllFavorites,
    isFavoriteTrack,
    isFavoriteAlbum,
  } = useFavorites();

  const isFavoritesActive = activeTab.id === FAVORITES_TAB_ID || !!activeTab.isFavorites;

  const favoriteFullTracks = useMemo(() => {
    const trackMapById = new Map<number, Track>();
    const trackMapByPath = new Map<string, Track>();
    const all = allLibraryTracks.length > 0 ? allLibraryTracks : tracks;
    for (const t of all) {
      trackMapById.set(t.id, t);
      if (t.path) trackMapByPath.set(t.path, t);
    }
    return favorites.tracks.map((fav) => {
      const full = trackMapById.get(fav.id) || (fav.path ? trackMapByPath.get(fav.path) : undefined);
      if (full) return full;
      return {
        id: fav.id,
        path: fav.path,
        folder: "",
        duration_ms: fav.duration_ms || 0,
        sample_rate: null,
        channels: null,
        codec: null,
        bitrate_kbps: null,
        title: fav.title,
        artist: fav.artist,
        album_artist: fav.album_artist || "",
        album: fav.album || "",
        genre: "",
        year: fav.year ?? null,
        track_no: fav.track_no ?? null,
        added_at: fav.addedAt,
        missing: false,
        has_art: fav.has_art,
        art_hash: fav.art_hash,
      };
    });
  }, [favorites.tracks, allLibraryTracks, tracks]);

  useEffect(() => {
    const favIds = favorites.tracks.map((t) => t.id);
    const favPaths = favorites.tracks.map((t) => t.path);
    setTabs((prev) =>
      prev.map((t) =>
        t.isFavorites || t.id === FAVORITES_TAB_ID
          ? { ...t, trackIds: favIds, trackPaths: favPaths }
          : t,
      ),
    );
  }, [favorites.tracks]);

  const selectionTracks = useMemo(() => {
    if (librarySelectionQueue != null) return librarySelectionQueue;
    if (selectedTrackIds.length > 0) {
      const filtered = tracks.filter((t) => selectedTrackIds.includes(t.id));
      if (filtered.length > 0) return filtered;
    }
    if (selectedTrackId != null) {
      const match = tracks.find((t) => t.id === selectedTrackId);
      if (match) return [match];
    }
    return tracks;
  }, [librarySelectionQueue, selectedTrackIds, selectedTrackId, tracks]);

  // Prune any stale track selection IDs that no longer exist in the freshly filtered tracks
  useEffect(() => {
    if (tracks.length === 0) return;
    const trackIdSet = new Set(tracks.map((t) => t.id));
    if (selectedTrackId != null && !trackIdSet.has(selectedTrackId)) {
      setSelectedTrackId(null);
    }
    if (selectedTrackIds.length > 0) {
      const remaining = selectedTrackIds.filter((id) => trackIdSet.has(id));
      if (remaining.length !== selectedTrackIds.length) {
        setSelectedTrackIds(remaining);
      }
    }
  }, [tracks, selectedTrackId, selectedTrackIds]);

  const displayedTracks = isSelectionActive
    ? selectionTracks
    : isFavoritesActive
    ? search.trim()
      ? favoriteFullTracks.filter((t) => {
          const q = search.trim().toLowerCase();
          return (
            t.title.toLowerCase().includes(q) ||
            (t.artist || "").toLowerCase().includes(q) ||
            (t.album || "").toLowerCase().includes(q)
          );
        })
      : favoriteFullTracks
    : search.trim()
    ? customTracks.filter((t) => {
        const q = search.trim().toLowerCase();
        return (
          t.title.toLowerCase().includes(q) ||
          (t.artist || "").toLowerCase().includes(q) ||
          (t.album_artist || "").toLowerCase().includes(q) ||
          (t.album || "").toLowerCase().includes(q)
        );
      })
    : customTracks;

  const currentSelectionTracks = selectionTracks;

  // Library Selection behavior:
  // When tracks play from Library Selection, they play inside Library Selection (active tab stays there).
  // When the user selects a DIFFERENT set of tracks in Library Selection (e.g. clicks another album/artist/filter),
  // the previously playing tracks are moved into "Library selection (playing)" so playback continues seamlessly,
  // while "Library selection" displays the new tracks.
  useEffect(() => {
    if (playingContextTabId !== SELECTION_TAB_ID) return;
    const playingIds = playingSelectionTrackIdsRef.current;
    if (playingIds.length === 0) return;

    const currentIds = currentSelectionTracks.map((t) => t.id);
    if (currentIds.length === 0) return;

    const isSame =
      currentIds.length === playingIds.length &&
      currentIds.every((id, idx) => id === playingIds[idx]);

    if (!isSame) {
      setTabs((prev) => {
        const hasTab = prev.some((tab) => tab.id === SELECTION_PLAYING_TAB_ID);
        if (hasTab) {
          return prev.map((tab) =>
            tab.id === SELECTION_PLAYING_TAB_ID ? { ...tab, trackIds: playingIds } : tab,
          );
        }
        return [
          ...prev,
          {
            id: SELECTION_PLAYING_TAB_ID,
            name: tr("Сейчас играет"),
            isPlayingSelection: true,
            trackIds: playingIds,
          },
        ];
      });
      setPlayingContextTabId(SELECTION_PLAYING_TAB_ID);
    }
  }, [currentSelectionTracks, playingContextTabId]);

  const [cols, setCols] = useState<ColConfig[]>(loadCols);
  const [maximizedColId, setMaximizedColId] = useState<string | null>(null);

  const [folders, setFolders] = useState<string[]>([]);
  const [folderStats, setFolderStats] = useState<Record<string, { track_count: number; total_bytes: number }>>({});
  const [foldersOpen, setFoldersOpen] = useState(false);
  const [clearingLibrary, setClearingLibrary] = useState(false);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [requestedSettingsTab, setRequestedSettingsTab] = useState<SettingsTabKey | null>(null);
  const [favoritesOpen, setFavoritesOpen] = useState(false);

  const [scrollRequestId, setScrollRequestId] = useState<number>(0);
  const triggerFacetScroll = useCallback(() => setScrollRequestId((c) => c + 1), []);
  const [converterTracks, setConverterTracks] = useState<Track[] | null>(null);
  const [converterOpen, setConverterOpen] = useState(false);
  const [converterMinimized, setConverterMinimized] = useState(false);
  const [settings, updateSettings] = useSettings();

  const [globalError, setGlobalError] = useState<string | null>(null);
  const globalErrorTimerRef = useRef<number | null>(null);
  const showGlobalError = useCallback((message: string) => {
    setGlobalError(message);
    if (globalErrorTimerRef.current) clearTimeout(globalErrorTimerRef.current);
    globalErrorTimerRef.current = window.setTimeout(() => setGlobalError(null), 8000);
  }, []);

  const {
    safeModeModalReason,
    handleSafeModeModalChooseSafeMode,
    handleSafeModeModalChooseNormal,
    handleSafeModeModalChooseResetDsp,
  } = useSystemSettingsSync(settings, updateSettings, showGlobalError);

  const {
    activeOutputDevice,
    setActiveOutputDevice,
    effectiveDspChain,
    syncOutputDevices,
  } = useDspDeviceRouting(settings, updateSettings);

  // "Запоминать последний трек и позицию при закрытии" — save side. Kept as
  // a ref (not React state) since track id/position tick many times a
  // second while playing and don't need to trigger a render.
  const resumeStateRef = useRef<{ trackId: number; positionMs: number } | null>(null);
  const handleOpenAndPlayFilesRef = useRef<(paths: string[]) => Promise<void>>(() => Promise.resolve());
  const resumeSaveThrottleRef = useRef(0);
  const resumePlaybackOnStartupRef = useRef(settings.resumePlaybackOnStartup);
  resumePlaybackOnStartupRef.current = settings.resumePlaybackOnStartup;

  function saveResumeState(force: boolean) {
    if (!resumePlaybackOnStartupRef.current) return;
    const s = resumeStateRef.current;
    if (!s || s.trackId == null) return;
    const now = Date.now();
    if (!force && now - resumeSaveThrottleRef.current < 1000) return;
    resumeSaveThrottleRef.current = now;
    try {
      appStorage.setItem("wavedrift.resumePlayback.v1", JSON.stringify(s));
    } catch {}
  }
  const [showcaseFolder, setShowcaseFolder] = useState<string | null>(() => {
    try {
      return appStorage.getItem("wavedrift.showcaseFolder.v1");
    } catch {
      return null;
    }
  });
  useEffect(() => {
    try {
      if (showcaseFolder) {
        appStorage.setItem("wavedrift.showcaseFolder.v1", showcaseFolder);
      } else {
        appStorage.removeItem("wavedrift.showcaseFolder.v1");
      }
    } catch {}
  }, [showcaseFolder]);

  const [showcaseExpandedAlbumKey, setShowcaseExpandedAlbumKey] = useState<string | null>(() => {
    try {
      return appStorage.getItem("wavedrift.showcaseExpandedAlbumKey.v1");
    } catch {
      return null;
    }
  });
  useEffect(() => {
    try {
      if (showcaseExpandedAlbumKey) {
        appStorage.setItem("wavedrift.showcaseExpandedAlbumKey.v1", showcaseExpandedAlbumKey);
      } else {
        appStorage.removeItem("wavedrift.showcaseExpandedAlbumKey.v1");
      }
    } catch {}
  }, [showcaseExpandedAlbumKey]);

  const [showcaseEntity, setShowcaseEntity] = useState<ShowcaseEntity>(() => {
    try {
      const saved = appStorage.getItem("wavedrift.showcaseEntity.v1");
      if (saved === "album" || saved === "artist" || saved === "albumArtist" || saved === "genre" || saved === "year" || saved === "folder") {
        return saved as ShowcaseEntity;
      }
    } catch {}
    return "album";
  });
  useEffect(() => {
    try {
      appStorage.setItem("wavedrift.showcaseEntity.v1", showcaseEntity);
    } catch {}
  }, [showcaseEntity]);

  const [scan, setScan] = useState<ScanProgressPayload | null>(null);
  const [rescanning, setRescanning] = useState(false);
  const isScanning = scan !== null || rescanning;
  const lastScanRefreshTimeRef = useRef(0);
  const pendingScanRefreshRef = useRef(false);
  const [libraryVersion, setLibraryVersion] = useState(0);

  const [snap, setSnap] = useState<PlayerSnapshot>({
    playing: false,
    position_ms: 0,
    duration_ms: 0,
    current_track_id: null,
    volume: 1,
    output_sample_rate: 44100,
    is_exclusive: false,
    exclusive_status: "shared",
  });
  const snapRef = useRef(snap);
  snapRef.current = snap;
  const playbackOriginRef = useRef<"playlist" | "facet" | "other">("playlist");
  const lastScrolledPlaylistTrackIdRef = useRef<number | null>(null);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const colsRef = useRef(cols);
  colsRef.current = cols;

  const handleAutoScrollToTrack = useCallback((t: Track) => {
    if (activeTabIdRef.current !== SELECTION_TAB_ID && filtersRef.current.length > 0) {
      const trackArtist = t.album_artist || t.artist;
      const hasMatchingFilter = filtersRef.current.some(
        (f) =>
          (f.kind === "albumArtist" && f.value.toLowerCase() === (t.album_artist || t.artist || "").toLowerCase()) ||
          (f.kind === "artist" && f.value.toLowerCase() === (t.artist || "").toLowerCase()) ||
          (f.kind === "album" && f.value.toLowerCase() === (t.album || "").toLowerCase()),
      );
      if (!hasMatchingFilter) {
        const hasAlbumArtistCol = colsRef.current.some((c) => c.facet === "albumArtist");
        const filterKind = hasAlbumArtistCol ? "albumArtist" : "artist";
        if (trackArtist) {
          setFilters([{ kind: filterKind, value: trackArtist }]);
        } else {
          setFilters([]);
        }
        setTimeout(() => {
          triggerFacetScroll();
        }, 80);
        return;
      }
    }
    requestAnimationFrame(() => {
      triggerFacetScroll();
    });
  }, [triggerFacetScroll]);

  const [windowHeight, setWindowHeight] = useState(() =>
    typeof window !== "undefined" ? window.innerHeight : 800
  );
  const autoLoweredRef = useRef(false);
  const manualVizOverrideRef = useRef(false);

  const [vizOn, setVizOn] = useState(() => {
    try {
      return appStorage.getItem("wavedrift.vizOn.v1") !== "0";
    } catch {
      return true;
    }
  });

  function toggleViz() {
    setVizOn((v) => {
      const next = !v;
      if (next && windowHeight < 720) {
        manualVizOverrideRef.current = true;
      } else {
        manualVizOverrideRef.current = false;
      }
      autoLoweredRef.current = false;
      try {
        appStorage.setItem("wavedrift.vizOn.v1", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }

  // Auto-lower spectrum in small windows (< 720px) to prevent sacrificing album previews & artwork
  useEffect(() => {
    const handleResize = () => {
      const h = window.innerHeight;
      setWindowHeight(h);
      if (h < 720) {
        setVizOn((prev) => {
          if (prev && !manualVizOverrideRef.current) {
            autoLoweredRef.current = true;
            return false;
          }
          return prev;
        });
      } else {
        manualVizOverrideRef.current = false;
        if (autoLoweredRef.current) {
          autoLoweredRef.current = false;
          setVizOn(true);
        }
      }
    };

    window.addEventListener("resize", handleResize);

    // Initial check on mount
    if (window.innerHeight < 720) {
      setVizOn((prev) => {
        if (prev) {
          autoLoweredRef.current = true;
          return false;
        }
        return prev;
      });
    }

    return () => window.removeEventListener("resize", handleResize);
  }, []);

  // Turn off backend FFT calculation and IPC emission when spectrum is not displayed
  useEffect(() => {
    const isNeeded = vizOn || settings.seekbarMode === "spectrum";
    player.setSpectrumEnabled(isNeeded).catch(() => {});
  }, [vizOn, settings.seekbarMode]);

  const [tagEditTracks, setTagEditTracks] = useState<Track[] | null>(null);
  const [upNextOpen, setUpNextOpen] = useState(false);
  const [explicitQueueCount, setExplicitQueueCount] = useState(0);
  const [filtersExpanded, setFiltersExpanded] = useState(false);
  const refreshExplicitQueueCount = useCallback(() => {
    queue
      .list()
      .then((ids) => setExplicitQueueCount(ids.length))
      .catch(() => {});
  }, []);
  useEffect(() => {
    refreshExplicitQueueCount();
  }, [refreshExplicitQueueCount]);
  const { promptText, dialogElement: promptDialogElement, isOpen: promptDialogOpen } = usePromptDialog();
  const isModalOpen =
    settingsOpen ||
    Boolean(tagEditTracks && tagEditTracks.length > 0) ||
    upNextOpen ||
    ((converterOpen || Boolean(converterTracks)) && !converterMinimized) ||
    promptDialogOpen;

  const menu = useMenu();
  const foldersBtnRef = useRef<HTMLButtonElement>(null);
  const rescanBtnRef = useRef<HTMLButtonElement>(null);
  const mainRef = useRef<HTMLDivElement>(null);
  const topBlockRef = useRef<HTMLDivElement>(null);
  const playlistSearchInputRef = useRef<HTMLInputElement>(null);
  const [topBlockHeight, setTopBlockHeight] = useState<number>(0);
  const [topBlockWidth, setTopBlockWidth] = useState<number>(0);

  useEffect(() => {
    const el = topBlockRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const h = Math.round(entry.contentRect.height);
        const w = Math.round(entry.contentRect.width);
        if (h > 0) setTopBlockHeight((prev) => (prev === h ? prev : h));
        if (w > 0) setTopBlockWidth((prev) => (prev === w ? prev : w));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const [previewCollapsed, setPreviewCollapsed] = useState(() => {
    try {
      return appStorage.getItem("wavedrift.previewCollapsed.v1") === "1";
    } catch {
      return false;
    }
  });

  const togglePreviewCollapse = useCallback(() => {
    setPreviewCollapsed((prev) => {
      const next = !prev;
      try {
        appStorage.setItem("wavedrift.previewCollapsed.v1", next ? "1" : "0");
      } catch {
        /* ignore */
      }
      return next;
    });
  }, []);

  const topSplit = useSingleResize("wavedrift.topRatio.v1", 42, 20, 78);
  const previewSplit = useSingleResize("wavedrift.previewW.v1", 300, 80, 640);

  const effectivePreviewWidth = useMemo(() => {
    if (previewCollapsed) return 0;
    let w = previewSplit.value;

    // If top block height is extremely small (< 120px), keep preview width proportionally compact
    if (topBlockHeight > 0 && topBlockHeight < 120) {
      w = Math.min(w, Math.max(80, Math.round(topBlockHeight * 1.6)));
    }

    // Auto-shrink / auto-collapse when window width is constrained ("при сворачивании/уменьшении окна")
    if (topBlockWidth > 0) {
      // If the container is very narrow (< 420px, like in the user screenshot of 376px),
      // auto-collapse preview so the playlist table gets 100% space and is never squashed into a 20px slice!
      if (topBlockWidth < 420) {
        return 0;
      }
      const minPlaylistW = 220;
      const maxAllowed = Math.max(0, topBlockWidth - minPlaylistW);
      w = Math.min(w, maxAllowed);
      // If available width is too small for album art (< 120px), collapse cleanly
      if (w < 120) {
        return 0;
      }
    }

    return w;
  }, [previewSplit.value, topBlockHeight, topBlockWidth, previewCollapsed]);

  const [previewViewMode, setPreviewViewMode] = useState<"cover" | "lyrics">("cover");

  const handleToggleLyrics = useCallback(() => {
    if (settings.layoutMode === "showcase") {
      updateSettings({ layoutMode: "studio" });
      setPreviewViewMode("lyrics");
      if (previewCollapsed) {
        setPreviewCollapsed(false);
        try {
          appStorage.setItem("wavedrift.previewCollapsed.v1", "0");
        } catch {
          /* ignore */
        }
      }
      return;
    }

    if (effectivePreviewWidth === 0) {
      if (previewCollapsed) {
        setPreviewCollapsed(false);
        try {
          appStorage.setItem("wavedrift.previewCollapsed.v1", "0");
        } catch {
          /* ignore */
        }
      }
      setPreviewViewMode("lyrics");
    } else if (previewViewMode === "lyrics") {
      setPreviewViewMode("cover");
    } else {
      setPreviewViewMode("lyrics");
    }
  }, [settings.layoutMode, effectivePreviewWidth, previewCollapsed, previewViewMode, updateSettings]);

  const isLyricsActive = settings.layoutMode === "studio"
    ? effectivePreviewWidth > 0 && previewViewMode === "lyrics"
    : false;

  const dockSplit = useSingleResize("wavedrift.dockHeight.v2", 180, 90, 380, true);

  const maxDockAllowed = useMemo(() => {
    // Leave at least 240px for top titlebar, transport, tabs, and minimal playlist rows
    return Math.min(380, Math.max(100, windowHeight - 240));
  }, [windowHeight]);

  const effectiveDockHeight = useMemo(() => {
    return Math.max(90, Math.min(dockSplit.value, maxDockAllowed));
  }, [dockSplit.value, maxDockAllowed]);

  const colGroup = useResizeGroup("wavedrift.cols.v2", 8);

  useEffect(() => colGroup.syncCount(cols.length), [cols.length, colGroup.syncCount]);
  useEffect(() => {
    try {
      appStorage.setItem("wavedrift.colsConfig.v6", JSON.stringify(cols));
    } catch {
      /* ignore */
    }
  }, [cols]);

  const [layoutResetKey, setLayoutResetKey] = useState(0);

  const resetLayout = useCallback(() => {
    try {
      // 1. Column configurations (Studio columns)
      appStorage.removeItem("wavedrift.colsConfig.v6");
      appStorage.removeItem("wavedrift.colsConfig.v5");
      appStorage.removeItem("wavedrift.colsConfig.v4");
      appStorage.removeItem("wavedrift.colsConfig.v3");
      appStorage.removeItem("wavedrift.colsConfig.v2");
      appStorage.removeItem("wavedrift.colsConfig.v1");
      appStorage.removeItem("wavedrift.cols.v2");
      appStorage.removeItem("wavedrift.cols.v1");

      // 2. Splitters and panel sizes
      appStorage.removeItem("wavedrift.topRatio.v1");
      appStorage.removeItem("wavedrift.previewW.v1");
      appStorage.removeItem("wavedrift.previewCollapsed.v1");
      appStorage.removeItem("wavedrift.dockHeight.v2");
      appStorage.removeItem("wavedrift.vizHeight.v1");

      // 3. Playlist columns (widths and visible/hidden columns)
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
      appStorage.removeItem("wavedrift.plCols.v2");
      appStorage.removeItem("wavedrift.plCols.v1");
      appStorage.removeItem("wavedrift.plCols.visible.v6");
      appStorage.removeItem("wavedrift.plCols.visible.v5");
      appStorage.removeItem("wavedrift.plCols.visible.v4");
      appStorage.removeItem("wavedrift.plCols.visible.v3");
      appStorage.removeItem("wavedrift.plCols.visible.v2");
      appStorage.removeItem("wavedrift.plCols.visible.v1");

      // 4. Cover sizes (Studio facets & Showcase)
      appStorage.removeItem("wavedrift_facet_tile_size_v2");
      appStorage.removeItem("wavedrift_facet_tile_size");
      appStorage.removeItem("wavedrift_showcase_tile_size");

      // 5. Clean up any dynamic facet-specific tile sizes and sort modes
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (
          k &&
          (k.startsWith("wavedrift_facet_tile_size") ||
            k.startsWith("wavedrift_facet_sort_mode") ||
            k.startsWith("wavedrift.plCols"))
        ) {
          keysToRemove.push(k);
        }
      }
      for (const k of keysToRemove) {
        appStorage.removeItem(k);
      }
    } catch {
      /* ignore */
    }
    setPreviewCollapsed(false);
    setCols(DEFAULT_COLS);
    topSplit.reset();
    previewSplit.reset();
    dockSplit.reset();
    colGroup.resetAll();
    setLayoutResetKey((k) => k + 1);
  }, [topSplit, previewSplit, dockSplit, colGroup]);

  useEffect(() => {
    try {
      const defaultTab = tabs.find((t) => t.id === DEFAULT_TAB_ID);
      if (defaultTab) {
        appStorage.setItem("wavedrift.defaultPlaylist.v1", JSON.stringify(defaultTab.trackIds ?? []));
        if (defaultTab.trackPaths) {
          appStorage.setItem("wavedrift.defaultPlaylistPaths.v1", JSON.stringify(defaultTab.trackPaths));
        }
      }
      const playingTab = tabs.find((t) => t.id === SELECTION_PLAYING_TAB_ID);
      if (playingTab) {
        appStorage.setItem("wavedrift.selectionPlayingPlaylist.v1", JSON.stringify(playingTab.trackIds ?? []));
      }
      const customTabs = tabs.filter(
        (t) => !t.isDefault && !t.isFavorites && !t.isSelection && !t.isPlayingSelection,
      );
      appStorage.syncPlaylists(
        customTabs.map((t) => ({
          id: t.id,
          name: t.name,
          trackIds: t.trackIds ?? [],
          trackPaths: t.trackPaths ?? [],
        }))
      );
    } catch {
      /* ignore */
    }
  }, [tabs]);

  useEffect(() => {
    if (isSelectionActive || isFavoritesActive) {
      return;
    }
    let active = true;
    const ids = activeTab.trackIds ?? [];
    const paths = activeTab.trackPaths ?? [];
    if (ids.length === 0 && paths.length === 0) {
      setCustomTracks([]);
      return;
    }
    library.tracksByIds(ids).then((loaded) => {
      if (!active) return;

      setCustomTracks((prev) => {
        if (
          prev.length === loaded.length &&
          prev.every((t, i) => t.id === loaded[i]?.id)
        ) {
          return prev;
        }
        return loaded;
      });

      // Synchronize tab trackIds and trackPaths when tracks have been deleted from DB
      if (loaded.length !== ids.length) {
        const loadedIds = loaded.map((t) => t.id);
        const loadedPaths = loaded.map((t) => t.path);
        setTabs((prev) =>
          prev.map((t) =>
            t.id === activeTab.id
              ? { ...t, trackIds: loadedIds, trackPaths: loadedPaths }
              : t
          )
        );
      } else if (settings.smartPlaylistTracking && loaded.length > 0 && (!paths || paths.length !== loaded.length)) {
        const loadedPaths = loaded.map((t) => t.path);
        setTabs((prev) =>
          prev.map((t) =>
            t.id === activeTab.id ? { ...t, trackPaths: loadedPaths } : t
          )
        );
      }
    });
    return () => {
      active = false;
    };
  }, [isSelectionActive, activeTabId, activeTab.trackIds, activeTab.trackPaths, libraryVersion, settings.smartPlaylistTracking]);

  const refreshTracksSeqRef = useRef(0);
  const refreshTracks = useCallback(async () => {
    const seq = ++refreshTracksSeqRef.current;
    try {
      const page = await library.query({ search: search || undefined, filters, limit: 100000 });
      if (seq !== refreshTracksSeqRef.current) return;
      setTracks(page.items);
      setTotal(page.total);
      if (filters.length === 0 && !search) {
        setAllLibraryTracks(page.items);
      }
    } catch {
      /* ignore */
    }
  }, [search, filters]);
  const refreshTracksRef = useRef(refreshTracks);
  refreshTracksRef.current = refreshTracks;

  const refreshFolderStats = useCallback(async () => {
    try {
      const statsList = await watch.getFolderStats();
      const statsMap: Record<string, { track_count: number; total_bytes: number }> = {};
      for (const s of statsList) {
        statsMap[s.path] = { track_count: s.track_count, total_bytes: s.total_bytes };
      }
      setFolderStats(statsMap);
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    // must match query.rs's clamp — a lower request limit here silently
    // truncates Showcase's album grid on a library bigger than the limit,
    // with no error and no indication anything's missing
    library.query({ limit: 100000 }).then((page) => {
      setAllLibraryTracks(page.items);
    }).catch(() => {});
    refreshFolderStats();
  }, [libraryVersion, refreshFolderStats]);

  const refreshFolders = useCallback(async () => {
    const list = await watch.list();
    setFolders(list);
    if (list.length === 0) {
      setShowcaseFolder(null);
    } else {
      setShowcaseFolder((prev) => {
        if (!prev) return null;
        const normPrev = prev.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        const exists = list.some((f) => {
          const normF = f.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
          return normPrev === normF || normPrev.startsWith(normF + "/");
        });
        return exists ? prev : null;
      });
    }
    refreshFolderStats();
  }, [refreshFolderStats]);

  useEffect(() => {
    refreshTracks();
  }, [refreshTracks]);

  useEffect(() => {
    refreshFolders();
    if (settings.wasapiExclusive) {
      player.setWasapiExclusive(true);
    }

    const tryResumeSavedTrack = () => {
      if (settings.resumePlaybackOnStartup) {
        try {
          const raw = appStorage.getItem("wavedrift.resumePlayback.v1");
          if (raw) {
            const saved = JSON.parse(raw) as { trackId: number; positionMs: number };
            if (saved?.trackId != null) {
              library
                .track(saved.trackId)
                .then((t) => {
                  if (!t) return;
                  resumeStateRef.current = saved;
                  return player
                    .play(saved.trackId, true)
                    .then(() => player.seek(Math.max(0, saved.positionMs)));
                })
                .then(() => player.snapshot().then(setSnap))
                .catch(() => {});
            }
          }
        } catch {}
      }
    };

    player
      .snapshot()
      .then(async (backendSnap) => {
        setSnap(backendSnap);

        // If backend already has an active track loaded (e.g. webview was killed or recovered):
        if (backendSnap.current_track_id != null) {
          resumeStateRef.current = {
            trackId: backendSnap.current_track_id,
            positionMs: backendSnap.position_ms,
          };
          const t = await library.track(backendSnap.current_track_id).catch(() => null);
          if (t) {
            setCurrentTrack(t);
          }
          // Do not disturb backend playback: audio continues seamlessly without resetting position or pausing!
          return;
        }

        // True cold start of the whole app: check CLI args or restore saved track
        try {
          const args = await system.getCliArgs().catch(() => []);
          if (args && args.length > 0) {
            handleOpenAndPlayFilesRef.current(args);
          } else {
            tryResumeSavedTrack();
          }
        } catch {
          tryResumeSavedTrack();
        }
      })
      .catch(() => {
        tryResumeSavedTrack();
      });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (snap.current_track_id == null) {
      setCurrentTrack(null);
      return;
    }
    let active = true;
    library.track(snap.current_track_id).then((t) => {
      if (active) {
        setCurrentTrack(t);
        if (
          playbackOriginRef.current === "playlist" &&
          settings.autoScrollToPlayingTrackFromPlaylist &&
          t &&
          lastScrolledPlaylistTrackIdRef.current !== t.id
        ) {
          lastScrolledPlaylistTrackIdRef.current = t.id;
          handleAutoScrollToTrack(t);
        }
      }
    });
    return () => {
      active = false;
    };
  }, [snap.current_track_id, settings.autoScrollToPlayingTrackFromPlaylist, handleAutoScrollToTrack]);

  // close the folders popover on an outside click or Escape
  useEffect(() => {
    if (!foldersOpen) return;
    const onClick = (e: MouseEvent) => {
      if (foldersBtnRef.current?.contains(e.target as Node)) return;
      if ((e.target as HTMLElement).closest("[data-folders-pop]")) return;
      setFoldersOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFoldersOpen(false);
    };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [foldersOpen]);

  // Same for the library (rescan/cache) popover
  useEffect(() => {
    if (!libraryOpen) return;
    const onClick = (e: MouseEvent) => {
      if (rescanBtnRef.current?.contains(e.target as Node)) return;
      if ((e.target as HTMLElement).closest("[data-library-pop]")) return;
      setLibraryOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLibraryOpen(false);
    };
    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [libraryOpen]);

  // Escape exits a maximized facet column
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && maximizedColId) setMaximizedColId(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [maximizedColId]);

  // Track scanning status in ref to prevent overlapping scans
  const isScanningRef = useRef(false);
  useEffect(() => {
    isScanningRef.current = isScanning;
  }, [isScanning]);

  // Fade length is a live backend setting (fill_output re-reads it every
  // callback) — this was previously a dead checkbox that never reached
  // Rust at all.
  useEffect(() => {
    player.setFadeMs(settings.fadeOnPauseMs).catch(() => {});
  }, [settings.fadeOnPauseMs]);

  // Only takes effect the next time the output stream (re)builds, not
  // mid-stream — see PlaybackAtomics::buffer_ms's doc comment.
  useEffect(() => {
    player.setBufferMs(settings.bufferSizeMs).catch(() => {});
  }, [settings.bufferSizeMs]);

  useEffect(() => {
    player.setOutputLimiterMode(settings.outputLimiterMode ?? "off").catch(() => {});
  }, [settings.outputLimiterMode]);

  // Synchronize cover art priority setting to backend
  useEffect(() => {
    system.setArtPreferEmbedded(settings.artPreferEmbedded).catch(() => {});
  }, [settings.artPreferEmbedded]);

  // The saved output device was only ever applied when the user picked it
  // in Settings — silently reverting to the system default on every launch
  useEffect(() => {
    if (settings.audioDeviceId) {
      player.setOutputDevice(settings.audioDeviceId).catch(() => {});
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // No frontend startup rescan here — the backend's own setup() already
  // does an unconditional "reconciling" scan_root pass over every watched
  // root on every launch (see lib.rs), so a second one triggered from here
  // was pure duplicate work with no way to actually opt out of scanning at
  // startup (the backend pass isn't gated by any setting).


  useEffect(() => {
    const unlisten: Array<() => void> = [];
    let active = true;

    let scanClearTimer: ReturnType<typeof setTimeout> | null = null;

    listen<ScanProgressPayload>("library:scan_progress", (e) => {
      if (!active) return;
      if (scanClearTimer) {
        clearTimeout(scanClearTimer);
        scanClearTimer = null;
      }
      const { done, total, phase } = e.payload;
      if (phase === "cancelled") {
        setScan(null);
        setRescanning(false);
        return;
      }
      // total===0 means the backend is still enumerating files (WalkDir phase)
      const finished = total > 0 && done >= total;
      if (finished) {
        setScan(e.payload);
        scanClearTimer = setTimeout(() => {
          if (active) {
            setScan(null);
            setRescanning(false);
          }
        }, 600);
      } else {
        setScan(e.payload);

        // 5-second periodic UI ingestion during active background scan
        const now = Date.now();
        if (now - lastScanRefreshTimeRef.current >= 5000) {
          if (isDraggingRef.current) {
            pendingScanRefreshRef.current = true;
          } else {
            lastScanRefreshTimeRef.current = now;
            pendingScanRefreshRef.current = false;
            refreshTracksRef.current();
            setLibraryVersion((v) => v + 1);
          }
        }
      }
    }).then((u) => (active ? unlisten.push(u) : u()));

    listen("library:scan_cancelled", () => {
      if (active) {
        if (scanClearTimer) {
          clearTimeout(scanClearTimer);
          scanClearTimer = null;
        }
        setScan(null);
        setRescanning(false);
      }
    }).then((u) => (active ? unlisten.push(u) : u()));

    listen("library:changed", () => {
      if (active) {
        if (scanClearTimer) {
          clearTimeout(scanClearTimer);
          scanClearTimer = null;
        }
        setScan(null);
        setRescanning(false);
        if (isDraggingRef.current) {
          pendingScanRefreshRef.current = true;
        } else {
          pendingScanRefreshRef.current = false;
          lastScanRefreshTimeRef.current = Date.now();
          refreshTracksRef.current();
          setLibraryVersion((v) => v + 1);
        }
      }
    }).then((u) => (active ? unlisten.push(u) : u()));

    listen<{ track_id: number; play_count: number; last_played_at: number }>("library:play_stats", (e) => {
      if (!active) return;
      const { track_id, play_count, last_played_at } = e.payload;
      const patchList = (list: Track[]) => {
        let touched = false;
        const next = list.map((t) => {
          if (t.id !== track_id) return t;
          touched = true;
          return { ...t, play_count, last_played_at };
        });
        return touched ? next : list;
      };
      setTracks((prev) => patchList(prev));
      setAllLibraryTracks((prev) => patchList(prev));
      setCustomTracks((prev) => patchList(prev));
      setLibrarySelectionQueue((prev) => (prev ? patchList(prev) : null));
      setCurrentTrack((prev) =>
        prev && prev.id === track_id ? { ...prev, play_count, last_played_at } : prev,
      );
    }).then((u) => (active ? unlisten.push(u) : u()));

    listen<{ track_id: number | null; message: string }>("player:error", (e) => {
      if (!active) return;
      showGlobalError(e.payload.message);
    }).then((u) => (active ? unlisten.push(u) : u()));

    listen("player:track_changed", () => {
      if (!active) return;
      refreshExplicitQueueCount();
      player.snapshot().then((s) => {
        setSnap(s);
        if (s.current_track_id != null) {
          resumeStateRef.current = { trackId: s.current_track_id, positionMs: s.position_ms };
          saveResumeState(true);
        }
      });
    }).then((u) => (active ? unlisten.push(u) : u()));

    listen("player:state", (e) => {
      if (!active) return;
      refreshExplicitQueueCount();
      player.snapshot().then((s) => {
        setSnap(s);
        if (s.current_track_id != null) {
          resumeStateRef.current = { trackId: s.current_track_id, positionMs: s.position_ms };
          // Save immediately on pause/stop so the position is fresh even if
          // the app is closed within the 5s periodic-save throttle window.
          if (e.payload === "paused" || e.payload === "stopped") {
            saveResumeState(true);
          }
        }
      });
    }).then((u) => (active ? unlisten.push(u) : u()));

    listen<{ position_ms: number; duration_ms: number }>("player:progress", (e) => {
      if (!active) return;
      if (!resumeStateRef.current) {
        const currentId = snapRef.current.current_track_id;
        if (currentId != null) {
          resumeStateRef.current = { trackId: currentId, positionMs: e.payload.position_ms };
        } else {
          return;
        }
      } else {
        resumeStateRef.current = { ...resumeStateRef.current, positionMs: e.payload.position_ms };
      }
      saveResumeState(false);
    }).then((u) => (active ? unlisten.push(u) : u()));

    listen<string[]>("open-files-requested", (e) => {
      if (!active || !e.payload || e.payload.length === 0) return;
      handleOpenAndPlayFilesRef.current(e.payload);
    }).then((u) => (active ? unlisten.push(u) : u()));

    return () => {
      active = false;
      unlisten.forEach((u) => u());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // When a Drag & Drop gesture ends, immediately flush any periodic scan update that was paused
  useEffect(() => {
    if (!isDragging && pendingScanRefreshRef.current) {
      pendingScanRefreshRef.current = false;
      lastScanRefreshTimeRef.current = Date.now();
      refreshTracksRef.current();
      setLibraryVersion((v) => v + 1);
    }
  }, [isDragging]);

  const handleImportPaths = useCallback(
    async (paths: string[], targetTabId?: string, createNewTab?: boolean) => {
      try {
        // Deliberately does NOT auto-open Cinema for dropped video files —
        // Studio and Cinema are separate surfaces, and dragging a file into
        // an already-open Studio window should always stay in Studio, the
        // same as it did before Cinema existed. Cinema is still reached
        // via its own button, or via Windows file associations (see
        // `handleOpenAndPlayFiles`, a genuinely different entry point for
        // "open this file with Wavedrift" launches, which keeps routing
        // video there).
        const ids = await library.importPaths(paths);
        if (ids.length === 0) {
          showGlobalError(tr("В перетащенном не найдено поддерживаемых аудиофайлов."));
          return;
        }
        const loaded = await library.tracksByIds(ids);
        if (loaded.length === 0) return;

        // 1. Explicit request to create a new tab (e.g. dropped on the "+" tab bar button)
        if (createNewTab) {
          const customCount = tabs.filter((t) => !t.isDefault && !t.isSelection && !t.isPlayingSelection).length + 1;
          const name =
            deriveDropName(paths) ??
            (paths.length > 1
              ? `${paths.length} ${getFacetPlural("track", paths.length)}`
              : trf("Плейлист {0}", customCount));
          const id = crypto.randomUUID();

          setCustomTracks(loaded);
          setTabs((prev) => [
            ...prev,
            {
              id,
              name,
              trackIds: ids,
              trackPaths: loaded.map((t) => t.path),
              search: "",
            },
          ]);
          setActiveTabId(id);
          refreshTracks();
          showPlaylistNotice(trf("Создан плейлист «{0}» ({1} {2})", name, loaded.length, getFacetPlural("track", loaded.length)));
          return;
        }

        // 2. Normal drop into playlist table / general window or onto a specific tab:
        const currentActiveId = activeTabIdRef.current;
        let destTabId = targetTabId;
        if (!destTabId) {
          if (currentActiveId && currentActiveId !== SELECTION_TAB_ID && currentActiveId !== SELECTION_PLAYING_TAB_ID) {
            destTabId = currentActiveId;
          } else {
            // When in Library Selection mode, drop routes directly to Default playlist!
            const defaultTab = tabs.find((t) => t.id === DEFAULT_TAB_ID || t.isDefault);
            destTabId = defaultTab?.id ?? DEFAULT_TAB_ID;
          }
        }

        const dropName = deriveDropName(paths);
        const targetTab = tabs.find((t) => t.id === destTabId);
        const currentIds = targetTab?.trackIds ?? [];
        const currentPaths = targetTab?.trackPaths ?? [];
        const nextIds = [...currentIds, ...ids];
        const nextPaths = [...currentPaths, ...loaded.map((x) => x.path)];

        setTabs((prev) =>
          prev.map((t) => {
            if (t.id !== destTabId) return t;
            const canRename =
              dropName && !t.isDefault && !t.isSelection && !t.isPlayingSelection && (t.trackIds ?? []).length === 0;
            return {
              ...t,
              name: canRename ? dropName : t.name,
              trackIds: nextIds,
              trackPaths: nextPaths,
            };
          }),
        );

        if (destTabId === currentActiveId) {
          setCustomTracks((prev) => [...prev, ...loaded]);
        } else {
          setActiveTabId(destTabId);
          library.tracksByIds(nextIds).then((allLoaded) => {
            setCustomTracks(allLoaded);
          }).catch(() => {
            setCustomTracks(loaded);
          });
        }
        refreshTracks();
        showPlaylistNotice(trf("Добавлено в «{0}»: {1} {2}", targetTab?.name || tr("Основной"), loaded.length, getFacetPlural("track", loaded.length)));
      } catch (err) {
        console.error("Failed to import dropped paths:", err);
        showGlobalError(trf("Не удалось импортировать перетащенные файлы: {0}", formatError(err)));
      }
    },
    [refreshTracks, showGlobalError, showPlaylistNotice, tabs],
  );

  const handleImportPathsRef = useRef(handleImportPaths);
  handleImportPathsRef.current = handleImportPaths;

  const handleOpenAndPlayFiles = useCallback(
    async (paths: string[]) => {
      if (!paths || paths.length === 0) return;
      try {
        const VIDEO_EXTS = new Set([
          "mp4", "mkv", "webm", "avi", "mov", "flv", "ts", "m4v", "wmv", "3gp", "ogv",
          "vob", "mpg", "mpeg", "m2ts", "mts", "divx", "rm", "rmvb", "asf"
        ]);
        const isVideo = (p: string) => {
          const ext = p.split(".").pop()?.toLowerCase() || "";
          return VIDEO_EXTS.has(ext);
        };
        // Unlike drag-and-drop into an already-open Studio window (see
        // `handleImportPaths`), this path is "open this file with
        // Wavedrift" — a Windows file association or CLI launch — where
        // routing video to Cinema is the expected, desired behavior (this
        // is how the user actually opens a video file from Explorer).
        const videoFiles = settings.cinemaEnabled ? paths.filter(isVideo) : [];
        const audioFiles = paths.filter((p) => !isVideo(p));

        if (videoFiles.length > 0) {
          await videoApi.openVideoWindow(videoFiles);
          showPlaylistNotice(trf("Открыто в Wavedrift Cinema: {0} видео", videoFiles.length));
        }

        if (audioFiles.length === 0) return;

        const ids = await library.importPaths(audioFiles);
        if (ids.length === 0) return;
        const loaded = await library.tracksByIds(ids);
        if (loaded.length === 0) return;

        const name = deriveOpenFilesName(audioFiles);
        const tabId = "external-playback";

        setCustomTracks(loaded);
        setTabs((prev) => {
          const exists = prev.some((t) => t.id === tabId);
          if (exists) {
            return prev.map((t) =>
              t.id === tabId
                ? { ...t, name, trackIds: ids, trackPaths: loaded.map((x) => x.path), search: "" }
                : t,
            );
          }
          return [
            ...prev,
            {
              id: tabId,
              name,
              trackIds: ids,
              trackPaths: loaded.map((x) => x.path),
              search: "",
            },
          ];
        });

        setActiveTabId(tabId);
        setPlayingContextTabId(tabId);
        setCurrentTrack(loaded[0]);
        await player.playInContext(ids, ids[0]);
        refreshTracks();
        showPlaylistNotice(trf("Воспроизведение: «{0}» ({1} {2})", name, loaded.length, getFacetPlural("track", loaded.length)));
      } catch (err) {
        console.error("Failed to open and play files:", err);
      }
    },
    [refreshTracks, showPlaylistNotice],
  );

  handleOpenAndPlayFilesRef.current = handleOpenAndPlayFiles;

  // File and folder drag & drop handling via native Tauri 2 Webview2 event.
  // Note: We deliberately DO NOT attach HTML5 `dragover` / `drop` listeners on window,
  // because in WebView2 calling `preventDefault()` on HTML5 `dragover` causes Chromium
  // to intercept the drop, breaking Tauri's native OLE `IDropTarget` (`onDragDropEvent`),
  // and in Chromium `e.dataTransfer.files[i].path` is always undefined.
  useEffect(() => {
    let mounted = true;
    let unlisten: (() => void) | undefined;
    let rafId: number | null = null;
    let lastPos: { x: number; y: number } | null = null;
    let currentDragOverTabId: string | null = null;
    let currentIsDragOverNewTab = false;

    const processDragOver = () => {
      rafId = null;
      if (!lastPos) return;
      const dpr = window.devicePixelRatio || 1;
      const el =
        document.elementFromPoint(lastPos.x / dpr, lastPos.y / dpr) ||
        document.elementFromPoint(lastPos.x, lastPos.y);
      const tabEl = el?.closest("[data-drop-tab-id]");
      const newTabId = tabEl ? tabEl.getAttribute("data-drop-tab-id") : null;
      const newIsNewTab = !tabEl && !!el?.closest("[data-drop-new-tab]");

      if (newTabId !== currentDragOverTabId) {
        currentDragOverTabId = newTabId;
        setDragOverTabId(newTabId);
      }
      if (newIsNewTab !== currentIsDragOverNewTab) {
        currentIsDragOverNewTab = newIsNewTab;
        setIsDragOverNewTab(newIsNewTab);
      }
    };

    getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (!mounted) return;
        const { payload } = event;
        if (payload.type === "over" || payload.type === "enter") {
          setIsDraggingFiles((prev) => (prev ? prev : true));
          if (payload.position) {
            lastPos = payload.position;
            if (!rafId) {
              rafId = requestAnimationFrame(processDragOver);
            }
          }
        } else if (payload.type === "leave") {
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
          lastPos = null;
          currentDragOverTabId = null;
          currentIsDragOverNewTab = false;
          setIsDraggingFiles(false);
          setDragOverTabId(null);
          setIsDragOverNewTab(false);
        } else if (payload.type === "drop") {
          if (rafId) {
            cancelAnimationFrame(rafId);
            rafId = null;
          }
          const dropPos = payload.position || lastPos;
          lastPos = null;
          currentDragOverTabId = null;
          currentIsDragOverNewTab = false;
          setIsDraggingFiles(false);
          setDragOverTabId(null);
          setIsDragOverNewTab(false);

          const paths = payload.paths;
          if (paths && paths.length > 0) {
            let targetTabId: string | undefined;
            let createNewTab = false;
            if (dropPos) {
              const dpr = window.devicePixelRatio || 1;
              const el =
                document.elementFromPoint(dropPos.x / dpr, dropPos.y / dpr) ||
                document.elementFromPoint(dropPos.x, dropPos.y);
              const tabEl = el?.closest("[data-drop-tab-id]");
              if (tabEl) {
                targetTabId = tabEl.getAttribute("data-drop-tab-id") || undefined;
              } else if (el?.closest("[data-drop-new-tab]")) {
                createNewTab = true;
              }
            }
            await handleImportPathsRef.current(paths, targetTabId, createNewTab);
          }
        }
      })
      .then((fn) => {
        if (mounted) unlisten = fn;
        else fn();
      })
      .catch(() => {});

    return () => {
      mounted = false;
      if (rafId) cancelAnimationFrame(rafId);
      unlisten?.();
    };
  }, []);

  useGlobalShortcuts({
    settings,
    settingsOpen,
    setSettingsOpen,
    commandPaletteOpen,
    setCommandPaletteOpen,
    activeTabIdRef,
    playlistSearchInputRef,
    handleImportPaths,
    showGlobalError,
  });

  const playTrack = useCallback(
    async (t: Track, customContext?: Track[]) => {
      const prevTrack = currentTrack;
      const prevPlayingContext = playingContextTabId;

      // Optimistic update: show the track in PreviewPanel immediately,
      // without waiting for the backend event → snapshot → library.track roundtrip.
      setCurrentTrack(t);

      if (settings.flushQueueOnManualChange && !customContext) {
        setLibrarySelectionQueue(null);
      }

      try {
        if (customContext && customContext.length > 0) {
          const finalIds = customContext.map((x) => x.id);
          if (activeTabId === SELECTION_TAB_ID) {
            playingSelectionTrackIdsRef.current = finalIds;
            try {
              appStorage.setItem("wavedrift.playingSelectionTrackIds.v1", JSON.stringify(finalIds));
            } catch {}
            setPlayingContextTabId(SELECTION_TAB_ID);
          } else {
            setPlayingContextTabId(activeTabId);
          }
          await player.playInContext(finalIds, t.id);
          return;
        }

        if (activeTabId === FAVORITES_TAB_ID) {
          const activeIds = favoriteFullTracks.map((x) => x.id);
          const finalIds = activeIds.length > 0 ? activeIds : [t.id];
          setPlayingContextTabId(FAVORITES_TAB_ID);
          await player.playInContext(finalIds, t.id);
        } else if (activeTabId === SELECTION_TAB_ID) {
          const activeIds = selectionTracks.map((x) => x.id);
          const finalIds = activeIds.length > 0 ? activeIds : [t.id];

          playingSelectionTrackIdsRef.current = finalIds;
          try {
            appStorage.setItem("wavedrift.playingSelectionTrackIds.v1", JSON.stringify(finalIds));
          } catch {}
          setPlayingContextTabId(SELECTION_TAB_ID);
          await player.playInContext(finalIds, t.id);
        } else {
          const activeIds = activeTab.trackIds ?? displayedTracks.map((x) => x.id);
          const finalIds = activeIds.length > 0 ? activeIds : [t.id];
          setPlayingContextTabId(activeTab.id);
          await player.playInContext(finalIds, t.id);
        }
      } catch (err: any) {
        console.error("Failed to play track:", err);
        setCurrentTrack(prevTrack);
        setPlayingContextTabId(prevPlayingContext);
        setGlobalError(trf("Не удалось воспроизвести трек: {0}", err?.message || String(err)));
      }
    },
    [currentTrack, playingContextTabId, activeTabId, activeTab.id, activeTab.trackIds, favoriteFullTracks, librarySelectionQueue, selectedTrackId, selectedTrackIds, tracks, displayedTracks, selectionTracks, settings.flushQueueOnManualChange],
  );

  const playTrackFromPlaylist = useCallback(
    (t: Track, customContext?: Track[]) => {
      playbackOriginRef.current = "playlist";
      lastScrolledPlaylistTrackIdRef.current = t.id;
      playTrack(t, customContext);
      if (settings.autoScrollToPlayingTrackFromPlaylist) {
        handleAutoScrollToTrack(t);
      }
    },
    [playTrack, settings.autoScrollToPlayingTrackFromPlaylist, handleAutoScrollToTrack],
  );

  // For contexts that aren't backed by any real playlist tab — an album's
  // tracks, an entity's tracks (Showcase's expanded detail panels) — always
  // snapshot into the dedicated Library-selection-playing tab, regardless of
  // which real tab happened to be active. Unlike playTrack's customContext
  // branch, this never has a "stay on the active tab" case: there's no tab
  // whose own list this context matches.
  const handleEphemeralPlay = useCallback(async (t: Track, context: Track[]) => {
    const prevTrack = currentTrack;
    const prevPlayingContext = playingContextTabId;
    setCurrentTrack(t);
    const finalIds = context.map((x) => x.id);
    playingSelectionTrackIdsRef.current = finalIds;
    try {
      appStorage.setItem("wavedrift.playingSelectionTrackIds.v1", JSON.stringify(finalIds));
    } catch {}
    setTabs((prev) =>
      prev.map((tab) => (tab.id === SELECTION_PLAYING_TAB_ID ? { ...tab, trackIds: finalIds } : tab)),
    );
    setPlayingContextTabId(SELECTION_PLAYING_TAB_ID);
    setActiveTabId(SELECTION_PLAYING_TAB_ID);
    try {
      await player.playInContext(finalIds, t.id);
    } catch (err: any) {
      console.error("Failed to play track in ephemeral context:", err);
      setCurrentTrack(prevTrack);
      setPlayingContextTabId(prevPlayingContext);
      setGlobalError(trf("Не удалось воспроизвести трек: {0}", err?.message || String(err)));
    }
  }, [currentTrack, playingContextTabId]);

  const playFacet = useCallback(
    async (kind: FacetKind, value: string, leftFilters?: FacetFilter[]) => {
      setSelectedTrackId(null);
      setSelectedTrackIds([]);
      setLibrarySelectionQueue(null);
      setActiveTabId(SELECTION_TAB_ID);

      const base = leftFilters ?? filters;
      const targetFilters: FacetFilter[] = base
        .filter(
          (f) =>
            f.kind !== kind &&
            !(kind === "artist" && f.kind === "albumArtist") &&
            !(kind === "albumArtist" && f.kind === "artist"),
        )
        .concat({ kind, value });

      setFilters(targetFilters);

      let ids = await library.orderedIds({ search: search || undefined, filters: targetFilters });
      if (ids.length === 0 && search) {
        setActiveSearch("");
        ids = await library.orderedIds({ filters: targetFilters });
      }
      if (ids.length > 0) {
        let finalIds = ids;
        if (ids.length <= 2000) {
          const loaded = await library.tracksByIds(ids).catch(() => []);
          if (loaded.length === ids.length) {
            const sorted = sortPlaylistTracks(loaded, playlistSortCol, playlistSortDir);
            finalIds = sorted.map((t) => t.id);
          }
        }
        playingSelectionTrackIdsRef.current = finalIds;
        try {
          appStorage.setItem("wavedrift.playingSelectionTrackIds.v1", JSON.stringify(finalIds));
        } catch {}
        setPlayingContextTabId(SELECTION_TAB_ID);
        await player.playInContext(finalIds, finalIds[0]);
      }
    },
    [filters, search, playlistSortCol, playlistSortDir],
  );

  const playFacetAll = useCallback(
    async (kind: FacetKind, leftFilters?: FacetFilter[]) => {
      setSelectedTrackId(null);
      setSelectedTrackIds([]);
      setLibrarySelectionQueue(null);
      setActiveTabId(SELECTION_TAB_ID);
      if (kind === "folder") {
        setShowcaseFolder(null);
      }
      if (kind === "album") {
        setShowcaseExpandedAlbumKey(null);
      }

      const base = leftFilters ?? filters;
      const targetFilters: FacetFilter[] = base.filter(
        (f) =>
          f.kind !== kind &&
          !(kind === "artist" && f.kind === "albumArtist") &&
          !(kind === "albumArtist" && f.kind === "artist"),
      );

      setFilters(targetFilters);

      let ids = await library.orderedIds({ search: search || undefined, filters: targetFilters });
      if (ids.length === 0 && search) {
        setActiveSearch("");
        ids = await library.orderedIds({ filters: targetFilters });
      }
      if (ids.length > 0) {
        let finalIds = ids;
        if (ids.length <= 2000) {
          const loaded = await library.tracksByIds(ids).catch(() => []);
          if (loaded.length === ids.length) {
            const sorted = sortPlaylistTracks(loaded, playlistSortCol, playlistSortDir);
            finalIds = sorted.map((t) => t.id);
          }
        }
        playingSelectionTrackIdsRef.current = finalIds;
        try {
          appStorage.setItem("wavedrift.playingSelectionTrackIds.v1", JSON.stringify(finalIds));
        } catch {}
        setPlayingContextTabId(SELECTION_TAB_ID);
        await player.playInContext(finalIds, finalIds[0]);
      }
    },
    [filters, search, playlistSortCol, playlistSortDir],
  );

  function setActiveSearch(value: string) {
    // Always write search into SELECTION_TAB — never into SELECTION_PLAYING_TAB.
    // When the user clicks a track the activeTabId switches to
    // SELECTION_PLAYING_TAB, so without this guard clearing the search box
    // wrote "" into SELECTION_PLAYING_TAB while SELECTION_TAB kept the old
    // text.  Next time anything switched back to SELECTION_TAB the stale
    // search text reappeared.
    const targetId = activeTabId === SELECTION_PLAYING_TAB_ID ? SELECTION_TAB_ID : activeTabId;
    setTabs((prev) => prev.map((t) => (t.id === targetId ? { ...t, search: value } : t)));
    if (targetId === SELECTION_TAB_ID) {
      try {
        if (value) {
          appStorage.setItem("wavedrift.selectionSearch.v1", value);
        } else {
          appStorage.removeItem("wavedrift.selectionSearch.v1");
        }
      } catch {}
    }
  }

  // Shared by addTab and openSendMenu's "new playlist" branch — both prompt
  // for a name with the same default and create an (initially empty) tab.
  async function createPlaylistViaPrompt(): Promise<string | null> {
    const customCount = tabs.filter((t) => !t.isDefault && !t.isFavorites && !t.isSelection && !t.isPlayingSelection).length + 1;
    const name = await promptText({
      title: tr("Название нового плейлиста:"),
      defaultValue: trf("Плейлист {0}", customCount),
      confirmLabel: tr("Создать"),
    });
    if (!name) return null;
    const id = crypto.randomUUID();
    setTabs((prev) => [...prev, { id, name, trackIds: [], trackPaths: [], search: "" }]);
    return id;
  }

  async function addTab() {
    const id = await createPlaylistViaPrompt();
    if (!id) return;
    setActiveTabId(id);
  }

  function closeTab(id: string) {
    const target = tabs.find((t) => t.id === id);
    if (!target || target.isDefault || target.isFavorites || target.isSelection) return;
    if (target.isPlayingSelection) {
      playingSelectionTrackIdsRef.current = [];
      try {
        appStorage.removeItem("wavedrift.selectionPlayingPlaylist.v1");
        appStorage.removeItem("wavedrift.playingSelectionTrackIds.v1");
      } catch {}
      setTabs((prev) => prev.filter((t) => t.id !== id));
      if (activeTabId === id) setActiveTabId(SELECTION_TAB_ID);
      if (playingContextTabId === id) setPlayingContextTabId(SELECTION_TAB_ID);
      return;
    }
    setTabs((prev) => prev.filter((t) => t.id !== id));
    if (activeTabId === id) setActiveTabId(SELECTION_TAB_ID);
    if (playingContextTabId === id) setPlayingContextTabId(SELECTION_TAB_ID);
  }

  const clearPlaylistById = useCallback((tabId: string) => {
    if (tabId === FAVORITES_TAB_ID) {
      clearAllFavorites("tracks");
      return;
    }
    if (tabId === SELECTION_TAB_ID) {
      setLibrarySelectionQueue([]);
      setSelectedTrackId(null);
      setSelectedTrackIds([]);
      setFilters([]);
      setShowcaseFolder(null);
      try {
        appStorage.removeItem("wavedrift.selectionQueueIds.v1");
        appStorage.removeItem("wavedrift.selectedTrackId.v1");
        appStorage.removeItem("wavedrift.selectedTrackIds.v1");
        appStorage.removeItem("wavedrift.selectionFilters.v1");
        appStorage.removeItem("wavedrift.selectionSearch.v1");
        appStorage.removeItem("wavedrift.playingSelectionTrackIds.v1");
        appStorage.removeItem("wavedrift.showcaseFolder.v1");
      } catch {}
      setTabs((prev) =>
        prev.map((t) => (t.id === SELECTION_TAB_ID ? { ...t, search: "", trackIds: [] } : t)),
      );
    } else if (tabId === SELECTION_PLAYING_TAB_ID) {
      playingSelectionTrackIdsRef.current = [];
      try {
        appStorage.removeItem("wavedrift.selectionPlayingPlaylist.v1");
        appStorage.removeItem("wavedrift.playingSelectionTrackIds.v1");
      } catch {}
      if (tabId === activeTabId) {
        setCustomTracks([]);
      }
      setTabs((prev) =>
        prev.map((t) => (t.id === SELECTION_PLAYING_TAB_ID ? { ...t, trackIds: [] } : t)),
      );
    } else {
      if (tabId === activeTabId) {
        setCustomTracks([]);
      }
      setTabs((prev) =>
        prev.map((t) => (t.id === tabId ? { ...t, trackIds: [], trackPaths: [] } : t)),
      );
    }
  }, [activeTabId]);

  const clearActivePlaylist = useCallback(() => {
    clearPlaylistById(activeTab.id);
  }, [clearPlaylistById, activeTab.id]);

  const resolvePayloadToTrackIds = useCallback(
    async (data: any): Promise<number[]> => {
      if ((data.type === "track" || data.type === "reorder") && typeof (data.id ?? data.trackId) === "number") {
        return [data.id ?? data.trackId];
      } else if (data.type === "tracks" && Array.isArray(data.ids)) {
        return data.ids.filter((x: any) => typeof x === "number");
      } else if (data.type === "facet" && data.kind && data.value) {
        const contextFilters = Array.isArray(data.contextFilters) ? data.contextFilters : [];
        return library.orderedIds({
          filters: [...contextFilters, { kind: data.kind, value: data.value }],
        });
      } else if ((data.type === "facet_all" || data.type === "facet_multiple") && data.kind && Array.isArray(data.values)) {
        const contextFilters = Array.isArray(data.contextFilters) ? data.contextFilters : [];
        return library.orderedIds({
          filters: [
            ...contextFilters,
            ...data.values.map((v: string) => ({ kind: data.kind, value: v })),
          ],
        });
      } else if (data.type === "active_selection") {
        if (Array.isArray(data.ids) && data.ids.length > 0) {
          return data.ids;
        }
        return displayedTracks.map((x) => x.id);
      } else if (data.type === "external_files" && Array.isArray(data.paths)) {
        return library.importPaths(data.paths);
      }
      return [];
    },
    [displayedTracks],
  );

  const addDroppedDataToPlaylist = useCallback(
    async (targetTabId: string, data: any) => {
      const idsToAdd = await resolvePayloadToTrackIds(data);
      if (idsToAdd.length === 0) return;

      const loaded = await library.tracksByIds(idsToAdd);
      if (loaded.length === 0) return;

      if (targetTabId === FAVORITES_TAB_ID) {
        loaded.forEach((t) => {
          if (!isFavoriteTrack(t.id, t.path)) {
            toggleFavTrack(t);
          }
        });
        setActiveTabId(FAVORITES_TAB_ID);
        showPlaylistNotice(trf("Добавлено в избранное: {0} {1}", loaded.length, getFacetPlural("track", loaded.length)));
      } else if (targetTabId === SELECTION_TAB_ID) {
        setLibrarySelectionQueue((prev) => (prev ? [...prev, ...loaded] : loaded));
        setActiveTabId(SELECTION_TAB_ID);
        showPlaylistNotice(trf("Добавлено в очередь: {0} {1}", loaded.length, getFacetPlural("track", loaded.length)));
      } else {
        setTabs((prev) =>
          prev.map((tab) => {
            if (tab.id !== targetTabId) return tab;
            const current = tab.trackIds ?? [];
            const currentPaths = tab.trackPaths ?? [];
            return {
              ...tab,
              trackIds: [...current, ...idsToAdd],
              trackPaths: [...currentPaths, ...loaded.map((t) => t.path)],
            };
          }),
        );
        if (targetTabId === activeTabIdRef.current) {
          setCustomTracks((prev) => [...prev, ...loaded]);
        }
        setActiveTabId(targetTabId);
        const targetTab = tabs.find((t) => t.id === targetTabId);
        showPlaylistNotice(trf("Добавлено в «{0}»: {1} {2}", targetTab?.name || tr("плейлист"), loaded.length, getFacetPlural("track", loaded.length)));
      }
    },
    [resolvePayloadToTrackIds, showPlaylistNotice, tabs],
  );

  // Dropping something (track/album/artist/folder/selection) onto the empty
  // space of the tab bar creates a brand-new playlist for it in one motion,
  // named after whatever was dragged — same idea as `deriveDropName` for
  // external OS drops, just for the internal Pointer-Events drag system.
  const createTabFromPayload = useCallback(
    async (data: any) => {
      const idsToAdd = await resolvePayloadToTrackIds(data);
      if (idsToAdd.length === 0) return;

      const loaded = await library.tracksByIds(idsToAdd);
      if (loaded.length === 0) return;

      const customCount = tabs.filter((t) => !t.isDefault && !t.isFavorites && !t.isSelection && !t.isPlayingSelection).length + 1;
      const name = deriveTabNameFromPayload(data) ?? trf("Плейлист {0}", customCount);
      const id = crypto.randomUUID();

      // Immediately set customTracks so the new playlist has tracks on the very first frame
      setCustomTracks(loaded);
      setTabs((prev) => [
        ...prev,
        {
          id,
          name,
          trackIds: idsToAdd,
          trackPaths: loaded.map((t) => t.path),
          search: "",
        },
      ]);
      setActiveTabId(id);
      showPlaylistNotice(trf("Создан плейлист «{0}» ({1} {2})", name, loaded.length, getFacetPlural("track", loaded.length)));
    },
    [resolvePayloadToTrackIds, showPlaylistNotice, tabs],
  );

  async function renameTab(id: string) {
    const target = tabs.find((t) => t.id === id);
    if (!target || target.isDefault || target.isFavorites || target.isSelection || target.isPlayingSelection) return;
    const newName = await promptText({
      title: tr("Новое название плейлиста:"),
      defaultValue: target.name,
      confirmLabel: tr("Переименовать"),
    });
    if (!newName) return;
    setTabs((prev) => prev.map((t) => (t.id === id ? { ...t, name: newName } : t)));
  }

  const handleExportSinglePlaylist = useCallback(
    async (tab: PlaylistTab) => {
      try {
        const tracksToExport =
          tab.id === activeTabId
            ? displayedTracks
            : tab.isSelection
            ? librarySelectionQueue ?? tracks
            : undefined;
        const exported = await exportSinglePlaylistToFile(tab, tracksToExport);
        if (exported) {
          showPlaylistNotice(trf("Плейлист «{0}» успешно экспортирован", tab.name));
        }
      } catch (err: any) {
        showPlaylistNotice(trf("Ошибка экспорта: {0}", err?.message || String(err)));
      }
    },
    [activeTabId, displayedTracks, librarySelectionQueue, tracks, showPlaylistNotice],
  );

  const handleExportAllPlaylists = useCallback(async () => {
    try {
      const res = await exportAllPlaylistsToFile(tabs);
      if (res) {
        showPlaylistNotice(trf("Экспортировано {0} {1}", res.exportedCount, getFacetPlural("playlist", res.exportedCount)));
      }
    } catch (err: any) {
      showPlaylistNotice(trf("Ошибка экспорта: {0}", err?.message || String(err)));
    }
  }, [tabs, showPlaylistNotice]);

  const handleImportPlaylists = useCallback(
    async (targetTabId?: string) => {
      try {
        const res = await promptAndImportPlaylists(tabs, targetTabId);
        if (res) {
          setTabs(res.updatedTabs);
          if (res.affectedTabIds.includes(activeTabId)) {
            const current = res.updatedTabs.find((t) => t.id === activeTabId);
            if (current && current.trackIds && current.trackIds.length > 0) {
              const loaded = await library.tracksByIds(current.trackIds);
              setCustomTracks(loaded);
            }
          }
          showPlaylistNotice(res.message);
        }
      } catch (err: any) {
        showPlaylistNotice(trf("Ошибка импорта: {0}", err?.message || String(err)));
      }
    },
    [tabs, activeTabId, showPlaylistNotice],
  );

  function openTabContextMenu(e: React.MouseEvent, tab: PlaylistTab) {
    e.preventDefault();
    e.stopPropagation();
    const items: MenuItem[] = [
      {
        label: tr("Экспортировать этот плейлист…"),
        value: "export_playlist",
      },
    ];

    if (!tab.isSelection && !tab.isPlayingSelection) {
      items.push({
        label: tr("Импортировать в этот плейлист…"),
        value: "import_into_playlist",
      });
      items.push({
        label: tr("Удалить дубликаты"),
        value: "remove_duplicates",
      });
      items.push({
        label: tab.isFavorites ? tr("Очистить избранное") : trf("Очистить «{0}»", tab.name),
        value: "clear",
        danger: true,
      });
    }

    if (!tab.isDefault && !tab.isFavorites && !tab.isSelection && !tab.isPlayingSelection) {
      items.push({
        label: tr("Переименовать…"),
        value: "rename",
      });
      items.push({
        label: tr("Удалить плейлист"),
        value: "close",
        danger: true,
      });
    } else if (tab.isPlayingSelection) {
      items.push({
        label: tr("Закрыть «Сейчас играет»"),
        value: "close",
        danger: true,
      });
    }

    menu.openAtPoint(e.clientX, e.clientY, items, async (val) => {
      if (val === "export_playlist") await handleExportSinglePlaylist(tab);
      else if (val === "import_into_playlist") await handleImportPlaylists(tab.id);
      else if (val === "remove_duplicates") removeDuplicatesFromPlaylist(tab.id);
      else if (val === "clear") clearPlaylistById(tab.id);
      else if (val === "rename") renameTab(tab.id);
      else if (val === "close") closeTab(tab.id);
    });
  }

  const transferPayloadToShowcase = useCallback(
    async (payload: any) => {
      updateSettings({ layoutMode: "showcase" });

      const getAlbumKeyForTrack = (t: Track) => {
        const albName = (t.album || "").trim() || tr("Без альбома");
        const cleanFolder = (t.folder || "")
          .replace(/\\/g, "/")
          .replace(/\/+$/, "")
          .replace(/\/(cd|disc|диск)\s*\d+$/i, "")
          .toLowerCase();
        return albName !== "Без альбома" ? `${albName.toLowerCase()}:::${cleanFolder}` : `__no_album__:::${cleanFolder}`;
      };

      if (payload.type === "facet") {
        if (payload.kind === "folder") {
          setShowcaseEntity("folder");
          setShowcaseFolder(payload.value);
        } else if (payload.kind === "album") {
          setShowcaseEntity("album");
          const matched = tracks.find((t) => (t.album || "").trim().toLowerCase() === payload.value.trim().toLowerCase());
          if (matched) {
            setShowcaseExpandedAlbumKey(getAlbumKeyForTrack(matched));
          } else {
            setShowcaseExpandedAlbumKey(payload.value.trim().toLowerCase());
          }
          setShowcaseFolder(null);
        } else if (payload.kind === "artist" || payload.kind === "albumArtist") {
          setShowcaseEntity(payload.kind === "albumArtist" ? "albumArtist" : "artist");
          setShowcaseFolder(null);
        } else if (payload.kind === "genre") {
          setShowcaseEntity("genre");
          setShowcaseFolder(null);
        } else if (payload.kind === "year") {
          setShowcaseEntity("year");
          setShowcaseFolder(null);
        }
      } else if (payload.type === "facet_multiple" && Array.isArray(payload.values) && payload.values.length > 0) {
        const firstVal = payload.values[0];
        if (payload.kind === "folder") {
          setShowcaseEntity("folder");
          setShowcaseFolder(firstVal);
        } else if (payload.kind === "album") {
          setShowcaseEntity("album");
          const matched = tracks.find((t) => (t.album || "").trim().toLowerCase() === firstVal.trim().toLowerCase());
          if (matched) {
            setShowcaseExpandedAlbumKey(getAlbumKeyForTrack(matched));
          } else {
            setShowcaseExpandedAlbumKey(firstVal.trim().toLowerCase());
          }
          setShowcaseFolder(null);
        } else if (payload.kind === "artist" || payload.kind === "albumArtist") {
          setShowcaseEntity(payload.kind === "albumArtist" ? "albumArtist" : "artist");
          setShowcaseFolder(null);
        } else if (payload.kind === "genre") {
          setShowcaseEntity("genre");
          setShowcaseFolder(null);
        } else if (payload.kind === "year") {
          setShowcaseEntity("year");
          setShowcaseFolder(null);
        }
      } else if (payload.type === "active_selection") {
        setShowcaseEntity("album");
        if (displayedTracks.length > 0) {
          const first = displayedTracks[0];
          setShowcaseExpandedAlbumKey(getAlbumKeyForTrack(first));
          const folderFilter = filters.find((f) => f.kind === "folder");
          if (folderFilter) {
            setShowcaseFolder(folderFilter.value);
          } else {
            setShowcaseFolder(null);
          }
        }
      } else if (payload.type === "track") {
        setShowcaseEntity("album");
        const t = tracks.find((x) => x.id === payload.id);
        if (t) {
          setShowcaseExpandedAlbumKey(getAlbumKeyForTrack(t));
          setShowcaseFolder(null);
        }
      } else if (payload.type === "tracks" && Array.isArray(payload.ids) && payload.ids.length > 0) {
        setShowcaseEntity("album");
        const t = tracks.find((x) => x.id === payload.ids[0]);
        if (t) {
          setShowcaseExpandedAlbumKey(getAlbumKeyForTrack(t));
          setShowcaseFolder(null);
        }
      }
    },
    [tracks, displayedTracks, filters, updateSettings],
  );

  const handleShowcaseAlbumSelect = useCallback(
    (key: string | null) => {
      setShowcaseExpandedAlbumKey(key);
    },
    [],
  );

  const handleExpandToShowcase = useCallback(
    (facet: ColFacet) => {
      const entityMap: Record<string, ShowcaseEntity> = {
        folder: "folder",
        artist: "artist",
        albumArtist: "albumArtist",
        album: "album",
        genre: "genre",
        year: "year",
      };
      const entity = entityMap[facet];
      if (entity) {
        setSelectedTrackId(null);
        setSelectedTrackIds([]);
        setShowcaseEntity(entity);
        updateSettings({ layoutMode: "showcase" });
      }
    },
    [updateSettings],
  );

  useEffect(() => {
    const albFilter = filters.find((f) => f.kind === "album");
    if (albFilter) {
      const list = allLibraryTracks.length > 0 ? allLibraryTracks : tracks;
      const matched = list.find((t) => (t.album || "").trim().toLowerCase() === albFilter.value.trim().toLowerCase());
      if (matched) {
        const cleanFolder = matched.folder
          .replace(/\\/g, "/")
          .replace(/\/+$/, "")
          .replace(/\/(cd|disc|диск)\s*\d+$/i, "")
          .toLowerCase();
        const newKey = `${albFilter.value.toLowerCase()}:::${cleanFolder}`;
        setShowcaseExpandedAlbumKey((prev) => (prev !== newKey ? newKey : prev));
      } else {
        setShowcaseExpandedAlbumKey((prev) => (prev !== albFilter.value ? albFilter.value : prev));
      }
    }
  }, [filters, allLibraryTracks, tracks]);

  function openSendMenu(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    const targetTabs = tabs.filter((t) => !t.isSelection && !t.isPlayingSelection);
    const items: MenuItem[] = [
      {
        label: tr("Открыть в Витрине альбомов"),
        value: "send_showcase",
      },
      { label: "", value: "", sep: true },
      ...targetTabs.map((t) => ({
        label: trf("В «{0}»{1}", t.name, t.id === sendTargetTabId ? tr(" (активен)") : ""),
        value: `send_${t.id}`,
      })),
      { label: "", value: "", sep: true },
      {
        label: tr("+ В новый плейлист…"),
        value: "new_playlist",
      },
    ];

    menu.openAtPoint(e.clientX, e.clientY, items, async (val) => {
      if (val === "send_showcase") {
        transferPayloadToShowcase({ type: "active_selection", count: displayedTracks.length });
      } else if (val.startsWith("send_")) {
        const targetId = val.replace("send_", "");
        setSendTargetTabId(targetId);
        addDroppedDataToPlaylist(targetId, { type: "active_selection" });
      } else if (val === "new_playlist") {
        const newId = await createPlaylistViaPrompt();
        if (!newId) return;
        setSendTargetTabId(newId);
        addDroppedDataToPlaylist(newId, { type: "active_selection" });
      }
    });
  }

  const removeTracksFromPlaylist = useCallback(
    (tabId: string, trackIds: number[]) => {
      if (trackIds.length === 0) return;
      if (tabId === FAVORITES_TAB_ID) {
        trackIds.forEach((id) => {
          const t = favoriteFullTracks.find((x) => x.id === id);
          removeFavTrack(id, t?.path);
        });
        return;
      }
      const toRemove = new Set(trackIds);
      if (tabId === SELECTION_TAB_ID) {
        setLibrarySelectionQueue((prev) => {
          const current = prev ?? displayedTracks;
          return current.filter((t) => !toRemove.has(t.id));
        });
        return;
      }
      if (tabId === activeTabId) {
        setCustomTracks((prev) => prev.filter((t) => !toRemove.has(t.id)));
      }
      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== tabId) return tab;
          const current = tab.trackIds ?? [];
          const keepIndices: number[] = [];
          const nextIds = current.filter((id, i) => {
            const keep = !toRemove.has(id);
            if (keep) keepIndices.push(i);
            return keep;
          });
          const nextPaths = tab.trackPaths
            ? keepIndices.map((i) => tab.trackPaths![i]).filter(Boolean)
            : undefined;
          return { ...tab, trackIds: nextIds, trackPaths: nextPaths };
        }),
      );
    },
    [activeTabId, favoriteFullTracks, removeFavTrack, librarySelectionQueue, displayedTracks],
  );

  const removeTrackFromPlaylist = useCallback(
    (tabId: string, index: number) => {
      if (tabId === FAVORITES_TAB_ID) {
        const target = displayedTracks[index];
        if (target) {
          removeFavTrack(target.id, target.path);
        }
        return;
      }
      if (tabId === SELECTION_TAB_ID) {
        setLibrarySelectionQueue((prev) => {
          const current = prev ?? displayedTracks;
          const next = [...current];
          next.splice(index, 1);
          return next;
        });
        return;
      }
      if (tabId === activeTabId) {
        setCustomTracks((prev) => prev.filter((_, i) => i !== index));
      }
      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== tabId) return tab;
          const current = [...(tab.trackIds ?? [])];
          current.splice(index, 1);
          const currentPaths = tab.trackPaths ? [...tab.trackPaths] : undefined;
          if (currentPaths && currentPaths.length > index) {
            currentPaths.splice(index, 1);
          }
          return { ...tab, trackIds: current, trackPaths: currentPaths };
        }),
      );
    },
    [activeTabId, removeFavTrack, librarySelectionQueue, displayedTracks],
  );

  const removeDuplicatesFromPlaylist = useCallback(
    async (tabId: string) => {
      function formatCount(count: number): string {
        const mod10 = count % 10;
        const mod100 = count % 100;
        if (mod100 >= 11 && mod100 <= 19) {
          return trf("Удалено {0} дубликатов", count);
        }
        if (mod10 === 1) {
          return trf("Удален {0} дубликат", count);
        }
        if (mod10 >= 2 && mod10 <= 4) {
          return trf("Удалено {0} дубликата", count);
        }
        return trf("Удалено {0} дубликатов", count);
      }

      if (tabId === SELECTION_TAB_ID) {
        const sourceTracks = librarySelectionQueue != null ? librarySelectionQueue : displayedTracks;
        if (sourceTracks.length <= 1) {
          showPlaylistNotice(tr("В плейлисте нет дубликатов"));
          return;
        }

        const seenIds = new Set<number>();
        const seenPaths = new Set<string>();
        const seenMeta = new Set<string>();
        const uniqueTracks: Track[] = [];
        let removedCount = 0;

        for (const tr of sourceTracks) {
          if (seenIds.has(tr.id)) {
            removedCount++;
            continue;
          }
          const normPath = (tr.path || "").trim().replace(/\\/g, "/").toLowerCase();
          if (normPath && seenPaths.has(normPath)) {
            removedCount++;
            continue;
          }
          const title = (tr.title || "").trim().toLowerCase();
          const artist = (tr.artist || tr.album_artist || "").trim().toLowerCase();
          const durSec = Math.round((tr.duration_ms || 0) / 1000);
          const metaKey = title && artist && durSec > 0 ? `${title}:::${artist}:::${durSec}` : null;
          if (metaKey && seenMeta.has(metaKey)) {
            removedCount++;
            continue;
          }

          seenIds.add(tr.id);
          if (normPath) seenPaths.add(normPath);
          if (metaKey) seenMeta.add(metaKey);
          uniqueTracks.push(tr);
        }

        if (removedCount === 0) {
          showPlaylistNotice(tr("В плейлисте нет дубликатов"));
        } else {
          setLibrarySelectionQueue(uniqueTracks);
          showPlaylistNotice(formatCount(removedCount));
        }
        return;
      }

      const targetTab = tabs.find((t) => t.id === tabId);
      if (!targetTab) return;
      const trackIds = targetTab.trackIds ?? [];
      if (trackIds.length <= 1) {
        showPlaylistNotice(tr("В плейлисте нет дубликатов"));
        return;
      }

      let trackMap = new Map<number, Track>();
      try {
        const loaded = await library.tracksByIds(trackIds);
        trackMap = new Map(loaded.map((t) => [t.id, t]));
      } catch {
        /* ignore */
      }

      const seenIds = new Set<number>();
      const seenPaths = new Set<string>();
      const seenMeta = new Set<string>();
      const uniqueIds: number[] = [];
      let removedCount = 0;

      for (const id of trackIds) {
        if (seenIds.has(id)) {
          removedCount++;
          continue;
        }

        const tr = trackMap.get(id);
        if (tr) {
          const normPath = (tr.path || "").trim().replace(/\\/g, "/").toLowerCase();
          if (normPath && seenPaths.has(normPath)) {
            removedCount++;
            continue;
          }
          const title = (tr.title || "").trim().toLowerCase();
          const artist = (tr.artist || tr.album_artist || "").trim().toLowerCase();
          const durSec = Math.round((tr.duration_ms || 0) / 1000);
          const metaKey = title && artist && durSec > 0 ? `${title}:::${artist}:::${durSec}` : null;
          if (metaKey && seenMeta.has(metaKey)) {
            removedCount++;
            continue;
          }

          seenIds.add(id);
          if (normPath) seenPaths.add(normPath);
          if (metaKey) seenMeta.add(metaKey);
          uniqueIds.push(id);
        } else {
          seenIds.add(id);
          uniqueIds.push(id);
        }
      }

      if (removedCount === 0) {
        showPlaylistNotice(tr("В плейлисте нет дубликатов"));
      } else {
        const keptPaths = uniqueIds
          .map((id) => trackMap.get(id)?.path)
          .filter((p): p is string => Boolean(p));
        setTabs((prev) =>
          prev.map((t) =>
            t.id === tabId
              ? {
                  ...t,
                  trackIds: uniqueIds,
                  trackPaths: keptPaths.length > 0 ? keptPaths : t.trackPaths,
                }
              : t,
          ),
        );
        if (tabId === activeTabId) {
          const keptTracks = uniqueIds.map((id) => trackMap.get(id)).filter(Boolean) as Track[];
          setCustomTracks(keptTracks);
        }
        showPlaylistNotice(formatCount(removedCount));
      }
    },
    [tabs, activeTabId, librarySelectionQueue, displayedTracks, showPlaylistNotice],
  );

  const reorderTracks = useCallback(
    (fromIndex: number, toIndex: number, movedTrackId?: number, targetTrackId?: number, insertAfter?: boolean) => {
      if (fromIndex === toIndex && movedTrackId === targetTrackId) return;

      if (activeTab.id === SELECTION_TAB_ID) {
        if (librarySelectionQueue != null) {
          setLibrarySelectionQueue((prev) => {
            if (!prev) return null;
            const fromPos = fromIndex >= 0 && fromIndex < prev.length ? fromIndex : movedTrackId != null ? prev.findIndex((x) => x.id === movedTrackId) : -1;
            if (fromPos < 0 || fromPos >= prev.length) return prev;
            const next = [...prev];
            const [moved] = next.splice(fromPos, 1);
            let toPos = targetTrackId != null ? next.findIndex((x) => x.id === targetTrackId) : -1;
            if (toPos >= 0) {
              if (insertAfter) toPos += 1;
              next.splice(toPos, 0, moved);
            } else if (toIndex >= next.length) {
              next.push(moved);
            } else {
              const insertIdx = toIndex > fromPos ? Math.max(0, toIndex - 1) : toIndex;
              next.splice(Math.min(insertIdx, next.length), 0, moved);
            }
            return next;
          });
        }
        return;
      }

      setTabs((prev) =>
        prev.map((tab) => {
          if (tab.id !== activeTab.id) return tab;
          const current = [...(tab.trackIds ?? [])];
          const fromPos = fromIndex >= 0 && fromIndex < current.length ? fromIndex : movedTrackId != null ? current.indexOf(movedTrackId) : -1;
          if (fromPos < 0 || fromPos >= current.length) return tab;
          const [moved] = current.splice(fromPos, 1);
          let toPos = targetTrackId != null ? current.indexOf(targetTrackId) : -1;
          if (toPos >= 0) {
            if (insertAfter) toPos += 1;
            current.splice(toPos, 0, moved);
          } else if (toIndex >= current.length) {
            current.push(moved);
          } else {
            const insertIdx = toIndex > fromPos ? Math.max(0, toIndex - 1) : toIndex;
            current.splice(Math.min(insertIdx, current.length), 0, moved);
          }
          return { ...tab, trackIds: current };
        }),
      );
    },
    [activeTab.id, librarySelectionQueue],
  );

  useEffect(() => {
    setDropHandler(async (target, payload) => {
      if (target.type === "showcase") {
        await transferPayloadToShowcase(payload);
        return;
      }
      if (target.type === "tab") {
        await addDroppedDataToPlaylist(target.tabId, payload);
      } else if (target.type === "new_tab") {
        if (payload.type === "reorder") {
          await createTabFromPayload({
            type: "track",
            id: payload.trackId,
            title: payload.title,
          });
          return;
        }
        await createTabFromPayload(payload);
      } else if (target.type === "table") {
        if (payload.type === "reorder") {
          reorderTracks(
            payload.fromIndex,
            target.insertIndex ?? 0,
            payload.trackId,
            target.targetTrackId,
            target.insertAfter,
          );
        } else {
          if (activeTab.id === SELECTION_TAB_ID && payload.type === "track" && librarySelectionQueue == null) {
            return;
          }
          await addDroppedDataToPlaylist(activeTab.id, payload);
        }
      }
    });
  }, [setDropHandler, addDroppedDataToPlaylist, createTabFromPayload, reorderTracks, activeTab.id, librarySelectionQueue, transferPayloadToShowcase]);

  const ensureSelectionTabActive = useCallback(() => {
    if (activeTabId !== SELECTION_TAB_ID && activeTabId !== SELECTION_PLAYING_TAB_ID) {
      if (settings.smartFilterUx) {
        setPreviousPlaylistTabId(activeTabId);
      }
      setSelectedTrackId(null);
      setSelectedTrackIds([]);
      setLibrarySelectionQueue(null);
      setTabs((prev) =>
        prev.map((t) => (t.id === SELECTION_TAB_ID ? { ...t, search } : t)),
      );
      try {
        if (search) {
          appStorage.setItem("wavedrift.selectionSearch.v1", search);
        } else {
          appStorage.removeItem("wavedrift.selectionSearch.v1");
        }
      } catch {}
      setActiveTabId(SELECTION_TAB_ID);
    }
  }, [activeTabId, search, settings.smartFilterUx]);

  const toggleFilter = useCallback((kind: FacetKind, value: string, isMulti = false, colIndex?: number) => {
    playbackOriginRef.current = "facet";
    ensureSelectionTabActive();
    setSelectedTrackId(null);
    setSelectedTrackIds([]);
    setLibrarySelectionQueue(null);

    if (settings.autoSwitchArtistColumn && colIndex === undefined) {
      const hasAlbumArtistCol = cols.some((c) => c.facet === "albumArtist");
      const hasArtistCol = cols.some((c) => c.facet === "artist");
      if (kind === "artist" && !hasArtistCol && hasAlbumArtistCol) {
        setCols((prev) =>
          prev.map((c) => (c.facet === "albumArtist" ? { ...c, facet: "artist" } : c)),
        );
      } else if (kind === "albumArtist" && !hasAlbumArtistCol && hasArtistCol) {
        setCols((prev) =>
          prev.map((c) => (c.facet === "artist" ? { ...c, facet: "albumArtist" } : c)),
        );
      }
    }

    setFilters((prev) => {
      const rightFacets =
        colIndex !== undefined
          ? new Set(cols.slice(colIndex + 1).map((c) => c.facet))
          : new Set();

      if (rightFacets.has("folder")) {
        setShowcaseFolder(null);
      }
      if (rightFacets.has("album")) {
        setShowcaseExpandedAlbumKey(null);
      }

      const filteredPrev = prev.filter((f) => !rightFacets.has(f.kind));

      const matchesVal = (a: string, b: string) => {
        if (kind === "folder") {
          return (
            a.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() ===
            b.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
          );
        }
        return a === b;
      };

      if (isMulti) {
        const exists = filteredPrev.some((f) => f.kind === kind && matchesVal(f.value, value));
        if (exists) {
          const next = filteredPrev.filter((f) => !(f.kind === kind && matchesVal(f.value, value)));
          if (kind === "folder" && !next.some((f) => f.kind === "folder")) {
            setShowcaseFolder(null);
          }
          if (kind === "album" && !next.some((f) => f.kind === "album")) {
            setShowcaseExpandedAlbumKey(null);
          }
          return next;
        } else {
          return [...filteredPrev, { kind, value }];
        }
      } else {
        const existingForKind = filteredPrev.filter((f) => f.kind === kind);
        const isSoleSelection =
          existingForKind.length === 1 && matchesVal(existingForKind[0].value, value);
        // If clicking on an item that is ALREADY the sole active filter for this facet,
        // do NOT toggle it off (preserve the selection without an accidental reset).
        // If there was a multi-selection, clicking one item narrows down (isolates) to that single item.
        if (isSoleSelection) {
          return filteredPrev;
        }
        const others = filteredPrev.filter(
          (f) =>
            f.kind !== kind &&
            !(kind === "artist" && f.kind === "albumArtist") &&
            !(kind === "albumArtist" && f.kind === "artist"),
        );
        const nextFilters = [...others, { kind, value }];
        if (search) {
          library.query({ search, filters: nextFilters, limit: 1 }).then((res) => {
            if (res.total === 0) {
              setActiveSearch("");
            }
          }).catch(() => {});
        }
        return nextFilters;
      }
    });
  }, [cols, search, settings.autoSwitchArtistColumn, ensureSelectionTabActive, triggerFacetScroll]);

  const handleRemoveFilterShowcase = useCallback(
    (kind: FacetKind, val: string) => toggleFilter(kind, val, true),
    [toggleFilter],
  );
  const handleEntityFilterClick = useCallback(
    (kind: FacetKind, value: string) => toggleFilter(kind, value, false),
    [toggleFilter],
  );
  const noopTrackSelect = useCallback(() => {}, []);

  function setFilterValues(
    kind: FacetKind,
    values: string[],
    mode: "replace" | "add",
    colIndex?: number,
  ) {
    playbackOriginRef.current = "facet";
    ensureSelectionTabActive();
    setSelectedTrackId(null);
    setSelectedTrackIds([]);
    setLibrarySelectionQueue(null);
    setFilters((prev) => {
      const rightFacets =
        colIndex !== undefined
          ? new Set(cols.slice(colIndex + 1).map((c) => c.facet))
          : new Set();

      if (rightFacets.has("folder")) {
        setShowcaseFolder(null);
      }
      if (rightFacets.has("album")) {
        setShowcaseExpandedAlbumKey(null);
      }

      const filteredPrev = prev.filter(
        (f) => !rightFacets.has(f.kind) && (mode === "add" || f.kind !== kind),
      );
      const matchesVal = (a: string, b: string) => {
        if (kind === "folder") {
          return (
            a.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase() ===
            b.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
          );
        }
        return a === b;
      };
      const existingValues = filteredPrev.filter((f) => f.kind === kind).map((f) => f.value);
      const toAdd = values
        .filter((v) => !existingValues.some((ex) => matchesVal(ex, v)))
        .map((v) => ({ kind, value: v }));
      return [...filteredPrev, ...toAdd];
    });
  }

  function clearFilter(kind: FacetKind) {
    playbackOriginRef.current = "facet";
    setSelectedTrackId(null);
    setSelectedTrackIds([]);
    setLibrarySelectionQueue(null);
    const colIdx = cols.findIndex((c) => c.facet === kind);
    const rightFacets =
      colIdx !== -1 ? new Set(cols.slice(colIdx + 1).map((c) => c.facet)) : new Set();
    if (kind === "folder" || rightFacets.has("folder")) {
      setShowcaseFolder(null);
    }
    if (kind === "album" || rightFacets.has("album")) {
      setShowcaseExpandedAlbumKey(null);
    }
    const isArtistKind = kind === "artist" || kind === "albumArtist";
    const otherArtistKind = kind === "artist" ? "albumArtist" : "artist";
    const hasOtherArtistCol = cols.some((c) => c.facet === otherArtistKind);

    setFilters((prev) =>
      prev.filter((f) => {
        if (f.kind === kind) return false;
        if (isArtistKind && f.kind === otherArtistKind && !hasOtherArtistCol) return false;
        if (rightFacets.has(f.kind)) return false;
        return true;
      }),
    );
  }

  function clearAllFilters() {
    playbackOriginRef.current = "facet";
    setSelectedTrackId(null);
    setSelectedTrackIds([]);
    setLibrarySelectionQueue(null);
    setFilters([]);
    setShowcaseExpandedAlbumKey(null);
    setShowcaseFolder(null);
    setActiveSearch("");
    setPreviousPlaylistTabId(null);
  }

  function handleSelectTrack(id: number | null) {
    playbackOriginRef.current = "facet";
    if (id === null || selectedTrackId === id) {
      setSelectedTrackId(null);
      setSelectedTrackIds([]);
    } else {
      setSelectedTrackId(id);
      setSelectedTrackIds([]);
    }
    setLibrarySelectionQueue(null);
    ensureSelectionTabActive();
  }

  function handleSelectTracks(ids: number[]) {
    playbackOriginRef.current = "facet";
    setSelectedTrackIds(ids);
    setSelectedTrackId(ids.length === 1 ? ids[0] : null);
    setLibrarySelectionQueue(null);
    ensureSelectionTabActive();
  }

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (isModalOpen) return;
      const activeTag = (document.activeElement?.tagName || "").toLowerCase();
      if (activeTag === "input" || activeTag === "textarea") return;

      if (e.key === "Escape") {
        if (selectedTrackIds.length > 0 || selectedTrackId != null) {
          setSelectedTrackIds([]);
          setSelectedTrackId(null);
        } else if (filters.length > 0) {
          clearAllFilters();
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedTrackIds.length, selectedTrackId, filters.length, isModalOpen]);

  function addCol(afterId: string) {
    setCols((prev) => {
      const used = new Set(prev.map((c) => c.facet));
      const nextFacet = FACET_KEYS.find((k) => !used.has(k)) ?? "genre";
      const idx = prev.findIndex((c) => c.id === afterId);
      const arr = [...prev];
      arr.splice(idx + 1, 0, { id: crypto.randomUUID(), facet: nextFacet as ColFacet, view: "grid" });
      return arr;
    });
  }
  function removeCol(id: string) {
    const colToRemove = cols.find((c) => c.id === id);
    if (colToRemove && colToRemove.facet !== "track") {
      const remainingCols = cols.filter((c) => c.id !== id);
      if (!remainingCols.some((c) => c.facet === colToRemove.facet)) {
        clearFilter(colToRemove.facet as FacetKind);
      }
    }
    setCols((prev) => (prev.length <= 1 ? prev : prev.filter((c) => c.id !== id)));
    if (maximizedColId === id) setMaximizedColId(null);
  }

  async function addFolder() {
    const dir = await openFolderDialog({ directory: true, multiple: false });
    if (typeof dir === "string") {
      await watch.add(dir);
      await refreshFolders();
    }
  }

  const removeFolder = useCallback(
    async (f: string) => {
      try {
        const ids = await library.trackIdsUnder(f);
        clearArtCacheIds(ids);
        const protectIds = getCustomPlaylistTrackIds(tabs);
        await watch.remove(f, protectIds);
        const nextFolders = await watch.list();
        setFolders(nextFolders);
        await refreshTracks();
        setLibraryVersion((v) => v + 1);

        if (ids.length > 0) {
          const idSet = new Set(ids);
          setLibrarySelectionQueue((prev) => (prev ? prev.filter((t) => !idSet.has(t.id)) : null));
          setSelectedTrackId((prev) => (prev && idSet.has(prev) ? null : prev));
          setSelectedTrackIds((prev) => prev.filter((tid) => !idSet.has(tid)));
          setCurrentTrack((prev) => (prev && idSet.has(prev.id) ? null : prev));

          // ONLY clear from library selection tabs — manual playlists are NEVER touched on folder deletion!
          setTabs((prev) =>
            prev.map((tab) =>
              (tab.isSelection || tab.isPlayingSelection) && tab.trackIds
                ? { ...tab, trackIds: tab.trackIds.filter((tid) => !idSet.has(tid)) }
                : tab
            )
          );
        }
        const normF = f.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        setFilters((prev) =>
          prev.filter((flt) => {
            if (flt.kind === "folder") {
              const normVal = flt.value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
              return !(normVal === normF || normVal.startsWith(normF + "/"));
            }
            return true;
          })
        );
        setShowcaseFolder((prev) => {
          if (!prev) return null;
          const normPrev = prev.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
          return normPrev === normF || normPrev.startsWith(normF + "/") ? null : prev;
        });
        if (nextFolders.length === 0) {
          setFilters([]);
          setSelectedTrackId(null);
          setSelectedTrackIds([]);
          setLibrarySelectionQueue(null);
        }
      } catch (err) {
        console.error("Failed to remove folder:", err);
      }
    },
    [refreshTracks, tabs, settings.smartPlaylistTracking, cols]
  );

  const triggerRescan = useCallback(async () => {
    if (isScanningRef.current) return;
    setRescanning(true);
    try {
      await library.rescanAll();
    } catch (err) {
      console.error("Rescan failed:", err);
      setRescanning(false);
    }
  }, []);
  async function addFiles() {
    const selected = await openFolderDialog({
      multiple: true,
      filters: [
        {
          name: tr("Все аудио и медиа файлы"),
          extensions: [
            "mp3", "mp2", "mp1", "flac", "wav", "ogg", "oga", "opus", "m4a", "m4b", "aac", "alac",
            "aif", "aiff", "aifc", "wma", "ape", "wv", "mpc", "tta", "ac3", "eac3", "dts", "dtshd",
            "amr", "caf", "mid", "midi", "mod", "s3m", "it", "xm",
            "mp4", "m4v", "mkv", "webm", "avi", "mov", "wmv", "flv", "ts", "3gp"
          ],
        },
        {
          name: tr("Аудио файлы"),
          extensions: [
            "mp3", "mp2", "mp1", "flac", "wav", "ogg", "oga", "opus", "m4a", "m4b", "aac", "alac",
            "aif", "aiff", "aifc", "wma", "ape", "wv", "mpc", "tta", "ac3", "eac3", "dts", "dtshd",
            "amr", "caf", "mid", "midi", "mod", "s3m", "it", "xm"
          ],
        },
        {
          name: tr("Видеофайлы со звуком"),
          extensions: ["mp4", "m4v", "mkv", "webm", "avi", "mov", "wmv", "flv", "ts", "3gp"],
        },
        { name: tr("Все файлы (*.*)"), extensions: ["*"] },
      ],
    });
    if (Array.isArray(selected) && selected.length > 0) {
      const ids = await library.importPaths(selected);
      if (ids.length > 0 && !isSelectionActive) {
        setTabs((prev) =>
          prev.map((t) =>
            t.id === activeTabId ? { ...t, trackIds: [...(t.trackIds ?? []), ...ids] } : t
          )
        );
      }
    }
  }
  async function rescanPick(value: string) {
    if (isScanningRef.current) return;
    setRescanning(true);
    if (value === "__all") await library.rescanAll();
    else await watch.rescanOne(value);
  }
  async function clearCachePick(value: string) {
    if (value === "__all") {
      clearArtCacheAll();
    } else {
      const ids = await library.trackIdsUnder(value);
      clearArtCacheIds(ids);
      // frontend cache is only half of it — the backend also remembers a
      // resolved art_hash per track and never re-checks disk once set (see
      // library_reset_art's doc comment), so a stale/wrong folder.jpg would
      // survive a plain frontend-only clear
      await library.resetArt(ids);
    }
  }
  function trackContextItems(t: Track, colKey?: string): MenuItem[] {
    const customPlaylists = tabs.filter((tab) => !tab.isSelection && !tab.isPlayingSelection);
    const albumArtist = t.album_artist || t.artist;

    const filterItems: MenuItem[] = [];

    if (colKey === "artist" && t.artist) {
      filterItems.push(
        { label: trf("Добавить артиста «{0}» в фильтры", t.artist), value: "add_filter_artist" },
        { label: trf("Показать только артиста «{0}»", t.artist), value: "filter_artist" },
      );
      const others: MenuItem[] = [
        ...(albumArtist
          ? [
              { label: trf("Добавить артиста альбома «{0}» в фильтры", albumArtist), value: "add_filter_album_artist" },
              { label: trf("Показать только артиста альбома «{0}»", albumArtist), value: "filter_album_artist" },
            ]
          : []),
        ...(t.album && t.album !== "Без альбома"
          ? [
              { label: trf("Добавить альбом «{0}» в фильтры", t.album), value: "add_filter_album" },
              { label: trf("Показать только альбом «{0}»", t.album), value: "filter_album" },
            ]
          : []),
        ...(t.genre
          ? [
              { label: trf("Добавить жанр «{0}» в фильтры", t.genre), value: "add_filter_genre" },
              { label: trf("Показать только жанр «{0}»", t.genre), value: "filter_genre" },
            ]
          : []),
        ...(t.year != null
          ? [
              { label: trf("Добавить год «{0}» в фильтры", t.year), value: "add_filter_year" },
              { label: trf("Показать только год «{0}»", t.year), value: "filter_year" },
            ]
          : []),
      ];
      if (others.length > 0) {
        filterItems.push({
          label: tr("Другие фильтры"),
          value: "other_filters_menu",
          children: others,
        });
      }
    } else if (colKey === "album" && t.album && t.album !== "Без альбома") {
      filterItems.push(
        { label: trf("Добавить альбом «{0}» в фильтры", t.album), value: "add_filter_album" },
        { label: trf("Показать только альбом «{0}»", t.album), value: "filter_album" },
      );
      const others: MenuItem[] = [
        ...(t.artist
          ? [
              { label: trf("Добавить артиста «{0}» в фильтры", t.artist), value: "add_filter_artist" },
              { label: trf("Показать только артиста «{0}»", t.artist), value: "filter_artist" },
            ]
          : []),
        ...(albumArtist
          ? [
              { label: trf("Добавить артиста альбома «{0}» в фильтры", albumArtist), value: "add_filter_album_artist" },
              { label: trf("Показать только артиста альбома «{0}»", albumArtist), value: "filter_album_artist" },
            ]
          : []),
        ...(t.genre
          ? [
              { label: trf("Добавить жанр «{0}» в фильтры", t.genre), value: "add_filter_genre" },
              { label: trf("Показать только жанр «{0}»", t.genre), value: "filter_genre" },
            ]
          : []),
        ...(t.year != null
          ? [
              { label: trf("Добавить год «{0}» в фильтры", t.year), value: "add_filter_year" },
              { label: trf("Показать только год «{0}»", t.year), value: "filter_year" },
            ]
          : []),
      ];
      if (others.length > 0) {
        filterItems.push({
          label: tr("Другие фильтры"),
          value: "other_filters_menu",
          children: others,
        });
      }
    } else if (colKey === "album_artist" && albumArtist) {
      filterItems.push(
        { label: trf("Добавить артиста альбома «{0}» в фильтры", albumArtist), value: "add_filter_album_artist" },
        { label: trf("Показать только артиста альбома «{0}»", albumArtist), value: "filter_album_artist" },
      );
      const others: MenuItem[] = [
        ...(t.artist
          ? [
              { label: trf("Добавить исполнителя трека «{0}» в фильтры", t.artist), value: "add_filter_artist" },
              { label: trf("Показать только исполнителя трека «{0}»", t.artist), value: "filter_artist" },
            ]
          : []),
        ...(t.album && t.album !== "Без альбома"
          ? [
              { label: trf("Добавить альбом «{0}» в фильтры", t.album), value: "add_filter_album" },
              { label: trf("Показать только альбом «{0}»", t.album), value: "filter_album" },
            ]
          : []),
        ...(t.genre
          ? [
              { label: trf("Добавить жанр «{0}» в фильтры", t.genre), value: "add_filter_genre" },
              { label: trf("Показать только жанр «{0}»", t.genre), value: "filter_genre" },
            ]
          : []),
        ...(t.year != null
          ? [
              { label: trf("Добавить год «{0}» в фильтры", t.year), value: "add_filter_year" },
              { label: trf("Показать только год «{0}»", t.year), value: "filter_year" },
            ]
          : []),
      ];
      if (others.length > 0) {
        filterItems.push({
          label: tr("Другие фильтры"),
          value: "other_filters_menu",
          children: others,
        });
      }
    } else if (colKey === "genre" && t.genre) {
      filterItems.push(
        { label: trf("Добавить жанр «{0}» в фильтры", t.genre), value: "add_filter_genre" },
        { label: trf("Показать только жанр «{0}»", t.genre), value: "filter_genre" },
      );
      const others: MenuItem[] = [
        ...(t.artist
          ? [
              { label: trf("Добавить артиста «{0}» в фильтры", t.artist), value: "add_filter_artist" },
              { label: trf("Показать только артиста «{0}»", t.artist), value: "filter_artist" },
            ]
          : []),
        ...(albumArtist
          ? [
              { label: trf("Добавить артиста альбома «{0}» в фильтры", albumArtist), value: "add_filter_album_artist" },
              { label: trf("Показать только артиста альбома «{0}»", albumArtist), value: "filter_album_artist" },
            ]
          : []),
        ...(t.album && t.album !== "Без альбома"
          ? [
              { label: trf("Добавить альбом «{0}» в фильтры", t.album), value: "add_filter_album" },
              { label: trf("Показать только альбом «{0}»", t.album), value: "filter_album" },
            ]
          : []),
        ...(t.year != null
          ? [
              { label: trf("Добавить год «{0}» в фильтры", t.year), value: "add_filter_year" },
              { label: trf("Показать только год «{0}»", t.year), value: "filter_year" },
            ]
          : []),
      ];
      if (others.length > 0) {
        filterItems.push({
          label: tr("Другие фильтры"),
          value: "other_filters_menu",
          children: others,
        });
      }
    } else if (colKey === "year" && t.year != null) {
      filterItems.push(
        { label: trf("Добавить год «{0}» в фильтры", t.year), value: "add_filter_year" },
        { label: trf("Показать только год «{0}»", t.year), value: "filter_year" },
      );
      const others: MenuItem[] = [
        ...(t.artist
          ? [
              { label: trf("Добавить артиста «{0}» в фильтры", t.artist), value: "add_filter_artist" },
              { label: trf("Показать только артиста «{0}»", t.artist), value: "filter_artist" },
            ]
          : []),
        ...(albumArtist
          ? [
              { label: trf("Добавить артиста альбома «{0}» в фильтры", albumArtist), value: "add_filter_album_artist" },
              { label: trf("Показать только артиста альбома «{0}»", albumArtist), value: "filter_album_artist" },
            ]
          : []),
        ...(t.album && t.album !== "Без альбома"
          ? [
              { label: trf("Добавить альбом «{0}» в фильтры", t.album), value: "add_filter_album" },
              { label: trf("Показать только альбом «{0}»", t.album), value: "filter_album" },
            ]
          : []),
        ...(t.genre
          ? [
              { label: trf("Добавить жанр «{0}» в фильтры", t.genre), value: "add_filter_genre" },
              { label: trf("Показать только жанр «{0}»", t.genre), value: "filter_genre" },
            ]
          : []),
      ];
      if (others.length > 0) {
        filterItems.push({
          label: tr("Другие фильтры"),
          value: "other_filters_menu",
          children: others,
        });
      }
    } else {
      // General row context:
      const addChildren: MenuItem[] = [
        ...(t.artist ? [{ label: trf("Артист «{0}»", t.artist), value: "add_filter_artist" }] : []),
        ...(albumArtist ? [{ label: trf("Артист альбома «{0}»", albumArtist), value: "add_filter_album_artist" }] : []),
        ...(t.album && t.album !== "Без альбома" ? [{ label: trf("Альбом «{0}»", t.album), value: "add_filter_album" }] : []),
        ...(t.genre ? [{ label: trf("Жанр «{0}»", t.genre), value: "add_filter_genre" }] : []),
        ...(t.year != null ? [{ label: trf("Год «{0}»", t.year), value: "add_filter_year" }] : []),
      ];
      const isolateChildren: MenuItem[] = [
        ...(t.artist ? [{ label: trf("Артист «{0}»", t.artist), value: "filter_artist" }] : []),
        ...(albumArtist ? [{ label: trf("Артист альбома «{0}»", albumArtist), value: "filter_album_artist" }] : []),
        ...(t.album && t.album !== "Без альбома" ? [{ label: trf("Альбом «{0}»", t.album), value: "filter_album" }] : []),
        ...(t.genre ? [{ label: trf("Жанр «{0}»", t.genre), value: "filter_genre" }] : []),
        ...(t.year != null ? [{ label: trf("Год «{0}»", t.year), value: "filter_year" }] : []),
      ];

      if (addChildren.length > 0) {
        filterItems.push({
          label: tr("Добавить в фильтры"),
          value: "add_to_filters_menu",
          children: addChildren,
        });
      }
      if (isolateChildren.length > 0) {
        filterItems.push({
          label: tr("Показать только в фильтрах"),
          value: "isolate_filters_menu",
          children: isolateChildren,
        });
      }
    }

    const isFavTrack = isFavoriteTrack(t.id, t.path);
    const isFavAlbum = t.album && t.album !== "Без альбома" ? isFavoriteAlbum(t.album, albumArtist) : false;

    return [
      { label: tr("Воспроизвести"), value: "play" },
      { label: tr("Воспроизвести следующим"), value: "queue_next" },
      ...(settings.smartFilterUx ? [{ label: tr("В очередь"), value: "enqueue" }] : []),
      { label: "", value: "", sep: true },
      {
        label: isFavTrack ? tr("Удалить из избранного") : tr("Добавить в избранное"),
        value: "toggle_favorite",
      },
      ...(t.album && t.album !== "Без альбома"
        ? [
            {
              label: isFavAlbum ? trf("Альбом в избранном («{0}»)", t.album) : trf("В избранные альбомы («{0}»)", t.album),
              value: "toggle_favorite_album",
            },
          ]
        : []),
      ...(filterItems.length > 0 ? [{ label: "", value: "", sep: true }, ...filterItems] : []),
      { label: "", value: "", sep: true },
      {
        label: tr("Копировать"),
        value: "copy",
        children: [
          { label: tr("Название"), value: "copy_title" },
          { label: tr("Артист"), value: "copy_artist" },
          ...(albumArtist ? [{ label: tr("Артист альбома"), value: "copy_album_artist" }] : []),
          ...(t.album ? [{ label: tr("Альбом"), value: "copy_album" }] : []),
        ],
      },
      { label: "", value: "", sep: true },
      ...(customPlaylists.length > 0
        ? settings.smartFilterUx && customPlaylists.length > 3
          ? [
              {
                label: tr("Добавить в плейлист"),
                value: "add_to_pl",
                children: customPlaylists.map((pl) => ({
                  label: pl.name,
                  value: `add_to_pl_${pl.id}`,
                })),
              },
              { label: "", value: "", sep: true },
            ]
          : [
              ...customPlaylists.map((pl) => ({
                label: trf("Добавить в «{0}»", pl.name),
                value: `add_to_pl_${pl.id}`,
              })),
              { label: "", value: "", sep: true },
            ]
        : []),
      { label: tr("Показать в проводнике"), value: "reveal" },
      { label: tr("Редактировать теги…"), value: "tags" },
      { label: tr("Конвертировать…"), value: "convert" },
      {
        label: tr("Пересчитать ReplayGain"),
        value: "replaygain_menu",
        children: [
          { label: tr("Для трека"), value: "recheck_rg_tracks" },
          ...(t.album && t.album !== "Без альбома"
            ? [{ label: trf("Для альбома («{0}»)", t.album), value: "recheck_rg_album" }]
            : []),
        ],
      },
      { label: "", value: "", sep: true },
      { label: tr("Удалить из библиотеки"), value: "remove", danger: true },
    ];
  }

  const queueUpNext = useCallback(
    async (tracksToQueue: Track[], notice?: string) => {
      if (tracksToQueue.length === 0) return;
      await queue.add(tracksToQueue.map((item) => item.id)).catch(() => {});
      refreshExplicitQueueCount();
      if (notice) {
        showPlaylistNotice(notice);
      }
    },
    [refreshExplicitQueueCount, showPlaylistNotice],
  );

  const enqueueTracks = useCallback(
    async (tracksToEnqueue: Track[], notice?: string) => {
      if (tracksToEnqueue.length === 0) return;

      const newIds = tracksToEnqueue.map((t) => t.id);
      queue.clear().catch(() => {});
      setExplicitQueueCount(0);

      const isStudio = settings.layoutMode === "studio";
      const currentActiveId = activeTabIdRef.current;

      // 1. If currently in Studio mode or looking at Library Selection (SELECTION_TAB_ID):
      if (isStudio || currentActiveId === SELECTION_TAB_ID) {
        // Update Studio's selection queue so the Studio track table reflects it immediately
        const base = librarySelectionQueue ?? displayedTracks;
        const nextQueue = [...base, ...tracksToEnqueue];
        const combinedStudioIds = nextQueue.map((t) => t.id);

        setLibrarySelectionQueue(nextQueue);

        // Also sync SELECTION_PLAYING_TAB_ID and playingSelectionTrackIdsRef
        const currentPlayingIds =
          playingSelectionTrackIdsRef.current && playingSelectionTrackIdsRef.current.length > 0
            ? playingSelectionTrackIdsRef.current
            : (tabs.find((t) => t.id === SELECTION_PLAYING_TAB_ID)?.trackIds ?? []);
        const combinedPlayingIds = [...currentPlayingIds, ...newIds];

        playingSelectionTrackIdsRef.current = combinedPlayingIds;
        try {
          appStorage.setItem("wavedrift.playingSelectionTrackIds.v1", JSON.stringify(combinedPlayingIds));
          appStorage.setItem("wavedrift.selectionPlayingPlaylist.v1", JSON.stringify(combinedPlayingIds));
        } catch {}

        setTabs((prev) =>
          prev.map((tab) =>
            tab.id === SELECTION_PLAYING_TAB_ID ? { ...tab, trackIds: combinedPlayingIds } : tab,
          ),
        );

        if (currentActiveId === SELECTION_PLAYING_TAB_ID) {
          setCustomTracks((prev) => [...prev, ...tracksToEnqueue]);
        }

        const activePlayIds =
          playingContextTabId === SELECTION_TAB_ID ? combinedStudioIds : combinedPlayingIds;
        await player.setPlayOrder(activePlayIds, currentTrack?.id ?? null).catch(() => {});
      } else if (currentActiveId === SELECTION_PLAYING_TAB_ID) {
        // User is viewing SELECTION_PLAYING_TAB_ID (e.g. Showcase right sidebar)
        const currentIds =
          playingSelectionTrackIdsRef.current && playingSelectionTrackIdsRef.current.length > 0
            ? playingSelectionTrackIdsRef.current
            : (tabs.find((t) => t.id === SELECTION_PLAYING_TAB_ID)?.trackIds ?? []);
        const combinedIds = [...currentIds, ...newIds];

        playingSelectionTrackIdsRef.current = combinedIds;
        try {
          appStorage.setItem("wavedrift.playingSelectionTrackIds.v1", JSON.stringify(combinedIds));
          appStorage.setItem("wavedrift.selectionPlayingPlaylist.v1", JSON.stringify(combinedIds));
        } catch {}

        setTabs((prev) =>
          prev.map((tab) =>
            tab.id === SELECTION_PLAYING_TAB_ID ? { ...tab, trackIds: combinedIds } : tab,
          ),
        );

        setCustomTracks((prev) => [...prev, ...tracksToEnqueue]);

        // Keep Studio selection queue in sync if active
        setLibrarySelectionQueue((prev) => (prev ? [...prev, ...tracksToEnqueue] : null));

        if (!playingContextTabId) {
          setPlayingContextTabId(SELECTION_PLAYING_TAB_ID);
          setActiveTabId(SELECTION_PLAYING_TAB_ID);
        }

        await player.setPlayOrder(combinedIds, currentTrack?.id ?? null).catch(() => {});
      } else {
        // Regular user playlist tab (e.g. Default or custom playlist)
        const targetTab = tabs.find((t) => t.id === currentActiveId);
        const currentIds = targetTab?.trackIds ?? [];
        const currentPaths = targetTab?.trackPaths ?? [];
        const nextIds = [...currentIds, ...newIds];
        const nextPaths =
          currentPaths.length > 0
            ? [...currentPaths, ...tracksToEnqueue.map((t) => t.path)]
            : tracksToEnqueue.map((t) => t.path);

        setTabs((prev) =>
          prev.map((tab) =>
            tab.id === currentActiveId ? { ...tab, trackIds: nextIds, trackPaths: nextPaths } : tab,
          ),
        );

        setCustomTracks((prev) => [...prev, ...tracksToEnqueue]);

        if (playingContextTabId === currentActiveId) {
          await player.setPlayOrder(nextIds, currentTrack?.id ?? null).catch(() => {});
        }
      }

      if (notice) {
        showPlaylistNotice(notice);
      }
    },
    [
      playingContextTabId,
      tabs,
      librarySelectionQueue,
      displayedTracks,
      currentTrack,
      settings.layoutMode,
      showPlaylistNotice,
    ],
  );

  const handleFilterAlbum = useCallback(
    (albumName: string, artistName?: string) => {
      triggerFacetScroll();
      ensureSelectionTabActive();
      setShowcaseExpandedAlbumKey(null);
      const newFilters: FacetFilter[] = [];
      if (artistName && !isCompilationArtist(artistName)) {
        const hasAlbumArtistCol = cols.some((c) => c.facet === "albumArtist");
        const hasArtistCol = cols.some((c) => c.facet === "artist");
        let targetKind: FacetKind = "albumArtist";
        if (settings.artistSyncMode === "track_artist" && hasArtistCol) {
          targetKind = "artist";
        } else if (hasArtistCol && !hasAlbumArtistCol) {
          targetKind = "artist";
        }
        newFilters.push({ kind: targetKind, value: artistName });
      }
      if (albumName && albumName !== "Без альбома") {
        newFilters.push({ kind: "album", value: albumName });
      }
      setFilters(newFilters);
    },
    [cols, settings.artistSyncMode, ensureSelectionTabActive, triggerFacetScroll],
  );

  const handleFilterAlbumOnly = useCallback(
    (albumName: string) => {
      triggerFacetScroll();
      ensureSelectionTabActive();
      setShowcaseExpandedAlbumKey(null);
      const newFilters: FacetFilter[] = [];
      if (albumName && albumName !== "Без альбома") newFilters.push({ kind: "album", value: albumName });
      setFilters(newFilters);
    },
    [ensureSelectionTabActive, triggerFacetScroll],
  );

  const handleFilterArtist = useCallback(
    (artistName: string, isAlbumArtist = false, track?: Track) => {
      if (!artistName) return;
      triggerFacetScroll();
      ensureSelectionTabActive();
      setShowcaseExpandedAlbumKey(null);
      const hasAlbumArtistCol = cols.some((c) => c.facet === "albumArtist");
      const hasArtistCol = cols.some((c) => c.facet === "artist");

      let targetKind: FacetKind = isAlbumArtist ? "albumArtist" : "artist";
      let resolvedValue = isAlbumArtist
        ? (track?.album_artist || track?.artist || artistName)
        : (track?.artist || artistName);

      if (settings.artistSyncMode === "album_artist") {
        targetKind = "albumArtist";
        resolvedValue = track?.album_artist || track?.artist || artistName;
      } else if (settings.artistSyncMode === "track_artist") {
        targetKind = "artist";
        resolvedValue = track?.artist || artistName;
      } else {
        // "auto" mode: strictly follows the clicked column (artist -> artist, album_artist -> albumArtist)
        targetKind = isAlbumArtist ? "albumArtist" : "artist";
        resolvedValue = isAlbumArtist
          ? (track?.album_artist || track?.artist || artistName)
          : (track?.artist || artistName);
      }

      if (settings.autoSwitchArtistColumn) {
        // Dynamic switch if requested in settings: adapt column type so the cover is visible
        if (targetKind === "artist" && !hasArtistCol && hasAlbumArtistCol) {
          setCols((prev) =>
            prev.map((c) => (c.facet === "albumArtist" ? { ...c, facet: "artist" } : c)),
          );
        } else if (targetKind === "albumArtist" && !hasAlbumArtistCol && hasArtistCol) {
          setCols((prev) =>
            prev.map((c) => (c.facet === "artist" ? { ...c, facet: "albumArtist" } : c)),
          );
        }
      }

      // If resolvedValue was a compilation artist (e.g. from album_artist on a VA release),
      // fall back to the actual clicked artist so filtering always works!
      if (isCompilationArtist(resolvedValue)) {
        targetKind = "artist";
        resolvedValue = track?.artist || artistName;
      }

      const newFilters: FacetFilter[] = [];
      if (resolvedValue && !isCompilationArtist(resolvedValue)) {
        newFilters.push({ kind: targetKind, value: resolvedValue });
      }
      setFilters(newFilters);
    },
    [cols, settings.artistSyncMode, settings.autoSwitchArtistColumn, ensureSelectionTabActive, triggerFacetScroll],
  );

  const handleFilterGenre = useCallback(
    (genre: string) => {
      if (!genre) return;
      triggerFacetScroll();
      ensureSelectionTabActive();
      setShowcaseExpandedAlbumKey(null);
      setFilters([{ kind: "genre", value: genre.trim() }]);
    },
    [ensureSelectionTabActive, triggerFacetScroll],
  );

  const handleFilterYear = useCallback(
    (year: number | string) => {
      if (year == null) return;
      triggerFacetScroll();
      ensureSelectionTabActive();
      setShowcaseExpandedAlbumKey(null);
      setFilters([{ kind: "year", value: String(year).trim() }]);
    },
    [ensureSelectionTabActive, triggerFacetScroll],
  );

  const handleAddFilters = useCallback(
    (kinds: FacetKind | FacetKind[], targetTracks: Track[]) => {
      if (targetTracks.length === 0) return;
      triggerFacetScroll();
      const kindList = Array.isArray(kinds) ? kinds : [kinds];

      const hasAlbumArtistCol = cols.some((c) => c.facet === "albumArtist");
      const hasArtistCol = cols.some((c) => c.facet === "artist");

      const itemsToAdd: FacetFilter[] = [];
      const labels: string[] = [];

      for (const kind of kindList) {
        let targetKind = kind;

        if (kind === "artist") {
          if (settings.artistSyncMode === "album_artist") {
            targetKind = "albumArtist";
          } else if (settings.artistSyncMode === "track_artist") {
            targetKind = "artist";
          } else {
            // auto mode
            if (!hasArtistCol && hasAlbumArtistCol) {
              if (settings.autoSwitchArtistColumn) {
                setCols((prev) =>
                  prev.map((c) => (c.facet === "albumArtist" ? { ...c, facet: "artist" } : c)),
                );
                targetKind = "artist";
              }
            }
          }
        } else if (kind === "albumArtist") {
          if (settings.artistSyncMode === "track_artist") {
            targetKind = "artist";
          } else if (settings.artistSyncMode === "album_artist") {
            targetKind = "albumArtist";
          } else {
            if (!hasAlbumArtistCol && hasArtistCol) {
              if (settings.autoSwitchArtistColumn) {
                setCols((prev) =>
                  prev.map((c) => (c.facet === "artist" ? { ...c, facet: "albumArtist" } : c)),
                );
                targetKind = "albumArtist";
              }
            }
          }
        }

        let rawVals: (string | null | undefined)[] = [];
        if (targetKind === "artist") {
          rawVals = targetTracks.map((t) => t.artist);
        } else if (targetKind === "albumArtist") {
          rawVals = targetTracks.map((t) => t.album_artist || t.artist);
        } else if (targetKind === "album") {
          rawVals = targetTracks.map((t) => t.album);
        } else if (targetKind === "genre") {
          rawVals = targetTracks.map((t) => t.genre);
        } else if (targetKind === "year") {
          rawVals = targetTracks.map((t) => (t.year != null ? String(t.year) : ""));
        }

        const validVals = Array.from(
          new Set(
            rawVals
              .map((v) => (v || "").trim())
              .filter((v) => Boolean(v) && !isCompilationArtist(v) && v !== "Без альбома"),
          ),
        );

        for (const val of validVals) {
          itemsToAdd.push({ kind: targetKind, value: val });
        }

        if (validVals.length > 0) {
          const l =
            targetKind === "artist"
              ? tr("артист")
              : targetKind === "albumArtist"
              ? tr("артист альбома")
              : targetKind === "album"
              ? tr("альбом")
              : targetKind === "genre"
              ? tr("жанр")
              : targetKind === "year"
              ? tr("год")
              : tr("фильтр");
          labels.push(trf("{0} {1}", l, validVals.length === 1 ? `«${validVals[0]}»` : trf("{0} знач.", validVals.length)));
        }
      }

      if (itemsToAdd.length === 0) return;

      ensureSelectionTabActive();
      setShowcaseExpandedAlbumKey(null);

      setFilters((prev) => {
        const next = [...prev];
        for (const item of itemsToAdd) {
          const exists = next.some(
            (f) => f.kind === item.kind && f.value.trim().toLowerCase() === item.value.toLowerCase(),
          );
          if (!exists) {
            next.push(item);
          }
        }
        return next;
      });

      showPlaylistNotice(trf("Добавлено в фильтры: {0}", labels.join(" + ")));
    },
    [cols, settings.artistSyncMode, settings.autoSwitchArtistColumn, ensureSelectionTabActive, showPlaylistNotice, triggerFacetScroll],
  );

  async function handleTrackContext(t: Track, action: string, selectedTrackIds?: number[]) {
    const getContextTracks = (): Track[] => {
      if (selectedTrackIds && selectedTrackIds.length > 1 && selectedTrackIds.includes(t.id)) {
        const pool =
          allLibraryTracks.length > 0
            ? allLibraryTracks
            : displayedTracks.length > 0
            ? displayedTracks
            : tracks;
        const poolMap = new Map(pool.map((x) => [x.id, x]));
        const list = selectedTrackIds.map((id) => poolMap.get(id)).filter((x): x is Track => Boolean(x));
        return list.length > 0 ? list : [t];
      }
      return [t];
    };

    if (action === "play") playTrack(t, displayedTracks.length > 0 ? displayedTracks : undefined);
    else if (action === "queue_next") {
      const tracksToAdd = getContextTracks();
      await queueUpNext(
        tracksToAdd,
        tracksToAdd.length > 1
          ? trf("Следующие в очереди: +{0} треков", tracksToAdd.length)
          : trf("Следующим: {0}", t.title || tr("трек")),
      );
    } else if (action === "enqueue") {
      const tracksToAdd = getContextTracks();
      if (tracksToAdd.length > 1) {
        await enqueueTracks(
          tracksToAdd,
          trf("Добавлено в очередь: {0} треков", tracksToAdd.length),
        );
      } else {
        await enqueueTracks(
          [t],
          trf("Добавлено в очередь: {0}", t.title || tr("трек")),
        );
      }
    } else if (action === "toggle_favorite") {
      const isFav = toggleFavTrack(t);
      showPlaylistNotice(
        isFav
          ? trf("Трек «{0}» добавлен в избранное", t.title || tr("Без названия"))
          : trf("Трек «{0}» удален из избранного", t.title || tr("Без названия")),
      );
    } else if (action === "toggle_favorite_album") {
      if (t.album && t.album !== "Без альбома") {
        const albumArtist = t.album_artist || t.artist || "";
        const isFav = toggleFavAlbum({
          album: t.album,
          artist: albumArtist,
          year: t.year ?? null,
          track_count: 1,
        });
        showPlaylistNotice(
          isFav
            ? trf("Альбом «{0}» добавлен в избранное", t.album)
            : trf("Альбом «{0}» удален из избранного", t.album),
        );
      }
    } else if (action === "add_filter_artist") {
      handleAddFilters("artist", getContextTracks());
    } else if (action === "add_filter_album") {
      const ctxTracks = getContextTracks();
      if (settings.albumClickAlsoSetsArtist) {
        const artistKind: FacetKind =
          settings.artistSyncMode === "track_artist" ? "artist" : "albumArtist";
        handleAddFilters(["album", artistKind], ctxTracks);
      } else {
        handleAddFilters("album", ctxTracks);
      }
    } else if (action === "add_filter_album_artist") {
      handleAddFilters("albumArtist", getContextTracks());
    } else if (action === "add_filter_genre") {
      handleAddFilters("genre", getContextTracks());
    } else if (action === "add_filter_year") {
      handleAddFilters("year", getContextTracks());
    } else if (action === "filter_album") {
      if (t.album && t.album !== "Без альбома") {
        if (settings.albumClickAlsoSetsArtist) {
          handleFilterAlbum(t.album, t.album_artist || t.artist);
        } else {
          handleFilterAlbumOnly(t.album);
        }
      }
    } else if (action === "filter_album_artist") {
      if (t.album_artist || t.artist) {
        handleFilterArtist(t.album_artist || t.artist, true, t);
      }
    } else if (action === "filter_track_artist") {
      if (t.artist) {
        handleFilterArtist(t.artist, false, t);
      }
    } else if (action === "filter_artist") {
      if (t.artist || t.album_artist) {
        handleFilterArtist(t.artist || t.album_artist, false, t);
      }
    } else if (action === "filter_genre") {
      if (t.genre) {
        handleFilterGenre(t.genre);
      }
    } else if (action === "filter_year") {
      if (t.year != null) {
        handleFilterYear(t.year);
      }
    } else if (action === "copy_title") {
      navigator.clipboard.writeText(t.title || "").catch(() => {});
    } else if (action === "copy_artist") {
      navigator.clipboard.writeText(t.artist || "").catch(() => {});
    } else if (action === "copy_album_artist") {
      navigator.clipboard.writeText(t.album_artist || t.artist || "").catch(() => {});
    } else if (action === "copy_album") {
      navigator.clipboard.writeText(t.album || "").catch(() => {});
    } else if (action.startsWith("add_to_pl_")) {
      const plId = action.replace("add_to_pl_", "");
      if (selectedTrackIds && selectedTrackIds.length > 1 && selectedTrackIds.includes(t.id)) {
        addDroppedDataToPlaylist(plId, { type: "tracks", ids: selectedTrackIds, count: selectedTrackIds.length });
      } else {
        addDroppedDataToPlaylist(plId, { type: "track", id: t.id, title: t.title });
      }
    } else if (action === "reveal") system.revealInExplorer(t.id);
    else if (action === "tags") setTagEditTracks(getContextTracks());
    else if (action === "convert") {
      if (converterOpen || (converterTracks && converterTracks.length > 0)) {
        setConverterMinimized(false);
        return;
      }
      if (selectedTrackIds && selectedTrackIds.length > 1 && selectedTrackIds.includes(t.id)) {
        const idSet = new Set(selectedTrackIds);
        const selTracks = displayedTracks.filter((x) => idSet.has(x.id));
        setConverterTracks(selTracks.length > 0 ? selTracks : [t]);
      } else {
        setConverterTracks([t]);
      }
      setConverterOpen(true);
      setConverterMinimized(false);
    } else if (action === "recheck_rg_tracks") {
      const ctxTracks = getContextTracks();
      const ids = ctxTracks.map((x) => x.id);
      if (ids.length === 0) return;
      showPlaylistNotice(
        ids.length > 1
          ? trf("Пересчёт ReplayGain ({0} треков)…", ids.length)
          : trf("Пересчёт ReplayGain: «{0}»…", t.title || tr("Без названия")),
      );
      try {
        const analyzed = await replaygainApi.analyzeTracks(ids);
        showPlaylistNotice(
          ids.length > 1
            ? trf("ReplayGain пересчитан: {0} из {1} треков", analyzed, ids.length)
            : trf("ReplayGain пересчитан: «{0}»", t.title || tr("Без названия")),
        );
      } catch (err) {
        showGlobalError(formatError(err));
      }
    } else if (action === "recheck_rg_album") {
      if (t.album && t.album !== "Без альбома") {
        showPlaylistNotice(trf("Пересчёт ReplayGain альбома «{0}»…", t.album));
        try {
          const analyzed = await replaygainApi.analyzeAlbumForTrack(t.id);
          showPlaylistNotice(trf("ReplayGain альбома «{0}» пересчитан ({1} треков)", t.album, analyzed));
        } catch (err) {
          showGlobalError(formatError(err));
        }
      }
    } else if (action === "remove") {
      const idsToRemove =
        selectedTrackIds && selectedTrackIds.length > 1 && selectedTrackIds.includes(t.id)
          ? selectedTrackIds
          : [t.id];
      const confirmMsg =
        idsToRemove.length > 1
          ? trf("Удалить {0} треков из библиотеки?", idsToRemove.length)
          : trf("Удалить «{0}» из библиотеки?", t.title);
      const ok = await appDialog.confirm({
        title: tr("Удалить из библиотеки"),
        message: confirmMsg,
        confirmLabel: tr("Удалить"),
        tone: "danger",
      });
      if (ok) {
        const idSet = new Set(idsToRemove);
        await Promise.all(idsToRemove.map((id) => library.removeTrack(id)));
        setTabs((prev) =>
          prev.map((tab) =>
            tab.trackIds ? { ...tab, trackIds: tab.trackIds.filter((id) => !idSet.has(id)) } : tab
          )
        );
        setSelectedTrackId((prev) => (prev !== null && idSet.has(prev) ? null : prev));
        setSelectedTrackIds((prev) => prev.filter((id) => !idSet.has(id)));
        setCurrentTrack((prev) => (prev && idSet.has(prev.id) ? null : prev));
        setLibrarySelectionQueue((prev) => (prev ? prev.filter((x) => !idSet.has(x.id)) : null));
        clearArtCacheIds(idsToRemove);
        setLibraryVersion((v) => v + 1);
        refreshTracks();
      }
    }
  }

  const handlePlayAlbum = useCallback(
    async (album: AlbumItem) => {
      handleShowcaseAlbumSelect(album.key);
      // resolved by id (album.trackIds), not by matching name+artist
      // strings — two different albums that happen to share a title (e.g.
      // in different folders) used to get merged into one play queue here
      const idSet = new Set(album.trackIds);
      const list = allLibraryTracks.length > 0 ? allLibraryTracks : tracks;
      let albumTracks = list.filter((t) => idSet.has(t.id));
      albumTracks = sortPlaylistTracks(albumTracks, playlistSortCol, playlistSortDir);
      if (albumTracks.length > 0) {
        await handleEphemeralPlay(albumTracks[0], albumTracks);
      }
    },
    [allLibraryTracks, tracks, handleEphemeralPlay, handleShowcaseAlbumSelect, playlistSortCol, playlistSortDir],
  );

  const handleEnqueueAlbum = useCallback(
    async (album: AlbumItem) => {
      const idSet = new Set(album.trackIds);
      const list = allLibraryTracks.length > 0 ? allLibraryTracks : tracks;
      let albumTracks = list.filter((t) => idSet.has(t.id));
      if (albumTracks.length < album.trackIds.length) {
        const existingIds = new Set(albumTracks.map((t) => t.id));
        const missingIds = album.trackIds.filter((id) => !existingIds.has(id));
        const loaded = await library.tracksByIds(missingIds).catch(() => []);
        albumTracks = [...albumTracks, ...loaded];
      }
      albumTracks = sortPlaylistTracks(albumTracks, playlistSortCol, playlistSortDir);
      if (albumTracks.length > 0) {
        await enqueueTracks(
          albumTracks,
          trf("Альбом «{0}» ({1} тр.) добавлен в очередь", album.name, albumTracks.length),
        );
      }
    },
    [allLibraryTracks, tracks, enqueueTracks, playlistSortCol, playlistSortDir],
  );

  const handlePlayEntity = useCallback(
    async (kind: FacetKind, value: string) => {
      let list = allLibraryTracks.length > 0 ? allLibraryTracks : tracks;
      if (filters.length > 0) {
        list = list.filter((t) => matchesFilters(t, filters));
      }
      if (showcaseFolder) {
        const normRoot = showcaseFolder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        list = list.filter((t) => {
          const normTrack = (t.folder || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
          return normTrack === normRoot || normTrack.startsWith(normRoot + "/");
        });
      }
      const valLower = value.trim().toLowerCase();
      let entityTracks = list.filter((t) => {
        if (kind === "folder") {
          const normVal = value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
          const normTrack = (t.folder || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
          return normTrack === normVal || normTrack.startsWith(normVal + "/");
        }
        if (kind === "artist") return (t.artist || "").trim().toLowerCase() === valLower;
        if (kind === "albumArtist") return (t.album_artist || t.artist || "").trim().toLowerCase() === valLower;
        if (kind === "genre") return (t.genre || "").trim().toLowerCase() === valLower;
        if (kind === "year") return String(t.year) === String(value);
        if (kind === "album") return (t.album || "").trim().toLowerCase() === valLower;
        return false;
      });
      entityTracks = sortPlaylistTracks(entityTracks, playlistSortCol, playlistSortDir);
      if (entityTracks.length > 0) {
        await handleEphemeralPlay(entityTracks[0], entityTracks);
      }
    },
    [allLibraryTracks, tracks, filters, showcaseFolder, handleEphemeralPlay, playlistSortCol, playlistSortDir],
  );


  const handleShowcaseTrackContext = useCallback(
    (t: Track, e: React.MouseEvent, selectedIds?: number[]) => {
      e.preventDefault();
      menu.openAtPoint(e.clientX, e.clientY, trackContextItems(t), (act) =>
        handleTrackContext(t, act, selectedIds),
      );
    },
    [menu, trackContextItems, handleTrackContext],
  );

  const openFavoritesAsPlaylist = useCallback(
    (_favTracks?: Track[]) => {
      setActiveTabId(FAVORITES_TAB_ID);
      setFavoritesOpen(false);
      showPlaylistNotice(trf("Плейлист «Избранное» открыт ({0} треков)", favorites.tracks.length));
    },
    [favorites.tracks.length, showPlaylistNotice],
  );

  function facetContextItems(kind: FacetKind, _value: string, isSelected: boolean): MenuItem[] {
    const customPlaylists = tabs.filter((tab) => !tab.isSelection && !tab.isPlayingSelection);
    return [
      { label: tr("Воспроизвести"), value: "play" },
      { label: tr("Воспроизвести следующим"), value: "queue_next" },
      ...(settings.smartFilterUx ? [{ label: tr("В очередь"), value: "enqueue" }] : []),
      { label: "", value: "", sep: true },
      { label: isSelected ? tr("Убрать из фильтра") : tr("Добавить к текущему фильтру (Ctrl+клик)"), value: "toggle_multi" },
      { label: tr("Выбрать только это"), value: "isolate" },
      { label: tr("Сбросить фильтр этой колонки"), value: "clear_col" },
      ...(customPlaylists.length > 0
        ? settings.smartFilterUx && customPlaylists.length > 3
          ? [
              { label: "", value: "", sep: true },
              {
                label: tr("Добавить все в плейлист"),
                value: "add_facet_to_pl",
                children: customPlaylists.map((pl) => ({
                  label: pl.name,
                  value: `add_facet_to_pl_${pl.id}`,
                })),
              },
            ]
          : [
              { label: "", value: "", sep: true },
              ...customPlaylists.map((pl) => ({
                label: trf("Добавить все в «{0}»", pl.name),
                value: `add_facet_to_pl_${pl.id}`,
              })),
            ]
        : []),
      ...(kind === "album"
        ? [
            { label: "", value: "", sep: true },
            {
              label: isFavoriteAlbum(_value) ? tr("Удалить альбом из избранного") : tr("Добавить альбом в избранное"),
              value: "toggle_favorite_album",
            },
          ]
        : []),
      { label: "", value: "", sep: true },
      ...(kind === "album"
        ? [{ label: tr("Показать в проводнике"), value: "reveal_album" }]
        : []),
      {
        label: kind === "album" ? tr("Пересчитать ReplayGain альбома") : tr("Пересчитать ReplayGain"),
        value: "recheck_rg_facet",
      },
      ...(kind === "folder"
        ? [
            { label: "", value: "", sep: true },
            { label: tr("Удалить эту папку из библиотеки"), value: "remove_folder_from_lib", danger: true },
          ]
        : []),
    ];
  }
  async function resolveFacetTrackIds(kind: FacetKind, value: string): Promise<number[]> {
    const colIdx = cols.findIndex((c) => c.facet === kind);
    const leftFilters =
      colIdx > 0
        ? filters.filter((f) => {
            const fIdx = cols.findIndex((c) => c.facet === f.kind);
            return fIdx !== -1 && fIdx < colIdx;
          })
        : [];
    const targetFilters: FacetFilter[] = [
      ...leftFilters.filter((f) => f.kind !== kind),
      { kind, value },
    ];
    let ids = await library.orderedIds({ search: search || undefined, filters: targetFilters });
    if (ids.length === 0 && search) {
      ids = await library.orderedIds({ filters: targetFilters });
    }
    return ids;
  }

  async function handleFacetContext(kind: FacetKind, value: string, action: string) {
    if (action === "play") playFacet(kind, value);
    else if (action === "toggle_favorite_album") {
      const isFav = toggleFavAlbum({
        album: value,
        artist: "",
        year: null,
        track_count: 1,
      });
      showPlaylistNotice(
        isFav
          ? trf("Альбом «{0}» добавлен в избранное", value)
          : trf("Альбом «{0}» удален из избранного", value),
      );
    } else if (action === "enqueue" || action === "queue_next") {
      const ids = await resolveFacetTrackIds(kind, value);
      if (ids.length > 0) {
        const loaded = await library.tracksByIds(ids).catch(() => []);
        if (loaded.length > 0) {
          if (action === "queue_next") {
            await queueUpNext(
              loaded,
              trf("Следующие в очереди: +{0} {1} («{2}»)", loaded.length, getFacetPlural("track", loaded.length), value),
            );
          } else {
            await enqueueTracks(
              loaded,
              trf("Добавлено в очередь: {0} {1} («{2}»)", loaded.length, getFacetPlural("track", loaded.length), value),
            );
          }
        }
      }
    } else if (action === "reveal_album") {
      try {
        const ids = await resolveFacetTrackIds(kind, value);
        if (ids.length === 0) {
          showPlaylistNotice(tr("Нет треков в выборке"));
          return;
        }
        const lastTrackId = ids[ids.length - 1];
        for (const trackId of ids) {
          try {
            await system.revealInExplorer(trackId);
            return;
          } catch (err) {
            const missing = typeof err === "object" && err !== null && "code" in err && err.code === "not_found";
            if (!missing || trackId === lastTrackId) throw err;
          }
        }
      } catch (err) {
        showGlobalError(formatError(err));
      }
    } else if (action === "recheck_rg_facet") {
      const ids = await resolveFacetTrackIds(kind, value);
      if (ids.length === 0) return;
      showPlaylistNotice(
        trf("Пересчёт ReplayGain («{0}», {1} {2})…", value, ids.length, getFacetPlural("track", ids.length)),
      );
      try {
        const analyzed = await replaygainApi.analyzeTracks(ids);
        showPlaylistNotice(
          trf("ReplayGain пересчитан для «{0}» ({1} из {2} треков)", value, analyzed, ids.length),
        );
      } catch (err) {
        showGlobalError(formatError(err));
      }
    } else if (action === "toggle_multi") {
      toggleFilter(kind, value, true);
    } else if (action === "isolate") {
      const colIdx = cols.findIndex((c) => c.facet === kind);
      setFilterValues(kind, [value], "replace", colIdx !== -1 ? colIdx : undefined);
    } else if (action === "clear_col") {
      clearFilter(kind);
    }
    else if (action.startsWith("add_facet_to_pl_")) {
      const plId = action.replace("add_facet_to_pl_", "");
      addDroppedDataToPlaylist(plId, { type: "facet", kind, value });
    } else if (action === "remove_folder_from_lib") {
      const ok = await appDialog.confirm({
        title: tr("Удалить из библиотеки"),
        message: trf("Удалить папку «{0}» из библиотеки?", value),
        confirmLabel: tr("Удалить"),
        tone: "danger",
      });
      if (ok) {
        await removeFolder(value);
      }
    }
  }

  const handleShowcaseFacetContext = useCallback(
    (kind: FacetKind, value: string, e: React.MouseEvent, _selectedValues?: string[]) => {
      e.preventDefault();
      const isSelected = filters.some((f) => f.kind === kind && f.value.toLowerCase() === value.toLowerCase());
      menu.openAtPoint(e.clientX, e.clientY, facetContextItems(kind, value, isSelected), (act) =>
        handleFacetContext(kind, value, act),
      );
    },
    [menu, filters, facetContextItems, handleFacetContext],
  );

  const openSettingsTab = useCallback((tab: SettingsTabKey) => {
    setRequestedSettingsTab(tab);
    setSettingsOpen(true);
  }, []);

  const studioCommandItems = useMemo<CommandPaletteItem[]>(() => {
    const items: CommandPaletteItem[] = [
      {
        id: "nav:studio",
        title: tr("Режим Студии (таблица и фасеты)"),
        subtitle: tr("Классический студийный вид с колонками фильтров и плейлистом"),
        category: tr("Навигация"),
        keywords: ["studio", "columns", "студия", "таблица", "колонки"],
        active: settings.layoutMode === "studio",
        icon: <CpCompassIcon className="w-5 h-5" />,
        onExecute: () => updateSettings({ layoutMode: "studio" }),
      },
      {
        id: "nav:showcase",
        title: tr("Витрина альбомов"),
        subtitle: tr("Просмотр библиотеки в виде сетки обложек альбомов"),
        category: tr("Навигация"),
        keywords: ["showcase", "albums", "витрина", "альбомы", "обложки"],
        active: settings.layoutMode === "showcase",
        icon: <AlbumIcon className="w-5 h-5" />,
        onExecute: () => updateSettings({ layoutMode: "showcase" }),
      },
      {
        id: "nav:favorites",
        title: tr("Избранное"),
        subtitle: tr("Открыть сохранённые избранные треки и альбомы"),
        category: tr("Навигация"),
        keywords: ["favorites", "stars", "избранное", "лайки"],
        icon: <StarIcon className="w-5 h-5" />,
        onExecute: () => setFavoritesOpen(true),
      },
      {
        id: "nav:upnext",
        title: tr("Очередь воспроизведения (Up Next)"),
        subtitle: tr("Просмотр и управление следующими треками в очереди"),
        category: tr("Навигация"),
        keywords: ["queue", "upnext", "очередь", "следующие"],
        badge: explicitQueueCount > 0 ? String(explicitQueueCount) : undefined,
        icon: <QueueListIcon className="w-5 h-5" />,
        onExecute: () => setUpNextOpen(true),
      },
      {
        id: "nav:lyrics",
        title: isLyricsActive ? tr("Скрыть панель текста песни") : tr("Текст песни (Lyrics)"),
        subtitle: tr("Синхронизированные LRC и встроенные тексты треков"),
        category: tr("Навигация"),
        keywords: ["lyrics", "текст", "слова", "lrc"],
        active: isLyricsActive,
        icon: <CpLyricsIcon className="w-5 h-5" />,
        onExecute: handleToggleLyrics,
      },
      {
        id: "nav:converter",
        title: tr("Конвертер аудио"),
        subtitle: tr("Конвертация треков и альбомов через FFmpeg и цепочку DSP"),
        category: tr("Инструменты"),
        keywords: ["converter", "ffmpeg", "flac", "mp3", "opus", "конвертер"],
        icon: <RefreshIcon className="w-5 h-5" />,
        onExecute: () => {
          setConverterOpen(true);
          setConverterMinimized(false);
        },
      },
      {
        id: "view:spectrum",
        title: vizOn ? tr("Скрыть спектроанализатор") : tr("Показать спектроанализатор"),
        subtitle: tr("Нижняя панель реального времени RTA POST-DSP"),
        category: tr("Вид"),
        keywords: ["spectrum", "visualizer", "спектр", "визуализатор", "rta"],
        active: vizOn,
        icon: <CpWaveformIcon className="w-5 h-5" />,
        onExecute: toggleViz,
      },
      ...(settings.cinemaEnabled
        ? [
            {
              id: "nav:cinema",
              title: tr("Открыть Wavedrift Cinema"),
              subtitle: tr("Перейти или запустить окно видеоплеера Cinema"),
              category: tr("Навигация"),
              keywords: ["cinema", "video", "видео", "плеер", "кино"],
              icon: <CinemaIcon size={20} variant="crest" />,
              onExecute: async () => {
                try {
                  await videoApi.openVideoWindow();
                } catch (e) {
                  showGlobalError(trf("Не удалось открыть Wavedrift Cinema: {0}", e));
                }
              },
            } satisfies CommandPaletteItem,
          ]
        : []),
      {
        id: "player:toggle",
        title: snap.playing ? tr("Пауза") : tr("Воспроизвести"),
        subtitle: currentTrack ? `${currentTrack.artist} — ${currentTrack.title}` : tr("Переключить воспроизведение"),
        category: tr("Плеер"),
        keywords: ["play", "pause", "пауза", "играть", "старт"],
        shortcut: "Space",
        icon: <PlayIcon className="w-5 h-5" />,
        onExecute: () => { void player.togglePause(); },
      },
      {
        id: "player:next",
        title: tr("Следующий трек"),
        subtitle: tr("Перейти к следующему треку в очереди или плейлисте"),
        category: tr("Плеер"),
        keywords: ["next", "skip", "следующий", "вперёд"],
        shortcut: "N",
        icon: <MusicNoteIcon className="w-5 h-5" />,
        onExecute: () => { void player.next(); },
      },
      {
        id: "player:prev",
        title: tr("Предыдущий трек"),
        subtitle: tr("Вернуться к предыдущему треку"),
        category: tr("Плеер"),
        keywords: ["prev", "previous", "назад", "предыдущий"],
        shortcut: "B",
        icon: <MusicNoteIcon className="w-5 h-5" />,
        onExecute: () => { void player.prev(); },
      },
      {
        id: "player:stop",
        title: tr("Остановить воспроизведение"),
        subtitle: tr("Полностью остановить текущий поток"),
        category: tr("Плеер"),
        keywords: ["stop", "стоп", "остановить"],
        shortcut: "S",
        icon: <MusicNoteIcon className="w-5 h-5" />,
        onExecute: () => { void player.stop(); },
      },
      {
        id: "lib:search",
        title: tr("Поиск по трекам в плейлисте"),
        subtitle: tr("Переместить фокус в строку быстрого поиска"),
        category: tr("Библиотека"),
        keywords: ["search", "find", "поиск", "фильтр"],
        shortcut: "Ctrl+F",
        icon: <SearchIcon className="w-5 h-5" />,
        onExecute: () => {
          playlistSearchInputRef.current?.focus();
          playlistSearchInputRef.current?.select();
        },
      },
      {
        id: "lib:add_folder",
        title: tr("Добавить папку в медиатеку"),
        subtitle: tr("Подключить новую директорию музыки к авто-сканеру"),
        category: tr("Библиотека"),
        keywords: ["folder", "add", "import", "папка", "добавить", "музыка"],
        icon: <FolderOpenIcon className="w-5 h-5" />,
        onExecute: addFolder,
      },
      {
        id: "lib:rescan",
        title: tr("Пересканировать медиатеку"),
        subtitle: tr("Проверить изменения файлов, теги и обложки во всех папках"),
        category: tr("Библиотека"),
        keywords: ["rescan", "scan", "обновить", "сканировать", "медиатека"],
        icon: <RefreshIcon className="w-5 h-5" />,
        onExecute: triggerRescan,
      },
      ...(filters.length > 0 || search.length > 0
        ? [
            {
              id: "lib:clear_filters",
              title: tr("Сбросить активные фильтры и поиск"),
              subtitle: tr("Показать все треки текущей вкладки без фильтрации"),
              category: tr("Библиотека"),
              keywords: ["clear", "reset", "filters", "сбросить", "фильтры"],
              icon: <RefreshIcon className="w-5 h-5" />,
              onExecute: () => {
                setFilters([]);
                setActiveSearch("");
              },
            } satisfies CommandPaletteItem,
          ]
        : []),
      {
        id: "dsp:master",
        title: settings.dspMasterEnabled ? tr("Выключить Мастер DSP (Bypass)") : tr("Включить Мастер DSP"),
        subtitle: tr("Мгновенное включение/обход всей цепочки эффектов и ReplayGain"),
        category: "DSP",
        keywords: ["dsp", "bypass", "master", "эквалайзер", "эффекты", "мастер"],
        active: Boolean(settings.dspMasterEnabled),
        icon: <SlidersIcon className="w-5 h-5" />,
        onExecute: () => updateSettings({ dspMasterEnabled: !settings.dspMasterEnabled }),
      },
      {
        id: "dsp:rg_scan",
        title: tr("Сканировать ReplayGain (новые треки)"),
        subtitle: tr("Фоновый расчёт громкости EBU R128 для необработанных треков"),
        category: "DSP",
        keywords: ["replaygain", "lufs", "loudness", "громкость", "скан"],
        icon: <CpWaveformIcon className="w-5 h-5" />,
        onExecute: () => {
          void replaygainApi.scanLibrary(false);
          showPlaylistNotice(tr("Запущено сканирование ReplayGain…"));
        },
      },
      ...(settings.dspCustomPresets ?? []).map((prof) => ({
        id: `dsp_preset:${prof.id}`,
        title: trf("Профиль DSP: {0}", tr(prof.name)),
        subtitle: trf("Активировать профиль ({0} модулей)", prof.chain.filter((x) => x.enabled).length),
        category: "DSP",
        keywords: ["dsp", "preset", "profile", "профиль", "пресет", prof.name],
        active: settings.activeDspProfileId === prof.id && Boolean(settings.dspMasterEnabled),
        icon: <SlidersIcon className="w-5 h-5" />,
        onExecute: () => {
          updateSettings({
            activeDspProfileId: prof.id,
            dspChain: cloneDspChain(prof.chain, false),
            dspMasterEnabled: true,
          });
          showPlaylistNotice(trf("Профиль DSP: {0}", tr(prof.name)));
        },
      })),
      {
        id: "settings:audio",
        title: tr("Настройки: Аудио и WASAPI"),
        subtitle: tr("Устройства вывода, эксклюзивный WASAPI, ресемплер, лимитер и буфер"),
        category: tr("Настройки"),
        keywords: ["settings", "audio", "wasapi", "device", "настройки", "звук", "аудио"],
        icon: <HeadphonesIcon className="w-5 h-5" />,
        onExecute: () => openSettingsTab("audio"),
      },
      {
        id: "settings:dsp",
        title: tr("Настройки: DSP-процессор"),
        subtitle: tr("Параметрический эквалайзер, ReplayGain 2.0, кроссфид, реверб и пресеты"),
        category: tr("Настройки"),
        keywords: ["dsp", "eq", "equalizer", "replaygain", "vst", "эквалайзер"],
        icon: <SlidersIcon className="w-5 h-5" />,
        onExecute: () => openSettingsTab("dsp"),
      },
      {
        id: "settings:library",
        title: tr("Настройки: Библиотека и папки"),
        subtitle: tr("Отслеживаемые папки, импорт, исключения расширений и очистка"),
        category: tr("Настройки"),
        keywords: ["library", "folders", "библиотека", "папки", "настройки"],
        icon: <FolderOpenIcon className="w-5 h-5" />,
        onExecute: () => openSettingsTab("library"),
      },
      {
        id: "settings:playback",
        title: tr("Настройки: Воспроизведение"),
        subtitle: tr("Авто-переход, кроссфейд, запоминание позиции и порядок треков"),
        category: tr("Настройки"),
        keywords: ["playback", "crossfade", "воспроизведение", "настройки"],
        icon: <PlayIcon className="w-5 h-5" />,
        onExecute: () => openSettingsTab("playback"),
      },
      {
        id: "settings:controls",
        title: tr("Настройки: Управление и клавиши"),
        subtitle: tr("Горячие клавиши, кнопки мыши 4/5 и поведение трея"),
        category: tr("Настройки"),
        keywords: ["hotkeys", "controls", "keys", "клавиши", "мышь", "трей"],
        icon: <CpSettingsIcon className="w-5 h-5" />,
        onExecute: () => openSettingsTab("controls"),
      },
      {
        id: "settings:appearance",
        title: tr("Настройки: Внешний вид и язык"),
        subtitle: tr("Язык интерфейса, режим сикбара, спектр и оформление"),
        category: tr("Настройки"),
        keywords: ["appearance", "language", "ui", "вид", "язык", "оформление"],
        icon: <CpSettingsIcon className="w-5 h-5" />,
        onExecute: () => openSettingsTab("appearance"),
      },
      {
        id: "settings:plugins",
        title: tr("Настройки: Плагины VST3 / VST2"),
        subtitle: tr("Пути сканирования VST и управление внешними аудиоплагинами"),
        category: tr("Настройки"),
        keywords: ["vst", "vst3", "plugins", "плагины"],
        icon: <SlidersIcon className="w-5 h-5" />,
        onExecute: () => openSettingsTab("plugins"),
      },
      {
        id: "settings:storage",
        title: tr("Настройки: Кэш, память и статистика"),
        subtitle: tr("Размер кэша обложек, волн, прослушиваний и лимиты WebView2"),
        category: tr("Настройки"),
        keywords: ["cache", "storage", "memory", "stats", "кэш", "память", "прослушивания"],
        icon: <CpDatabaseIcon className="w-5 h-5" />,
        onExecute: () => openSettingsTab("storage"),
      },
      ...buildThemeCommandItems(settings.appTheme, (themeKey) => {
        updateSettings({ appTheme: themeKey });
        applyAppTheme(themeKey);
      }),
      ...buildLanguageCommandItems((lang) => {
        updateSettings({ language: lang });
      }),
    ];
    return items;
  }, [
    settings.layoutMode,
    settings.cinemaEnabled,
    settings.dspMasterEnabled,
    settings.dspCustomPresets,
    settings.activeDspProfileId,
    settings.appTheme,
    explicitQueueCount,
    isLyricsActive,
    vizOn,
    snap.playing,
    currentTrack,
    filters.length,
    search.length,
    updateSettings,
    handleToggleLyrics,
    openSettingsTab,
    showGlobalError,
    showPlaylistNotice,
    appLang,
  ]);

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]" onContextMenu={(e) => e.preventDefault()}>
      {globalError && (
        <div className="fixed left-1/2 top-4 z-[999] w-[min(540px,92vw)] -translate-x-1/2 animate-in fade-in slide-in-from-top-2 duration-200">
          <div className="flex items-start gap-3 rounded-2xl border-0 bg-rose-950/85 px-4 py-3 text-xs text-rose-200 shadow-2xl backdrop-blur-md">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="mt-0.5 flex-none text-rose-400">
              <path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" />
              <line x1="12" y1="9" x2="12" y2="13" />
              <line x1="12" y1="17" x2="12.01" y2="17" />
            </svg>
            <span className="flex-1 leading-relaxed">{globalError}</span>
            <button
              onClick={() => {
                setGlobalError(null);
                if (globalErrorTimerRef.current) clearTimeout(globalErrorTimerRef.current);
              }}
              className="flex-none text-rose-300 hover:text-white transition-colors p-1"
              title={tr("Закрыть")}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
            </button>
          </div>
        </div>
      )}
      <TitleBar
        safeModeModalReason={safeModeModalReason}
        scan={scan}
        onCancelScan={() => {
          setScan(null);
          setRescanning(false);
        }}
        settings={settings}
        updateSettings={updateSettings}
        activeOutputDevice={activeOutputDevice}
        effectiveDspChain={effectiveDspChain}
        onSyncOutputDevices={() => { void syncOutputDevices(); }}
        onOpenDspManager={() => {
          setRequestedSettingsTab("dsp");
          setSettingsOpen(true);
        }}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
      />

      {/* Main App Layout: Left Slim Navigation Rail + Central Stage */}
      <div className="flex flex-1 min-h-0 min-w-0 overflow-hidden relative">
        <SlimNavRail
          layoutMode={settings.layoutMode}
          onSetLayoutMode={(mode) => updateSettings({ layoutMode: mode })}
          onTransferToShowcase={() => {
            if (filters.length > 0 || (displayedTracks.length > 0 && isSelectionActive)) {
              transferPayloadToShowcase({ type: "active_selection", count: displayedTracks.length });
            } else if (selectedTrackId != null) {
              transferPayloadToShowcase({ type: "track", id: selectedTrackId });
            } else if (currentTrack) {
              transferPayloadToShowcase({ type: "track", id: currentTrack.id });
            } else {
              updateSettings({ layoutMode: "showcase" });
            }
          }}
          isDragging={isDragging}
          isShowcaseHovered={isShowcaseHovered}
          converterOpen={converterOpen}
          onOpenConverter={() => {
            if (converterOpen) {
              setConverterMinimized(false);
            } else {
              setConverterOpen(true);
              setConverterMinimized(false);
            }
          }}
          libraryOpen={libraryOpen}
          onToggleLibrary={() => {
            setLibraryOpen((v) => {
              if (!v) refreshFolderStats();
              return !v;
            });
          }}
          foldersOpen={foldersOpen}
          onToggleFolders={() => {
            setFoldersOpen((v) => {
              if (!v) refreshFolderStats();
              return !v;
            });
          }}
          favoritesOpen={favoritesOpen}
          onOpenFavorites={() => setFavoritesOpen(true)}
          favoritesCount={favoritesTotalCount}
          cinemaEnabled={Boolean(settings.cinemaEnabled)}
          onOpenCinema={async () => {
            try {
              await videoApi.openVideoWindow();
            } catch (e) {
              console.error("Failed to open Cinema window:", e);
              showGlobalError(trf("Не удалось открыть Wavedrift Cinema: {0}", e));
            }
          }}
          onToggleLyrics={handleToggleLyrics}
          isLyricsOpen={isLyricsActive}
          settingsOpen={settingsOpen}
          onOpenSettings={() => setSettingsOpen(true)}
          isScanning={isScanning}
          foldersCount={folders.length}
          rescanBtnRef={rescanBtnRef}
          foldersBtnRef={foldersBtnRef}
          libraryPopoverContent={
            libraryOpen && (
              <LibraryPopover
                total={total}
                folders={folders}
                folderStats={folderStats}
                isScanning={isScanning}
                onRescanPick={rescanPick}
                onClearCachePick={clearCachePick}
              />
            )
          }
          foldersPopoverContent={
            foldersOpen && (
              <FoldersPopover
                folders={folders}
                folderStats={folderStats}
                total={total}
                isScanning={isScanning}
                clearingLibrary={clearingLibrary}
                onCleanOrphans={async () => {
                  try {
                    setClearingLibrary(true);
                    const protectIds = getCustomPlaylistTrackIds(tabs);
                    await watch.cleanOrphans(protectIds);
                    setTracks([]);
                    setAllLibraryTracks([]);
                    setTotal(0);
                    setFilters([]);
                    setShowcaseFolder(null);
                    setSelectedTrackId(null);
                    setSelectedTrackIds([]);
                    setLibrarySelectionQueue(null);
                    await refreshTracks();
                    setLibraryVersion((v) => v + 1);
                  } catch (err) {
                    console.error("Failed to clean library:", err);
                  } finally {
                    setClearingLibrary(false);
                  }
                }}
                onRescanPick={rescanPick}
                onRemoveFolder={removeFolder}
                onAddFolder={addFolder}
                onAddFiles={addFiles}
              />
            )
          }
        />

        {/* Central Stage: Monolithic Hi-Fi Transport + Workspaces */}
        <div className="flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden relative">
          <header className="top-transport-header select-none">
            <TransportBar
              currentTrack={currentTrack}
              vizOn={vizOn}
              onToggleViz={toggleViz}
              explicitQueueCount={explicitQueueCount}
              onOpenUpNext={() => setUpNextOpen(true)}
            />
          </header>

      {settings.layoutMode === "showcase" ? (
        <ShowcaseView
          key={`showcase_${layoutResetKey}`}
          isScanning={isScanning}
          currentTrack={currentTrack}
          tracks={allLibraryTracks.length > 0 ? allLibraryTracks : tracks}
          folders={folders}
          folderStats={folderStats}
          activeTab={activeTab}
          tabs={tabs}
          dragOverTabId={dragOverTabId}
          isDragOverNewTab={isDragOverNewTab}
          isDraggingFiles={isDraggingFiles}
          onSelectTab={(tabId) => {
            setActiveTabId(tabId);
            if (tabId !== SELECTION_TAB_ID) {
              setPreviousPlaylistTabId(null);
            }
            triggerFacetScroll();
          }}
          onAddTab={addTab}
          onClearTab={clearActivePlaylist}
          onRemoveDuplicates={removeDuplicatesFromPlaylist}
          onTabContextMenu={openTabContextMenu}
          onCloseTab={closeTab}
          displayedTracks={displayedTracks}
          selectedTrackId={null}
          onSelectTrack={noopTrackSelect}
          onPlayTrack={playTrack}
          onPlayEphemeral={handleEphemeralPlay}
          onPlayAlbum={handlePlayAlbum}
          onFilterAlbum={handleFilterAlbum}
          onTrackContextMenu={handleShowcaseTrackContext}
          onFacetContextMenu={handleShowcaseFacetContext}
          isPlaying={snap.playing}
          selectedFolder={showcaseFolder}
          onSelectFolder={setShowcaseFolder}
          expandedAlbumKey={showcaseExpandedAlbumKey}
          onExpandedAlbumChange={handleShowcaseAlbumSelect}
          activeFilters={filters}
          onClearFilters={clearAllFilters}
          onRemoveFilter={handleRemoveFilterShowcase}
          search={search}
          onSearchChange={setActiveSearch}
          showcaseEntity={showcaseEntity}
          onEntityChange={setShowcaseEntity}
          onEntityFilterClick={handleEntityFilterClick}
          onEntityPlayClick={handlePlayEntity}
          smartFilterUx={settings.smartFilterUx}
          onEnqueueAlbum={handleEnqueueAlbum}
          returnPlaylistName={
            settings.smartFilterUx && previousPlaylistTabId
              ? tabs.find((t) => t.id === previousPlaylistTabId)?.name
              : undefined
          }
          onReturnToPlaylist={() => {
            const prevId = previousPlaylistTabId;
            clearAllFilters();
            if (prevId) setActiveTabId(prevId);
            setPreviousPlaylistTabId(null);
          }}
        />
      ) : (
        <main ref={mainRef} className="workspace-canvas" id="workspaceCanvas">
          {/* ── 2. UPPER WORKSPACE: PLAYLIST TABS + SPLIT (PREVIEW & TRACK MATRIX) ── */}
          <section className="upper-workspace" id="upperWorkspace" style={{ flex: `0 0 ${topSplit.value}%` }}>
            <div className="playlist-tabs-bar" data-drop-new-tab>
              <div
                className="tabs-list-wrapper"
                data-drop-new-tab
                onContextMenu={(e) => {
                  // Only the truly empty gap reaches here — a right-click landing
                  // on an actual tab is handled (and stopPropagation'd) by that
                  // tab's own onContextMenu below, so this never double-fires.
                  e.preventDefault();
                  menu.openAtPoint(
                    e.clientX,
                    e.clientY,
                    [
                      { label: tr("Новый плейлист"), value: "new_playlist" },
                      { label: tr("Импортировать плейлист(ы)…"), value: "import_playlists" },
                      { label: tr("Экспортировать все плейлисты…"), value: "export_all_playlists" },
                    ],
                    async (val) => {
                      if (val === "new_playlist") addTab();
                      else if (val === "import_playlists") await handleImportPlaylists();
                      else if (val === "export_all_playlists") await handleExportAllPlaylists();
                    },
                  );
                }}
              >
                {tabs.map((t) => {
                  const isActive = t.id === activeTabId;
                  const isOver = t.id === dragOverTabId || t.id === hoveredTabId;
                  const validSelectedCount =
                    selectedTrackIds.length > 0
                      ? tracks.filter((x) => selectedTrackIds.includes(x.id)).length
                      : selectedTrackId != null && tracks.some((x) => x.id === selectedTrackId)
                      ? 1
                      : 0;
                  const count = t.isSelection
                    ? librarySelectionQueue != null
                      ? librarySelectionQueue.length
                      : validSelectedCount > 0
                      ? validSelectedCount
                      : total
                    : t.isFavorites
                    ? favorites.tracks.length
                    : t.trackIds?.length ?? 0;
                  const isPlayingThisTab = snap.playing && playingContextTabId === t.id;

                  return (
                    <button
                      key={t.id}
                      data-drop-tab-id={t.id}
                      onContextMenu={(e) => openTabContextMenu(e, t)}
                      onClick={(e) => {
                        if (e.detail > 1) return;
                        setActiveTabId(t.id);
                        if (t.id !== SELECTION_TAB_ID) {
                          setPreviousPlaylistTabId(null);
                        }
                        triggerFacetScroll();
                      }}
                      onDoubleClick={async () => {
                        if (t.isSelection) {
                          if (displayedTracks.length > 0) {
                            await playTrack(displayedTracks[0], displayedTracks);
                          }
                        } else if (t.isFavorites) {
                          if (favoriteFullTracks.length > 0) {
                            setPlayingContextTabId(FAVORITES_TAB_ID);
                            await player.playInContext(favoriteFullTracks.map((x) => x.id), favoriteFullTracks[0].id);
                          }
                        } else {
                          const ids = t.trackIds ?? [];
                          if (ids.length > 0) {
                            setPlayingContextTabId(t.id);
                            await player.playInContext(ids, ids[0]);
                          }
                        }
                      }}
                      className={`playlist-tab ${isActive ? "active" : ""} ${isOver ? "!border-[var(--accent)] !text-[var(--accent)]" : ""}`}
                      title={
                        t.isSelection
                          ? trf("Медиатека ({0} трек.) · ПКМ — меню", count)
                          : t.isPlayingSelection
                          ? trf("Сейчас играет ({0} трек.) · ПКМ — меню", count)
                          : t.isFavorites
                          ? trf("Избранные треки ({0} трек.) (ПКМ для действий)", count)
                          : trf("Плейлист: {0} ({1} трек.) (ПКМ для управления / удаления)", t.name, count)
                      }
                    >
                      {isPlayingThisTab && (
                        <svg className="w-2.5 h-2.5 flex-none text-[var(--accent)] fill-current animate-pulse" viewBox="0 0 24 24">
                          <polygon points="5 3 19 12 5 21 5 3" />
                        </svg>
                      )}
                      {t.isFavorites ? (
                        <span className="flex min-w-0 items-center gap-1.5 font-medium">
                          <svg width="12" height="12" viewBox="0 0 24 24" fill={isActive ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" className="flex-none opacity-80">
                            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
                          </svg>
                          <span
                            className="min-w-0 max-w-[185px] truncate"
                            title={tr("Избранное")}
                          >
                            {tr("Избранное")}
                          </span>
                        </span>
                      ) : (
                        <span
                          className="min-w-0 max-w-[185px] truncate font-medium"
                          title={
                            t.isSelection
                              ? tr("Медиатека")
                              : t.isPlayingSelection
                              ? tr("Сейчас играет")
                              : t.name.replace(/^[★☆⭐•\s]+/, "")
                          }
                        >
                          {t.isSelection
                            ? tr("Медиатека")
                            : t.isPlayingSelection
                            ? tr("Сейчас играет")
                            : t.name.replace(/^[★☆⭐•\s]+/, "")}
                        </span>
                      )}
                    </button>
                  );
                })}

                <button
                  data-drop-new-tab
                  onClick={addTab}
                  title={tr("Новый плейлист (для переноса треков)")}
                  className={`flex h-7 w-7 flex-none items-center justify-center rounded-full bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)] hover:bg-[var(--accent)]/15 hover:text-[var(--accent)] transition-all border-0 ${
                    isNewTabHovered || isDragOverNewTab ? "ring-2 ring-[var(--accent)] bg-[var(--accent)]/15 text-[var(--accent)]" : ""
                  }`}
                >
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <line x1="12" y1="5" x2="12" y2="19" />
                    <line x1="5" y1="12" x2="19" y2="12" />
                  </svg>
                </button>
                <button
                  onClick={() => removeDuplicatesFromPlaylist(activeTab.id)}
                  title={trf(
                    "Удалить дубликаты из «{0}»",
                    activeTab.isFavorites
                      ? tr("Избранное")
                      : activeTab.isSelection
                      ? tr("Медиатека")
                      : activeTab.isPlayingSelection
                      ? tr("Сейчас играет")
                      : activeTab.name,
                  )}
                  className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-[var(--bg-surface-elevated)] text-[var(--text-dim)] hover:bg-[var(--accent)]/15 hover:text-[var(--accent)] transition-all border-0"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="9" y="9" width="13" height="13" rx="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                    <line x1="13" y1="15.5" x2="18" y2="15.5" />
                  </svg>
                </button>
                <button
                  onClick={clearActivePlaylist}
                  title={trf(
                    "Быстрая очистка текущей вкладки «{0}»",
                    activeTab.isFavorites
                      ? tr("Избранное")
                      : activeTab.isSelection
                      ? tr("Медиатека")
                      : activeTab.isPlayingSelection
                      ? tr("Сейчас играет")
                      : activeTab.name,
                  )}
                  className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-[var(--bg-surface-elevated)] text-[var(--text-dim)] hover:bg-rose-500/15 hover:text-rose-400 transition-all border-0"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                  </svg>
                </button>
                <button
                  onClick={togglePreviewCollapse}
                  title={effectivePreviewWidth === 0 ? tr("Показать панель обложки") : tr("Свернуть панель обложки")}
                  className="flex h-7 w-7 flex-none items-center justify-center rounded-full bg-[var(--bg-surface-elevated)] text-[var(--text-dim)] hover:bg-[var(--accent)]/15 hover:text-[var(--accent)] transition-all border-0"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
                    <circle cx="8.5" cy="8.5" r="1.5" />
                    <polyline points="21 15 16 10 5 21" />
                  </svg>
                </button>
              </div>

              <div className="playlist-search-box">
                <svg
                  width="12.5"
                  height="12.5"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  className="playlist-search-icon"
                >
                  <circle cx="11" cy="11" r="8" />
                  <line x1="21" y1="21" x2="16.65" y2="16.65" />
                </svg>
                <input
                  ref={playlistSearchInputRef}
                  value={search}
                  onChange={(e) => setActiveSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setActiveSearch("");
                  }}
                  placeholder={tr("Быстрый поиск…")}
                  className="playlist-search-input"
                />
                {search.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveSearch("")}
                    title={tr("Очистить поиск (Esc)")}
                    className="absolute right-2 top-1 flex h-4 w-4 items-center justify-center rounded-full text-[var(--text-dim)] hover:bg-white/10 hover:text-white transition-colors"
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <line x1="18" y1="6" x2="6" y2="18" />
                      <line x1="6" y1="6" x2="18" y2="18" />
                    </svg>
                  </button>
                )}
              </div>
            </div>

            {/* Split row: Preview Panel + Playlist Table */}
            <div ref={topBlockRef} className="workspace-split-row flex-1">
          {effectivePreviewWidth > 0 && (
            <div
              className="overflow-hidden flex-none"
              style={{
                flex: `0 0 ${effectivePreviewWidth}px`,
                width: `${effectivePreviewWidth}px`,
                minWidth: 80,
                maxWidth: topBlockWidth > 0 ? Math.max(80, topBlockWidth - 220) : "70%",
              }}
            >
              <PreviewPanel
                track={currentTrack || (selectedTrackId != null ? (tracks.find((t) => t.id === selectedTrackId) || displayedTracks.find((t) => t.id === selectedTrackId)) : displayedTracks[0]) || null}
                viewMode={previewViewMode}
                onViewModeChange={setPreviewViewMode}
              />
            </div>
          )}
          {effectivePreviewWidth > 0 && (
            <div
              onPointerDown={(e) =>
                previewSplit.startDrag(e, {
                  axis: "x",
                  containerPx: 0,
                  unit: "px",
                  maxPx: topBlockWidth > 0 ? Math.max(80, topBlockWidth - 220) : 640,
                })
              }
              onDoubleClick={togglePreviewCollapse}
              className="group relative flex-none w-px bg-[var(--border-hairline)] hover:bg-[var(--cyan)] transition-colors cursor-col-resize select-none"
              title={tr("Перетащите для изменения ширины • Двойной клик — свернуть/развернуть")}
            >
              <div className="absolute inset-y-0 -left-1 -right-1.5 z-20 cursor-col-resize" />
            </div>
          )}
          {effectivePreviewWidth === 0 && topBlockWidth >= 420 && (
            <button
              onClick={togglePreviewCollapse}
              title={tr("Развернуть панель обложки")}
              className="group flex-none w-4 h-full flex flex-col items-center justify-center bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] border-0 text-[var(--text-dim)] hover:text-[var(--accent)] transition-colors cursor-pointer select-none"
            >
              <svg
                width="10"
                height="10"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
                className="transition-transform group-hover:scale-125"
              >
                <polyline points="9 18 15 12 9 6" />
              </svg>
            </button>
          )}
              <div className="playlist-table-container min-w-0 flex-1">
                <PlaylistTable
                  key={`${layoutResetKey}_${activeTab.id}`}
                  tracks={displayedTracks}
                  currentTrackId={snap.current_track_id}
                  onPlay={playTrackFromPlaylist}
                  isCustomPlaylist={!isSelectionActive || librarySelectionQueue != null}
                  sortCol={isSelectionActive && librarySelectionQueue == null ? playlistSortCol : undefined}
                  sortDir={isSelectionActive && librarySelectionQueue == null ? playlistSortDir : undefined}
                  onSortChange={handlePlaylistSortChange}
                  search={search}
                  onClearSearch={() => setActiveSearch("")}
                  activeTabId={activeTab.id}
                  onRemoveFromPlaylist={(_id, idx) => removeTrackFromPlaylist(activeTab.id, idx)}
                  onRemoveTracksFromPlaylist={(ids) => removeTracksFromPlaylist(activeTab.id, ids)}
                  onClearPlaylist={clearActivePlaylist}
                  onRemoveDuplicates={() => removeDuplicatesFromPlaylist(activeTab.id)}
                  openContextMenu={menu.openAtPoint}
                  trackContextItems={trackContextItems}
                  onTrackContext={handleTrackContext}
                  onConvertTracks={(selected) => {
                    if (converterOpen || (converterTracks && converterTracks.length > 0)) {
                      setConverterMinimized(false);
                      return;
                    }
                    setConverterTracks(selected);
                    setConverterOpen(true);
                    setConverterMinimized(false);
                  }}
                  onFilterArtist={handleFilterArtist}
                  onFilterAlbum={handleFilterAlbum}
                  onFilterAlbumOnly={handleFilterAlbumOnly}
                  onFilterGenre={handleFilterGenre}
                  onFilterYear={handleFilterYear}
                  columnClickFilters={settings.playlistColumnClickFilters}
                  albumClickAlsoSetsArtist={settings.albumClickAlsoSetsArtist}
                  hideDuplicateArtist={settings.hideDuplicateArtist}
                  onToggleHideDuplicateArtist={() => updateSettings({ hideDuplicateArtist: !settings.hideDuplicateArtist })}
                  isModalOpen={isModalOpen}
                  smartFilterUx={settings.smartFilterUx}
                  hasActiveFilters={filters.length > 0}
                  onClearFilters={clearAllFilters}
                />
              </div>
            </div>
          </section>

          {/* ── 3. MIDDLE RESIZABLE SPLITTER WITH SMART FILTERS BAR (1:1 Студийный оригинал) ── */}
          <div
            id="midSplitterBar"
            onPointerDown={(e) => {
              const target = e.target as HTMLElement;
              if (target.closest("button, .filter-tag-chip, input, select, [data-no-drag]")) {
                return;
              }
              topSplit.startDrag(e, { axis: "y", containerPx: mainRef.current?.getBoundingClientRect().height ?? 1, unit: "percent" });
            }}
            onDoubleClick={(e) => {
              const target = e.target as HTMLElement;
              if (target.closest("button, .filter-tag-chip, input, select, [data-no-drag]")) {
                return;
              }
              topSplit.reset();
            }}
            className="horizontal-splitter-bar"
            title={tr("Потяните для изменения высоты колонок • Двойной клик — сброс")}
          >
            <div className="flex items-center gap-2 min-w-0 flex-1 overflow-x-auto no-scrollbar">
              <span className="flex-none inline-flex items-center gap-1.5 text-[13px] font-bold text-[var(--text-primary)] tracking-wider uppercase">
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="text-[var(--accent)]">
                  <polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3" />
                </svg>
                {tr("Фильтры:")}
              </span>

              {settings.smartFilterUx && isSelectionActive && previousPlaylistTabId && (() => {
                const prevTab = tabs.find((t) => t.id === previousPlaylistTabId);
                if (!prevTab) return null;
                const cleanPrevName = prevTab.name.replace(/^[★☆⭐•\s]+/, "") || prevTab.name;
                return (
                  <button
                    onClick={() => {
                      const prevId = previousPlaylistTabId;
                      clearAllFilters();
                      if (prevId) setActiveTabId(prevId);
                      setPreviousPlaylistTabId(null);
                    }}
                    title={trf("Вернуться в плейлист «{0}» и сбросить фильтры", cleanPrevName)}
                    className="mini-action-pill"
                  >
                    <span>←</span>
                    <span className="max-w-[140px] truncate" title={cleanPrevName}>«{cleanPrevName}»</span>
                  </button>
                );
              })()}

              {(filtersExpanded || filters.length <= 2 ? filters : filters.slice(0, 2)).map((f) => (
                <span
                  key={`${f.kind}:${f.value}`}
                  onPointerDown={(e) => {
                    startDrag(
                      e,
                      { type: "facet", kind: f.kind, value: f.value },
                      `${tr(FACET_LABEL_SHORT[f.kind])}: ${f.value}`,
                      tr("Фильтр"),
                    );
                  }}
                  className="filter-tag-chip cursor-grab active:cursor-grabbing max-w-[300px]"
                  title={trf("{0}: {1} (Перетащите этот фильтр на любой плейлист)", tr(FACET_LABEL_SHORT[f.kind]), f.value)}
                >
                  <span className="opacity-80 text-[12.5px] whitespace-nowrap flex-none select-none">
                    {tr(FACET_LABEL_SHORT[f.kind])}:
                  </span>
                  <b className="max-w-[180px] min-w-0 truncate font-bold text-[13px]" title={f.value}>
                    {shortenDisplayValue(f.kind, f.value)}
                  </b>
                  <span
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFilter(f.kind, f.value, true);
                    }}
                    title={tr("Удалить этот фильтр")}
                    className="filter-tag-chip-close flex-none"
                  >
                    <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                  </span>
                </span>
              ))}

              {filters.length > 2 && (
                <button
                  type="button"
                  onClick={() => setFiltersExpanded((v) => !v)}
                  title={filters.map((f) => `${tr(FACET_LABEL_SHORT[f.kind])}: ${f.value}`).join(" • ")}
                  className="mini-action-pill tabular-nums"
                >
                  {filtersExpanded ? tr("Свернуть") : `+${filters.length - 2}`}
                </button>
              )}

              {isSelectionActive && librarySelectionQueue != null && (
                <span className="filter-tag-chip !bg-[var(--accent)]/15 !text-[var(--accent)]">
                  <span>{tr("Очередь (")}{librarySelectionQueue.length})</span>
                  <span
                    onClick={() => setLibrarySelectionQueue(null)}
                    title={tr("Сбросить временную очередь")}
                    className="filter-tag-chip-close"
                  >
                    <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
                  </span>
                </span>
              )}

              {isSelectionActive && displayedTracks.length > 0 && (
                <>
                  <button
                    onPointerDown={(e) => {
                      startDrag(
                        e,
                        { type: "active_selection", count: displayedTracks.length, ids: displayedTracks.map((x) => x.id) },
                        trf("Все треки ({0})", displayedTracks.length),
                        tr("Все отфильтрованные треки"),
                      );
                    }}
                    className="mini-action-pill cursor-grab active:cursor-grabbing"
                    title={tr("Перетащите треки в плейлист или на кнопку «Витрина»")}
                  >
                    <span>{tr("+ Все (")}{displayedTracks.length})</span>
                  </button>

                  <button
                    onClick={() => transferPayloadToShowcase({ type: "active_selection", count: displayedTracks.length })}
                    title={tr("Открыть эти треки в Витрине альбомов")}
                    className="mini-action-pill"
                  >
                    <span>{tr("В Витрину")}</span>
                  </button>

                  {tabs.some((t) => !t.isSelection && !t.isPlayingSelection) && (() => {
                    const sendTargetTab =
                      tabs.find((t) => t.id === sendTargetTabId) ??
                      tabs.find((t) => t.id === FAVORITES_TAB_ID) ??
                      tabs.find((t) => !t.isSelection && !t.isPlayingSelection);

                    const cleanTargetName = sendTargetTab?.isFavorites
                      ? tr("Избранное")
                      : sendTargetTab?.isSelection
                      ? tr("Медиатека")
                      : sendTargetTab?.isPlayingSelection
                      ? tr("Сейчас играет")
                      : (sendTargetTab?.name ?? tr("Избранное")).replace(/^[★☆⭐•\s]+/, "") || tr("Избранное");

                    return (
                      <div className="inline-flex items-center gap-0.5 flex-none">
                        <button
                          onClick={() => {
                            if (sendTargetTab) {
                              addDroppedDataToPlaylist(sendTargetTab.id, { type: "active_selection" });
                            }
                          }}
                          onContextMenu={openSendMenu}
                          title={trf("Добавить все треки в «{0}» (ПКМ — другой плейлист)", cleanTargetName)}
                          className="mini-action-pill"
                        >
                          <span className="max-w-[150px] truncate" title={cleanTargetName}>{tr("+ в «")}{cleanTargetName}»</span>
                        </button>
                        <button
                          onClick={openSendMenu}
                          onContextMenu={openSendMenu}
                          title={tr("Выбрать плейлист назначения (ПКМ или клик)")}
                          className="mini-action-pill !px-2 text-[12.5px] text-[var(--text-muted)] flex items-center justify-center"
                        >
                          <svg className="w-2.5 h-2.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="6 9 12 15 18 9"/></svg>
                        </button>
                      </div>
                    );
                  })()}
                </>
              )}
            </div>

            <div className="flex items-center gap-2 flex-none pl-2">
              {(() => {
                const validSelectedCount =
                  selectedTrackIds.length > 0
                    ? tracks.filter((t) => selectedTrackIds.includes(t.id)).length
                    : selectedTrackId != null && tracks.some((t) => t.id === selectedTrackId)
                    ? 1
                    : 0;

                return (
                  <>
                    {validSelectedCount > 0 && (
                      <button
                        onClick={() => {
                          setSelectedTrackIds([]);
                          setSelectedTrackId(null);
                        }}
                        title={tr("Снять выделение треков (клик или Esc)")}
                        className="mini-action-pill tabular-nums"
                      >
                        <span>{tr("Снять (")}{validSelectedCount})</span>
                      </button>
                    )}

                    {filters.length > 0 && (
                      <button
                        onClick={clearAllFilters}
                        title={tr("Сбросить все фильтры колонок (клик или Esc)")}
                        className="mini-action-pill text-[var(--accent)] hover:text-white hover:bg-[var(--accent)]/20"
                      >
                        <span>{tr("Сбросить фильтры [")}{filters.length}]</span>
                      </button>
                    )}

                    {(() => {
                      let text = "";
                      if (isSelectionActive) {
                        if (librarySelectionQueue != null) {
                          const count = librarySelectionQueue.length;
                          text = `${count.toLocaleString(getIntlLocale())} ${getFacetPlural("track", count)}`;
                        } else if (validSelectedCount > 0) {
                          text = trf("Выбрано {0} из {1}", validSelectedCount, total.toLocaleString(getIntlLocale()));
                        } else {
                          text = `${total.toLocaleString(getIntlLocale())} ${getFacetPlural("track", total)}`;
                        }
                      } else {
                        const count = customTracks.length;
                        text = `${count.toLocaleString(getIntlLocale())} ${getFacetPlural("track", count)}`;
                      }

                      return (
                        <span className="splitter-track-counter tabular-nums">
                          {text}
                        </span>
                      );
                    })()}
                  </>
                );
              })()}
            </div>
        </div>

          {/* ── 4. LOWER DISCOVERY ENGINE: DYNAMIC COLUMNS (1:1 Студийный оригинал) ── */}
          <section className="lower-facets-workspace flex-1" id="lowerWorkspace">
            <div className={`facet-columns-row ${maximizedColId ? "pr-2.5" : "pr-0.5"}`}>
              {cols
                .filter((c) => maximizedColId == null || c.id === maximizedColId)
                .map((c) => {
                  const idx = cols.findIndex((x) => x.id === c.id);
                  return (
                    <Fragment key={`${layoutResetKey}_${c.id}`}>
                      <FacetColumn
                        col={c}
                        colIndex={idx}
                        cols={cols}
                        filters={filters}
                        search={search}
                        isScanning={isScanning}
                        currentTrackId={snap.current_track_id}
                        currentTrack={currentTrack}
                        selectedTrackId={selectedTrackId}
                        selectedTrackIds={selectedTrackIds}
                        onSelectTrack={handleSelectTrack}
                        onSelectTracks={handleSelectTracks}
                        isMaximized={maximizedColId === c.id}
                        canRemove={cols.length > 1}
                        widthPercent={colGroup.sizes[idx] ?? 100 / cols.length}
                        autoScroll={settings.autoScrollStudioFacets}
                        scrollRequestId={scrollRequestId}
                        tableSortCol={playlistSortCol}
                        tableSortDir={playlistSortDir}
                        onTableSortChange={handlePlaylistSortChange}
                        onToggleFilter={toggleFilter}
                        onSelectFilterValues={setFilterValues}
                        onClearFacet={clearFilter}
                        onPlayTrack={(t, context) => {
                          playbackOriginRef.current = "facet";
                          playTrack(t, context);
                        }}
                        onPlayFacet={(kind, value, leftFilters) => {
                          playbackOriginRef.current = "facet";
                          playFacet(kind, value, leftFilters);
                        }}
                        onPlayFacetAll={(kind, leftFilters) => {
                          playbackOriginRef.current = "facet";
                          playFacetAll(kind, leftFilters);
                        }}
                        onFacetChange={(id, facet) => {
                          const oldCol = cols.find((x) => x.id === id);
                          if (oldCol && oldCol.facet !== facet) {
                            const rightFacets = new Set(cols.slice(idx + 1).map((x) => x.facet));
                            if (rightFacets.has("folder")) setShowcaseFolder(null);
                            if (rightFacets.has("album")) setShowcaseExpandedAlbumKey(null);
                            const remainingHasOld = cols.some((x) => x.id !== id && x.facet === oldCol.facet);
                            if (!remainingHasOld && oldCol.facet !== "track") {
                              if (oldCol.facet === "folder") setShowcaseFolder(null);
                              if (oldCol.facet === "album") setShowcaseExpandedAlbumKey(null);
                            }
                            setFilters((prev) =>
                              prev.filter((f) => {
                                if (rightFacets.has(f.kind)) return false;
                                if (!remainingHasOld && f.kind === oldCol.facet) return false;
                                return true;
                              })
                            );
                          }
                          setCols((prev) => prev.map((x) => (x.id === id ? { ...x, facet } : x)));
                        }}
                        onViewChange={(id, view) => setCols((prev) => prev.map((x) => (x.id === id ? { ...x, view } : x)))}
                        onSortChange={(id, sort) => setCols((prev) => prev.map((x) => (x.id === id ? { ...x, sort } : x)))}
                        onAdd={() => addCol(c.id)}
                        onRemove={() => removeCol(c.id)}
                        onMaximizeToggle={() => setMaximizedColId((prev) => (prev === c.id ? null : c.id))}
                        onResetWidth={colGroup.resetAll}
                        openMenu={menu.openAtAnchor}
                        openContextMenu={menu.openAtPoint}
                        trackContextItems={trackContextItems}
                        onTrackContext={handleTrackContext}
                        facetContextItems={facetContextItems}
                        onFacetContext={handleFacetContext}
                        libraryVersion={libraryVersion}
                        onExpandToShowcase={handleExpandToShowcase}
                      />
                      {maximizedColId == null && idx < cols.length - 1 && (
                        <div
                          onPointerDown={(e) => colGroup.startDrag(idx, e, e.currentTarget.parentElement!)}
                          onDoubleClick={() => colGroup.resetPair(idx)}
                          className="col-resize-handle"
                        />
                      )}
                    </Fragment>
                  );
                })}
              {maximizedColId == null && (
                <div
                  onClick={() => addCol(cols[cols.length - 1].id)}
                  title={tr("Добавить колонку")}
                  className="add-column-slot"
                >
                  +
                </div>
              )}
            </div>
          </section>
        </main>
      )}

      {/* ── 5. BOTTOM DOCK: SMOOTH RTA SPECTRUM ANALYZER (1:1 Студийный оригинал) ── */}
      {vizOn && (
        <footer
          className="bottom-spectrum-dock"
          id="bottomSpectrumDock"
          style={{
            height: `${effectiveDockHeight}px`,
            ["--dock-total-height" as any]: `${effectiveDockHeight}px`,
          }}
        >
          <div
            onPointerDown={(e) => {
              const target = e.target as HTMLElement;
              if (target.closest("button, .dock-preset-btn, .dock-close-btn, .dock-dsp-pill")) return;
              dockSplit.startDrag(e, {
                axis: "y",
                containerPx: 0,
                unit: "px",
                minPx: 90,
                maxPx: maxDockAllowed,
              });
            }}
            onDoubleClick={(e) => {
              const target = e.target as HTMLElement;
              if (target.closest("button, .dock-preset-btn, .dock-close-btn, .dock-dsp-pill")) return;
              dockSplit.reset();
            }}
            className="spectrum-dock-splitter"
            title={tr("Потяните для изменения высоты визуализатора (двойной клик — сброс 180px)")}
          >
            {/* Left: Glowing Dot + Title */}
            <div className="dock-left-group">
              <span className="dock-glow-dot" />
              <span className="dock-title-text">SPECTRUM ANALYZER</span>
              <span className="dock-dsp-pill">• POST-DSP</span>
              {effectiveDockHeight < 110 && (
                <span className="text-xs text-[var(--cyan)] lowercase tracking-normal font-sans opacity-80">
                  {tr("(компактный)")}
                </span>
              )}
            </div>

            {/* Central tactile resize grip bar */}
            <div
              className="dock-grip-handle"
              title={tr("Потяните для изменения высоты спектра (двойной клик — сброс 180px)")}
            >
              <span className="grip-bar" />
            </div>

            {/* Right: Precision Controls Cluster */}
            <div className="dock-right-presets" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
              {/* Close/Hide Button - Safe position on the LEFT of height presets */}
              <button
                onClick={() => toggleViz()}
                title={tr("Скрыть спектроанализатор (F9)")}
                className="dock-close-btn"
              >
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
                <span>{tr("Скрыть")}</span>
              </button>

              <div className="dock-presets-divider" />

              <div className="dock-presets-row">
                {[120, 160, 180, 220].map((h) => (
                  <button
                    key={h}
                    onClick={() => dockSplit.set(h)}
                    className={`dock-preset-btn ${
                      Math.abs(effectiveDockHeight - h) < 10 ? "active" : ""
                    }`}
                    title={trf("Высота {0}px", h)}
                  >
                    {h}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Visualizer panel */}
          <div className="dock-visualizer-body flex-1 min-h-0 overflow-hidden w-full relative">
            <Visualizer visible={vizOn} sampleRate={snap.output_sample_rate} />
          </div>
        </footer>
      )}

      {/* Bottom Status Bar when visualizer is OFF */}
      {!vizOn && (
        <div className="flex h-6 flex-none items-center justify-between border-0 bg-[var(--bg-surface)] px-3 font-mono tabular-nums text-xs font-medium text-[var(--text-dim)] select-none gap-2 overflow-hidden">
          {/* Left: Selection summary */}
          <div className="flex items-center gap-2 truncate min-w-0">
            <span className="h-1.5 w-1.5 rounded-full bg-emerald-400/80 flex-none" />
            <span className="truncate text-[var(--text)]">
              {isSelectionActive
                ? selectedTrackId != null
                  ? trf("1 трек выбран • Всего: {0} треков", total)
                  : trf("{0} треков в библиотеке", total)
                : trf("{0} треков в «{1}»", customTracks.length, activeTab.name)}
            </span>
          </div>

          {/* Center: Current audio stream spec */}
          <div className="hidden md:flex items-center gap-2 text-xs font-medium text-[var(--text-dim)] min-w-0 truncate">
            {snap.is_exclusive ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-bold text-amber-300 border-0 flex-none">
                <span className="h-1.5 w-1.5 rounded-full bg-amber-400 animate-pulse" />
                WASAPI EXCLUSIVE • {(snap.output_sample_rate / 1000).toFixed(1)} kHz
              </span>
            ) : snap.exclusive_status?.includes("fallback") ? (
              <span
                className="inline-flex items-center gap-1.5 rounded-full bg-amber-900/30 px-2 py-0.5 text-xs font-medium text-amber-400 border-0 flex-none"
                title={tr("Устройство занято другим процессом, fallback в Shared")}
              >
                WASAPI SHARED (FALLBACK)
              </span>
            ) : null}
            {currentTrack ? (
              <span className="truncate">
                {currentTrack.codec ? currentTrack.codec.toUpperCase() : "AUDIO"}
                {currentTrack.sample_rate ? ` • ${(currentTrack.sample_rate / 1000).toFixed(1)} kHz` : ""}
                {currentTrack.bitrate_kbps ? ` • ${currentTrack.bitrate_kbps} kbps` : ""}
              </span>
            ) : (
              <span className="truncate">WAVEDRIFT STUDIO ENGINE</span>
            )}
          </div>

          {/* Right: Quick restore visualizer */}
          <button
            onClick={() => toggleViz()}
            title={autoLoweredRef.current ? tr("Развернуть спектр (опущен в маленьком окне для сохранения обложек)") : tr("Показать студийный спектроанализатор")}
            className="flex items-center gap-1 rounded bg-[var(--panel-3)] px-2 py-0.5 text-xs text-[var(--cyan)] hover:bg-[var(--cyan)] hover:text-black transition-colors flex-none"
          >
            <svg className="w-3 h-3 flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M2 12c.6 0 1.2-.4 1.4-1 1.1-2.8 2.8-4.8 5-4.8 3.5 0 3.5 7.6 7 7.6 2.2 0 3.9-2 5-4.8.2-.6.8-1 1.4-1" />
            </svg>
            <span>{tr("Спектр")}</span>
            {autoLoweredRef.current && (
              <span className="text-[12px] text-[var(--text-dim)] font-mono font-medium">
                {tr("(опущен)")}
              </span>
            )}
          </button>
        </div>
      )}
        </div>
      </div>

      <MenuPortal menu={menu.menu} onClose={menu.close} />
      <CommandPalette
        isOpen={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        items={studioCommandItems}
        placeholder={tr("Введите команду, режим, DSP или настройку…")}
        brandLabel="Wavedrift Studio Engine"
      />
      {promptDialogElement}
      <AppDialogHost />
      <TagEditorModal
        key={tagEditTracks?.map((item) => item.id).join(",") ?? "none"}
        tracks={tagEditTracks}
        onClose={() => setTagEditTracks(null)}
        onSaved={() => {
          refreshTracks();
          setLibraryVersion((v) => v + 1);
        }}
      />
      <UpNextModal
        isOpen={upNextOpen}
        onClose={() => setUpNextOpen(false)}
        currentTrack={currentTrack}
        onQueueCountChange={setExplicitQueueCount}
      />
      <SettingsModal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        folders={folders}
        folderStats={folderStats}
        onAddFolder={addFolder}
        onRemoveFolder={removeFolder}
        onRescan={triggerRescan}
        rescanning={rescanning}
        onResetLayout={resetLayout}
        scan={scan}
        onExportAllPlaylists={handleExportAllPlaylists}
        onImportPlaylists={() => handleImportPlaylists()}
        initialTab={requestedSettingsTab}
        onInitialTabConsumed={() => setRequestedSettingsTab(null)}
        activeOutputDevice={activeOutputDevice}
        onOutputDeviceChanged={(dev) => setActiveOutputDevice(dev)}
      />
      <ConverterModal
        open={Boolean(converterOpen || (converterTracks && converterTracks.length > 0))}
        tracks={converterTracks || []}
        dspChain={settings.dspChain}
        vstSearchPaths={settings.vstSearchPaths}
        minimized={converterMinimized}
        onMinimizeChange={setConverterMinimized}
        onClose={() => {
          setConverterOpen(false);
          setConverterTracks(null);
          setConverterMinimized(false);
        }}
      />
      <FavoritesModal
        isOpen={favoritesOpen}
        onClose={() => setFavoritesOpen(false)}
        allTracks={allLibraryTracks.length > 0 ? allLibraryTracks : tracks}
        onPlayTrack={(track, queue) => {
          setCurrentTrack(track);
          const finalIds = (queue && queue.length > 0 ? queue : favoriteFullTracks).map((x) => x.id);
          setPlayingContextTabId(FAVORITES_TAB_ID);
          player.playInContext(finalIds.length > 0 ? finalIds : [track.id], track.id);
        }}
        onPlayAlbum={(albumName, artist) => {
          setFavoritesOpen(false);
          if (artist) {
            handleFilterAlbum(albumName, artist);
          } else {
            handleFilterAlbumOnly(albumName);
          }
          playFacet("album", albumName);
        }}
        onOpenFavoritesPlaylist={openFavoritesAsPlaylist}
        onEnqueueTracks={(tracksToAdd) => {
          void queueUpNext(
            tracksToAdd,
            tracksToAdd.length > 1
              ? trf("Следующие в очереди: +{0} треков", tracksToAdd.length)
              : trf("Следующим: {0}", tracksToAdd[0]?.title || tr("трек")),
          );
        }}
        onAddTracksToPlaylist={(tracksToAdd) => {
          enqueueTracks(tracksToAdd, trf("Добавлено в плейлист: {0} треков", tracksToAdd.length));
        }}
      />

      {safeModeModalReason && (
        <SafeModeModal
          reason={safeModeModalReason}
          onChooseSafeMode={handleSafeModeModalChooseSafeMode}
          onChooseNormal={handleSafeModeModalChooseNormal}
          onChooseResetDsp={handleSafeModeModalChooseResetDsp}
        />
      )}

      {isDraggingFiles && (
        <div className="pointer-events-none fixed inset-0 z-50 border-2 border-dashed border-[var(--cyan)]" />
      )}

      {playlistNotice && (
        <div className="fixed bottom-16 right-6 z-50 flex items-center gap-2.5 rounded-xl border-0 bg-[var(--bg-panel)]/95 px-4 py-2.5 text-xs text-white shadow-2xl backdrop-blur-md transition-all animate-in fade-in slide-in-from-bottom-2">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-[var(--accent)] flex-none">
            <polyline points="20 6 9 17 4 12" />
          </svg>
          <span className="font-medium">{playlistNotice}</span>
        </div>
      )}
    </div>
  );
}

export default function App() {
  useLanguage();
  return (
    <DragProvider>
      <AppContent />
    </DragProvider>
  );
}

