import { useEffect, useState, useCallback } from "react";
import type { Track } from "../types";
import { tr } from "./i18n";
import { appStorage } from "./appStorage";

export interface FavoriteTrack {
  id: number;
  path: string;
  title: string;
  artist: string;
  album_artist?: string;
  album?: string;
  duration_ms?: number;
  year?: number | null;
  track_no?: number | null;
  has_art?: boolean;
  art_hash?: string | null;
  addedAt: number;
}

export interface FavoriteAlbum {
  key: string;
  name: string;
  artist: string;
  year?: number | null;
  sampleTrackId?: number;
  hasArt?: boolean;
  artHash?: string | null;
  folder?: string;
  trackCount?: number;
  addedAt: number;
}

export interface FavoritesData {
  tracks: FavoriteTrack[];
  albums: FavoriteAlbum[];
}

const FAVORITES_STORAGE_KEY = "wavedrift.favorites.v1";
const FAVORITES_CHANGED_EVENT = "wavedrift:favorites-changed";

export function loadFavorites(): FavoritesData {
  try {
    const raw = appStorage.getItem(FAVORITES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        tracks: Array.isArray(parsed.tracks) ? parsed.tracks : [],
        albums: Array.isArray(parsed.albums) ? parsed.albums : [],
      };
    }
  } catch {
    /* ignore */
  }
  return { tracks: [], albums: [] };
}

export function saveFavorites(data: FavoritesData): void {
  try {
    appStorage.syncFavorites(data.tracks, data.albums);
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(FAVORITES_CHANGED_EVENT, { detail: data }));
    }
  } catch {
    /* ignore */
  }
}

export function isFavoriteTrack(trackId: number, path?: string, currentFavs?: FavoritesData): boolean {
  const data = currentFavs ?? loadFavorites();
  return data.tracks.some((t) => t.id === trackId || (Boolean(path) && t.path === path));
}

export function toggleFavoriteTrack(track: Track): boolean {
  const data = loadFavorites();
  const existingIdx = data.tracks.findIndex((t) => t.id === track.id || (track.path && t.path === track.path));
  let isNowFav: boolean;

  if (existingIdx !== -1) {
    data.tracks.splice(existingIdx, 1);
    isNowFav = false;
  } else {
    data.tracks.unshift({
      id: track.id,
      path: track.path,
      title: track.title || "—",
      artist: track.artist || "—",
      album_artist: track.album_artist || undefined,
      album: track.album || undefined,
      duration_ms: track.duration_ms,
      year: track.year,
      track_no: track.track_no,
      has_art: track.has_art,
      art_hash: track.art_hash,
      addedAt: Date.now(),
    });
    isNowFav = true;
  }

  saveFavorites(data);
  return isNowFav;
}

export function removeFavoriteTrack(trackId: number, path?: string): void {
  const data = loadFavorites();
  const initialLen = data.tracks.length;
  data.tracks = data.tracks.filter((t) => !(t.id === trackId || (Boolean(path) && t.path === path)));
  if (data.tracks.length !== initialLen) {
    saveFavorites(data);
  }
}

export function isFavoriteAlbum(keyOrName: string, artist?: string, currentFavs?: FavoritesData): boolean {
  const data = currentFavs ?? loadFavorites();
  const qKey = (keyOrName || "").trim().toLowerCase();
  const qArtist = (artist || "").trim().toLowerCase();

  return data.albums.some((a) => {
    if (a.key && a.key.toLowerCase() === qKey) return true;
    if (a.name.toLowerCase() === qKey) {
      if (!qArtist) return true;
      return a.artist.toLowerCase() === qArtist;
    }
    return false;
  });
}

export function toggleFavoriteAlbum(album: {
  key?: string;
  name?: string;
  album?: string;
  artist?: string;
  year?: number | null;
  sampleTrackId?: number;
  hasArt?: boolean;
  artHash?: string | null;
  folder?: string;
  trackCount?: number;
  track_count?: number;
}): boolean {
  const data = loadFavorites();
  const name = (album.name || album.album || tr("Без названия")).trim();
  const artist = (album.artist || tr("Разные исполнители")).trim();
  const key =
    album.key ||
    `${name.toLowerCase()}:::${artist.toLowerCase()}`;

  const existingIdx = data.albums.findIndex((a) => {
    if (a.key && a.key === key) return true;
    return (
      a.name.toLowerCase() === name.toLowerCase() &&
      a.artist.toLowerCase() === artist.toLowerCase()
    );
  });

  let isNowFav: boolean;
  if (existingIdx !== -1) {
    data.albums.splice(existingIdx, 1);
    isNowFav = false;
  } else {
    data.albums.unshift({
      key,
      name,
      artist,
      year: album.year ?? null,
      sampleTrackId: album.sampleTrackId,
      hasArt: album.hasArt,
      artHash: album.artHash,
      folder: album.folder,
      trackCount: album.trackCount ?? album.track_count,
      addedAt: Date.now(),
    });
    isNowFav = true;
  }

  saveFavorites(data);
  return isNowFav;
}

export function removeFavoriteAlbum(key: string): void {
  const data = loadFavorites();
  const initialLen = data.albums.length;
  data.albums = data.albums.filter((a) => a.key !== key);
  if (data.albums.length !== initialLen) {
    saveFavorites(data);
  }
}

export function clearFavorites(type: "all" | "tracks" | "albums" = "all"): void {
  const data = loadFavorites();
  if (type === "all") {
    saveFavorites({ tracks: [], albums: [] });
  } else if (type === "tracks") {
    saveFavorites({ ...data, tracks: [] });
  } else if (type === "albums") {
    saveFavorites({ ...data, albums: [] });
  }
}

/** React hook subscribing to favorites updates */
export function useFavorites() {
  const [favorites, setFavorites] = useState<FavoritesData>(loadFavorites);

  useEffect(() => {
    const handler = () => {
      setFavorites(loadFavorites());
    };
    window.addEventListener(FAVORITES_CHANGED_EVENT, handler);
    window.addEventListener("storage", handler);
    return () => {
      window.removeEventListener(FAVORITES_CHANGED_EVENT, handler);
      window.removeEventListener("storage", handler);
    };
  }, []);

  const toggleTrack = useCallback((track: Track) => toggleFavoriteTrack(track), []);
  const toggleAlbum = useCallback(
    (album: Parameters<typeof toggleFavoriteAlbum>[0]) => toggleFavoriteAlbum(album),
    [],
  );
  const removeTrack = useCallback(
    (id: number, path?: string) => removeFavoriteTrack(id, path),
    [],
  );
  const removeAlbum = useCallback((key: string) => removeFavoriteAlbum(key), []);

  const totalCount = favorites.tracks.length + favorites.albums.length;

  return {
    favorites,
    totalCount,
    toggleTrack,
    toggleAlbum,
    removeTrack,
    removeAlbum,
    clearAll: clearFavorites,
    isFavoriteTrack: (id: number, path?: string) => isFavoriteTrack(id, path, favorites),
    isFavoriteAlbum: (key: string, artist?: string) => isFavoriteAlbum(key, artist, favorites),
  };
}
