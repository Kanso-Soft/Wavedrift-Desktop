import {
  storageApi,
  type FavoriteAlbumInput,
  type FavoriteTrackInput,
  type StoredPlaylistDto,
} from "../api";

const LEGACY_JUNK_KEYS = new Set<string>([
  "wavedrift.colsConfig.v1",
  "wavedrift.colsConfig.v2",
  "wavedrift.colsConfig.v3",
  "wavedrift.colsConfig.v4",
  "wavedrift.colsConfig.v5",
  "wavedrift.cols.v1",
  "wavedrift_facet_tile_size",
  "wavedrift_facet_tile_size_v2",
]);

function isLegacyJunkKey(key: string): boolean {
  if (LEGACY_JUNK_KEYS.has(key)) return true;
  if (/^wavedrift\.plCols\.v([1-9]|1[01])$/.test(key)) return true;
  if (/^wavedrift\.plCols\.visible\.v[1-5]$/.test(key)) return true;
  if (/^wavedrift_facet_tile_size_v2_/.test(key)) return true;
  return false;
}

function isDurableKey(key: string): boolean {
  if (!key || isLegacyJunkKey(key)) return false;
  return key.startsWith("wavedrift.") || key.startsWith("wavedrift_");
}

function hasTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__)
  );
}

const memCache = new Map<string, string>();
const pendingUpserts = new Map<string, string>();
const pendingRemoves = new Set<string>();
let flushTimer: number | null = null;
let hydrated = false;

function scheduleFlush(): void {
  if (!hasTauriRuntime() || typeof window === "undefined") return;
  if (flushTimer !== null) return;
  flushTimer = window.setTimeout(() => {
    flushTimer = null;
    void flushPending();
  }, 120);
}

export async function flushPendingStorage(): Promise<void> {
  await flushPending();
}

async function flushPending(): Promise<void> {
  if (!hasTauriRuntime()) return;
  if (flushTimer !== null && typeof window !== "undefined") {
    window.clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (pendingUpserts.size === 0 && pendingRemoves.size === 0) return;

  const entries: Record<string, string> = {};
  for (const [k, v] of pendingUpserts.entries()) {
    entries[k] = v;
  }
  const removeKeys = Array.from(pendingRemoves);
  pendingUpserts.clear();
  pendingRemoves.clear();

  try {
    await storageApi.setBatch(entries, removeKeys);
  } catch {
    // Re-queue on transient failure so data isn't lost on the next write
    for (const [k, v] of Object.entries(entries)) {
      if (!pendingRemoves.has(k) && !pendingUpserts.has(k)) {
        pendingUpserts.set(k, v);
      }
    }
    for (const k of removeKeys) {
      if (!pendingUpserts.has(k)) {
        pendingRemoves.add(k);
      }
    }
  }
}

if (typeof window !== "undefined") {
  window.addEventListener("pagehide", () => {
    void flushPending();
  });
}

function safeParseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function hydrateAppStorage(): Promise<void> {
  if (hydrated) return;
  hydrated = true;

  // Warm memCache from current localStorage immediately
  if (typeof localStorage !== "undefined") {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (isLegacyJunkKey(k)) continue;
        const val = localStorage.getItem(k);
        if (val !== null) memCache.set(k, val);
      }
    } catch {
      /* ignore */
    }
  }

  if (!hasTauriRuntime()) return;

  try {
    const boot = await Promise.race([
      storageApi.bootstrap(),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), 600)),
    ]);
    if (!boot) return;

    const toMigrateKv: Record<string, string> = {};
    const dbKeys = new Set(Object.keys(boot.kv));

    // 1. Hydrate KV from SQLite into memCache + localStorage
    for (const [k, v] of Object.entries(boot.kv)) {
      if (isLegacyJunkKey(k)) continue;
      memCache.set(k, v);
      try {
        localStorage.setItem(k, v);
      } catch {
        /* ignore */
      }
    }

    // 2. Migrate any durable keys present in localStorage but absent in SQLite,
    //    and prune dead migration junk keys from localStorage.
    if (typeof localStorage !== "undefined") {
      const deadKeys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k) continue;
        if (isLegacyJunkKey(k)) {
          deadKeys.push(k);
          continue;
        }
        if (
          isDurableKey(k) &&
          k !== "wavedrift.playlists.v3" &&
          k !== "wavedrift.favorites.v1" &&
          !dbKeys.has(k)
        ) {
          const v = localStorage.getItem(k);
          if (v !== null) {
            toMigrateKv[k] = v;
          }
        }
      }
      for (const dk of deadKeys) {
        try {
          localStorage.removeItem(dk);
        } catch {
          /* ignore */
        }
      }
    }

    // 3. Relational Playlists hydration / silent one-time migration
    if (boot.playlists.length > 0) {
      const serialized = JSON.stringify(
        boot.playlists.map((p) => ({
          id: p.id,
          name: p.name,
          trackIds: p.trackIds,
          trackPaths: p.trackPaths,
        }))
      );
      memCache.set("wavedrift.playlists.v3", serialized);
      try {
        localStorage.setItem("wavedrift.playlists.v3", serialized);
      } catch {
        /* ignore */
      }
    } else if (typeof localStorage !== "undefined") {
      const parsed = safeParseJson<Array<{ id?: string; name?: string; trackIds?: number[]; trackPaths?: string[] }>>(
        localStorage.getItem("wavedrift.playlists.v3")
      );
      if (Array.isArray(parsed) && parsed.length > 0) {
        const normalized: StoredPlaylistDto[] = parsed
          .filter((p) => typeof p?.id === "string" && typeof p?.name === "string")
          .map((p) => ({
            id: p.id!,
            name: p.name!,
            trackIds: Array.isArray(p.trackIds) ? p.trackIds : [],
            trackPaths: Array.isArray(p.trackPaths) ? p.trackPaths : [],
          }));
        if (normalized.length > 0) {
          void storageApi.syncPlaylists(normalized).catch(() => {});
        }
      }
    }

    // 4. Relational Favorites hydration / silent one-time migration
    if (boot.favoriteTracks.length > 0 || boot.favoriteAlbums.length > 0) {
      const tracks = boot.favoriteTracks
        .map((s) => safeParseJson<Record<string, unknown>>(s))
        .filter((v): v is Record<string, unknown> => Boolean(v));
      const albums = boot.favoriteAlbums
        .map((s) => safeParseJson<Record<string, unknown>>(s))
        .filter((v): v is Record<string, unknown> => Boolean(v));
      const serialized = JSON.stringify({ tracks, albums });
      memCache.set("wavedrift.favorites.v1", serialized);
      try {
        localStorage.setItem("wavedrift.favorites.v1", serialized);
      } catch {
        /* ignore */
      }
    } else if (typeof localStorage !== "undefined") {
      const parsed = safeParseJson<{
        tracks?: Array<{ id?: number; path?: string; addedAt?: number }>;
        albums?: Array<{ key?: string; name?: string; artist?: string; addedAt?: number }>;
      }>(localStorage.getItem("wavedrift.favorites.v1"));
      if (parsed && ((parsed.tracks?.length ?? 0) > 0 || (parsed.albums?.length ?? 0) > 0)) {
        void syncFavoritesPayload(parsed.tracks ?? [], parsed.albums ?? []);
      }
    }

    if (Object.keys(toMigrateKv).length > 0) {
      await storageApi.setBatch(toMigrateKv, []);
    }
  } catch {
    /* ignore */
  }
}

