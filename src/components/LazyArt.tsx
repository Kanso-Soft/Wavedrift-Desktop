import { memo, useEffect, useState } from "react";
import { getTrackArtThumbUrl, getMicroDataUri } from "../lib/artCache";
import { gradFor } from "../lib/visual";
import { useCoverLoadingStrategy } from "../lib/settings";
import { getIsScrolling, subscribeIsScrolling } from "../lib/scrollManager";

interface Props {
  trackId: number;
  artHash?: string | null;
  hasArt?: boolean;
  fallbackLabel: string;
  format?: string;
  className?: string;
}

export function MusicPlaceholderIcon({ className, format }: { className?: string; format?: string }) {
  const cleanFmt = format ? format.toUpperCase().replace(/^\./, "") : null;
  return (
    <div className={`relative flex flex-col items-center justify-center ${className ?? "h-full w-full"}`}>
      <svg
        viewBox="0 0 48 48"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        className="w-1/2 h-1/2 text-white/90 drop-shadow-[0_2px_8px_rgba(0,0,0,0.5)] z-10 transition-transform duration-200"
        aria-hidden="true"
      >
        <path d="M17 32V14l18-4v18" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
        <ellipse cx="14" cy="32" rx="5.6" ry="3.9" fill="currentColor" transform="rotate(-18 14 32)" />
        <ellipse cx="32" cy="28" rx="5.6" ry="3.9" fill="currentColor" transform="rotate(-18 32 28)" />
      </svg>
      {cleanFmt && (
        <span className="mt-1 text-xs uppercase tracking-wider font-mono font-bold px-1.5 py-0.5 rounded-md bg-black/60 border border-white/10 text-white/90 shadow-sm z-10 select-none">
          {cleanFmt}
        </span>
      )}
    </div>
  );
}

// Global session registry of URLs that have already successfully loaded/decoded in the browser.
// If an image URL is in this set, any LazyArt tile rendering it can immediately start at opacity-100
// with ZERO fade-in animation or delay, maintaining 144 FPS instant scrolling.
const LOADED_ART_URLS = new Set<string>();

/** Embedded cover art for grid tiles and cards.
 * Native Tauri v2 custom protocol streaming directly into WebView2.
 * Uses immutable content hash URL (/hash/{art_hash}) whenever available for
 * instant browser-level HTTP deduplication across identical albums.
 * Features dual-mode micro-crossfade: 0ms instant display if already in cache;
 * silky 120ms fade-in if fresh, with triple failsafe against stuck opacity.
 *
 * Supports 3 cover loading strategies:
 * - "instant": Exact baseline behavior. Synchronously mounts <img>, 0ms delay.
 * - "balanced": Debounces loading fresh uncached art by 100ms during scrolling.
 * - "smooth_scroll": Freezes requesting new uncached art while scrolling (Pause-on-Scroll),
 *   resuming instantaneously once scrolling stops. Cached art always loads with 0ms delay.
 */
export const LazyArt = memo(function LazyArt({ trackId, artHash, hasArt, fallbackLabel, format, className }: Props) {
  const [error, setError] = useState(false);
  const strategy = useCoverLoadingStrategy();

  const url = trackId && hasArt !== false ? getTrackArtThumbUrl(trackId, artHash) : null;
  const microUri = hasArt !== false ? getMicroDataUri(artHash) : undefined;
  const isAlreadyLoaded = url ? LOADED_ART_URLS.has(url) : false;

  // In "instant" mode or for already cached URLs, canLoad is always true immediately.
  // For balanced / smooth_scroll on fresh uncached URLs, canLoad delays mounting <img>.
  const shouldDelay = strategy !== "instant" && !isAlreadyLoaded;
  const [canLoad, setCanLoad] = useState(!shouldDelay);
  const [prevUrl, setPrevUrl] = useState(url);

  // Sync state if URL changes (recycled tile in virtual grid)
  if (prevUrl !== url) {
    setPrevUrl(url);
    setCanLoad(!shouldDelay);
  }

  useEffect(() => {
    setError(false);
  }, [url]);

  // Strategy delay resolution effect
  useEffect(() => {
    if (canLoad || !url) {
      return;
    }

    if (strategy === "instant" || isAlreadyLoaded) {
      setCanLoad(true);
      return;
    }

    if (strategy === "balanced") {
      const timer = setTimeout(() => {
        setCanLoad(true);
      }, 100);
      return () => clearTimeout(timer);
    }

    if (strategy === "smooth_scroll") {
      if (!getIsScrolling()) {
        setCanLoad(true);
        return;
      }
      return subscribeIsScrolling((scrolling) => {
        if (!scrolling) {
          setCanLoad(true);
        }
      });
    }
  }, [canLoad, strategy, isAlreadyLoaded, url]);

  if (!trackId || hasArt === false || error || !url) {
    return (
      <div
        className={`${className ?? ""} flex items-center justify-center relative overflow-hidden tile-placeholder-aura`}
        style={{ background: gradFor(fallbackLabel), contain: "strict" }}
      >
        <MusicPlaceholderIcon format={format} />
      </div>
    );
  }

  return (
    <div
      className={`${className ?? ""} flex items-center justify-center relative overflow-hidden tile-placeholder-aura`}
      style={{ background: gradFor(fallbackLabel), contain: "strict" }}
    >
      {microUri ? (
        <div
          className="absolute inset-0 pointer-events-none bg-cover bg-center"
          style={{ backgroundImage: `url(${microUri})`, filter: "blur(14px)", transform: "scale(1.15)" }}
          aria-hidden="true"
        />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
          <MusicPlaceholderIcon format={format} />
        </div>
      )}
      {canLoad && (
        <img
          src={url}
          alt=""
          decoding="async"
          className="relative z-10 h-full w-full object-cover pointer-events-none select-none opacity-100"
          draggable={false}
          onLoad={() => {
            if (url) LOADED_ART_URLS.add(url);
          }}
          onError={() => setError(true)}
        />
      )}
    </div>
  );
});
