import { library } from "../api";

/** Session-only, in-memory cache for extracted cover art.
 * Uses a microtask batch aggregator: all tiles requesting art within
 * the current frame are batched into a single IPC query `library_track_arts_batch`.
 * This eliminates the 4-concurrent bottleneck and loads hundreds of tiles in ~5-10ms.
 */
const CAP = 5000;
const ALBUM_CAP = 500;

interface PendingRequest {
  trackId: number;
  albumKey?: string | null;
  resolve: (val: string | null) => void;
  reject: (err: any) => void;
}

const cache = new Map<number, string | null>();
const albumCache = new Map<string, string>();
const inFlight = new Map<number, Promise<string | null>>();
const pendingRequests = new Map<number, PendingRequest[]>();
let batchScheduled = false;

function scheduleBatchFlush() {
  if (batchScheduled) return;
  batchScheduled = true;
  queueMicrotask(flushBatch);
}

async function flushBatch() {
  batchScheduled = false;
  if (pendingRequests.size === 0) return;

  const currentBatch = new Map(pendingRequests);
  pendingRequests.clear();

  const allIds = Array.from(currentBatch.keys());
  // Process in chunks of 30 to avoid overly large IPC JSON payloads (keeps each payload < 7MB)
  // and process chunks concurrently with Promise.all for fast progressive rendering.
  const CHUNK_SIZE = 30;
  const chunkPromises: Promise<void>[] = [];

  for (let i = 0; i < allIds.length; i += CHUNK_SIZE) {
    const chunkIds = allIds.slice(i, i + CHUNK_SIZE);
    chunkPromises.push(
      (async () => {
        try {
          const results = await library.trackArtsBatch(chunkIds);
          for (const id of chunkIds) {
            const art = results[id] ?? null;
            cache.set(id, art);

            const reqs = currentBatch.get(id);
            if (reqs) {
              for (const req of reqs) {
                if (art && req.albumKey) {
                  albumCache.set(req.albumKey, art);
                  if (albumCache.size > ALBUM_CAP) {
                    const oldest = albumCache.keys().next().value;
                    if (oldest !== undefined) albumCache.delete(oldest);
                  }
                }
                req.resolve(art);
              }
            }
          }
        } catch (err) {
          console.error("Failed to fetch art batch:", err);
          for (const id of chunkIds) {
            const reqs = currentBatch.get(id);
            if (reqs) {
              for (const req of reqs) req.resolve(null);
            }
          }
        } finally {
          for (const id of chunkIds) {
            inFlight.delete(id);
          }
        }
      })(),
    );
  }

  await Promise.all(chunkPromises);

  // Enforce memory CAP
  if (cache.size > CAP) {
    const overflow = cache.size - CAP;
    const iter = cache.keys();
    for (let i = 0; i < overflow; i++) {
      const k = iter.next().value;
      if (k !== undefined) cache.delete(k);
      else break;
    }
  }
}

export function getAlbumKey(album?: string | null, artist?: string | null): string | null {
  if (!album || album === "Без альбома") return null;
  const a = album.trim().toLowerCase();
  const ar = (artist || "").trim().toLowerCase();
  return `${ar}::${a}`;
}

let artEpoch = 1;
export function getArtEpoch(): number {
  return artEpoch;
}
export function bumpArtEpoch(): void {
  artEpoch++;
}

export function getTrackArtUrl(trackId: number, artHash?: string | null): string {
  if (artHash && artHash.trim().length > 0) {
    return `http://art.localhost/hash/${encodeURIComponent(artHash.trim())}`;
  }
  return `http://art.localhost/track/${trackId}?v=${artEpoch}`;
}

/** Same content, served at ~256px instead of the (often 800-3000px)
 * original — what grid tiles (LazyArt) actually request. Falls back to the
 * full-resolution image server-side if a thumbnail hasn't been generated
 * yet, so this is always safe to use; see the `art://` protocol handler's
 * `?s=thumb` handling in `commands/library.rs`. */