function syncFavoritesPayload(
  tracks: Array<{ id?: number; path?: string; addedAt?: number }>,
  albums: Array<{ key?: string; name?: string; artist?: string; addedAt?: number }>
): Promise<void> {
  if (!hasTauriRuntime()) return Promise.resolve();
  const trackInputs: FavoriteTrackInput[] = tracks.map((t) => ({
    trackId: typeof t.id === "number" ? t.id : 0,
    path: typeof t.path === "string" ? t.path : "",
    payloadJson: JSON.stringify(t),
    addedAt: typeof t.addedAt === "number" ? t.addedAt : 0,
  }));
  const albumInputs: FavoriteAlbumInput[] = albums.map((a) => ({
    albumKey:
      typeof a.key === "string" && a.key
        ? a.key
        : `${(a.name || "").toLowerCase()}:::${(a.artist || "").toLowerCase()}`,
    payloadJson: JSON.stringify(a),
    addedAt: typeof a.addedAt === "number" ? a.addedAt : 0,
  }));
  return storageApi.syncFavorites(trackInputs, albumInputs).catch(() => {});
}

export const appStorage = {
  getItem(key: string): string | null {
    if (memCache.has(key)) return memCache.get(key) ?? null;
    if (typeof localStorage === "undefined") return null;
    try {
      const val = localStorage.getItem(key);
      if (val !== null) memCache.set(key, val);
      return val;
    } catch {
      return null;
    }
  },

  setItem(key: string, value: string): void {
    memCache.set(key, value);
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.setItem(key, value);
      } catch {
        /* ignore */
      }
    }
    if (isDurableKey(key)) {
      pendingRemoves.delete(key);
      pendingUpserts.set(key, value);
      scheduleFlush();
    }
  },

  removeItem(key: string): void {
    memCache.delete(key);
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.removeItem(key);
      } catch {
        /* ignore */
      }
    }
    if (isDurableKey(key)) {
      pendingUpserts.delete(key);
      pendingRemoves.add(key);
      scheduleFlush();
    }
  },

  syncPlaylists(playlists: StoredPlaylistDto[]): void {
    const serialized = JSON.stringify(playlists);
    memCache.set("wavedrift.playlists.v3", serialized);
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.setItem("wavedrift.playlists.v3", serialized);
      } catch {
        /* ignore */
      }
    }
    if (hasTauriRuntime()) {
      void storageApi.syncPlaylists(playlists).catch(() => {});
    }
  },

  syncFavorites(
    tracks: Array<{ id?: number; path?: string; addedAt?: number }>,
    albums: Array<{ key?: string; name?: string; artist?: string; addedAt?: number }>
  ): void {
    const serialized = JSON.stringify({ tracks, albums });
    memCache.set("wavedrift.favorites.v1", serialized);
    if (typeof localStorage !== "undefined") {
      try {
        localStorage.setItem("wavedrift.favorites.v1", serialized);
      } catch {
        /* ignore */
      }
    }
    void syncFavoritesPayload(tracks, albums);
  },
};
