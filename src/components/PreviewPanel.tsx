import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { player } from "../api";
import type { Track } from "../types";
import { getTrackArtUrl } from "../lib/artCache";
import { LazyArt } from "./LazyArt";
import { ArtViewerModal } from "./ArtViewerModal";
import { LyricsView } from "./LyricsView";
import { tr, trf, useLanguage } from "../lib/i18n";
import { CloseIcon } from "./icons";

function MusicIcon({ className = "h-8 w-8 text-[var(--text-faint)]" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}

function MicIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" y1="19" x2="12" y2="22" />
    </svg>
  );
}

function ImageIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect width="18" height="18" x="3" y="3" rx="2" ry="2" />
      <circle cx="9" cy="9" r="2" />
      <path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" />
    </svg>
  );
}

interface Props {
  track: Track | null;
  viewMode?: "cover" | "lyrics";
  onViewModeChange?: (mode: "cover" | "lyrics") => void;
}

/** Sticky boolean latch with separate on/off thresholds (a dead zone
 * between them) instead of one shared cutoff. Prevents pulsing on edge resizes. */
function useHysteresis(value: number, onThreshold: number, offThreshold: number): boolean {
  useLanguage();
  const ref = useRef(value >= onThreshold);
  ref.current = ref.current ? value >= offThreshold : value >= onThreshold;
  return ref.current;
}