export function getTrackArtThumbUrl(trackId: number, artHash?: string | null): string {
  const base = getTrackArtUrl(trackId, artHash);
  return base.includes("?") ? `${base}&s=thumb` : `${base}?s=thumb`;
}

// --- Micro-placeholder map -------------------------------------------------
// Every distinct cover's ~24px blurred derivative, fetched once at startup
// as a single small IPC call (measured well under 1MB total for this app's
// real library) and kept as a plain in-memory map for the life of the
// session. Lets a grid tile show the real cover's blurred colors the
// instant it mounts, before the actual thumbnail has even been requested —
// the only thing that can hide pop-in on a scrollbar-drag jump of hundreds
// of rows, since no prefetch distance can cover a jump like that.
let microMap: Map<string, string> | null = null;
let microMapLoading: Promise<void> | null = null;

export function ensureMicroMapLoaded(): void {
  if (microMap || microMapLoading || typeof window === "undefined") return;
  microMapLoading = library
    .artMicroMap()
    .then((m) => {
      microMap = new Map(Object.entries(m));
    })
    .catch((err) => {
      console.error("Failed to load art micro-map:", err);
      microMap = new Map();
    });
}

export function getMicroDataUri(artHash?: string | null): string | undefined {
  if (!artHash) return undefined;
  return microMap?.get(artHash);
}

// Kick off the one-shot fetch as soon as this module is first imported
// (LazyArt/ShowcaseView/FacetColumn all import from here well before the
// grid itself mounts) rather than requiring every call site to remember to
// trigger it.
ensureMicroMapLoaded();

const prewarmedUrls = new Set<string>();
const pendingPrewarmUrls = new Set<string>();
let prewarmScheduled = false;

function drainPrewarmQueue(): void {
  if (pendingPrewarmUrls.size === 0) {
    prewarmScheduled = false;
    return;
  }
  prewarmScheduled = true;
  const schedule =
    typeof (window as any).requestIdleCallback === "function"
      ? (cb: () => void) => (window as any).requestIdleCallback(cb, { timeout: 2000 })
      : (cb: () => void) => setTimeout(cb, 0);

  schedule(() => {
    // Batch of 30 per idle slice — at thumbnail size (~10-15KB, not the
    // original's ~2.8MB decoded) this is cheap enough that it no longer
    // needs to wait for scrolling to stop; see the doc comment below on
    // why waiting was actively counterproductive.
    const batch = Array.from(pendingPrewarmUrls).slice(0, 30);
    for (const u of batch) {
      pendingPrewarmUrls.delete(u);
      if (prewarmedUrls.has(u)) continue;
      prewarmedUrls.add(u);
      const img = new Image();
      img.src = u;
      if (typeof img.decode === "function") {
        img.decode().catch(() => {});
      }
    }
    if (pendingPrewarmUrls.size > 0) {
      drainPrewarmQueue();
    } else {
      prewarmScheduled = false;
    }
  });
}

/** Pre-warms cover art into Chromium's HTTP cache during idle slices.
 * Used to wait for a 120ms trailing debounce that reset on every call —
 * but the virtualizer's `rangeChanged` (this function's only caller) fires
 * on every scroll frame, so that timer never actually fired *while
 * scrolling was happening*: zero prefetch ran until the user stopped, which
 * is backwards (that's exactly when pop-in on a fast scroll needs the
 * runway most). That trade made sense when each image was a ~2.8MB decode;
 * now that grid tiles request ~256px thumbnails (~10-15KB), scheduling
 * immediately via `requestIdleCallback` — which already yields to layout/
 * paint and caps work to small batches — is cheap enough to run during a
 * scroll without costing frames.
 */
export function prewarmArtUrls(urls: (string | null | undefined)[]): void {
  if (typeof window === "undefined") return;
  let hasNew = false;
  for (const u of urls) {
    if (u && !prewarmedUrls.has(u) && !pendingPrewarmUrls.has(u)) {
      pendingPrewarmUrls.add(u);
      hasNew = true;
    }
  }
  if (!hasNew || prewarmScheduled) return;
  drainPrewarmQueue();
}

