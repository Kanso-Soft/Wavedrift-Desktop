import React, { useState, useEffect, useMemo, useRef, useCallback } from "react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { videoApi, system, type SubtitleTrackInfo, type VideoMediaInfo, type ScannedVideoItem, type VideoScanProgressPayload } from "../api";
import {
  loadVideoSettings,
  saveVideoSettings,
  getRecentVideos,
  addRecentVideo,
  updateVideoPosition,
  getVideoResumePosition,
  getVideoPlaylists,
  addVideosToPlaylist,
  removeVideoFromPlaylist,
  createVideoPlaylist,
  resolveVideoTheme,
  DEFAULT_HOTKEYS,
  type VideoSettings,
  type RecentVideo,
  type VideoAspectRatio,
  type VideoCustomHotkeys,
} from "./videoSettings";
import { applyAppTheme } from "../lib/themes";
import { parseSubtitles, findActiveCues, type SubtitleCue } from "./subtitles";
import { VideoAudioDspEngine } from "./audioDsp";
import { SubtitleOverlay, SubtitleDrawer } from "./VideoSubtitles";
import { VideoEqualizerDrawer } from "./VideoEqualizer";
import { VideoPlaylistDrawer, type VideoQueueItem } from "./VideoPlaylist";
import { MseRamStreamController } from "./mseStream";
import { VideoShowcase, showcasePersistentState } from "./VideoShowcase";
import { VideoSettingsDrawer, type CinemaTabKey } from "./VideoSettingsDrawer";
import { CommandPalette, type CommandPaletteItem } from "../components/CommandPalette";
import {
  buildLanguageCommandItems,
  buildThemeCommandItems,
  CpCameraIcon,
  CpCompassIcon,
  CpDatabaseIcon,
  CpFullscreenIcon,
  CpSettingsIcon,
  CpSubtitlesIcon,
  FolderOpenIcon,
  HeadphonesIcon,
  MusicNoteIcon,
  PlayIcon,
  RefreshIcon,
  SlidersIcon,
} from "../lib/commandIcons";
import { VideoControlsOverlay } from "./VideoControls";
import { VideoConverterModal } from "./VideoConverterModal";
import { VideoTitleBar } from "./VideoTitleBar";
import { linearToDb, dbToLinear, fmtDb } from "../lib/visual";
import { useMenu, MenuPortal, type MenuItem } from "../components/Dropdown";
import { usePromptDialog } from "../components/PromptDialog";
import { AppDialogHost } from "../components/AppDialogHost";
import { CinemaIcon } from "../components/CinemaIcon";
import { setAppLanguage, tr, trf, useLanguage } from "../lib/i18n";
import { AlertTriangleIcon, CloseIcon } from "../components/icons";
import { ModalShell } from "../components/ModalShell";

// Must match `HEAD_CLIP_SECONDS` in src-tauri/src/commands/video.rs. When a
// video's whole duration fits inside the head clip, the head clip already
// IS the complete, final-quality content — polling for and swapping to a
// separately-produced "full" transcode of the exact same bytes buys
// nothing and only exists as a failure point (observed: real screen
// recordings that fit this case froze forever mid-swap in the live
// WebView2 runtime, despite the swap's own defensive timeouts, despite the
// transcode output itself being verified complete and correct via
// signalstats, and despite this exact file replaying perfectly through an
// external Chromium repro — the swap machinery itself is the only
// remaining suspect, so short clips now skip it entirely).
const HEAD_CLIP_SECONDS = 90;

function fileBaseName(path: string): string {
  const parts = path.replace(/\\/g, "/").split("/");
  const file = parts[parts.length - 1] || "Video";
  const dotIdx = file.lastIndexOf(".");
  return dotIdx > 0 ? file.substring(0, dotIdx) : file;
}

/**
 * Tauri v2 serves a registered custom scheme at `http://<scheme>.localhost/...`
 * on Windows/WebView2 — NOT `<scheme>://localhost/...`, which is an
 * unregistered URL the webview rejects before the request ever reaches the
 * Rust protocol handler. That mismatch (this file used the latter) was the
 * actual root cause of every video failing to load at all, independent of
 * codec/format — confirmed against the same handler the sibling `art://`
 * cover-art protocol uses correctly (`http://art.localhost/...`, see
 * `src/lib/artCache.ts`).
 */
function toVideoUrl(
  filePath: string,
  audioTrackIdx?: number,
  forceRemux?: boolean,
  forceTranscode?: boolean,
  audioCodecHint?: string,
  allowHw?: boolean,
  isFull?: boolean,
  storage?: "ram" | "disk",
  bufSecs?: number,
): string {
  // Normalize Windows slashes and encode URI components per path segment
  const clean = filePath.replace(/\\/g, "/");
  const encodedSegments = clean.split("/").map((seg) => encodeURIComponent(seg)).join("/");
  const params = new URLSearchParams();
  if (audioTrackIdx !== undefined && audioTrackIdx >= 0) {
    params.set("at", audioTrackIdx.toString());
  }
  if (forceTranscode) {
    params.set("transcode", "1");
  } else if (forceRemux) {
    params.set("remux", "1");
  }
  if (audioCodecHint) {
    params.set("acodec", audioCodecHint);
  }
  if (forceTranscode && allowHw === false) {
    params.set("hw", "0");
  }
  if (isFull) {
    params.set("full", "1");
  }
  if (storage) {
    params.set("storage", storage);
  }
  if (bufSecs !== undefined && bufSecs > 0) {
    params.set("buf", bufSecs.toString());
  }
  const qs = params.toString();
  return `http://video.localhost/${encodedSegments}${qs ? `?${qs}` : ""}`;
}