export const PreviewPanel = memo(function PreviewPanel({
  track,
  viewMode: controlledViewMode,
  onViewModeChange,
}: Props) {
  useLanguage();
  const [positionMs, setPositionMs] = useState(0);
  const [_playing, setPlaying] = useState(false);
  const [viewerOpen, setViewerOpen] = useState(false);
  const [internalViewMode, setInternalViewMode] = useState<"cover" | "lyrics">("cover");
  const viewMode = controlledViewMode !== undefined ? controlledViewMode : internalViewMode;

  const setViewMode = (modeOrFn: "cover" | "lyrics" | ((prev: "cover" | "lyrics") => "cover" | "lyrics")) => {
    const next = typeof modeOrFn === "function" ? modeOrFn(viewMode) : modeOrFn;
    setInternalViewMode(next);
    onViewModeChange?.(next);
  };
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [containerHeight, setContainerHeight] = useState(300);
  const [containerWidth, setContainerWidth] = useState(300);

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const initial = el.getBoundingClientRect();
    if (initial.height > 0) setContainerHeight(Math.round(initial.height));
    if (initial.width > 0) setContainerWidth(Math.round(initial.width));

    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const h = Math.round(entry.contentRect.height);
        const w = Math.round(entry.contentRect.width);
        if (h > 0) setContainerHeight((prev) => (prev === h ? prev : h));
        if (w > 0) setContainerWidth((prev) => (prev === w ? prev : w));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    let active = true;
    player.snapshot().then((s) => {
      if (!active) return;
      setPlaying(s.playing);
      setPositionMs(s.position_ms);
    });

    const unlistenProgress = listen<{ position_ms: number }>("player:progress", (e) => {
      if (active) setPositionMs(e.payload.position_ms);
    });
    const unlistenState = listen<string>("player:state", () => {
      if (active) {
        player.snapshot().then((s) => {
          if (active) setPlaying(s.playing);
        });
      }
    });

    return () => {
      active = false;
      unlistenProgress.then((u) => u());
      unlistenState.then((u) => u());
    };
  }, []);

  const hasCover = track && track.has_art !== false;

  // Latched thresholds via useHysteresis (prevent pulsing on edge resizes)
  const isTallEnoughForVertical = useHysteresis(containerHeight, 250, 230);
  const isWideEnoughForHorizontal = useHysteresis(containerWidth, 230, 210);
  const isWideRatio = useHysteresis(containerWidth / Math.max(1, containerHeight), 1.18, 1.05);

  const showBadgesHorizontal = useHysteresis(containerHeight, 130, 115);
  const showTopToggle = useHysteresis(containerHeight, 250, 230);
  const lyricsCompact = !useHysteresis(containerHeight, 320, 300);
  const showTrackDetails = useHysteresis(containerHeight, 130, 115);
  const showBadgesVertical = useHysteresis(containerHeight, 250, 230);

  // Adaptive layout: Side-by-Side (horizontal) when wide enough and height is constrained or landscape ratio
  const isHorizontal = isWideEnoughForHorizontal && (!isTallEnoughForVertical || isWideRatio);

  // Render the cover element: reusable for both horizontal & vertical
  const renderCoverBox = () => (
    <div
      className={`group relative overflow-hidden rounded-2xl transition-all duration-200 bg-[var(--bg-well)] select-none shadow-md hover:shadow-xl ${hasCover ? "cursor-pointer" : ""}`}
      style={{
        width: "100cqmin",
        height: "100cqmin",
        aspectRatio: "1 / 1",
        maxWidth: "100%",
        maxHeight: "100%",
      }}
      onClick={() => {
        if (hasCover) setViewerOpen(true);
      }}
      title={hasCover ? tr("Открыть обложку в полный размер") : undefined}
    >
      {track ? (
        <LazyArt
          trackId={track.id}
          artHash={track.art_hash}
          hasArt={track.has_art}
          fallbackLabel={track.album || track.title}
          format={track.codec || (track.path ? track.path.split(".").pop() : undefined)}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
        />
      ) : (
        <div className="flex h-full w-full items-center justify-center bg-[var(--bg-well)] select-none">
          <MusicIcon className="h-10 w-10 text-[var(--text-faint)]" />
        </div>
      )}

      {/* Quick Lyrics toggle button on cover hover */}
      {track && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setViewMode((prev) => (prev === "cover" ? "lyrics" : "cover"));
          }}
          title={viewMode === "cover" ? tr("Показать текст песни") : tr("Показать обложку")}
          className="absolute top-2 right-2 flex h-7 w-7 items-center justify-center rounded-lg bg-black/75 backdrop-blur-md border-0 text-white text-xs opacity-0 group-hover:opacity-100 hover:bg-[var(--accent)] hover:text-[#0b0f19] transition-all shadow-lg z-10"
        >
          {viewMode === "cover" ? <MicIcon className="h-3.5 w-3.5" /> : <ImageIcon className="h-3.5 w-3.5" />}
        </button>
      )}
    </div>
  );

  if (isHorizontal) {
    return (
      <div
        ref={containerRef}
        className="preview-panel-box h-full min-w-0 overflow-hidden select-none"
        style={{
          display: "flex",
          flexDirection: "row",
          alignItems: "center",
          gap: "10px",
          padding: "10px",
          background: "var(--bg-surface)",
        }}
      >
        {viewMode === "lyrics" ? (
          <div className="flex-1 h-full min-w-0 overflow-hidden relative rounded-2xl bg-[var(--bg-well)]">
            <LyricsView track={track} positionMs={positionMs} compact={true} />
            <button
              type="button"
              onClick={() => setViewMode("cover")}
              title={tr("Вернуться к обложке")}
              className="absolute top-1.5 right-1.5 flex h-6 w-6 items-center justify-center rounded-md bg-black/80 border-0 text-xs text-white hover:bg-[var(--accent)] hover:text-[#0b0f19] z-20 transition-colors"
            >
              <CloseIcon className="h-3 w-3" />
            </button>
          </div>
        ) : (
          <>
            {/* Cover slot */}
            <div
              className="h-full flex-none flex items-center justify-center min-w-0 overflow-hidden"
              style={{
                aspectRatio: "1 / 1",
                maxWidth: "52%",
                maxHeight: "100%",
                containerType: "size",
              }}
            >
              {renderCoverBox()}
            </div>

            {/* Info Column */}
            <div className="min-w-0 flex-1 flex flex-col justify-center gap-0.5 overflow-hidden">
              <div
                className="preview-meta-title font-bold text-[14.5px] leading-tight text-[var(--text-primary)] truncate tracking-tight"
                title={track?.title ?? undefined}
              >
                {track?.title ?? tr("Ничего не играет")}
              </div>
              <div
                className="preview-meta-artist mt-0.5 text-[13px] leading-snug text-[var(--text-secondary)] truncate flex items-center gap-1.5"
                title={track ? `${track.artist || "—"} — ${track.album || "—"}` : undefined}
              >
                <span className="font-semibold text-[var(--text-primary)] truncate">
                  {track?.artist || "—"}
                </span>
                {track?.album && (
                  <>
                    <span className="opacity-70 flex-none text-[var(--text-muted)]">•</span>
                    <span className="truncate text-zinc-300">{track.album}</span>
                  </>
                )}
              </div>
              {track?.album_artist && track.album_artist !== track.artist && (
                <div
                  className="truncate text-[13px] text-zinc-300 font-medium mt-0.5"
                  title={trf("Альбом: {0}", track.album_artist)}
                >
                  {tr("Альбом:")} {track.album_artist}
                </div>
              )}

              {track && showBadgesHorizontal && (
                <div className="preview-badges-row flex items-center flex-wrap gap-1.5 pt-1.5">
                  {track.codec && (
                    <span
                      className={`format-badge ${
                        track.codec.toLowerCase() === "flac"
                          ? "format-flac"
                          : track.codec.toLowerCase() === "opus"
                          ? "format-opus"
                          : ""
                      }`}
                    >
                      {track.codec.toUpperCase()}
                    </span>
                  )}
                  {track.sample_rate && (
                    <span
                      className={`format-badge ${
                        track.sample_rate > 48000 ? "format-hires" : ""
                      }`}
                    >
                      {(track.sample_rate / 1000).toFixed(1)} kHz
                    </span>
                  )}
                  {track.bitrate_kbps && (
                    <span className="format-badge">
                      {track.bitrate_kbps} kbps
                    </span>
                  )}
                  {track.year && (
                    <span className="format-badge">
                      {track.year}
                    </span>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {viewerOpen && hasCover && track && (
          <ArtViewerModal
            dataUrl={getTrackArtUrl(track.id, track.art_hash)}
            suggestedName={`${track.artist || "Unknown"} - ${track.album || track.title}`}
            onClose={() => setViewerOpen(false)}
          />
        )}
      </div>
    );
  }

  // Vertical layout: Natural balanced Studio layout
  return (
    <div
      ref={containerRef}
      className="preview-panel-box h-full select-none overflow-hidden"
      style={{
        display: "flex",
        flexDirection: "column",
        padding: "0 10px 8px 10px",
        gap: "4px",
      }}
    >
      {/* Top Toggle Switcher: Обложка | Текст (соосно с PlaylistTable h-[36px]) */}
      {track && showTopToggle && (
        <div className="flex flex-none items-center gap-1.5 w-full h-[36px] min-h-[36px] box-border">
          <div className="preview-toggle-tabs flex-1">
            <button
              type="button"
              onClick={() => setViewMode("cover")}
              className={`preview-toggle-btn ${
                viewMode === "cover" ? "active" : ""
              }`}
            >
              {tr("Обложка")}
            </button>
            <button
              type="button"
              onClick={() => setViewMode("lyrics")}
              className={`preview-toggle-btn ${
                viewMode === "lyrics" ? "active" : ""
              }`}
            >
              {tr("Текст")}
            </button>
          </div>
          {viewMode === "cover" && hasCover && (
            <button
              type="button"
              onClick={() => setViewerOpen(true)}
              title={tr("Открыть обложку в полный размер")}
              className="preview-expand-btn"
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="15 3 21 3 21 9" />
                <polyline points="9 21 3 21 3 15" />
                <line x1="21" y1="3" x2="14" y2="10" />
                <line x1="3" y1="21" x2="10" y2="14" />
              </svg>
            </button>
          )}
        </div>
      )}

      {/* Main Body: Either Cover Slot or Lyrics View */}
      {viewMode === "lyrics" ? (
        <div className="flex-1 min-h-[140px] min-w-0 overflow-hidden relative rounded-2xl bg-[var(--bg-well)]">
          <LyricsView track={track} positionMs={positionMs} compact={lyricsCompact} />
          {!showTopToggle && (
            <button
              type="button"
              onClick={() => setViewMode("cover")}
              title={tr("Вернуться к обложке")}
              className="absolute top-2 right-2 flex h-6 w-6 items-center justify-center rounded-md bg-black/80 border-0 text-xs text-white hover:bg-[var(--accent)] hover:text-[#0b0f19] z-20 transition-colors"
            >
              <CloseIcon className="h-3 w-3" />
            </button>
          )}
        </div>
      ) : (
        /* Cover slot: takes all remaining vertical space, centers 100cqmin square naturally */
        <div
          className="flex-1 min-h-0 min-w-0 flex items-center justify-center overflow-hidden my-auto py-0.5"
          style={{ containerType: "size" }}
        >
          {renderCoverBox()}
        </div>
      )}

      {/* Track details: 1:1 studio typography across full width */}
      {showTrackDetails && (
        <div className="w-full min-w-0 flex-none overflow-hidden pt-1 px-0.5">
          <div className="preview-meta-title" title={track?.title ?? undefined}>
            {track?.title ?? tr("Ничего не играет")}
          </div>
          <div className="preview-meta-artist mt-0.5 flex items-center gap-1.5" title={track ? `${track.artist || "—"} — ${track.album || "—"}` : undefined}>
            <span className="font-semibold text-[var(--text-primary)] truncate">
              {track?.artist || "—"}
            </span>
            {track?.album && (
              <>
                <span className="opacity-70 flex-none text-[var(--text-muted)]">•</span>
                <span className="truncate text-zinc-300">{track.album}</span>
              </>
            )}
          </div>
          {track?.album_artist && track.album_artist !== track.artist && (
            <div className="truncate text-[13px] text-zinc-300 font-medium mt-0.5" title={trf("Альбом: {0}", track.album_artist)}>
              {tr("Альбом:")} {track.album_artist}
            </div>
          )}
          {track && showBadgesVertical && viewMode !== "lyrics" && (
            <div className="preview-badges-row">
              {track.codec && (
                <span className={`format-badge ${track.codec.toLowerCase() === "flac" ? "format-flac" : track.codec.toLowerCase() === "opus" ? "format-opus" : ""}`}>
                  {track.codec.toUpperCase()}
                </span>
              )}
              {track.sample_rate && (
                <span className={`format-badge ${track.sample_rate > 48000 ? "format-hires" : ""}`}>
                  {(track.sample_rate / 1000).toFixed(1)} kHz
                </span>
              )}
              {track.bitrate_kbps && (
                <span className="format-badge">
                  {track.bitrate_kbps} kbps
                </span>
              )}
              {track.year && (
                <span className="format-badge">
                  {track.year}
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {viewerOpen && hasCover && track && (
        <ArtViewerModal
          dataUrl={getTrackArtUrl(track.id, track.art_hash)}
          suggestedName={`${track.artist || "Unknown"} - ${track.album || track.title}`}
          onClose={() => setViewerOpen(false)}
        />
      )}
    </div>
  );
});