export function prewarmItemsArt(
  items: Array<{
    id?: number;
    sample_track_id?: number;
    sampleTrackId?: number;
    art_hash?: string | null;
    artHash?: string | null;
    has_art?: boolean;
    hasArt?: boolean;
  }>,
): void {
  if (!items || items.length === 0) return;
  const urls: string[] = [];
  for (const it of items) {
    const has = it.hasArt ?? it.has_art;
    if (has === false) continue;
    const trackId = it.id ?? it.sampleTrackId ?? it.sample_track_id;
    if (!trackId) continue;
    const hash = it.artHash ?? it.art_hash;
    // Thumb, not full-res: this is what LazyArt's <img> actually requests
    // for a grid tile — prewarming the full-resolution URL instead would
    // warm a cache entry nothing ever reads.
    urls.push(getTrackArtThumbUrl(trackId, hash));
  }
  prewarmArtUrls(urls);
}

export function clearArtCacheAll() {
  bumpArtEpoch();
  cache.clear();
  albumCache.clear();
  inFlight.clear();
  prewarmedUrls.clear();
  microMap = null;
  microMapLoading = null;
  for (const reqs of pendingRequests.values()) {
    for (const req of reqs) req.resolve(null);
  }
  pendingRequests.clear();
  ensureMicroMapLoaded();
}

export function clearArtCacheIds(ids: number[]) {
  bumpArtEpoch();
  for (const id of ids) {
    cache.delete(id);
    inFlight.delete(id);
    const reqs = pendingRequests.get(id);
    if (reqs) {
      for (const req of reqs) req.resolve(null);
      pendingRequests.delete(id);
    }
  }
}

export function peekTrackArt(trackId: number, albumKey?: string | null): string | null | undefined {
  if (cache.has(trackId)) {
    return cache.get(trackId);
  }
  if (albumKey && albumCache.has(albumKey)) {
    const art = albumCache.get(albumKey)!;
    albumCache.delete(albumKey);
    albumCache.set(albumKey, art);
    cache.set(trackId, art);
    return art;
  }
  return undefined;
}

export async function preloadTrackArts(trackIds: number[]): Promise<void> {
  const missing = trackIds.filter((id) => id && !cache.has(id) && !inFlight.has(id));
  if (missing.length === 0) return;
  await Promise.all(missing.map((id) => getTrackArt(id)));
}

export async function getTrackArt(
  trackId: number,
  albumKey?: string | null,
  highPriority = false,
): Promise<string | null> {
  if (cache.has(trackId)) {
    const v = cache.get(trackId)!;
    // touch: move to the end so it counts as recently used
    cache.delete(trackId);
    cache.set(trackId, v);
    return v;
  }
  if (albumKey && albumCache.has(albumKey)) {
    const art = albumCache.get(albumKey)!;
    albumCache.delete(albumKey);
    albumCache.set(albumKey, art);
    cache.set(trackId, art);
    return art;
  }
  if (inFlight.has(trackId)) {
    return inFlight.get(trackId)!;
  }

  // High priority requests (e.g. PreviewPanel for currently playing / selected track)
  // execute immediately without batching delay
  if (highPriority) {
    const fetcher = async () => {
      try {
        const art = await library.trackArt(trackId);
        cache.set(trackId, art);
        if (art && albumKey) {
          albumCache.set(albumKey, art);
        }
        return art;
      } finally {
        inFlight.delete(trackId);
      }
    };
    const promise = fetcher();
    inFlight.set(trackId, promise);
    return promise;
  }

  const promise = new Promise<string | null>((resolve, reject) => {
    let reqs = pendingRequests.get(trackId);
    if (!reqs) {
      reqs = [];
      pendingRequests.set(trackId, reqs);
    }
    reqs.push({ trackId, albumKey, resolve, reject });
    scheduleBatchFlush();
  });

  inFlight.set(trackId, promise);
  return promise;
}