export const VideoPlayerApp: React.FC = () => {
  const appLang = useLanguage();
  const [settings, setSettings] = useState<VideoSettings>(loadVideoSettings);
  const [recentVideos, setRecentVideos] = useState<RecentVideo[]>(getRecentVideos);
  const [queue, setQueue] = useState<VideoQueueItem[]>([]);
  const [currentIndex, setCurrentIndex] = useState<number>(-1);

  // Dual-Slot Video Elements for Zero-Black-Flash Transitions
  const [activeSlot, setActiveSlot] = useState<"A" | "B">("A");
  // Mirrors `activeSlot` for synchronous reads from DOM event handlers
  // (see the onPlay/onPause guards below) — kept in sync by the effect
  // further down for the normal case, and set explicitly and EARLY inside
  // `swapToFullTranscode`'s `finish()` for the swap case, since that
  // function calls `active.pause()` (dispatching a synchronous 'pause'
  // event) in the same tick as `setActiveSlot(...)`, before React has
  // re-rendered — a handler reading the `activeSlot` state itself here
  // would still see the OLD value.
  const activeSlotRef = useRef<"A" | "B">("A");
  const videoRefA = useRef<HTMLVideoElement>(null);
  const videoRefB = useRef<HTMLVideoElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  // Media stream metadata
  const [mediaInfo, setMediaInfo] = useState<VideoMediaInfo | null>(null);

  // Background transcode progress — set while a non-native codec (e.g.
  // HEVC) is being converted in the background after an initial short clip
  // started playback; cleared once the full file is ready and swapped in.
  const [transcodeProgress, setTranscodeProgress] = useState<{ pct: number } | null>(null);
  const transcodePollRef = useRef<number | null>(null);

  // Technical OSD state (effect that populates it lives further down,
  // after `getActiveVideo` is declared).
  const [techOsdStats, setTechOsdStats] = useState<{ dropped: number; total: number } | null>(null);

  // Playback state
  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [duration, setDuration] = useState<number>(0);
  const [bufferedRanges, setBufferedRanges] = useState<{ start: number; end: number }[]>([]);
  const [isFullscreen, setIsFullscreen] = useState<boolean>(false);
  const [isPiP, setIsPiP] = useState<boolean>(false);

  // Showcase fullscreen overlay — a CSS panel covering the whole window,
  // distinct from `isFullscreen` (native OS window fullscreen).
  const [isShowcaseFullscreen, setIsShowcaseFullscreenRaw] = useState<boolean>(false);
  const isShowcaseFullscreenRef = useRef<boolean>(false);
  isShowcaseFullscreenRef.current = isShowcaseFullscreen;
  const pendingPiPRef = useRef<boolean>(false);
  // Video surface container
  const videoWrapRef = useRef<HTMLDivElement>(null);

  // HUD and UI visibility
  const [controlsVisible, setControlsVisible] = useState<boolean>(true);
  const hideTimerRef = useRef<number | null>(null);
  const [activeDrawer, setActiveDrawer] = useState<"none" | "subtitles" | "equalizer" | "playlist" | "settings">("none");
  const [commandPaletteOpen, setCommandPaletteOpen] = useState<boolean>(false);
  const [requestedSettingsTab, setRequestedSettingsTab] = useState<CinemaTabKey | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [showAutoWarning, setShowAutoWarning] = useState<boolean>(false);
  const toastTimerRef = useRef<number | null>(null);

  // Subtitles
  const [discoveredTracks, setDiscoveredTracks] = useState<SubtitleTrackInfo[]>([]);
  const [activeSubtitleTrackId, setActiveSubtitleTrackId] = useState<string | null>(null);
  const [subtitleCues, setSubtitleCues] = useState<SubtitleCue[]>([]);
  const [activeCues, setActiveCues] = useState<SubtitleCue[]>([]);

  // Video Converter Modal
  const [isConverterOpen, setIsConverterOpen] = useState<boolean>(false);
  const [converterSourcePath, setConverterSourcePath] = useState<string | null>(null);

  const handleOpenConverter = useCallback((path?: string) => {
    setConverterSourcePath(path || null);
    setIsConverterOpen(true);
  }, []);

  // Multi-track Audio Selection
  const [selectedAudioTrack, setSelectedAudioTrack] = useState<number>(0);

  // Audio DSP Engine & Rolling MSE RAM Stream Controller
  const dspEngineRef = useRef<VideoAudioDspEngine | null>(null);
  const mseControllerRef = useRef<MseRamStreamController | null>(null);

  const disposeMseController = useCallback((closeBackend = true): number | null => {
    const ctrl = mseControllerRef.current;
    if (!ctrl) return null;
    const prevSid = ctrl.getSessionId();
    mseControllerRef.current = null;
    ctrl.dispose(closeBackend);
    return prevSid;
  }, []);

  useEffect(() => {
    return () => {
      disposeMseController(true);
    };
  }, [disposeMseController]);

  const currentItem = currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;

  const showToast = useCallback((msg: string, durationMs: number = 2000) => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    setToastMessage(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
    }, durationMs);
  }, []);

  const updateSettings = useCallback((patch: Partial<VideoSettings>) => {
    setSettings((prev) => {
      const next = saveVideoSettings({ ...prev, ...patch });
      return next;
    });
  }, []);

  // Synchronize allowMultipleWindows with backend SQLite on mount
  useEffect(() => {
    system.getCinemaAllowMultiWindows().then((val) => {
      if (typeof val === "boolean") {
        setSettings((prev) => {
          if (prev.allowMultipleWindows !== val) {
            saveVideoSettings({ ...prev, allowMultipleWindows: val });
            return { ...prev, allowMultipleWindows: val };
          }
          return prev;
        });
      }
    }).catch(() => {});
  }, []);

  // Apply Studio Theme (with inherit support from main window)
  useEffect(() => {
    const activeTheme = resolveVideoTheme(settings);
    applyAppTheme(activeTheme);
  }, [settings.appTheme, settings.inheritStudioTheme]);

  // Sync theme changes when changed in main Studio window
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === "wavedrift.settings.v1" && settings.inheritStudioTheme !== false) {
        try {
          const mainSettings = JSON.parse(e.newValue || "{}");
          if (mainSettings.appTheme) {
            applyAppTheme(mainSettings.appTheme);
          }
        } catch {}
      }
    };
    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [settings.inheritStudioTheme]);

  // Initialize DSP engine & isolate sound from Studio. The engine always
  // routes audio through a Web Audio graph (a `MediaElementAudioSourceNode`
  // permanently reroutes an element's output away from the normal audio
  // path the moment it's created — there's no going back without recreating
  // the `<video>` element), so `init`/`attachElement` runs regardless of
  // whether the user has DSP itself turned on. What's isolated is which
  // CHAIN gets applied: Cinema's own `settings.cinemaDsp`, never the
  // Studio's `dspChain` — see `videoSettings.ts`'s `VideoCinemaDsp` doc.
  //
  // Deliberately NOT calling `player.stop()` here: this effect runs the
  // instant this component mounts, and the Cinema window is pre-created
  // hidden at every app startup (see tauri.conf.json) — an unconditional
  // stop here would kill Studio playback on every single launch, whether
  // or not Cinema is ever actually opened. Studio audio is stopped at the
  // moments that actually matter instead — right before Cinema loads/plays
  // a video (the "Load and play video" effect below) and on explicit
  // play/pause/track-switch actions — never merely on mount.
  useEffect(() => {
    dspEngineRef.current = new VideoAudioDspEngine();
  }, []);

  // A fresh AudioContext starts "suspended" in Chromium until a genuine,
  // synchronous user gesture resumes it — and every existing `resume()`
  // call in this file (on mount, on the `<video>` "play" event, on the
  // play/pause button) runs from inside a React effect or a promise
  // callback, one or more ticks removed from whatever click actually
  // started playback (clicking a card in the showcase -> state update ->
  // effect -> `.init()`/`.play()`). That gap was enough, in practice, to
  // leave the context stuck suspended: the video plays (rendering isn't
  // gated by Web Audio) but is completely silent, since once
  // `createMediaElementSource` runs the element's audio ONLY reaches
  // speakers through this graph. A capture-phase listener on every
  // pointerdown/keydown inside the window is a synchronous, genuine user
  // gesture handler — resuming here (idempotent/cheap if already running)
  // reliably unlocks it regardless of how the actual play ends up
  // triggered.
  useEffect(() => {
    const unlock = () => dspEngineRef.current?.resume();
    window.addEventListener("pointerdown", unlock, { capture: true });
    window.addEventListener("keydown", unlock, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", unlock, { capture: true });
      window.removeEventListener("keydown", unlock, { capture: true });
    };
  }, []);

  // Prevent browser default context menu across the whole Cinema window
  useEffect(() => {
    const handleContextMenu = (e: MouseEvent) => {
      e.preventDefault();
    };
    window.addEventListener("contextmenu", handleContextMenu);
    return () => window.removeEventListener("contextmenu", handleContextMenu);
  }, []);

  useEffect(() => {
    activeSlotRef.current = activeSlot;
    if (!dspEngineRef.current) return;
    const vid = activeSlot === "A" ? videoRefA.current : videoRefB.current;
    if (vid) {
      dspEngineRef.current.init(vid);
    }
  }, [activeSlot]);

  // Deliberately excludes `settings.volume`/`settings.muted` from its deps
  // (see the dedicated volume effect further down) — this used to rebuild
  // the ENTIRE DSP chain (up to 127 biquad filters, disconnect+recreate)
  // on every single volume-slider pointermove, which is audible as
  // clicks/dropouts and resets filter state on every tick.
  useEffect(() => {
    if (!dspEngineRef.current) return;
    dspEngineRef.current.applyDspChain(
      settings.cinemaDsp.enabled ? settings.cinemaDsp.chain : [],
      settings.cinemaDsp.enabled
    );
    dspEngineRef.current.setDialogueBoost(settings.dialogueBoost);
    dspEngineRef.current.setPreampDb(settings.cinemaPreampDb ?? 0);
    dspEngineRef.current.setOutputLimiter(
      settings.outputLimiterMode ?? "off",
      settings.hardLimiterThresholdDb ?? 0
    );
  }, [
    settings.cinemaDsp,
    settings.dialogueBoost,
    settings.cinemaPreampDb,
    settings.outputLimiterMode,
    settings.hardLimiterThresholdDb,
  ]);

  // Sync Always on Top
  useEffect(() => {
    videoApi.setAlwaysOnTop(settings.alwaysOnTop).catch(() => {});
  }, [settings.alwaysOnTop]);

  // Watched Folders and Scanned Library State
  const [watchedFolders, setWatchedFolders] = useState<string[]>([]);
  const [scannedVideos, setScannedVideos] = useState<ScannedVideoItem[]>([]);
  const [isScanningFolders, setIsScanningFolders] = useState<boolean>(false);
  // Active scan/thumbnail-generation progress — null when idle.
  const [scanProgress, setScanProgress] = useState<VideoScanProgressPayload | null>(null);

  const isScanning = isScanningFolders || scanProgress !== null;
  const isScanningFoldersRef = useRef(false);
  useEffect(() => {
    isScanningFoldersRef.current = isScanning;
  }, [isScanning]);

  // Rescan all configured video folders
  const rescanFolders = useCallback(async (foldersToScan?: string[]) => {
    if (isScanningFoldersRef.current) return;
    setIsScanningFolders(true);
    try {
      const folders = foldersToScan || (await videoApi.getWatchedFolders());
      setWatchedFolders(folders);
      if (folders.length > 0) {
        const videos = await videoApi.scanWatchedFolders(folders, settings.excludedFileExtensions);
        setScannedVideos(videos);
        // Kick off background thumbnail generation for any missing previews.
        // Progress is reported via video:scan_progress (phase="art").
        if (videos.length > 0) {
          videoApi.generateMissingThumbnails(videos.map((v) => v.path)).catch(() => {});
        }
      } else {
        setScannedVideos([]);
      }
    } catch (e) {
      console.error("Failed to scan video folders:", e);
    } finally {
      setIsScanningFolders(false);
    }
  }, [settings.excludedFileExtensions]);

  // Initial load of watched video folders on mount
  useEffect(() => {
    rescanFolders();
  }, [rescanFolders]);

  // Listen to scan/thumbnail progress events emitted by the backend.
  useEffect(() => {
    const unlistenScan = listen<VideoScanProgressPayload>("video:scan_progress", (ev) => {
      const p = ev.payload;
      if (p.phase === "done" || p.phase === "cancelled") {
        setScanProgress(null);
      } else {
        setScanProgress(p);
      }
    });
    const unlistenCancelled = listen("video:scan_cancelled", () => {
      setScanProgress(null);
    });
    return () => {
      unlistenScan.then((f) => f());
      unlistenCancelled.then((f) => f());
    };
  }, []);

  const handleAddWatchedFolder = useCallback(
    async (path: string) => {
      try {
        const current = await videoApi.getWatchedFolders();
        if (!current.includes(path)) {
          const next = [...current, path];
          await videoApi.setWatchedFolders(next);
          setWatchedFolders(next);
          rescanFolders(next);
          showToast(tr("Каталог видео добавлен"));
        }
      } catch (e) {
        console.error("Failed to add folder:", e);
      }
    },
    [rescanFolders, showToast]
  );

  const handleRemoveWatchedFolder = useCallback(
    async (path: string) => {
      try {
        const current = await videoApi.getWatchedFolders();
        const next = current.filter((p) => p !== path);
        await videoApi.setWatchedFolders(next);
        setWatchedFolders(next);
        rescanFolders(next);
        showToast(tr("Каталог видео удален"));
      } catch (e) {
        console.error("Failed to remove folder:", e);
      }
    },
    [rescanFolders, showToast]
  );

  const handleEnqueueAndPlay = useCallback((filePaths: string[]) => {
    if (filePaths.length === 0) return;

    const newItems: VideoQueueItem[] = filePaths.map((p) => ({
      id: `${p}_${Date.now()}_${Math.random()}`,
      path: p,
      title: fileBaseName(p),
    }));

    setQueue((prev) => {
      const next = [...prev, ...newItems];
      const startIdx = prev.length;
      setCurrentIndex(startIdx);
      return next;
    });
  }, []);

  const handlePlayVideos = useCallback((paths: string[], startPath?: string) => {
    if (paths.length === 0) return;
    const newItems: VideoQueueItem[] = paths.map((p) => ({
      id: `${p}_${Date.now()}_${Math.random()}`,
      path: p,
      title: fileBaseName(p),
    }));
    setQueue(newItems);
    if (startPath) {
      const idx = paths.indexOf(startPath);
      setCurrentIndex(idx >= 0 ? idx : 0);
    } else {
      setCurrentIndex(0);
    }
  }, []);

  const handleEnqueueVideos = useCallback(
    (paths: string[]) => {
      if (paths.length === 0) return;
      const newItems: VideoQueueItem[] = paths.map((p) => ({
        id: `${p}_${Date.now()}_${Math.random()}`,
        path: p,
        title: fileBaseName(p),
      }));
      setQueue((prev) => {
        if (prev.length === 0) {
          setCurrentIndex(0);
        }
        return [...prev, ...newItems];
      });
      showToast(trf("Добавлено {0} видео в очередь", paths.length));
    },
    [showToast]
  );

  const handleShuffleQueue = useCallback(() => {
    if (queue.length <= 1) return;
    const current = currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;
    const shuffled = [...queue].sort(() => Math.random() - 0.5);
    if (current) {
      const newIdx = shuffled.findIndex((item) => item.path === current.path);
      setCurrentIndex(newIdx >= 0 ? newIdx : 0);
    }
    setQueue(shuffled);
    showToast(tr("Очередь перемешана"));
  }, [queue, currentIndex, showToast]);

  const handleSortQueue = useCallback(
    (by: "title" | "duration") => {
      if (queue.length <= 1) return;
      const current = currentIndex >= 0 && currentIndex < queue.length ? queue[currentIndex] : null;
      const sorted = [...queue].sort((a, b) => {
        if (by === "title") {
          return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: "base" });
        }
        return (a.durationSec || 0) - (b.durationSec || 0);
      });
      if (current) {
        const newIdx = sorted.findIndex((item) => item.path === current.path);
        setCurrentIndex(newIdx >= 0 ? newIdx : 0);
      }
      setQueue(sorted);
      showToast(trf("Очередь отсортирована: {0}", by === "title" ? tr("по названию") : tr("по длительности")));
    },
    [queue, currentIndex, showToast]
  );

  // Handle incoming open-files event from main window or CLI (for a
  // Cinema window that's already open and mounted — the Rust side pushes
  // straight through in that case).
  useEffect(() => {
    // Window-scoped listener: the Rust side now targets this event at a
    // specific window label via `emit_to` (see `open_video_window_impl`),
    // but listening through the current window's own instance is the
    // correct pairing regardless — a plain global `listen()` would still
    // catch every OTHER Cinema window's `emit_to` too if that ever
    // regresses, since `getCurrentWebviewWindow().listen` filters to
    // events actually targeted at this window.
    const unlisten = getCurrentWebviewWindow().listen<string[]>("video:open-files", (event) => {
      if (Array.isArray(event.payload) && event.payload.length > 0) {
        handleEnqueueAndPlay(event.payload);
      }
    });

    return () => {
      unlisten.then((fn) => fn());
    };
  }, [handleEnqueueAndPlay]);

  // Drain whatever file paths were queued on the Rust side before this
  // window finished mounting (a cold-start CLI open, or a second-instance
  // handoff that raced the very first window creation) — replaces a fixed
  // "sleep 300ms and hope React mounted by then" race on the Rust side with
  // an explicit handshake: whatever's there is there, however long mounting
  // actually took.
  useEffect(() => {
    videoApi.ready().then((paths) => {
      if (paths.length > 0) {
        handleEnqueueAndPlay(paths);
      }
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Native Drag and Drop in Video Player window
  useEffect(() => {
    let mounted = true;
    let unlisten: (() => void) | undefined;
    let lastPos: { x: number; y: number } | null = null;
    let lastHoverEl: HTMLElement | null = null;

    const clearHover = () => {
      if (lastHoverEl) {
        lastHoverEl.removeAttribute("data-drag-hover");
        lastHoverEl = null;
      }
    };

    getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (!mounted) return;
        const { payload } = event;
        if (payload.type === "over" || payload.type === "enter") {
          if (payload.position) {
            lastPos = payload.position;
            const dpr = window.devicePixelRatio || 1;
            const el =
              document.elementFromPoint(lastPos.x / dpr, lastPos.y / dpr) ||
              document.elementFromPoint(lastPos.x, lastPos.y);
            const targetEl =
              (el?.closest("[data-drop-playlist-tab]") as HTMLElement | null) ||
              (el?.closest("[data-drop-new-playlist]") as HTMLElement | null) ||
              (el?.closest("[data-drop-playlist-content]") as HTMLElement | null);

            if (targetEl !== lastHoverEl) {
              clearHover();
              if (targetEl) {
                targetEl.setAttribute("data-drag-hover", "true");
                lastHoverEl = targetEl;
              }
            }
          }
        } else if (payload.type === "leave") {
          lastPos = null;
          clearHover();
        } else if (payload.type === "drop") {
          clearHover();
          const dropPos = payload.position || lastPos;
          lastPos = null;
          const paths = payload.paths;
          if (paths && paths.length > 0) {
            const SUB_EXTS = new Set(["srt", "vtt", "ass", "ssa", "sub"]);
            const subFiles = paths.filter((p) => {
              const ext = p.split(".").pop()?.toLowerCase() || "";
              return SUB_EXTS.has(ext);
            });
            const vidFiles = paths.filter((p) => {
              const ext = p.split(".").pop()?.toLowerCase() || "";
              return !SUB_EXTS.has(ext);
            });

            if (subFiles.length > 0 && vidFiles.length === 0) {
              const subPath = subFiles[0];
              const ext = subPath.split(".").pop()?.toLowerCase() || "srt";
              fetch(toVideoUrl(subPath))
                .then((res) => res.text())
                .then((content) => {
                  const newTrack: SubtitleTrackInfo = {
                    id: subPath,
                    title: fileBaseName(subPath),
                    language: "Custom",
                    file_path: subPath,
                    format: ext,
                    content,
                  };
                  setDiscoveredTracks((prev) => [newTrack, ...prev]);
                  setActiveSubtitleTrackId(newTrack.id);
                  setSubtitleCues(parseSubtitles(content));
                  updateSettings({ subtitlesEnabled: true });
                  showToast(trf("Загружены субтитры: {0}", newTrack.title));
                })
                .catch(() => {
                  showToast(tr("Не удалось прочитать файл субтитров"));
                });
            } else if (vidFiles.length > 0) {
              let handled = false;
              if (dropPos) {
                const dpr = window.devicePixelRatio || 1;
                const el =
                  document.elementFromPoint(dropPos.x / dpr, dropPos.y / dpr) ||
                  document.elementFromPoint(dropPos.x, dropPos.y);

                const tabEl = el?.closest("[data-drop-playlist-tab]");
                const newPlEl = el?.closest("[data-drop-new-playlist]");
                const contentEl = el?.closest("[data-drop-playlist-content]");

                if (tabEl) {
                  const plId = tabEl.getAttribute("data-drop-playlist-tab");
                  if (plId) {
                    addVideosToPlaylist(plId, vidFiles);
                    const allPl = getVideoPlaylists();
                    const pl = allPl.find((p) => p.id === plId);
                    showToast(trf("Добавлено {0} видео в «{1}»", vidFiles.length, pl?.name || tr("плейлист")));
                    handled = true;
                  }
                } else if (newPlEl) {
                  const allPl = getVideoPlaylists();
                  const created = createVideoPlaylist(
                    trf("Плейлист {0}", allPl.length + 1),
                    vidFiles
                  );
                  showToast(trf("Создан плейлист «{0}» с {1} видео", created.name, vidFiles.length));
                  handled = true;
                } else if (contentEl) {
                  const plId = contentEl.getAttribute("data-drop-playlist-content");
                  if (plId) {
                    addVideosToPlaylist(plId, vidFiles);
                    const allPl = getVideoPlaylists();
                    const pl = allPl.find((p) => p.id === plId);
                    showToast(trf("Добавлено {0} видео в «{1}»", vidFiles.length, pl?.name || tr("плейлист")));
                    handled = true;
                  }
                }
              }

              if (!handled) {
                handleEnqueueAndPlay(vidFiles);
              }
            }
          }
        }
      })
      .then((fn) => {
        unlisten = fn;
      });

    return () => {
      mounted = false;
      clearHover();
      if (unlisten) unlisten();
    };
  }, [handleEnqueueAndPlay, updateSettings, showToast]);

  const syncBufferedFromVideo = useCallback((vid: HTMLVideoElement) => {
    const rawRanges: { start: number; end: number }[] = [];
    for (let i = 0; i < vid.buffered.length; i++) {
      rawRanges.push({
        start: vid.buffered.start(i),
        end: vid.buffered.end(i),
      });
    }
    const dur = vid.duration || 0;
    const gapTolerance = dur > 0 ? Math.max(1, dur * 0.01) : 1;
    const merged: { start: number; end: number }[] = [];
    for (const r of rawRanges) {
      const last = merged[merged.length - 1];
      if (last && r.start - last.end <= gapTolerance) {
        last.end = Math.max(last.end, r.end);
      } else {
        merged.push({ ...r });
      }
    }
    const cur = vid.currentTime;
    let visible = merged.filter((r) => cur >= r.start - 0.5 && cur <= r.end + 0.5);
    if (visible.length === 0) {
      const ahead = merged.filter((r) => r.start >= cur).sort((a, b) => a.start - b.start);
      visible = ahead.length > 0 ? [ahead[0]] : merged.slice(-1);
    }
    setBufferedRanges(visible);
  }, []);
  // Get active video element
  const getActiveVideo = useCallback((): HTMLVideoElement | null => {
    return activeSlot === "A" ? videoRefA.current : videoRefB.current;
  }, [activeSlot]);

  // The other (currently invisible) slot — used to preload the full-length
  // transcode in the background and swap it in with zero black-frame flash,
  // the same mechanism already used for track-to-track transitions.
  const getIdleVideo = useCallback((): HTMLVideoElement | null => {
    return activeSlot === "A" ? videoRefB.current : videoRefA.current;
  }, [activeSlot]);

  // Technical OSD (Ctrl-free "I" hotkey, matches Light Alloy's "show
  // technical OSD" convention) — real, honest decode-health signal read
  // straight from the platform: `HTMLVideoElement.getVideoPlaybackQuality()`
  // reports dropped/total frames regardless of HW vs SW decode, which is
  // as close as a web page can get to confirming decode is actually
  // keeping up (a struggling SW decode path drops frames under load; a
  // healthy HW path essentially never does) — unlike a fake "RTX VSR:
  // ACTIVE" indicator, this is something we can actually verify.
  useEffect(() => {
    if (!settings.showTechOsd) {
      setTechOsdStats(null);
      return;
    }
    const interval = window.setInterval(() => {
      const vid = getActiveVideo();
      if (!vid || typeof vid.getVideoPlaybackQuality !== "function") return;
      const q = vid.getVideoPlaybackQuality();
      setTechOsdStats({ dropped: q.droppedVideoFrames, total: q.totalVideoFrames });
    }, 1000);
    return () => window.clearInterval(interval);
  }, [settings.showTechOsd, getActiveVideo]);

  // Pause playback when window is hidden/closed — unless the user opted
  // to keep playback (audio) running in the background via
  // `pauseOnMinimizeToTray`.
  useEffect(() => {
    // Window-scoped, same reasoning as the `video:open-files` listener
    // above — the Rust side now `emit_to`s this at one specific window
    // (see `lib.rs`'s window-event handler), so pausing this window no
    // longer pauses every other open Cinema window too.
    const unlistenPromise = getCurrentWebviewWindow().listen("video:pause", () => {
      if (!settings.pauseOnMinimizeToTray) return;
      const vid = getActiveVideo();
      if (vid && !vid.paused) {
        vid.pause();
        setIsPlaying(false);
      }
    });
    return () => {
      unlistenPromise.then((fn) => fn());
    };
  }, [getActiveVideo, settings.pauseOnMinimizeToTray]);

  const stopTranscodePoll = useCallback(() => {
    if (transcodePollRef.current !== null) {
      window.clearInterval(transcodePollRef.current);
      transcodePollRef.current = null;
    }
  }, []);

  // Once a background full-length transcode (see the Rust "Tier 2" comment
  // in commands::video) finishes, swap it into the currently IDLE video
  // slot and cross over at the same position — the same zero-black-flash
  // mechanism already used for track-to-track transitions — instead of
  // interrupting playback of the short head clip that's been playing.
  const swapToFullTranscode = useCallback((path: string, audioTrack: number, needsRemux: boolean, isTranscode: boolean, acodecHint?: string) => {
    const idle = getIdleVideo();
    const active = getActiveVideo();
    if (!idle || !active) return;
    const wasPlaying = !active.paused;
    const curTime = active.currentTime;

    const doFinish = () => {
      // 1. Immediately promote idle to active slot so it becomes VISIBLE in the compositor
      const nextSlot = idle === videoRefA.current ? "A" : "B";
      activeSlotRef.current = nextSlot;
      setActiveSlot(nextSlot);

      // 2. Configure audio and properties
      const isMutedOrZero = Boolean(settings.muted || settings.volume <= 0.0001);
      const effectiveVol = isMutedOrZero ? 0 : settings.volume;
      idle.muted = isMutedOrZero;
      idle.playbackRate = active.playbackRate;
      if (dspEngineRef.current) {
        dspEngineRef.current.init(idle);
        idle.volume = isMutedOrZero ? 0 : (dspEngineRef.current.isGraphActive() ? 1.0 : effectiveVol);
        dspEngineRef.current.setOutputLimiter(
          settings.outputLimiterMode ?? "off",
          settings.hardLimiterThresholdDb ?? 0
        );
        dspEngineRef.current.setPreampDb(settings.cinemaPreampDb ?? 0);
        dspEngineRef.current.setVolume(effectiveVol);
        dspEngineRef.current.resume();
      } else {
        idle.volume = isMutedOrZero ? 0 : effectiveVol;
      }

      // 3. Seamless Picture-in-Picture handoff: adopt PiP on the new slot before pausing active
      const wasInPiP = document.pictureInPictureElement === active || isPiP || pendingPiPRef.current;
      if (wasInPiP) {
        pendingPiPRef.current = true;
        idle.requestPictureInPicture().catch(() => {});
      }

      // 4. Pause old slot now that idle is taking over
      active.pause();

      // 5. Start playback on the now-visible slot
      if (wasPlaying) {
        setIsPlaying(true);
        idle.play().catch((err) => {
          console.warn("Cinema: idle.play() error on swap:", err);
        });
      }

      setTranscodeProgress(null);

      // 6. Clean up old slot after idle is stably running
      window.setTimeout(() => {
        try {
          active.removeAttribute("src");
          active.load();
        } catch {}
      }, 2000);

      // Gentle stall check: only retry play if idle slot paused unexpectedly
      window.setTimeout(() => {
        if (idle.ended) return;
        if (wasPlaying && idle.paused) {
          console.warn("Cinema: idle slot paused after swap — resuming play");
          idle.play().catch(() => {});
        }
      }, 2000);
    };

    // Defensive watchdogs: if `canplay` or `seeked` never fire (observed in
    // the real WebView2 runtime — a stall that never reproduced in any
    // standalone Chromium repro — the swap used to hang forever, freezing
    // playback on the old head-clip slot with the "Подготовка..." overlay
    // stuck on screen). Force the swap through after a timeout rather than
    // waiting indefinitely on events that may simply never come.
    let settled = false;
    const settledFinish = () => {
      if (settled) return;
      settled = true;
      doFinish();
    };

    const onCanPlay = () => {
      if (settled) return;
      idle.removeEventListener("canplay", onCanPlay);
      // `canplay` only promises the browser CAN start playing from
      // wherever it already is (typically position 0 for a freshly loaded
      // source) — it says nothing about data being ready at an ARBITRARY
      // seek target. Setting `currentTime` here and playing immediately
      // used to swap in a black frame that could last a while (worse the
      // shorter the clip and the sooner the swap happens after playback
      // starts, since there's less of a head start for the seek to
      // resolve) — waiting for `seeked` confirms the frame at that exact
      // position actually has real decoded data before this becomes the
      // visible, playing slot.
      if (curTime > 0.15) {
        const onSeeked = () => {
          idle.removeEventListener("seeked", onSeeked);
          settledFinish();
        };
        idle.addEventListener("seeked", onSeeked, { once: true });
        window.setTimeout(() => {
          idle.removeEventListener("seeked", onSeeked);
          settledFinish();
        }, 2000);
        try {
          idle.currentTime = curTime;
        } catch {
          idle.removeEventListener("seeked", onSeeked);
          settledFinish();
        }
      } else {
        settledFinish();
      }
    };
    idle.addEventListener("canplay", onCanPlay, { once: true });
    window.setTimeout(() => {
      idle.removeEventListener("canplay", onCanPlay);
      settledFinish();
    }, 4000);
    idle.src = toVideoUrl(path, audioTrack, needsRemux, isTranscode, acodecHint, settings.hardwareAcceleration !== false, true, settings.videoCacheMode, settings.videoRamBufferSecs || settings.bufferTargetSeconds);
    idle.load();
  }, [getIdleVideo, getActiveVideo, settings.hardwareAcceleration, settings.cinemaDsp.enabled, settings.videoCacheMode, settings.videoRamBufferSecs, settings.bufferTargetSeconds]);

  const startTranscodePoll = useCallback((path: string, audioTrack: number, needsRemux: boolean, isTranscode: boolean, acodecHint?: string) => {
    stopTranscodePoll();
    if (settings.videoCacheMode === "ram") {
      setTranscodeProgress(null);
      return;
    }
    setTranscodeProgress({ pct: 0 });
    const allowHw = settings.hardwareAcceleration !== false;
    // A single failed status check (a transient IPC hiccup, a busy DB pool,
    // anything) used to kill the whole poll silently — no console error,
    // no toast, nothing — leaving the "Подготовка видео... 0%" overlay
    // stuck on screen forever even after the background transcode had long
    // since finished or failed. Now it takes several CONSECUTIVE failures
    // before giving up, and giving up is visible instead of silent.
    let consecutiveFailures = 0;
    transcodePollRef.current = window.setInterval(async () => {
      try {
        const status = await videoApi.transcodeStatus(path, audioTrack, needsRemux, isTranscode, allowHw);
        consecutiveFailures = 0;
        if (status.ready) {
          stopTranscodePoll();
          swapToFullTranscode(path, audioTrack, needsRemux, isTranscode, acodecHint);
        } else {
          setTranscodeProgress({ pct: status.progress_pct });
        }
      } catch (e) {
        consecutiveFailures++;
        console.error("Transcode status poll failed:", e);
        if (consecutiveFailures >= 5) {
          stopTranscodePoll();
          setTranscodeProgress(null);
          showToast(tr("Не удалось получить статус подготовки видео"));
        }
      }
    }, 2000);
  }, [stopTranscodePoll, swapToFullTranscode, settings.hardwareAcceleration, showToast, settings.videoCacheMode]);

  // Multi-track audio switch handler
  const handleSelectAudioTrack = useCallback(
    (trackIndex: number) => {
      setSelectedAudioTrack(trackIndex);
      if (!currentItem) return;
      const vid = getActiveVideo();
      if (!vid) return;
      const curTime = vid.currentTime;
      const wasPlaying = !vid.paused;
      const acodec = mediaInfo?.audio_tracks?.[trackIndex]?.codec;
      const isTranscode = Boolean(mediaInfo?.needs_transcode);
      const url = toVideoUrl(currentItem.path, trackIndex, true, isTranscode, acodec, settings.hardwareAcceleration !== false, false, settings.videoCacheMode, settings.videoRamBufferSecs || settings.bufferTargetSeconds);
      const useMseRam = settings.videoCacheMode === "ram" && !settings.forceDirectPlay && typeof MediaSource !== "undefined";

      let restored = false;
      const restoreTime = () => {
        if (restored) return;
        restored = true;
        try {
          if (curTime > 0 && Math.abs(vid.currentTime - curTime) > 0.3) {
            vid.currentTime = curTime;
            setCurrentTime(curTime);
          }
        } catch {}
        if (wasPlaying && vid.paused) {
          vid.play().catch(() => {});
        }
      };

      vid.addEventListener("loadedmetadata", restoreTime, { once: true });
      vid.addEventListener("canplay", restoreTime, { once: true });
      const oldSid = disposeMseController(!useMseRam);
      if (useMseRam) {
        const ctrl = new MseRamStreamController({
          video: vid,
          videoPath: currentItem.path,
          audioTrackIdx: trackIndex,
          audioCodecHint: acodec ?? "",
          isTranscode,
          allowHw: settings.hardwareAcceleration !== false,
          initialStartSecs: curTime,
          bufferSecs: settings.videoRamBufferSecs || settings.bufferTargetSeconds || 30,
          maxRamMb: settings.ramBufferMb || 200,
          knownDurationSecs: mediaInfo?.duration_secs ?? 0,
          onBufferedUpdate: () => syncBufferedFromVideo(vid),
          onErrorToast: (m) => showToast(m),
        });
        mseControllerRef.current = ctrl;
        void ctrl.start(oldSid).then((ok) => {
          if (!ok && mseControllerRef.current === ctrl) {
            disposeMseController(false);
            vid.src = url;
            vid.load();
          }
        });
      } else {
        vid.src = url;
      }
      try {
        if (curTime > 0) {
          vid.currentTime = curTime;
        }
      } catch {}
      if (wasPlaying) {
        vid.play().catch(() => {});
      }
      window.setTimeout(restoreTime, 400);
      if ((mediaInfo?.duration_secs ?? 0) > HEAD_CLIP_SECONDS) {
        startTranscodePoll(currentItem.path, trackIndex, true, isTranscode, acodec);
      }
      const trk = mediaInfo?.audio_tracks?.[trackIndex];
      const trackLabel = trk
        ? `${trk.title || trk.codec.toUpperCase()} (${trk.channels}ch)`
        : trf("Дорожка #{0}", trackIndex + 1);
      showToast(trf("Аудиодорожка: {0}", trackLabel));
    },
    [currentItem, getActiveVideo, mediaInfo, showToast, settings.hardwareAcceleration, startTranscodePoll]
  );

  // Unload active video and stop playback completely when queue becomes empty or reset
  const unloadCurrentVideo = useCallback(() => {
    disposeMseController(true);
    stopTranscodePoll();
    setTranscodeProgress(null);
    setMediaInfo(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setBufferedRanges([]);
    setActiveCues([]);
    setSubtitleCues([]);
    setDiscoveredTracks([]);
    if (videoRefA.current) {
      videoRefA.current.pause();
      videoRefA.current.removeAttribute("src");
      videoRefA.current.load();
    }
    if (videoRefB.current) {
      videoRefB.current.pause();
      videoRefB.current.removeAttribute("src");
      videoRefB.current.load();
    }
  }, [stopTranscodePoll]);

  // Load and play video when currentIndex changes
  useEffect(() => {
    if (!currentItem) {
      unloadCurrentVideo();
      return;
    }

    let cancelled = false;

    // If PiP was already active before switching, remember intent so new slot immediately adopts PiP
    const wasInPiP = !!document.pictureInPictureElement || isPiP || pendingPiPRef.current || isShowcaseFullscreenRef.current;
    if (wasInPiP) {
      pendingPiPRef.current = true;
    }

    const replacedRamSid = disposeMseController(false);
    stopTranscodePoll();
    setTranscodeProgress(null);
    setSelectedAudioTrack(0);

    const nextSlot = activeSlot === "A" ? "B" : "A";
    activeSlotRef.current = nextSlot; // see its declaration comment — must land before prevVid.pause() below
    setActiveSlot(nextSlot);
    const currentVid = nextSlot === "A" ? videoRefA.current : videoRefB.current;
    const prevVid = nextSlot === "A" ? videoRefB.current : videoRefA.current;
    if (!currentVid) return;
    currentVid.dataset.retryStep = "0";

    if (prevVid) {
      prevVid.pause();
      prevVid.dataset.retryStep = "0";
      prevVid.removeAttribute("src");
      prevVid.load();
    }

    // Save to recent videos
    const updatedRecent = addRecentVideo({
      path: currentItem.path,
      title: currentItem.title,
      durationSec: 0,
      lastPositionSec: 0,
    });
    setRecentVideos(updatedRecent);

    const resumePos = settings.resumePlayback ? getVideoResumePosition(currentItem.path) : 0;

    const handleLoadedMetadata = () => {
      if (cancelled) return;
      setDuration(currentVid.duration || 0);
      if (resumePos > 0 && currentVid.duration > resumePos) {
        if (Math.abs(currentVid.currentTime - resumePos) > 1.5) {
          currentVid.currentTime = resumePos;
        }
        showToast(trf("Возобновлено с {0}:{1}", Math.floor(resumePos / 60), Math.floor(resumePos % 60).toString().padStart(2, "0")));
      }
      // Cinema is an independent audio stream — never touch Studio player
      currentVid.play().then(async () => {
        if (cancelled) return;
        setIsPlaying(true);
        dspEngineRef.current?.resume();

        // Seamless Picture-in-Picture handoff: adopt PiP on the newly active slot
        if (pendingPiPRef.current || isShowcaseFullscreenRef.current) {
          try {
            if (document.pictureInPictureElement !== currentVid) {
              await currentVid.requestPictureInPicture().catch(() => {});
            }
          } catch (err) {
            console.warn("PiP handoff error:", err);
          } finally {
            pendingPiPRef.current = false;
          }
        }
      }).catch((err) => {
        console.warn("Autoplay blocked or waiting for user gesture:", err);
        pendingPiPRef.current = false;
      });
    };

    const isMutedOrZero = Boolean(settings.muted || settings.volume <= 0.0001);
    const effectiveVol = isMutedOrZero ? 0 : settings.volume;

    if (dspEngineRef.current) {
      dspEngineRef.current.init(currentVid);
      dspEngineRef.current.setOutputLimiter(
        settings.outputLimiterMode ?? "off",
        settings.hardLimiterThresholdDb ?? 0
      );
      dspEngineRef.current.setPreampDb(settings.cinemaPreampDb ?? 0);
      dspEngineRef.current.setVolume(effectiveVol);
    }

    // `AudioContext.resume()` reliably unsticks a browser-suspended context
    // only alongside a real user-gesture-adjacent signal — calling it once
    // from `init()` isn't enough for an autoplay-triggered load (cold start
    // with resume, auto-advance to the next queued video), which could
    // otherwise leave Cinema's audio graph silently suspended: not just DSP
    // disabled, but no sound at all, since routing through Web Audio is
    // permanent once `createMediaElementSource` runs. The element's own
    // `play` event is a second, independent chance to catch that.
    const handlePlayResume = () => dspEngineRef.current?.resume();
    currentVid.addEventListener("play", handlePlayResume);

    currentVid.addEventListener("loadedmetadata", handleLoadedMetadata, { once: true });

    // Probe video stream metadata first to check if on-the-fly FFmpeg
    // remuxing/transcoding is required. A probe FAILURE (`probe_ok: false`)
    // is treated as "assume remux" rather than "assume it's fine" — the
    // previous implementation fabricated a confident h264/DXVA default on
    // probe failure, which routed straight to native playback of files that
    // often genuinely needed help.
    videoApi.getVideoMediaInfo(currentItem.path)
      .then(async (info) => {
        if (cancelled) return;
        setMediaInfo(info);
        // Direct Play: an explicit user opt-in (toolbar toggle) to skip
        // ffmpeg entirely and hand the file straight to the browser,
        // regardless of what the compatibility probe says — trades the
        // probe's safety net for zero re-encode quality loss (transcode
        // always re-quantizes, softening fine text/UI edges — see the
        // toolbar toggle's tooltip). Playback may simply fail for a file
        // that genuinely needed remux/transcode; that's the deliberate
        // tradeoff of forcing this on.
        const needsRemux = settings.forceDirectPlay ? false : (info?.needs_remux ?? true);
        const needsTranscode = settings.forceDirectPlay ? false : (info?.needs_transcode ?? false);
        const acodec = info?.audio_tracks?.[0]?.codec;
        const allowHw = settings.hardwareAcceleration !== false;

        let alreadyReady = false;
        if (needsTranscode || needsRemux) {
          try {
            const status = await videoApi.transcodeStatus(currentItem.path, 0, needsRemux, needsTranscode, allowHw);
            if (status.ready) {
              alreadyReady = true;
            }
          } catch {}
        }

        if (cancelled) return;

        const useMseRam =
          (settings.videoCacheMode ?? "ram") === "ram" &&
          !settings.forceDirectPlay &&
          (needsTranscode || needsRemux) &&
          typeof MediaSource !== "undefined";

        let mseStarted = false;
        if (useMseRam) {
          const ctrl = new MseRamStreamController({
            video: currentVid,
            videoPath: currentItem.path,
            audioTrackIdx: 0,
            audioCodecHint: acodec ?? "",
            isTranscode: needsTranscode,
            allowHw,
            initialStartSecs: resumePos,
            bufferSecs: settings.videoRamBufferSecs || settings.bufferTargetSeconds || 30,
            maxRamMb: settings.ramBufferMb || 200,
            knownDurationSecs: info?.duration_secs ?? 0,
            onBufferedUpdate: () => syncBufferedFromVideo(currentVid),
            onErrorToast: (m) => showToast(m),
          });
          mseControllerRef.current = ctrl;
          mseStarted = await ctrl.start(replacedRamSid);
          if (cancelled) {
            disposeMseController(true);
            return;
          }
          if (!mseStarted && mseControllerRef.current === ctrl) {
            disposeMseController(false);
          }
        } else if (replacedRamSid !== null) {
          videoApi.ramClose(replacedRamSid).catch(() => {});
        }

        if (!mseStarted) {
          if (alreadyReady && settings.videoCacheMode === "disk") {
            currentVid.src = toVideoUrl(currentItem.path, 0, needsRemux, needsTranscode, acodec, allowHw, true, settings.videoCacheMode, settings.videoRamBufferSecs || settings.bufferTargetSeconds);
          } else {
            currentVid.src = toVideoUrl(currentItem.path, 0, needsRemux, needsTranscode, acodec, allowHw, false, settings.videoCacheMode, settings.videoRamBufferSecs || settings.bufferTargetSeconds);
            if (settings.videoCacheMode === "disk" && (needsTranscode || needsRemux) && (info?.duration_secs ?? 0) > HEAD_CLIP_SECONDS) {
              startTranscodePoll(currentItem.path, 0, needsRemux, needsTranscode, acodec);
            }
          }
          currentVid.load();
        }
        currentVid.muted = isMutedOrZero;
        currentVid.volume = isMutedOrZero ? 0 : (dspEngineRef.current?.isGraphActive() ? 1.0 : effectiveVol);
        currentVid.playbackRate = settings.playbackSpeed;
      })
      .catch(() => {
        if (cancelled) return;
        setMediaInfo(null);
        currentVid.src = toVideoUrl(currentItem.path, 0, true, false, undefined, settings.hardwareAcceleration !== false, false, settings.videoCacheMode, settings.videoRamBufferSecs || settings.bufferTargetSeconds);
        currentVid.muted = isMutedOrZero;
        currentVid.volume = isMutedOrZero ? 0 : (dspEngineRef.current?.isGraphActive() ? 1.0 : effectiveVol);
        currentVid.playbackRate = settings.playbackSpeed;
        currentVid.load();
      });

    // Discover subtitle tracks
    videoApi.getSubtitles(currentItem.path)
      .then((tracks) => {
        if (cancelled) return;
        setDiscoveredTracks(tracks);
        if (tracks.length > 0 && settings.subtitlesEnabled) {
          // Auto-select first subtitle
          setActiveSubtitleTrackId(tracks[0].id);
          setSubtitleCues(parseSubtitles(tracks[0].content));
          showToast(trf("Субтитры: {0}", tracks[0].title));
        } else {
          setActiveSubtitleTrackId(null);
          setSubtitleCues([]);
        }
      })
      .catch(() => {
        if (cancelled) return;
        setDiscoveredTracks([]);
        setSubtitleCues([]);
      });

    return () => {
      cancelled = true;
      disposeMseController(true);
      stopTranscodePoll();
      currentVid.removeEventListener("play", handlePlayResume);
      currentVid.removeEventListener("loadedmetadata", handleLoadedMetadata);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIndex, currentItem, settings.resumePlayback, showToast]);

  // Volume / mute / speed update both video slots in place without reloading.
  useEffect(() => {
    const isMutedOrZero = Boolean(settings.muted || settings.volume <= 0.0001);
    const effectiveVol = isMutedOrZero ? 0 : settings.volume;
    const engine = dspEngineRef.current;

    for (const vid of [videoRefA.current, videoRefB.current]) {
      if (vid) {
        vid.muted = isMutedOrZero;
        vid.volume = isMutedOrZero ? 0 : (engine?.isGraphActive() ? 1.0 : effectiveVol);
      }
    }
    if (engine) {
      engine.setVolume(effectiveVol);
    }
  }, [settings.volume, settings.muted]);

  useEffect(() => {
    const vid = getActiveVideo();
    if (!vid) return;
    vid.playbackRate = settings.playbackSpeed;
  }, [settings.playbackSpeed, getActiveVideo]);

  // Playback stall watchdog. A specific real-world case — a video needing
  // a full background transcode swap, past ~1-2s of playback, on files
  // requiring more than the head-clip's covered duration — has been
  // reported to freeze completely and never recover (visually: black or
  // stuck frame, `currentTime` never advances again). Extensive external
  // reproduction (real Chromium, the exact same CORS/Range/header logic,
  // even the exact real cached file) never once reproduced it, and three
  // defensive timeouts wrapped around the swap's own canplay/seeked/play()
  // promises didn't unstick it either — meaning whatever's actually stuck
  // is downstream of all of that, somewhere this app can't directly
  // observe (the WebView2 media pipeline itself). Rather than keep
  // chasing an exact root cause with no reproduction, detect the SYMPTOM
  // directly — "marked as playing but `currentTime` hasn't moved in
  // several seconds" — and recover by forcing the video element to
  // reconnect from scratch at the same position. This covers this bug
  // regardless of its real cause, and covers any other future stall of
  // the same shape too.
  useEffect(() => {
    let lastTime = -1;
    let stalledSinceMs: number | null = null;
    let recovering = false;
    let lastRecoveryAtMs = 0;
    const STALL_THRESHOLD_MS = 4000;
    const RECOVERY_COOLDOWN_MS = 15000;

    const timer = window.setInterval(() => {
      const vid = getActiveVideo();
      // Gate on the app's own PLAY INTENT (`isPlaying`), not `vid.paused`.
      // The actual freeze this watchdog exists for turned out to often be
      // a swap whose `idle.play()` call never truly took hold (silently
      // failed/blocked rather than hanging) — the element sits genuinely
      // `paused === true` at the frozen frame while the app still thinks
      // it should be playing. Gating on `vid.paused` skipped detection
      // entirely for exactly that case.
      if (!vid || !isPlaying || vid.ended || recovering) {
        lastTime = vid ? vid.currentTime : -1;
        stalledSinceMs = null;
        return;
      }
      const now = Date.now();
      if (vid.currentTime === lastTime) {
        if (stalledSinceMs === null) {
          stalledSinceMs = now;
        } else if (now - stalledSinceMs > STALL_THRESHOLD_MS && now - lastRecoveryAtMs > RECOVERY_COOLDOWN_MS) {
          // If the element is simply paused while app intended playing, first attempt a gentle play()
          if (vid.paused) {
            vid.play().catch(() => {});
            stalledSinceMs = null;
            return;
          }
          recovering = true;
          lastRecoveryAtMs = now;
          const stalledAt = vid.currentTime;
          console.warn(`Cinema: playback stalled at t=${stalledAt.toFixed(2)}s for >${STALL_THRESHOLD_MS}ms — forcing reconnect`);
          showToast(tr("Воспроизведение зависло — переподключаюсь..."));
          const onReady = () => {
            vid.removeEventListener("loadedmetadata", onReady);
            try {
              vid.currentTime = stalledAt;
            } catch {}
            vid.play().catch(() => {});
            recovering = false;
            stalledSinceMs = null;
          };
          if (mseControllerRef.current && !mseControllerRef.current.isDisposed && mseControllerRef.current.attachedVideo === vid) {
            void mseControllerRef.current.seekTo(stalledAt).finally(() => {
              recovering = false;
              stalledSinceMs = null;
            });
            return;
          }
          vid.addEventListener("loadedmetadata", onReady, { once: true });
          vid.load();
          // If even the reload never fires loadedmetadata, don't stay
          // wedged in "recovering" forever — let the watchdog try again.
          window.setTimeout(() => {
            vid.removeEventListener("loadedmetadata", onReady);
            recovering = false;
          }, 8000);
        }
      } else {
        stalledSinceMs = null;
      }
      lastTime = vid.currentTime;
    }, 1000);

    return () => window.clearInterval(timer);
  }, [getActiveVideo, showToast, isPlaying]);

  // Buffer and Time update monitor
  const handleTimeUpdate = (e: React.SyntheticEvent<HTMLVideoElement>) => {
    const vid = e.currentTarget;
    const activeVid = activeSlotRef.current === "A" ? videoRefA.current : videoRefB.current;
    if (vid !== activeVid) return;

    setCurrentTime(vid.currentTime);
    setDuration(vid.duration || 0);
    syncBufferedFromVideo(vid);

    // Update active subtitle cues
    if (subtitleCues.length > 0 && settings.subtitlesEnabled) {
      const cues = findActiveCues(subtitleCues, vid.currentTime * 1000, settings.subtitleDelayMs);
      setActiveCues(cues);
    } else {
      setActiveCues([]);
    }

    // Persist position periodically
    if (currentItem && vid.duration > 0 && Math.floor(vid.currentTime) % 4 === 0) {
      updateVideoPosition(currentItem.path, vid.currentTime, vid.duration);
    }
  };

  const handleVideoError = useCallback(
    (e: React.SyntheticEvent<HTMLVideoElement>) => {
      const vid = e.currentTarget;
      const activeVid = activeSlot === "A" ? videoRefA.current : videoRefB.current;
      // Ignore errors on the inactive / background video slot (e.g. a
      // stale src still unloading during a track swap).
      if (vid !== activeVid) {
        return;
      }

      const mediaError = vid.error;
      console.error("Video element error:", mediaError);
      if (!mediaError || !currentItem) return;

      const curSrc = vid.src || "";
      const curTime = vid.currentTime || 0;
      const retryStep = Number(vid.dataset.retryStep || "0");

      if (curSrc.startsWith("blob:") && retryStep === 0) {
        disposeMseController(true);
        vid.dataset.retryStep = "1";
        const isTc = Boolean(mediaInfo?.needs_transcode);
        const ac = mediaInfo?.audio_tracks?.[selectedAudioTrack]?.codec;
        vid.src = toVideoUrl(currentItem.path, selectedAudioTrack, true, isTc, ac, settings.hardwareAcceleration !== false, false, settings.videoCacheMode, settings.videoRamBufferSecs || settings.bufferTargetSeconds);
        vid.load();
        vid.play().then(() => setIsPlaying(true)).catch(() => {});
        return;
      }

      // ffmpeg transcode/remux is opt-in now (off by default) — explicit
      // user decision: a file that needs help should just fail to start,
      // not silently trigger ffmpeg. No auto-fallback here; show a clear,
      // actionable message and stop.
      if (settings.forceDirectPlay && retryStep === 0) {
        vid.dataset.retryStep = "1";
        showToast(tr("Видео не воспроизводится напрямую. Включите AUTO (кнопка в шапке), чтобы разрешить перекодирование ffmpeg."));
        return;
      }

      // Every tier now serves a COMPLETE file with a real Content-Length —
      // no more "wait 600ms and hope the growing fragment caught up" retry.
      // A genuine failure here means: step 0 (native) failed -> try remux;
      // step 1 (remux) failed -> try transcode; step 2 (transcode, or its
      // 503-while-the-head-clip-was-still-encoding case) failed -> give up.
      if (retryStep === 0 && !curSrc.includes("remux=1") && !curSrc.includes("transcode=1")) {
        vid.dataset.retryStep = "1";
        showToast(tr("Подключение FFmpeg-ремультиплексора..."));
        vid.src = toVideoUrl(currentItem.path, selectedAudioTrack, true, false, undefined, settings.hardwareAcceleration !== false, false, settings.videoCacheMode, settings.videoRamBufferSecs || settings.bufferTargetSeconds);
        vid.currentTime = curTime;
        vid.play().then(() => setIsPlaying(true)).catch(() => {});
        return;
      }

      if (retryStep <= 1 && !curSrc.includes("transcode=1")) {
        // If mediaInfo confirmed that video codec does not need transcode (e.g. H.264/AVC1 or safe HEVC),
        // do NOT degrade to slow full video re-encoding! Retry remux with backoff instead.
        if (mediaInfo && !mediaInfo.needs_transcode) {
          if (retryStep <= 1) {
            vid.dataset.retryStep = "2";
            setTimeout(() => {
              vid.load();
              vid.play().then(() => setIsPlaying(true)).catch(() => {});
            }, 1000);
            return;
          }
        } else {
          vid.dataset.retryStep = "2";
          showToast(tr("Транскодирование видеопотока..."));
          const acodec = mediaInfo?.audio_tracks?.[selectedAudioTrack]?.codec;
          vid.src = toVideoUrl(currentItem.path, selectedAudioTrack, true, true, acodec, settings.hardwareAcceleration !== false, false, settings.videoCacheMode, settings.videoRamBufferSecs || settings.bufferTargetSeconds);
          vid.currentTime = curTime;
          vid.play().then(() => setIsPlaying(true)).catch(() => {});
          if ((mediaInfo?.duration_secs ?? 0) > HEAD_CLIP_SECONDS) {
            startTranscodePoll(currentItem.path, selectedAudioTrack, true, true, acodec);
          }
          return;
        }
      }

      // A 503 (head clip not ready yet) surfaces as MEDIA_ERR_NETWORK — one
      // bounded retry after a short wait covers the normal "still encoding"
      // case without looping forever on a genuinely broken file.
      if (mediaError.code === 2 && retryStep < 4) {
        vid.dataset.retryStep = String(retryStep + 1);
        setTimeout(() => {
          vid.load();
          vid.play().then(() => setIsPlaying(true)).catch(() => {});
        }, 1000);
        return;
      }

      if (mediaError.code === 4 /* MEDIA_ERR_SRC_NOT_SUPPORTED */) {
        showToast(tr("Формат или кодек видео не поддерживается системой"));
      } else if (mediaError.code === 2 /* MEDIA_ERR_NETWORK */) {
        showToast(tr("Ошибка сетевого потока видео"));
      } else if (mediaError.code === 3 /* MEDIA_ERR_DECODE */) {
        showToast(tr("Ошибка декодирования видеопотока"));
      } else {
        showToast(tr("Ошибка воспроизведения видео"));
      }
    },
    [activeSlot, currentItem, mediaInfo, selectedAudioTrack, showToast, startTranscodePoll, settings.hardwareAcceleration]
  );

  // Play / Pause toggle with sound isolation
  const handlePlayPause = useCallback(() => {
    const vid = getActiveVideo();
    if (!vid || !currentItem) return;

    if (dspEngineRef.current) {
      dspEngineRef.current.resume();
    }

    if (vid.paused) {
      vid.play().then(() => setIsPlaying(true)).catch(() => {});
    } else {
      vid.pause();
      setIsPlaying(false);
    }
  }, [getActiveVideo, currentItem]);

  // Seek handler with buffer smoothing
  const handleSeek = useCallback((timeSec: number) => {
    const vid = getActiveVideo();
    if (!vid || !currentItem || isNaN(timeSec)) return;
    if (transcodeProgress && timeSec > (vid.duration || HEAD_CLIP_SECONDS)) {
      showToast(trf("Подготовка: {0}%... Полная перемотка станет доступна по завершении", Math.round(transcodeProgress.pct)));
      return;
    }
    const maxDur = vid.duration && Number.isFinite(vid.duration) ? vid.duration : (mediaInfo?.duration_secs || timeSec);
    const clamped = Math.max(0, Math.min(timeSec, maxDur));
    const mse = mseControllerRef.current;
    if (mse && !mse.isDisposed && mse.attachedVideo === vid) {
      setCurrentTime(clamped);
      void mse.seekTo(clamped);
      return;
    }
    vid.currentTime = clamped;
    setCurrentTime(vid.currentTime);
  }, [getActiveVideo, currentItem, transcodeProgress, showToast, mediaInfo?.duration_secs]);

  // Next track in queue / library
  const handleNextTrack = useCallback(() => {
    if (queue.length > 1) {
      if (currentIndex + 1 < queue.length) {
        setCurrentIndex(currentIndex + 1);
      } else {
        setCurrentIndex(0);
      }
    } else if (currentItem) {
      const lib = scannedVideos.length > 0 ? scannedVideos : recentVideos;
      if (lib.length > 0) {
        const idx = lib.findIndex((v) => v.path === currentItem.path);
        if (idx >= 0) {
          const nextIdx = (idx + 1) % lib.length;
          const nextItem = lib[nextIdx];
          handlePlayVideos(lib.map((v) => v.path), nextItem.path);
        }
      }
    }
  }, [queue.length, currentIndex, currentItem, scannedVideos, recentVideos, handlePlayVideos]);

  // Previous track in queue / library (seeks to start if > 3s)
  const handlePrevTrack = useCallback(() => {
    const vid = getActiveVideo();
    if (vid && vid.currentTime > 3.0) {
      handleSeek(0);
      return;
    }

    if (queue.length > 1) {
      if (currentIndex > 0) {
        setCurrentIndex(currentIndex - 1);
      } else {
        setCurrentIndex(queue.length - 1);
      }
    } else if (currentItem) {
      const lib = scannedVideos.length > 0 ? scannedVideos : recentVideos;
      if (lib.length > 0) {
        const idx = lib.findIndex((v) => v.path === currentItem.path);
        if (idx >= 0) {
          const prevIdx = (idx - 1 + lib.length) % lib.length;
          const prevItem = lib[prevIdx];
          handlePlayVideos(lib.map((v) => v.path), prevItem.path);
        } else {
          handleSeek(0);
        }
      } else {
        handleSeek(0);
      }
    }
  }, [getActiveVideo, handleSeek, queue.length, currentIndex, currentItem, scannedVideos, recentVideos, handlePlayVideos]);

  // Skip relative delta
  const handleSkip = useCallback((deltaSec: number) => {
    const vid = getActiveVideo();
    if (!vid || !currentItem) return;
    const maxDur = vid.duration && Number.isFinite(vid.duration) ? vid.duration : (mediaInfo?.duration_secs || 0);
    const nextTime = Math.max(0, Math.min(vid.currentTime + deltaSec, maxDur));
    handleSeek(nextTime);
    showToast(deltaSec > 0 ? trf("+{0}с", deltaSec) : trf("{0}с", deltaSec));
  }, [getActiveVideo, currentItem, handleSeek, mediaInfo?.duration_secs, showToast]);

  // Frame step forward / backward (exact frame based on fps)
  const handleStepFrame = useCallback((forward: boolean) => {
    const vid = getActiveVideo();
    if (!vid || !currentItem) return;
    if (!vid.paused) {
      vid.pause();
      setIsPlaying(false);
    }
    const fps = mediaInfo?.fps && mediaInfo.fps > 0 ? mediaInfo.fps : 30.0;
    const frameTime = 1.0 / fps;
    const next = forward ? vid.currentTime + frameTime : vid.currentTime - frameTime;
    vid.currentTime = Math.max(0, Math.min(next, vid.duration || 0));
    setCurrentTime(vid.currentTime);

    const m = Math.floor(vid.currentTime / 60);
    const s = Math.floor(vid.currentTime % 60);
    const ms = Math.floor((vid.currentTime % 1) * 1000);
    const tsFormatted = `${m.toString().padStart(2, "0")}:${s.toString().padStart(2, "0")}.${ms.toString().padStart(3, "0")}`;
    showToast(forward ? trf("Кадр +1 ({0})", tsFormatted) : trf("Кадр -1 ({0})", tsFormatted), 1000);
  }, [getActiveVideo, currentItem, mediaInfo, showToast]);

  // Volume & Mute change (0.0 .. 1.0)
  const handleVolumeChange = useCallback((vol: number) => {
    const clamped = Math.max(0, Math.min(1, vol));
    const isMutedOrZero = clamped <= 0.0001;
    const finalVol = isMutedOrZero ? 0 : clamped;
    updateSettings({ volume: finalVol, muted: isMutedOrZero });
    const engine = dspEngineRef.current;
    const effective = isMutedOrZero ? 0 : finalVol;
    for (const vid of [videoRefA.current, videoRefB.current]) {
      if (vid) {
        vid.muted = isMutedOrZero;
        vid.volume = isMutedOrZero ? 0 : (engine?.isGraphActive() ? 1.0 : effective);
      }
    }
    if (engine) engine.setVolume(effective);
    showToast(isMutedOrZero ? tr("Звук выключен (Mute)") : trf("Громкость: {0}", fmtDb(linearToDb(finalVol))));
  }, [updateSettings, showToast]);

  const handleToggleMute = useCallback(() => {
    const nextMuted = !settings.muted;
    let nextVolume = settings.volume;
    if (!nextMuted && nextVolume <= 0.0001) {
      nextVolume = 0.25;
    }
    const isMutedOrZero = nextMuted || nextVolume <= 0.0001;
    updateSettings({ muted: isMutedOrZero, volume: nextVolume });
    const engine = dspEngineRef.current;
    const effective = isMutedOrZero ? 0 : nextVolume;
    for (const vid of [videoRefA.current, videoRefB.current]) {
      if (vid) {
        vid.muted = isMutedOrZero;
        vid.volume = isMutedOrZero ? 0 : (engine?.isGraphActive() ? 1.0 : effective);
      }
    }
    if (engine) engine.setVolume(effective);
    showToast(isMutedOrZero ? tr("Звук выключен (Mute)") : trf("Громкость: {0}", fmtDb(linearToDb(nextVolume))));
  }, [settings.muted, settings.volume, updateSettings, showToast]);

  // Speed change
  const handleSpeedChange = useCallback((speed: number) => {
    updateSettings({ playbackSpeed: speed });
    const vid = getActiveVideo();
    if (vid) vid.playbackRate = speed;
    showToast(trf("Скорость: {0}x", speed));
  }, [updateSettings, getActiveVideo, showToast]);

  // Aspect ratio change
  const handleAspectRatioChange = useCallback((aspect: VideoAspectRatio) => {
    updateSettings({ aspectRatio: aspect });
    showToast(trf("Формат: {0}", aspect.toUpperCase()));
  }, [updateSettings, showToast]);

  // Fullscreen toggle
  const handleToggleFullscreen = useCallback(async () => {
    try {
      const win = getCurrentWebviewWindow();
      const current = await win.isFullscreen();
      await win.setFullscreen(!current);
      setIsFullscreen(!current);
    } catch {
      if (!document.fullscreenElement) {
        containerRef.current?.requestFullscreen().catch(() => {});
        setIsFullscreen(true);
      } else {
        document.exitFullscreen().catch(() => {});
        setIsFullscreen(false);
      }
    }
  }, []);

  // Sync fullscreen state on native browser Fullscreen API changes (e.g. Esc press)
  useEffect(() => {
    const handleFullscreenChange = () => {
      setIsFullscreen(!!document.fullscreenElement);
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () => {
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
    };
  }, []);

  // Toggle the Showcase fullscreen overlay.
  // When opening while a video is loaded, opens native PiP so the video stays visible
  // in a resizable, draggable floating window. When exiting, returns video to main window.
  const setShowcaseFullscreen = useCallback((next: boolean) => {
    setIsShowcaseFullscreenRaw(next);
    if (next) {
      const vid = getActiveVideo();
      if (vid && !document.pictureInPictureElement && currentItem) {
        vid.requestPictureInPicture().catch(() => {});
      }
    } else {
      if (document.pictureInPictureElement) {
        document.exitPictureInPicture().catch(() => {});
        setIsPiP(false);
      }
      updateSettings({ sidebarOpen: false });
    }
  }, [getActiveVideo, currentItem, updateSettings]);

  // PiP toggle. Seamlessly transitions between Fullscreen Main Player and Showcase Gallery with PiP.
  const handleTogglePiP = useCallback(async () => {
    if (isShowcaseFullscreenRef.current) {
      setShowcaseFullscreen(false);
    } else {
      if (currentItem) {
        const targetPath = currentItem.path;
        const all = [...scannedVideos, ...recentVideos];
        const idx = all.findIndex((v) => v.path === targetPath);
        if (idx >= 0) {
          showcasePersistentState.topItemIndex = idx;
        }
      }
      setShowcaseFullscreen(true);
    }
  }, [setShowcaseFullscreen, currentItem, scannedVideos, recentVideos]);

  // Screenshot capture with custom directory
  const handleCaptureScreenshot = useCallback(async () => {
    const vid = getActiveVideo();
    if (!vid || vid.videoWidth === 0) return;

    try {
      const canvas = document.createElement("canvas");
      canvas.width = vid.videoWidth;
      canvas.height = vid.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
      const b64 = canvas.toDataURL("image/png");

      const stem = currentItem ? currentItem.title : "frame";
      const ts = Math.floor(vid.currentTime);
      const filename = `${stem}_${ts}s.png`;

      const savedPath = await videoApi.saveScreenshot(b64, filename, settings.screenshotsDir || undefined);
      showToast(trf("Сохранено: {0}", fileBaseName(savedPath) || filename), 3000);
    } catch (e) {
      showToast(trf("Ошибка сохранения скриншота: {0}", e));
    }
  }, [getActiveVideo, currentItem, settings.screenshotsDir, showToast]);

  // Copy current frame to clipboard
  const handleCopyScreenshot = useCallback(async () => {
    const vid = getActiveVideo();
    if (!vid || vid.videoWidth === 0) return;
    try {
      const canvas = document.createElement("canvas");
      canvas.width = vid.videoWidth;
      canvas.height = vid.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.drawImage(vid, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(async (blob) => {
        if (!blob) return;
        try {
          // Clipboard Item API
          const clipboardItem = new ClipboardItem({ "image/png": blob });
          await navigator.clipboard.write([clipboardItem]);
          showToast(tr("Кадр скопирован в буфер обмена"));
        } catch {
          showToast(tr("Не удалось скопировать кадр в буфер"));
        }
      }, "image/png");
    } catch (e) {
      showToast(trf("Ошибка копирования: {0}", e));
    }
  }, [getActiveVideo, showToast]);

  // Context menu for main video viewport
  const viewportMenu = useMenu();
  const { promptText, dialogElement: promptDialogElement } = usePromptDialog();

  const handleViewportContextMenu = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const items: MenuItem[] = [
        { label: isPlaying ? tr("Пауза (Space)") : tr("Воспроизведение (Space)"), value: "play_pause" },
        { label: isFullscreen ? tr("Выйти из полного экрана (F)") : tr("На весь экран (F)"), value: "fullscreen" },
        { label: tr("Мини-плеер PiP (P)"), value: "pip" },
        { label: tr("Витрина видео (F8)"), value: "showcase" },
        { label: "", value: "sep1", sep: true },
        { label: tr("Сделать скриншот (Ctrl+S)"), value: "screenshot" },
        { label: tr("Копировать кадр в буфер (Ctrl+C)"), value: "copy_frame" },
        { label: "", value: "sep2", sep: true },
        { label: tr("Субтитры (C)"), value: "subtitles" },
        { label: tr("Эквалайзер и DSP (Q)"), value: "equalizer" },
        { label: tr("Настройки Cinema"), value: "settings" },
      ];

      const playlists = getVideoPlaylists();
      if (currentItem) {
        const playlistChildren: MenuItem[] = [
          ...playlists.map((pl) => {
            const inPl = pl.paths.includes(currentItem.path);
            return {
              label: pl.name,
              value: `toggle_pl:${pl.id}`,
              selected: inPl,
            };
          }),
          ...(playlists.length > 0 ? [{ label: "", value: "sep_pl", sep: true }] : []),
          { label: tr("Новый плейлист..."), value: "create_pl_for_item" },
        ];

        items.push(
          { label: "", value: "sep3", sep: true },
          { label: tr("Добавить в плейлист"), value: "pl_sub", children: playlistChildren },
          { label: tr("Показать файл в Проводнике"), value: "reveal" },
          { label: tr("Скопировать путь к файлу"), value: "copy_path" },
          { label: tr("Конвертировать текущее видео..."), value: "convert" }
        );
      }

      viewportMenu.openAtPoint(e.clientX, e.clientY, items, async (val) => {
        if (currentItem && val.startsWith("toggle_pl:")) {
          const plId = val.replace("toggle_pl:", "");
          const targetPl = playlists.find((p) => p.id === plId);
          if (targetPl) {
            if (targetPl.paths.includes(currentItem.path)) {
              removeVideoFromPlaylist(plId, currentItem.path);
              showToast(trf("Удалено из «{0}»", targetPl.name));
            } else {
              addVideosToPlaylist(plId, [currentItem.path]);
              showToast(trf("Добавлено в «{0}»", targetPl.name));
            }
          }
          return;
        }

        switch (val) {
          case "create_pl_for_item": {
            if (currentItem) {
              const name = await promptText({
                title: tr("Название нового плейлиста:"),
                defaultValue: trf("Плейлист {0}", playlists.length + 1),
                confirmLabel: tr("Создать"),
              });
              if (name) {
                const created = createVideoPlaylist(name, [currentItem.path]);
                showToast(trf("Создан плейлист «{0}»", created.name));
              }
            }
            break;
          }
          case "play_pause":
            handlePlayPause();
            break;
          case "fullscreen":
            handleToggleFullscreen();
            break;
          case "pip":
            handleTogglePiP();
            break;
          case "showcase":
            setShowcaseFullscreen(!isShowcaseFullscreen);
            break;
          case "screenshot":
            handleCaptureScreenshot();
            break;
          case "copy_frame":
            handleCopyScreenshot();
            break;
          case "subtitles":
            setActiveDrawer((prev) => (prev === "subtitles" ? "none" : "subtitles"));
            break;
          case "equalizer":
            setActiveDrawer((prev) => (prev === "equalizer" ? "none" : "equalizer"));
            break;
          case "settings":
            setActiveDrawer((prev) => (prev === "settings" ? "none" : "settings"));
            break;
          case "reveal":
            if (currentItem) system.revealPath(currentItem.path).catch(() => {});
            break;
          case "copy_path":
            if (currentItem) {
              navigator.clipboard.writeText(currentItem.path).then(() => {
                showToast(tr("Путь к файлу скопирован"));
              }).catch(() => {});
            }
            break;
          case "convert":
            if (currentItem) {
              handleOpenConverter(currentItem.path);
            }
            break;
        }
      });
    },
    [
      isPlaying,
      isFullscreen,
      isShowcaseFullscreen,
      currentItem,
      viewportMenu,
      promptText,
      handlePlayPause,
      handleToggleFullscreen,
      handleTogglePiP,
      setShowcaseFullscreen,
      handleCaptureScreenshot,
      handleCopyScreenshot,
      handleOpenConverter,
      showToast,
    ]
  );

  // Open screenshots directory in Explorer
  const handleOpenScreenshotsFolder = useCallback(async () => {
    const targetDir = settings.screenshotsDir || (await videoApi.getDefaultScreenshotsDir().catch(() => "Pictures/Wavedrift"));
    system.revealPath(targetDir).catch(() => {
      showToast(tr("Не удалось открыть каталог в Проводнике"));
    });
  }, [settings.screenshotsDir, showToast]);

  // Select custom screenshots directory
  const handleSelectScreenshotsFolder = useCallback(async () => {
    try {
      const defaultDir = settings.screenshotsDir || (await videoApi.getDefaultScreenshotsDir().catch(() => undefined));
      const selected = await open({
        directory: true,
        multiple: false,
        title: tr("Выберите каталог для сохранения скриншотов"),
        defaultPath: defaultDir,
      });
      if (selected && typeof selected === "string") {
        updateSettings({ screenshotsDir: selected });
        showToast(trf("Каталог скриншотов: {0}", selected));
      }
    } catch (e) {
      console.error(e);
    }
  }, [settings.screenshotsDir, updateSettings, showToast]);

  // File open dialog
  const handleOpenFiles = useCallback(async () => {
    try {
      const selected = await open({
        multiple: true,
        filters: [
          {
            name: "Video Files",
            extensions: [
              "mp4", "mkv", "webm", "avi", "mov", "flv", "ts", "m4v", "wmv", "3gp", "ogv",
              "vob", "mpg", "mpeg", "m2ts", "mts", "divx", "rm", "rmvb", "asf"
            ],
          },
        ],
      });

      if (selected) {
        const paths = Array.isArray(selected) ? selected : [selected];
        handleEnqueueAndPlay(paths);
      }
    } catch (e) {
      console.error("Open files error:", e);
    }
  }, [handleEnqueueAndPlay]);

  // Open directory of video files
  const handleOpenFolder = useCallback(async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: tr("Открыть папку с видеофайлами"),
      });
      if (typeof selected === "string" && selected.trim()) {
        const scanned = await videoApi.scanWatchedFolders([selected], settings.excludedFileExtensions);
        if (scanned && scanned.length > 0) {
          handleEnqueueAndPlay(scanned.map((s) => s.path));
          showToast(trf("Добавлено {0} видео из папки", scanned.length));
        } else {
          showToast(tr("В папке не найдены поддерживаемые видеофайлы"));
        }
      }
    } catch (e) {
      console.error("Open folder error:", e);
    }
  }, [handleEnqueueAndPlay, showToast, settings.excludedFileExtensions]);

  // Open new independent Cinema window (Ctrl+N or context menu)
  const handleNewWindow = useCallback(async (paths?: string[]) => {
    if (!settings.allowMultipleWindows) {
      showToast(tr("Многооконный режим отключен в настройках (F12)"));
      return;
    }
    try {
      const opened = await videoApi.openVideoWindow(paths, true);
      if (opened) {
        showToast(paths && paths.length > 0 ? tr("Видео открыто в новом окне") : tr("Открыто новое окно Cinema"));
      } else {
        showToast(tr("Не удалось открыть новое окно — попробуйте ещё раз"));
      }
    } catch (e) {
      console.error("Open new window error:", e);
      showToast(trf("Ошибка открытия окна: {0}", e));
    }
  }, [settings.allowMultipleWindows, showToast]);

  // External subtitle open
  const handleLoadExternalSubtitle = useCallback(async () => {
    try {
      const selected = await open({
        multiple: false,
        filters: [
          {
            name: "Subtitles",
            extensions: ["srt", "vtt", "ass", "sub"],
          },
        ],
      });

      if (selected && typeof selected === "string") {
        // Read file via system or fallback
        const ext = selected.split(".").pop()?.toLowerCase() || "srt";
        // Query text or parse
        fetch(toVideoUrl(selected))
          .then((res) => res.text())
          .then((content) => {
            const newTrack: SubtitleTrackInfo = {
              id: selected,
              title: fileBaseName(selected),
              language: "Custom",
              file_path: selected,
              format: ext,
              content,
            };
            setDiscoveredTracks((prev) => [newTrack, ...prev]);
            setActiveSubtitleTrackId(newTrack.id);
            setSubtitleCues(parseSubtitles(content));
            updateSettings({ subtitlesEnabled: true });
            showToast(trf("Загружены субтитры: {0}", newTrack.title));
          })
          .catch(() => {
            showToast(tr("Не удалось прочитать файл субтитров"));
          });
      }
    } catch (e) {
      console.error("Open subtitle error:", e);
    }
  }, [updateSettings, showToast]);

  // Mouse activity timer for auto-hiding controls
  const handleMouseMove = () => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    if (isPlaying && activeDrawer === "none") {
      hideTimerRef.current = window.setTimeout(() => {
        setControlsVisible(false);
      }, 2500);
    }
  };

  // Global keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        (e.code === "KeyK" || e.key === "k" || e.key === "K" || e.key === "л" || e.key === "Л")
      ) {
        e.preventDefault();
        e.stopPropagation();
        setCommandPaletteOpen((v) => !v);
        return;
      }

      if (commandPaletteOpen) {
        return;
      }

      // Ignore if typing in input
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }

      const custom = settings.customHotkeys || {};
      const matchesKey = (action: keyof VideoCustomHotkeys) => {
        const boundCode = custom[action] || DEFAULT_HOTKEYS[action]?.code;
        return boundCode ? e.code === boundCode : false;
      };

      // 1. Modifiers combinations first
      if (e.ctrlKey || e.metaKey) {
        if (e.shiftKey) {
          if (e.code === "KeyO") {
            e.preventDefault();
            handleOpenFolder();
            return;
          }
          if (e.code === "KeyS") {
            e.preventDefault();
            handleCaptureScreenshot();
            return;
          }
        }
        if (e.code === "KeyN" || e.key === "n" || e.key === "N" || e.key === "т" || e.key === "Т") {
          e.preventDefault();
          handleNewWindow();
          return;
        }
        if (e.code === "KeyS") {
          e.preventDefault();
          handleCaptureScreenshot();
          return;
        }
        if (e.code === "KeyC") {
          e.preventDefault();
          handleCopyScreenshot();
          return;
        }
        if (e.code === "KeyO") {
          e.preventDefault();
          handleOpenFiles();
          return;
        }
        if (e.code === "KeyL") {
          e.preventDefault();
          updateSettings({ sidebarOpen: !settings.sidebarOpen });
          return;
        }
        if (e.code === "ArrowLeft") {
          e.preventDefault();
          handleStepFrame(false);
          return;
        }
        if (e.code === "ArrowRight") {
          e.preventDefault();
          handleStepFrame(true);
          return;
        }
      }

      if (e.altKey) {
        if (e.code === "ArrowLeft") {
          e.preventDefault();
          handlePrevTrack();
          return;
        }
        if (e.code === "ArrowRight") {
          e.preventDefault();
          handleNextTrack();
          return;
        }
      }

      // 2. Single-key actions with custom hotkey mappings
      if (matchesKey("playPause") || e.code === "KeyK") {
        e.preventDefault();
        handlePlayPause();
      } else if (matchesKey("nextTrack") || e.code === "PageDown" || e.code === "MediaTrackNext") {
        e.preventDefault();
        handleNextTrack();
      } else if (matchesKey("prevTrack") || e.code === "PageUp" || e.code === "MediaTrackPrevious") {
        e.preventDefault();
        handlePrevTrack();
      } else if (matchesKey("toggleFullscreen") || e.code === "F11") {
        e.preventDefault();
        handleToggleFullscreen();
      } else if (matchesKey("togglePiP")) {
        e.preventDefault();
        handleTogglePiP();
      } else if (matchesKey("toggleAlwaysOnTop")) {
        e.preventDefault();
        updateSettings({ alwaysOnTop: !settings.alwaysOnTop });
        showToast(settings.alwaysOnTop ? tr("Always on top: ВЫКЛ") : tr("Always on top: ВКЛ"));
      } else if (matchesKey("toggleSubtitles")) {
        e.preventDefault();
        updateSettings({ subtitlesEnabled: !settings.subtitlesEnabled });
        showToast(settings.subtitlesEnabled ? tr("Субтитры: ВЫКЛ") : tr("Субтитры: ВКЛ"));
      } else if (matchesKey("toggleEqualizer")) {
        e.preventDefault();
        setActiveDrawer((prev) => (prev === "equalizer" ? "none" : "equalizer"));
      } else if (matchesKey("toggleTechOsd")) {
        e.preventDefault();
        updateSettings({ showTechOsd: !settings.showTechOsd });
      } else if (matchesKey("toggleMute")) {
        e.preventDefault();
        handleToggleMute();
      } else if (matchesKey("stepFrameBack")) {
        e.preventDefault();
        handleStepFrame(false);
      } else if (matchesKey("stepFrameForward")) {
        e.preventDefault();
        handleStepFrame(true);
      } else if (matchesKey("speedDown")) {
        e.preventDefault();
        handleSpeedChange(Math.max(0.25, settings.playbackSpeed - 0.25));
      } else if (matchesKey("speedUp")) {
        e.preventDefault();
        handleSpeedChange(Math.min(3.0, settings.playbackSpeed + 0.25));
      } else if (matchesKey("toggleSidebar")) {
        e.preventDefault();
        updateSettings({ sidebarOpen: !settings.sidebarOpen });
      } else if (e.code === "ArrowLeft") {
        e.preventDefault();
        handleSkip(e.shiftKey ? -10 : -5);
      } else if (e.code === "ArrowRight") {
        e.preventDefault();
        handleSkip(e.shiftKey ? 10 : 5);
      } else if (e.code === "ArrowUp") {
        e.preventDefault();
        const curDb = linearToDb(settings.volume);
        const nextDb = Math.min(0, curDb + 1.0);
        handleVolumeChange(dbToLinear(nextDb));
      } else if (e.code === "ArrowDown") {
        e.preventDefault();
        const curDb = linearToDb(settings.volume);
        const nextDb = Math.max(-100, curDb - 1.0);
        handleVolumeChange(dbToLinear(nextDb));
      } else if (e.code === "Escape") {
        if (isShowcaseFullscreen) {
          setShowcaseFullscreen(false);
        } else if (activeDrawer !== "none") {
          setActiveDrawer("none");
        } else if (isFullscreen) {
          handleToggleFullscreen();
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    handlePlayPause,
    handlePrevTrack,
    handleNextTrack,
    handleSkip,
    handleVolumeChange,
    handleToggleMute,
    handleToggleFullscreen,
    handleTogglePiP,
    handleCaptureScreenshot,
    handleCopyScreenshot,
    handleStepFrame,
    handleSpeedChange,
    handleOpenFiles,
    handleOpenFolder,
    handleNewWindow,
    settings.volume,
    settings.playbackSpeed,
    settings.alwaysOnTop,
    settings.subtitlesEnabled,
    settings.sidebarOpen,
    settings.showTechOsd,
    settings.customHotkeys,
    activeDrawer,
    commandPaletteOpen,
    isFullscreen,
    isShowcaseFullscreen,
    setShowcaseFullscreen,
    updateSettings,
    showToast,
  ]);

  // MediaSession API — enables transport controls, seek buttons (-5s / +5s),
  // scrubbing, and track info in the OS Picture-in-Picture window and hardware media keys.
  useEffect(() => {
    if (!("mediaSession" in navigator)) return;

    if (currentItem) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentItem.title || tr("Видео"),
        artist: "Wavedrift Cinema",
        album: currentItem.path ? fileBaseName(currentItem.path) : "",
      });
    }

    const setHandler = (action: MediaSessionAction, handler: MediaSessionActionHandler | null) => {
      try {
        navigator.mediaSession.setActionHandler(action, handler);
      } catch {}
    };

    setHandler("play", () => handlePlayPause());
    setHandler("pause", () => handlePlayPause());
    setHandler("seekbackward", (details) => {
      const skip = details.seekOffset || 5;
      handleSkip(-skip);
    });
    setHandler("seekforward", (details) => {
      const skip = details.seekOffset || 5;
      handleSkip(skip);
    });
    setHandler("seekto", (details) => {
      if (details.seekTime !== undefined && details.seekTime !== null) {
        handleSeek(details.seekTime);
      }
    });
    setHandler("previoustrack", () => {
      handlePrevTrack();
    });
    setHandler("nexttrack", () => {
      handleNextTrack();
    });

    return () => {
      const actions: MediaSessionAction[] = [
        "play",
        "pause",
        "seekbackward",
        "seekforward",
        "seekto",
        "previoustrack",
        "nexttrack",
      ];
      actions.forEach((a) => setHandler(a, null));
    };
  }, [currentItem, handlePlayPause, handleSkip, handleSeek, handlePrevTrack, handleNextTrack]);

  // Sync playback position and state with MediaSession (drives PiP timeline, controls and seek progress)
  const lastMediaSessionPosRef = useRef<number>(-1);
  const lastMediaSessionUpdateRef = useRef<number>(0);

  useEffect(() => {
    if (!("mediaSession" in navigator)) return;
    try {
      navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
    } catch {}
  }, [isPlaying]);

  useEffect(() => {
    if (!("mediaSession" in navigator) || !duration || !isFinite(duration) || duration <= 0) return;
    const now = performance.now();
    const timeDiff = Math.abs(currentTime - lastMediaSessionPosRef.current);
    // Update when seeking (diff > 1.5s), or at most once every 2000ms during steady playback
    if (timeDiff > 1.5 || now - lastMediaSessionUpdateRef.current > 2000) {
      lastMediaSessionPosRef.current = currentTime;
      lastMediaSessionUpdateRef.current = now;
      try {
        navigator.mediaSession.setPositionState({
          duration: Math.max(0, duration),
          playbackRate: settings.playbackSpeed || 1,
          position: Math.min(Math.max(0, currentTime), duration),
        });
      } catch {}
    }
  }, [currentTime, duration, settings.playbackSpeed]);

  // Track Picture-in-Picture lifecycle events
  useEffect(() => {
    const elA = videoRefA.current;
    const elB = videoRefB.current;
    const onEnter = () => setIsPiP(true);
    const onLeave = (e: Event) => {
      const targetVideo = e.currentTarget as HTMLVideoElement | null;
      const currentActiveVideo = activeSlotRef.current === "A" ? elA : elB;

      // If the leaving element is NOT the active slot (e.g. it is the old slot being torn down),
      // ignore it completely so it doesn't pause or disrupt the new video.
      if (targetVideo && currentActiveVideo && targetVideo !== currentActiveVideo) {
        return;
      }

      // If switching tracks / pending PiP handoff, ignore transient leave event
      if (pendingPiPRef.current) {
        return;
      }

      setIsPiP(false);

      // In Chromium / WebView2:
      // - "Вернуться на вкладку" (Back to tab): leaves PiP and keeps playing (video.paused === false).
      //   -> Return user to the main full video player view (close Showcase overlay).
      // - "Закрыть" (X close button on PiP): pauses the video (video.paused === true).
      //   -> Pause playback, but keep the Showcase gallery open so user can continue browsing!
      setTimeout(() => {
        const liveActive = activeSlotRef.current === "A" ? elA : elB;
        if (!liveActive || (targetVideo && targetVideo !== liveActive)) return;
        if (pendingPiPRef.current) return;

        const isPaused = liveActive.paused;
        if (!isPaused) {
          if (isShowcaseFullscreenRef.current) {
            setIsShowcaseFullscreenRaw(false);
            updateSettings({ sidebarOpen: false });
          }
        } else {
          setIsPlaying(false);
        }
      }, 50);
    };

    elA?.addEventListener("enterpictureinpicture", onEnter);
    elA?.addEventListener("leavepictureinpicture", onLeave);
    elB?.addEventListener("enterpictureinpicture", onEnter);
    elB?.addEventListener("leavepictureinpicture", onLeave);

    return () => {
      elA?.removeEventListener("enterpictureinpicture", onEnter);
      elA?.removeEventListener("leavepictureinpicture", onLeave);
      elB?.removeEventListener("enterpictureinpicture", onEnter);
      elB?.removeEventListener("leavepictureinpicture", onLeave);
    };
  }, [updateSettings]);

  // Object-fit style based on AspectRatio
  const getVideoStyle = (): React.CSSProperties => {
    const base: React.CSSProperties = (() => {
      switch (settings.aspectRatio) {
        case "fill":
          return { objectFit: "cover", width: "100%", height: "100%" };
        case "16:9":
          return { aspectRatio: "16/9", width: "100%", height: "100%", objectFit: "contain" };
        case "4:3":
          return { aspectRatio: "4/3", width: "100%", height: "100%", objectFit: "contain" };
        case "21:9":
          return { aspectRatio: "21/9", width: "100%", height: "100%", objectFit: "contain" };
        case "original":
          return { objectFit: "none" };
        case "fit":
        default:
          return { objectFit: "contain", width: "100%", height: "100%" };
      }
    })();
    // GPU sharpen (SVG feConvolveMatrix, defs rendered further down) —
    // compensates Chromium's plain bilinear upscale when the source is
    // smaller than the window (e.g. 1080p source, 1440p window). `filter`
    // runs on the GPU compositing path same as any other CSS filter, no
    // extra JS/canvas/WebGL work per frame.
    if (settings.sharpenLevel && settings.sharpenLevel !== "off") {
      return { ...base, filter: `url(#cinema-sharpen-${settings.sharpenLevel})` };
    }
    return base;
  };

  const openCinemaSettingsTab = useCallback((tab: CinemaTabKey) => {
    setRequestedSettingsTab(tab);
    setActiveDrawer("settings");
  }, []);

  const cinemaCommandItems = useMemo<CommandPaletteItem[]>(() => {
    const items: CommandPaletteItem[] = [
      {
        id: "cinema:play_pause",
        title: isPlaying ? tr("Пауза") : tr("Воспроизвести"),
        subtitle: currentItem?.title || tr("Переключить воспроизведение текущего видео"),
        category: tr("Плеер"),
        keywords: ["play", "pause", "пауза", "видео", "старт"],
        shortcut: "Space",
        icon: <PlayIcon className="w-5 h-5" />,
        onExecute: handlePlayPause,
      },
      {
        id: "cinema:next",
        title: tr("Следующее видео"),
        subtitle: tr("Перейти к следующему видео в очереди"),
        category: tr("Плеер"),
        keywords: ["next", "следующее", "вперёд"],
        shortcut: "PgDn",
        icon: <MusicNoteIcon className="w-5 h-5" />,
        onExecute: handleNextTrack,
      },
      {
        id: "cinema:prev",
        title: tr("Предыдущее видео"),
        subtitle: tr("Вернуться к предыдущему видео"),
        category: tr("Плеер"),
        keywords: ["prev", "назад", "предыдущее"],
        shortcut: "PgUp",
        icon: <MusicNoteIcon className="w-5 h-5" />,
        onExecute: handlePrevTrack,
      },
      {
        id: "cinema:fullscreen",
        title: isFullscreen ? tr("Выйти из полноэкранного режима") : tr("На весь экран (Fullscreen)"),
        subtitle: tr("Переключить полноэкранный режим окна Cinema"),
        category: tr("Вид"),
        keywords: ["fullscreen", "экран", "весь экран"],
        shortcut: "F11",
        active: isFullscreen,
        icon: <CpFullscreenIcon className="w-5 h-5" />,
        onExecute: handleToggleFullscreen,
      },
      {
        id: "cinema:pip",
        title: isPiP ? tr("Выйти из режима PiP") : tr("Картинка в картинке (PiP)"),
        subtitle: tr("Компактное плавающее мини-окно поверх приложений"),
        category: tr("Вид"),
        keywords: ["pip", "picture in picture", "картинка", "окно"],
        active: isPiP,
        icon: <CpFullscreenIcon className="w-5 h-5" />,
        onExecute: handleTogglePiP,
      },
      {
        id: "cinema:showcase",
        title: isShowcaseFullscreen ? tr("Закрыть полноэкранную витрину") : tr("Витрина видео (На весь экран)"),
        subtitle: tr("Каталог и галерея видеофайлов из отслеживаемых папок"),
        category: tr("Навигация"),
        keywords: ["showcase", "gallery", "витрина", "галерея", "видео"],
        active: isShowcaseFullscreen,
        icon: <CpCompassIcon className="w-5 h-5" />,
        onExecute: () => setShowcaseFullscreen(!isShowcaseFullscreen),
      },
      {
        id: "cinema:sidebar",
        title: settings.sidebarOpen ? tr("Скрыть боковую панель") : tr("Боковая панель (Плейлист и Витрина)"),
        subtitle: tr("Открыть/скрыть правую панель очереди воспроизведения"),
        category: tr("Навигация"),
        keywords: ["sidebar", "playlist", "плейлист", "панель"],
        shortcut: "Ctrl+L",
        active: settings.sidebarOpen,
        icon: <CpCompassIcon className="w-5 h-5" />,
        onExecute: () => updateSettings({ sidebarOpen: !settings.sidebarOpen }),
      },
      {
        id: "cinema:always_on_top",
        title: settings.alwaysOnTop ? tr("Отключить «Поверх всех окон»") : tr("Закрепить поверх всех окон (Always on Top)"),
        subtitle: tr("Удерживать окно Wavedrift Cinema поверх остальных окон"),
        category: tr("Вид"),
        keywords: ["top", "pin", "always", "поверх"],
        active: settings.alwaysOnTop,
        icon: <CpFullscreenIcon className="w-5 h-5" />,
        onExecute: () => {
          updateSettings({ alwaysOnTop: !settings.alwaysOnTop });
          showToast(settings.alwaysOnTop ? tr("Always on top: ВЫКЛ") : tr("Always on top: ВКЛ"));
        },
      },
      {
        id: "cinema:open_files",
        title: tr("Открыть видеофайлы…"),
        subtitle: tr("Выбрать один или несколько видеофайлов для воспроизведения"),
        category: tr("Файлы"),
        keywords: ["open", "file", "открыть", "файл", "видео"],
        shortcut: "Ctrl+O",
        icon: <FolderOpenIcon className="w-5 h-5" />,
        onExecute: handleOpenFiles,
      },
      {
        id: "cinema:open_folder",
        title: tr("Открыть папку с видео…"),
        subtitle: tr("Загрузить в очередь все поддерживаемые видео из выбранной папки"),
        category: tr("Файлы"),
        keywords: ["folder", "папка", "открыть"],
        shortcut: "Ctrl+Shift+O",
        icon: <FolderOpenIcon className="w-5 h-5" />,
        onExecute: handleOpenFolder,
      },
      {
        id: "cinema:rescan",
        title: tr("Пересканировать папки видео"),
        subtitle: tr("Обновить список видеофайлов и миниатюры витрины"),
        category: tr("Файлы"),
        keywords: ["rescan", "scan", "обновить", "сканировать"],
        icon: <RefreshIcon className="w-5 h-5" />,
        onExecute: () => { void rescanFolders(); },
      },
      {
        id: "cinema:new_window",
        title: tr("Новое окно Wavedrift Cinema"),
        subtitle: tr("Открыть независимый экземпляр видеоплеера"),
        category: tr("Навигация"),
        keywords: ["window", "new", "окно", "новое"],
        shortcut: "Ctrl+N",
        icon: <CinemaIcon size={20} variant="crest" />,
        onExecute: () => { void handleNewWindow(); },
      },
      {
        id: "cinema:converter",
        title: tr("Конвертер видео"),
        subtitle: tr("Преобразование контейнера, кодека и аудиодорожки через FFmpeg"),
        category: tr("Инструменты"),
        keywords: ["converter", "ffmpeg", "конвертер", "кодировать"],
        icon: <RefreshIcon className="w-5 h-5" />,
        onExecute: () => handleOpenConverter(),
      },
      {
        id: "cinema:screenshot_save",
        title: tr("Сохранить скриншот кадра"),
        subtitle: tr("Захватить текущий кадр в папку скриншотов"),
        category: tr("Скриншоты"),
        keywords: ["screenshot", "capture", "скриншот", "кадр", "фото"],
        shortcut: "Ctrl+S",
        icon: <CpCameraIcon className="w-5 h-5" />,
        onExecute: handleCaptureScreenshot,
      },
      {
        id: "cinema:screenshot_copy",
        title: tr("Копировать кадр в буфер обмена"),
        subtitle: tr("Мгновенный снимок текущего кадра в буфер обмена Windows"),
        category: tr("Скриншоты"),
        keywords: ["copy", "clipboard", "скриншот", "буфер"],
        shortcut: "Ctrl+C",
        icon: <CpCameraIcon className="w-5 h-5" />,
        onExecute: handleCopyScreenshot,
      },
      {
        id: "cinema:screenshots_dir",
        title: tr("Открыть папку скриншотов"),
        subtitle: tr("Перейти к сохранённым снимкам в Проводнике Windows"),
        category: tr("Скриншоты"),
        keywords: ["screenshots", "explorer", "проводник", "папка", "скриншоты"],
        icon: <FolderOpenIcon className="w-5 h-5" />,
        onExecute: handleOpenScreenshotsFolder,
      },
      {
        id: "cinema:eq_drawer",
        title: tr("Эквалайзер и DSP Cinema"),
        subtitle: tr("Открыть панель параметрического эквалайзера, Dialogue Boost и пресетов"),
        category: "DSP",
        keywords: ["dsp", "eq", "equalizer", "звук", "эквалайзер", "dialogue"],
        active: activeDrawer === "equalizer",
        icon: <SlidersIcon className="w-5 h-5" />,
        onExecute: () => setActiveDrawer((prev) => (prev === "equalizer" ? "none" : "equalizer")),
      },
      {
        id: "cinema:dsp_toggle",
        title: settings.cinemaDsp.enabled ? tr("Отключить DSP Cinema (Bypass)") : tr("Включить DSP Cinema"),
        subtitle: tr("Быстрое переключение обработки звука в видеоплеере"),
        category: "DSP",
        keywords: ["dsp", "bypass", "звук", "эффекты"],
        active: settings.cinemaDsp.enabled,
        icon: <SlidersIcon className="w-5 h-5" />,
        onExecute: () =>
          updateSettings({
            cinemaDsp: {
              ...settings.cinemaDsp,
              enabled: !settings.cinemaDsp.enabled,
            },
          }),
      },
      {
        id: "cinema:mute",
        title: settings.muted ? tr("Включить звук") : tr("Выключить звук (Mute)"),
        subtitle: tr("Переключить отключение звука видеопотока"),
        category: tr("Плеер"),
        keywords: ["mute", "sound", "звук", "тихо"],
        active: settings.muted,
        icon: <HeadphonesIcon className="w-5 h-5" />,
        onExecute: handleToggleMute,
      },
      {
        id: "cinema:subtitles_drawer",
        title: tr("Панель субтитров"),
        subtitle: tr("Выбор дорожки, задержка, шрифт и загрузка внешнего файла"),
        category: tr("Субтитры"),
        keywords: ["subtitles", "srt", "ass", "субтитры"],
        active: activeDrawer === "subtitles",
        icon: <CpSubtitlesIcon className="w-5 h-5" />,
        onExecute: () => setActiveDrawer((prev) => (prev === "subtitles" ? "none" : "subtitles")),
      },
      {
        id: "cinema:subtitles_toggle",
        title: settings.subtitlesEnabled ? tr("Скрыть субтитры") : tr("Показать субтитры"),
        subtitle: tr("Быстро включить или выключить отображение субтитров"),
        category: tr("Субтитры"),
        keywords: ["subtitles", "toggle", "субтитры"],
        active: settings.subtitlesEnabled,
        icon: <CpSubtitlesIcon className="w-5 h-5" />,
        onExecute: () => {
          updateSettings({ subtitlesEnabled: !settings.subtitlesEnabled });
          showToast(settings.subtitlesEnabled ? tr("Субтитры: ВЫКЛ") : tr("Субтитры: ВКЛ"));
        },
      },
      {
        id: "cinema:subtitles_external",
        title: tr("Загрузить внешние субтитры…"),
        subtitle: tr("Открыть .srt, .vtt, .ass или .sub файл"),
        category: tr("Субтитры"),
        keywords: ["subtitle", "load", "srt", "ass", "субтитры", "файл"],
        icon: <CpSubtitlesIcon className="w-5 h-5" />,
        onExecute: handleLoadExternalSubtitle,
      },
      {
        id: "cinema:tech_osd",
        title: settings.showTechOsd ? tr("Скрыть технический OSD") : tr("Показать технический OSD"),
        subtitle: tr("Разрешение, кодек, FPS, режим декодера и телеметрия кадра"),
        category: tr("Вид"),
        keywords: ["osd", "stats", "codec", "статистика", "декодер"],
        active: settings.showTechOsd,
        icon: <CpSettingsIcon className="w-5 h-5" />,
        onExecute: () => updateSettings({ showTechOsd: !settings.showTechOsd }),
      },
      {
        id: "cinema:speed_reset",
        title: tr("Сбросить скорость воспроизведения на 1.0×"),
        subtitle: trf("Текущая скорость: {0}×", settings.playbackSpeed.toFixed(2)),
        category: tr("Плеер"),
        keywords: ["speed", "скорость", "1x", "сброс"],
        icon: <PlayIcon className="w-5 h-5" />,
        onExecute: () => handleSpeedChange(1.0),
      },
      {
        id: "cinema_settings:playback",
        title: tr("Настройки Cinema: Воспроизведение"),
        subtitle: tr("Запоминание позиции, Direct Play, аппаратное ускорение DXVA"),
        category: tr("Настройки"),
        keywords: ["settings", "playback", "dxva", "direct play", "настройки", "воспроизведение"],
        icon: <CpSettingsIcon className="w-5 h-5" />,
        onExecute: () => openCinemaSettingsTab("playback"),
      },
      {
        id: "cinema_settings:audio",
        title: tr("Настройки Cinema: Звук и эффекты"),
        subtitle: tr("Параметры громкости, эквалайзера и усиления диалогов"),
        category: tr("Настройки"),
        keywords: ["settings", "audio", "звук", "настройки"],
        icon: <HeadphonesIcon className="w-5 h-5" />,
        onExecute: () => openCinemaSettingsTab("audio"),
      },
      {
        id: "cinema_settings:subtitles",
        title: tr("Настройки Cinema: Субтитры"),
        subtitle: tr("Шрифт, размер и внешний вид субтитров"),
        category: tr("Настройки"),
        keywords: ["settings", "subtitles", "субтитры"],
        icon: <CpSubtitlesIcon className="w-5 h-5" />,
        onExecute: () => openCinemaSettingsTab("subtitles"),
      },
      {
        id: "cinema_settings:screenshots",
        title: tr("Настройки Cinema: Скриншоты"),
        subtitle: tr("Формат изображений и каталог сохранения скриншотов"),
        category: tr("Настройки"),
        keywords: ["settings", "screenshots", "скриншоты"],
        icon: <CpCameraIcon className="w-5 h-5" />,
        onExecute: () => openCinemaSettingsTab("screenshots"),
      },
      {
        id: "cinema_settings:showcase",
        title: tr("Настройки Cinema: Витрина и папки"),
        subtitle: tr("Отслеживаемые папки видео и исключения расширений"),
        category: tr("Настройки"),
        keywords: ["settings", "showcase", "folders", "папки", "витрина"],
        icon: <FolderOpenIcon className="w-5 h-5" />,
        onExecute: () => openCinemaSettingsTab("showcase"),
      },
      {
        id: "cinema_settings:storage",
        title: tr("Настройки Cinema: Кэш и память"),
        subtitle: tr("Бюджет перекодирования, миниатюры и статистика кэша"),
        category: tr("Настройки"),
        keywords: ["settings", "cache", "storage", "кэш", "память"],
        icon: <CpDatabaseIcon className="w-5 h-5" />,
        onExecute: () => openCinemaSettingsTab("storage"),
      },
      {
        id: "cinema_settings:hotkeys",
        title: tr("Настройки Cinema: Горячие клавиши"),
        subtitle: tr("Переназначение клавиш управления видеоплеером"),
        category: tr("Настройки"),
        keywords: ["settings", "hotkeys", "keys", "клавиши"],
        icon: <CpSettingsIcon className="w-5 h-5" />,
        onExecute: () => openCinemaSettingsTab("hotkeys"),
      },
      {
        id: "cinema_settings:appearance",
        title: tr("Настройки Cinema: Оформление и трей"),
        subtitle: tr("Тема окна Cinema, многооконность и отдельный значок трея"),
        category: tr("Настройки"),
        keywords: ["settings", "appearance", "tray", "оформление", "тема", "трей"],
        icon: <CpSettingsIcon className="w-5 h-5" />,
        onExecute: () => openCinemaSettingsTab("appearance"),
      },
      {
        id: "cinema_theme:inherit",
        title: tr("Тема Cinema: Как в Студии"),
        subtitle: tr("Автоматически синхронизировать цветовую тему с Wavedrift Studio"),
        category: tr("Тема"),
        keywords: ["theme", "sync", "studio", "тема", "студия"],
        active: Boolean(settings.inheritStudioTheme),
        icon: <RefreshIcon className="w-5 h-5" />,
        onExecute: () => {
          updateSettings({ appTheme: "inherit", inheritStudioTheme: true });
          showToast(tr("Тема синхронизирована со Студией"));
        },
      },
      ...buildThemeCommandItems(
        settings.inheritStudioTheme ? "" : resolveVideoTheme(settings),
        (themeKey) => {
          updateSettings({ appTheme: themeKey, inheritStudioTheme: false });
        },
      ),
      ...buildLanguageCommandItems((lang) => {
        setAppLanguage(lang);
      }),
    ];
    return items;
  }, [
    isPlaying,
    currentItem,
    isFullscreen,
    isPiP,
    isShowcaseFullscreen,
    settings,
    activeDrawer,
    handlePlayPause,
    handleNextTrack,
    handlePrevTrack,
    handleToggleFullscreen,
    handleTogglePiP,
    setShowcaseFullscreen,
    updateSettings,
    showToast,
    handleOpenFiles,
    handleOpenFolder,
    rescanFolders,
    handleNewWindow,
    handleOpenConverter,
    handleCaptureScreenshot,
    handleCopyScreenshot,
    handleOpenScreenshotsFolder,
    handleToggleMute,
    handleLoadExternalSubtitle,
    handleSpeedChange,
    openCinemaSettingsTab,
    appLang,
  ]);

  return (
    <div
      ref={containerRef}
      onMouseMove={handleMouseMove}
      onContextMenu={(e) => e.preventDefault()}
      className="relative w-screen h-screen bg-[var(--bg)] overflow-hidden select-none font-sans text-[var(--text)] flex flex-col"
      style={{ cursor: controlsVisible || activeDrawer !== "none" ? "default" : "none" }}
    >
      {/* Hidden GPU-sharpen filter defs (see getVideoStyle/sharpenLevel) —
          classic unsharp-mask 3x3 convolution kernels, graduated by
          strength. `edgeMode="duplicate"` avoids a dark fringe at the
          frame border that the convolution's default zero-padding would
          otherwise produce; `preserveAlpha` leaves the (opaque) video
          alpha channel untouched. Rendering is entirely GPU-side, same
          compositing path as any other CSS `filter` — no canvas/WebGL,
          no per-frame JS work. */}
      <svg width="0" height="0" style={{ position: "absolute" }} aria-hidden="true">
        <defs>
          <filter id="cinema-sharpen-low" x="-10%" y="-10%" width="120%" height="120%">
            <feConvolveMatrix
              order="3"
              kernelMatrix="-0.01 -0.04 -0.01 -0.04 1.20 -0.04 -0.01 -0.04 -0.01"
              divisor="1"
              bias="0"
              edgeMode="duplicate"
              preserveAlpha="true"
            />
          </filter>
          <filter id="cinema-sharpen-medium" x="-10%" y="-10%" width="120%" height="120%">
            <feConvolveMatrix
              order="3"
              kernelMatrix="-0.02 -0.07 -0.02 -0.07 1.36 -0.07 -0.02 -0.07 -0.02"
              divisor="1"
              bias="0"
              edgeMode="duplicate"
              preserveAlpha="true"
            />
          </filter>
          <filter id="cinema-sharpen-high" x="-10%" y="-10%" width="120%" height="120%">
            <feConvolveMatrix
              order="3"
              kernelMatrix="-0.03 -0.12 -0.03 -0.12 1.60 -0.12 -0.03 -0.12 -0.03"
              divisor="1"
              bias="0"
              edgeMode="duplicate"
              preserveAlpha="true"
            />
          </filter>
        </defs>
      </svg>

      {/* Studio-style Custom Window TitleBar (hidden in native fullscreen) */}
      {!isFullscreen && (
        <VideoTitleBar
          settings={settings}
          onUpdateSettings={updateSettings}
          onOpenEqualizer={() =>
            setActiveDrawer((prev) => (prev === "equalizer" ? "none" : "equalizer"))
          }
          onOpenCommandPalette={() => setCommandPaletteOpen(true)}
          onShowToast={showToast}
        />
      )}

      {/* Main Cinema Workspace Row (Viewport + Docked Showcase/Playlist) */}
      <div className="relative flex-1 min-h-0 w-full flex flex-row overflow-hidden">
        {/* Left Main Viewport (Video, Overlays & HUD) */}
        <div className="@container relative flex-1 h-full min-w-0 flex flex-col items-center justify-center overflow-hidden bg-black">
        {/* Video Surface (Slot A & Slot B) */}
        <div
          ref={videoWrapRef}
          className="relative w-full h-full flex items-center justify-center overflow-hidden"
          onDoubleClick={handleToggleFullscreen}
          onClick={handlePlayPause}
          onContextMenu={handleViewportContextMenu}
        >
          <video
            ref={videoRefA}
            onTimeUpdate={handleTimeUpdate}
            onDurationChange={(e) => {
              if (activeSlotRef.current === "A") setDuration(e.currentTarget.duration || 0);
            }}
            onLoadedMetadata={(e) => {
              if (activeSlotRef.current === "A") setDuration(e.currentTarget.duration || 0);
            }}
            onError={handleVideoError}
            onPlay={async () => {
              if (activeSlotRef.current === "A") {
                setIsPlaying(true);
                if (
                  (isShowcaseFullscreen || isPiP || pendingPiPRef.current) &&
                  document.pictureInPictureElement !== videoRefA.current
                ) {
                  try {
                    await videoRefA.current?.requestPictureInPicture().catch(() => {});
                  } catch {}
                }
              }
            }}
            onPause={() => {
              if (activeSlotRef.current === "A") setIsPlaying(false);
            }}
            onEnded={() => {
              handleNextTrack();
            }}
            className={`absolute transition-opacity duration-300 ${
              activeSlot === "A" ? "opacity-100 z-10 visible" : "opacity-0 pointer-events-none z-0 invisible"
            }`}
            style={{ ...getVideoStyle(), willChange: "transform", transform: "translateZ(0)" }}
            playsInline
            muted={settings.muted || settings.volume === 0}
            crossOrigin="anonymous"
          />

          <video
            ref={videoRefB}
            onTimeUpdate={handleTimeUpdate}
            onDurationChange={(e) => {
              if (activeSlotRef.current === "B") setDuration(e.currentTarget.duration || 0);
            }}
            onLoadedMetadata={(e) => {
              if (activeSlotRef.current === "B") setDuration(e.currentTarget.duration || 0);
            }}
            onError={handleVideoError}
            onPlay={async () => {
              if (activeSlotRef.current === "B") {
                setIsPlaying(true);
                if (
                  (isShowcaseFullscreen || isPiP || pendingPiPRef.current) &&
                  document.pictureInPictureElement !== videoRefB.current
                ) {
                  try {
                    await videoRefB.current?.requestPictureInPicture().catch(() => {});
                  } catch {}
                }
              }
            }}
            onPause={() => {
              if (activeSlotRef.current === "B") setIsPlaying(false);
            }}
            onEnded={() => {
              handleNextTrack();
            }}
            className={`absolute transition-opacity duration-300 ${
              activeSlot === "B" ? "opacity-100 z-10 visible" : "opacity-0 pointer-events-none z-0 invisible"
            }`}
            style={{ ...getVideoStyle(), willChange: "transform", transform: "translateZ(0)" }}
            playsInline
            muted={settings.muted || settings.volume === 0}
            crossOrigin="anonymous"
          />

          {/* Empty placeholder */}
          {queue.length === 0 && (
            <div className="flex flex-col items-center justify-center gap-4 text-[var(--text-dim)] z-10 p-5 sm:p-8 text-center max-w-md max-h-full overflow-y-auto">
              <div className="hidden @[360px]:flex w-20 h-20 sm:w-24 sm:h-24 rounded-3xl bg-[var(--panel)] border-0 items-center justify-center text-[var(--accent)] shadow-2xl flex-none">
                <CinemaIcon size={48} className="w-10 h-10 sm:w-12 sm:h-12" variant="clapper" />
              </div>
              <div>
                <h2 className="text-2xl font-bold text-white tracking-tight">Wavedrift Cinema</h2>
                <p className="text-[13.5px] text-[var(--text-dim)] mt-2 leading-relaxed">
                  {tr("Перетащите видеофайл сюда, откройте витрину (")}<kbd className="px-2 py-0.5 rounded-lg bg-white/10 font-mono text-[12.5px] text-white border-0 shadow-sm">F8</kbd>{tr(") или выберите файл на диске")}
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-3.5 pt-2">
                <button
                  onClick={handleOpenFiles}
                  className="px-6 py-3 rounded-2xl bg-[var(--accent)] hover:brightness-110 active:scale-95 text-[#0b0f19] text-[14px] font-bold shadow-xl transition-all flex items-center gap-2.5 cursor-pointer border-0"
                >
                  <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
                  </svg>
                  <span>{tr("Открыть видео...")}</span>
                </button>
                <button
                  onClick={() => setShowcaseFullscreen(true)}
                  className="px-5 py-3 rounded-2xl bg-white/[0.08] hover:bg-white/[0.14] text-white text-[14px] font-semibold shadow-xl transition-all flex items-center gap-2.5 border-0 cursor-pointer"
                  title={tr("Витрина видео (F8)")}
                >
                  <svg className="w-5 h-5 text-[var(--accent)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3" y="3" width="7" height="7"/>
                    <rect x="14" y="3" width="7" height="7"/>
                    <rect x="14" y="14" width="7" height="7"/>
                    <rect x="3" y="14" width="7" height="7"/>
                  </svg>
                  <span>{tr("Витрина видео (F8)")}</span>
                </button>
                <button
                  onClick={() => setActiveDrawer("settings")}
                  className="px-5 py-3 rounded-2xl bg-white/[0.08] hover:bg-white/[0.14] text-white text-[14px] font-semibold shadow-xl transition-all flex items-center gap-2.5 border-0 cursor-pointer"
                  title={tr("Открыть настройки Cinema (F12)")}
                >
                  <svg className="w-5 h-5 text-[var(--accent)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="12" r="3" />
                    <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
                  </svg>
                  <span>{tr("Настройки (F12)")}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Subtitles Overlay */}
        <SubtitleOverlay activeCues={activeCues} settings={settings} />

        {/* Technical OSD — compact codec/decode-path/frame-health panel,
            matches the "show technical OSD" convention in mature players
            (toggle: "I"). */}
        {settings.showTechOsd && currentItem && (
          <div className="absolute top-4 left-4 z-40 bg-[var(--bg-canvas)]/90 border-0 rounded-2xl px-4 py-3 shadow-2xl backdrop-blur-2xl pointer-events-none font-mono text-[12.5px] leading-relaxed text-[var(--text-secondary)] max-w-[380px]">
            <div className="text-[var(--text)] font-semibold truncate mb-1">{fileBaseName(currentItem.path)}</div>
            {mediaInfo?.probe_ok && (
              <>
                <div>
                  {tr("Кодек:")} <span className="text-[var(--accent)]">{mediaInfo.video_codec?.toUpperCase()}</span>
                  {mediaInfo.video_profile ? ` (${mediaInfo.video_profile})` : ""} {mediaInfo.pix_fmt}
                </div>
                <div>
                  {tr("Разрешение:")} <span className="text-[var(--accent)]">{mediaInfo.width}x{mediaInfo.height}</span>
                  {mediaInfo.fps > 0 ? ` @ ${mediaInfo.fps}fps` : ""}
                </div>
                <div>
                  {tr("Аудио:")} <span className="text-[var(--accent)]">{mediaInfo.audio_codec?.toUpperCase()}</span> {mediaInfo.audio_channel_layout}
                </div>
              </>
            )}
            <div>
              {tr("Запрошенный декод:")} <span className="text-[var(--accent)]">{settings.hardwareAcceleration !== false ? "HW (D3D11/DXVA)" : "SW"}</span>
              {" · "}
              <span className="text-[var(--accent)]">{settings.forceDirectPlay ? "Direct Play" : tr("Авто (ремукс/транскод при необходимости)")}</span>
            </div>
            {techOsdStats && (
              <div>
                {tr("Кадры:")} {techOsdStats.total} {tr("всего, потеряно")}{" "}
                <span className={techOsdStats.dropped > 0 ? "text-amber-400" : "text-[var(--accent)]"}>
                  {techOsdStats.dropped}
                  {techOsdStats.total > 0 ? ` (${((techOsdStats.dropped / techOsdStats.total) * 100).toFixed(1)}%)` : ""}
                </span>
              </div>
            )}
            <div className="text-[12.5px] mt-1.5 pt-1.5 border-0 bg-white/[0.04] rounded-lg p-2 space-y-0.5">
              <div>
                NVIDIA RTX VSR: {settings.sharpenLevel && settings.sharpenLevel !== "off" ? (
                  <span className="text-amber-400 font-semibold">{tr("заблокирован CSS-фильтром резкости (выберите «Выкл»)")}</span>
                ) : (
                  <span className="text-[var(--accent)] font-semibold">{tr("DirectComposition активен")}</span>
                )}
              </div>
              <div className="text-zinc-300 text-[12.5px] leading-tight">
                {tr("VSR масштабирует видео аппаратным D3D11 при фокусе окна. При паузе или Alt+Tab драйвер NVIDIA рапортует «Неактивно».")}
              </div>
            </div>
          </div>
        )}

        {/* Status Toast */}
        {toastMessage && (
          <div className="absolute top-16 left-1/2 -translate-x-1/2 bg-[var(--panel-2)]/95 border-0 text-[var(--cyan)] text-[12.5px] px-4 py-2 rounded-full shadow-2xl z-40 pointer-events-none animate-in fade-in zoom-in-95 duration-150 font-medium flex items-center gap-2 backdrop-blur-md">
            <span className="w-2 h-2 rounded-full bg-[var(--cyan)] shadow-[0_0_8px_var(--cyan)] animate-pulse" />
            <span>{toastMessage}</span>
          </div>
        )}

        {/* AUTO (ffmpeg processing) warning — explicit confirm before
            turning it on, not just a toast after the fact. Disk writes and
            storage use are an easy-to-miss cost of this switch. */}
        <ModalShell
          isOpen={showAutoWarning}
          onClose={() => setShowAutoWarning(false)}
          size="compact"
          zIndexClass="z-[620]"
          className="!w-[min(560px,92vw)]"
          icon={<AlertTriangleIcon className="h-5 w-5 text-amber-400" />}
          title={tr("Внимание: включаете обработку ffmpeg")}
          footer={
            <div className="flex w-full items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => setShowAutoWarning(false)}
                className="py-2 px-4 bg-white/10 hover:bg-white/15 text-white rounded-xl font-semibold text-[12.5px] transition-colors border-0 shadow-sm cursor-pointer"
              >
                {tr("Отмена")}
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowAutoWarning(false);
                  updateSettings({ forceDirectPlay: false });
                  showToast(tr("AUTO: ffmpeg-обработка разрешена — ремукс/транскод при необходимости"));
                }}
                className="py-2 px-5 bg-amber-400 hover:brightness-110 text-black rounded-xl font-bold text-[13px] transition-all shadow-md border-0 cursor-pointer"
              >
                {tr("Понял, включить")}
              </button>
            </div>
          }
        >
          <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
            {tr("В режиме AUTO несовместимые видео перекодируются/ремуксируются через ffmpeg в фоне — это пишет файлы на диск (папка кэша Cinema) и занимает место, иногда заметное (сотни МБ на файл). На медленном диске (HDD) это может ощущаться дольше, чем хотелось бы.")}
          </p>
        </ModalShell>

        {/* HUD Controls Overlay */}
        <VideoControlsOverlay
          visible={controlsVisible || !isPlaying || activeDrawer !== "none"}
          isPlaying={isPlaying}
          currentTime={currentTime}
          duration={mediaInfo?.duration_secs && mediaInfo.duration_secs > duration ? mediaInfo.duration_secs : duration}
          bufferedRanges={bufferedRanges}
          transcodeProgress={transcodeProgress}
          transcodeIsReencode={Boolean(mediaInfo?.needs_transcode)}
          title={currentItem ? currentItem.title : "Wavedrift Cinema"}
          queueInfo={{ index: currentIndex, total: queue.length }}
          mediaInfo={currentItem ? mediaInfo : null}
          audioTracks={mediaInfo?.audio_tracks || []}
          selectedAudioTrack={selectedAudioTrack}
          onSelectAudioTrack={handleSelectAudioTrack}
          onOpenConverter={() => setIsConverterOpen(true)}
          onPlayPause={handlePlayPause}
          onPrevTrack={handlePrevTrack}
          onNextTrack={handleNextTrack}
          onSeek={handleSeek}
          onStepFrame={handleStepFrame}
          onSkip={handleSkip}
          volume={settings.volume}
          muted={settings.muted}
          onVolumeChange={handleVolumeChange}
          onToggleMute={handleToggleMute}
          playbackSpeed={settings.playbackSpeed}
          onSpeedChange={handleSpeedChange}
          aspectRatio={settings.aspectRatio}
          onAspectRatioChange={handleAspectRatioChange}
          isFullscreen={isFullscreen}
          onToggleFullscreen={handleToggleFullscreen}
          isPiP={isPiP}
          onTogglePiP={handleTogglePiP}
          isShowcaseOpen={isShowcaseFullscreen}
          onToggleShowcase={handleTogglePiP}
          alwaysOnTop={settings.alwaysOnTop}
          onToggleAlwaysOnTop={() => updateSettings({ alwaysOnTop: !settings.alwaysOnTop })}
          hardwareAcceleration={settings.hardwareAcceleration !== false}
          onToggleHardwareAcceleration={() => {
            const nextVal = settings.hardwareAcceleration === false ? true : false;
            updateSettings({ hardwareAcceleration: nextVal });
            showToast(trf("Аппаратное ускорение: {0}", nextVal ? tr("ВКЛ (GPU / DXVA)") : tr("ВЫКЛ (Программный декодер)")));
          }}
          forceDirectPlay={settings.forceDirectPlay === true}
          onToggleDirectPlay={() => {
            const switchingToDirect = !(settings.forceDirectPlay === true);
            if (switchingToDirect) {
              updateSettings({ forceDirectPlay: true });
              showToast(tr("Direct Play: ВКЛ — без ffmpeg вообще (с следующей загрузки видео)"));
            } else {
              // Turning ON ffmpeg processing has a real, easy-to-miss cost
              // (disk writes + storage use for the transcoded cache) — ask
              // first instead of just toasting about it after the fact.
              setShowAutoWarning(true);
            }
          }}
          isSidebarOpen={settings.sidebarOpen}
          onToggleSubtitlesDrawer={() =>
            setActiveDrawer(activeDrawer === "subtitles" ? "none" : "subtitles")
          }
          onToggleEqualizerDrawer={() =>
            setActiveDrawer(activeDrawer === "equalizer" ? "none" : "equalizer")
          }
          onTogglePlaylistDrawer={() =>
            updateSettings({ sidebarOpen: !settings.sidebarOpen })
          }
          onToggleSettingsDrawer={() =>
            setActiveDrawer(activeDrawer === "settings" ? "none" : "settings")
          }
          onCaptureScreenshot={handleCaptureScreenshot}
          onCopyScreenshot={handleCopyScreenshot}
          onOpenScreenshotsFolder={handleOpenScreenshotsFolder}
          onSelectScreenshotsFolder={handleSelectScreenshotsFolder}
          onOpenFiles={handleOpenFiles}
        />

        {/* Video Converter Modal */}
        <VideoConverterModal
          isOpen={isConverterOpen}
          onClose={() => {
            setIsConverterOpen(false);
            setConverterSourcePath(null);
          }}
          defaultSourcePath={converterSourcePath || currentItem?.path}
          onShowToast={showToast}
        />

        {/* Drawers */}
        <VideoSettingsDrawer
          isOpen={activeDrawer === "settings"}
          onClose={() => setActiveDrawer("none")}
          settings={settings}
          onUpdateSettings={updateSettings}
          mediaInfo={mediaInfo}
          onShowToast={showToast}
          watchedFolders={watchedFolders}
          onAddFolder={handleAddWatchedFolder}
          onRemoveFolder={handleRemoveWatchedFolder}
          onRescan={rescanFolders}
          isScanning={isScanning}
          initialTab={requestedSettingsTab}
          onInitialTabConsumed={() => setRequestedSettingsTab(null)}
        />

        <SubtitleDrawer
          isOpen={activeDrawer === "subtitles"}
          onClose={() => setActiveDrawer("none")}
          tracks={discoveredTracks}
          selectedTrackId={activeSubtitleTrackId}
          onSelectTrack={(trackId) => {
            setActiveSubtitleTrackId(trackId);
            const trk = discoveredTracks.find((t) => t.id === trackId);
            if (trk) {
              setSubtitleCues(parseSubtitles(trk.content));
              updateSettings({ subtitlesEnabled: true });
              showToast(trf("Субтитры: {0}", trk.title));
            } else {
              setSubtitleCues([]);
            }
          }}
          onLoadExternalFile={handleLoadExternalSubtitle}
          settings={settings}
          onUpdateSettings={updateSettings}
        />

        <VideoEqualizerDrawer
          isOpen={activeDrawer === "equalizer"}
          onClose={() => setActiveDrawer("none")}
          settings={settings}
          onUpdateSettings={updateSettings}
        />
      </div>

      {/* Fullscreen Showcase overlay — a sibling of the video viewport and
          the docked sidebar (not "a wider sidebar"), covering the whole
          window at a z-index above both. While it's open and a video is
          loaded, the video itself keeps playing as the fixed-corner
          mini-player rendered inside the viewport div above (same DOM
          nodes, just repositioned via CSS). */}
      {isShowcaseFullscreen && (
        <div className="absolute inset-0 z-[60] bg-[var(--panel)] flex flex-col">
          <VideoShowcase
            scannedVideos={scannedVideos}
            recentVideos={recentVideos}
            currentPlayingPath={currentItem ? currentItem.path : null}
            isPlaying={isPlaying}
            onPlayVideo={async (path) => {
              if (currentItem && currentItem.path === path) {
                handlePlayPause();
                return;
              }
              const target = settings.showcasePlayTarget || "fullscreen";
              const allPaths = scannedVideos.length > 0 ? scannedVideos.map((v) => v.path) : [path];
              if (target === "fullscreen") {
                pendingPiPRef.current = false;
                if (document.pictureInPictureElement) {
                  await document.exitPictureInPicture().catch(() => {});
                  setIsPiP(false);
                }
                setShowcaseFullscreen(false);
                handlePlayVideos(allPaths, path);
              } else {
                pendingPiPRef.current = true;
                handlePlayVideos(allPaths, path);
              }
            }}
            onPlayPiP={(path) => {
              pendingPiPRef.current = true;
              const allPaths = scannedVideos.length > 0 ? scannedVideos.map((v) => v.path) : [path];
              handlePlayVideos(allPaths, path);
            }}
            onEnqueueVideo={(path) => handleEnqueueVideos([path])}
            onOpenNewWindow={(paths) => handleNewWindow(paths)}
            onOpenConverter={handleOpenConverter}
            onShowToast={showToast}
            onRescan={() => rescanFolders()}
            isScanning={isScanning}
            filter={settings.showcaseFilter || "all"}
            onFilterChange={(f) => updateSettings({ showcaseFilter: f })}
            cardSize={settings.showcaseCardSize || "medium"}
            onCardSizeChange={(s) => updateSettings({ showcaseCardSize: s })}
            playTarget={settings.showcasePlayTarget || "fullscreen"}
            onPlayTargetChange={(target) => updateSettings({ showcasePlayTarget: target })}
            sortBy={settings.showcaseSortBy || "default"}
            sortDir={settings.showcaseSortDir || "desc"}
            onSortChange={(by, dir) => updateSettings({ showcaseSortBy: by, showcaseSortDir: dir })}
            groupByFolder={settings.showcaseGroupByFolder === true}
            onGroupByFolderChange={(v) => updateSettings({ showcaseGroupByFolder: v })}
            cardClickMode={settings.showcaseCardClickMode || "single"}
            onCardClickModeChange={(m) => updateSettings({ showcaseCardClickMode: m })}
            isFullscreenMode
            onToggleFullscreen={() => setShowcaseFullscreen(false)}
            onClose={() => setShowcaseFullscreen(false)}
          />
        </div>
      )}

      {/* Right-Side Docked Playlist & Showcase Sidebar (PotPlayer Style) */}
      <VideoPlaylistDrawer
        isOpen={settings.sidebarOpen}
        onClose={() => updateSettings({ sidebarOpen: false })}
        width={settings.sidebarWidth ? Math.max(400, settings.sidebarWidth) : 420}
        onWidthChange={(w) => updateSettings({ sidebarWidth: w })}
        activeTab={settings.sidebarTab || "playlist"}
        onTabChange={(tab) => updateSettings({ sidebarTab: tab })}
        queue={queue}
        currentIndex={currentIndex}
        isPlaying={isPlaying}
        onPlayPause={handlePlayPause}
        onSelectQueueItem={(idx) => setCurrentIndex(idx)}
        onRemoveQueueItem={(idx) => {
          setQueue((prev) => {
            const next = prev.filter((_, i) => i !== idx);
            if (next.length === 0) {
              setCurrentIndex(-1);
            } else if (idx === currentIndex) {
              const nextIdx = Math.min(idx, next.length - 1);
              setCurrentIndex(nextIdx);
            } else if (idx < currentIndex) {
              setCurrentIndex((c) => Math.max(0, c - 1));
            }
            return next;
          });
        }}
        onClearQueue={() => {
          setQueue([]);
          setCurrentIndex(-1);
        }}
        onOpenFiles={handleOpenFiles}
        onOpenFolder={handleOpenFolder}
        onShuffleQueue={handleShuffleQueue}
        onSortQueue={handleSortQueue}
        recentVideos={recentVideos}
        watchedFolders={watchedFolders}
        scannedVideos={scannedVideos}
        onAddFolder={handleAddWatchedFolder}
        onRemoveFolder={handleRemoveWatchedFolder}
        onRescanFolders={() => rescanFolders()}
        isScanningFolders={isScanning}
        onPlayVideos={handlePlayVideos}
        onPlayPiP={(path) => {
          pendingPiPRef.current = true;
          handlePlayVideos([path]);
        }}
        onEnqueueVideos={handleEnqueueVideos}
        onOpenNewWindow={(paths) => handleNewWindow(paths)}
        onOpenConverter={handleOpenConverter}
        onShowToast={showToast}
        showcaseFilter={settings.showcaseFilter || "all"}
        onShowcaseFilterChange={(f) => updateSettings({ showcaseFilter: f })}
        showcaseCardSize={settings.showcaseCardSize || "medium"}
        onShowcaseCardSizeChange={(s) => updateSettings({ showcaseCardSize: s })}
        showcasePlayTarget={settings.showcasePlayTarget || "fullscreen"}
        onShowcasePlayTargetChange={(target) => updateSettings({ showcasePlayTarget: target })}
        showcaseCardClickMode={settings.showcaseCardClickMode || "single"}
        onShowcaseCardClickModeChange={(m) => updateSettings({ showcaseCardClickMode: m })}
        showcaseSortBy={settings.showcaseSortBy || "default"}
        showcaseSortDir={settings.showcaseSortDir || "desc"}
        onShowcaseSortChange={(by, dir) => updateSettings({ showcaseSortBy: by, showcaseSortDir: dir })}
        showcaseGroupByFolder={settings.showcaseGroupByFolder === true}
        onShowcaseGroupByFolderChange={(v) => updateSettings({ showcaseGroupByFolder: v })}
        isShowcaseFullscreen={isShowcaseFullscreen}
        onToggleShowcaseFullscreen={() => setShowcaseFullscreen(!isShowcaseFullscreen)}
      />

      {/* Floating scan / thumbnail-generation progress pill — top-center,
          above everything (z-[70]), only rendered while a scan or art pass is
          in flight (scanProgress !== null). */}
      {scanProgress && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-[70] flex items-center gap-2 px-4 py-2 rounded-full bg-[var(--panel-2)]/95 border-0 shadow-2xl text-[12.5px] font-medium text-white select-none animate-in fade-in duration-150 backdrop-blur-md">
          {/* Spinner */}
          <svg className="w-3.5 h-3.5 text-[var(--cyan)] animate-spin flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12a9 9 0 1 1-6.219-8.56"/>
          </svg>
          {scanProgress.phase === "scan" ? (
            <span>
              {scanProgress.done > 0
                ? trf("Сканирование… {0} видео", scanProgress.done)
                : tr("Сканирование папок…")}
            </span>
          ) : (
            <span>
              {tr("Обложки")}{" "}
              <span className="font-mono text-[var(--accent)] tabular-nums">
                {scanProgress.done}/{scanProgress.total}
              </span>
            </span>
          )}
          <button
            onClick={() => videoApi.cancelScan().catch(() => {})}
            className="ml-1 px-2.5 py-1 rounded-lg text-[12.5px] font-semibold bg-[var(--accent)]/20 hover:bg-[var(--accent)]/35 text-[var(--accent)] transition-colors flex-none flex items-center gap-1 border-0 cursor-pointer shadow-sm"
            title={tr("Отменить")}
          >
            <CloseIcon className="w-2.5 h-2.5" />
            <span>{tr("Отмена")}</span>
          </button>
        </div>
      )}

      {/* Viewport Context Menu */}
      <MenuPortal menu={viewportMenu.menu} onClose={viewportMenu.close} />
      <CommandPalette
        isOpen={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        items={cinemaCommandItems}
        placeholder={tr("Введите команду, режим, субтитры или настройку Cinema…")}
        brandLabel="Wavedrift Cinema Engine"
      />
      {promptDialogElement}
      <AppDialogHost />
      </div>
    </div>
  );
};
