import type { FacetFilter, FacetKind, FacetValue, Track } from "../types";
import { foldDiacritics } from "./normalize";
import { tr } from ".//i18n";

/** One row in the Showcase album grid — grouped client-side from the
 * currently loaded track list (see `groupAlbums`). Distinct from a backend
 * `album` facet value: the backend groups strictly by the `album` column,
 * which would merge two different albums that happen to share a title and
 * split multi-disc sets tagged as separate album names per disc. This
 * grouping is folder-aware specifically to get both of those right. */
export interface AlbumItem {
  key: string;
  name: string;
  artist: string;
  year?: number;
  trackCount: number;
  sampleTrackId: number;
  hasArt: boolean;
  artHash?: string | null;
  trackIds: number[];
  isCompilation?: boolean;
  searchTokens?: string;
  codec?: string;
  sampleRate?: number;
  bitrate?: number;
  formatBadge?: string;
}

export type AlbumSort = "artist" | "album" | "year_desc" | "year_asc";

export const stringCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Extracts a disc number from the file path or name if present (e.g. /CD1/, /Disc 2/, "1-02 Title"). */
export function extractDiscNo(pathOrFilename?: string | null): number | null {
  if (!pathOrFilename) return null;
  // Check directory names: e.g. /CD1/, /Disc 2/, /Disk 1/
  const dirMatch = pathOrFilename.match(/[/\\](?:cd|disc|disk)\s*0*(\d{1,2})[/\\]/i);
  if (dirMatch) {
    const val = parseInt(dirMatch[1], 10);
    if (val > 0 && val < 100) return val;
  }
  // Check filename prefix: e.g. "1-02 Title.flac" or "CD1-02 Title.flac"
  const name = pathOrFilename.split(/[/\\]/).pop() || "";
  const stem = name.replace(/\.[a-zA-Z0-9]{1,6}$/, "").trim();
  const fileMatch = stem.match(/^(?:(?:cd|disc|disk)\s*)?0*(\d{1,2})[-._]0*(\d{1,3})(?:[\s._-]+|\s+|$)/i);
  if (fileMatch) {
    const val = parseInt(fileMatch[1], 10);
    if (val > 0 && val < 100) return val;
  }
  return null;
}

export type SortCol =
  | "track_number"
  | "title"
  | "filename"
  | "artist"
  | "album"
  | "album_artist"
  | "bitrate"
  | "play_count"
  | "year"
  | "genre"
  | "duration";

export type SortDir = "asc" | "desc";

/** Extracts a leading or delimiter-bounded track number from a file path or name.
 * Handles patterns like "01 - Title", "01. Title", "01 Title", "1-02 Title",
 * "Track 01 - Title", "101 Title", "[01] Title", "A1 Title", and "Artist - 01 - Title". */
export function extractTrackNo(pathOrFilename?: string | null): number | null {
  if (!pathOrFilename) return null;
  const name = pathOrFilename.split(/[/\\]/).pop() || "";
  const stem = name.replace(/\.[a-zA-Z0-9]{1,6}$/, "").trim();
  if (!stem) return null;

  // 1. Disc-track pattern in filename: e.g. "1-02", "1.02", "CD1-02", "1_02"
  const discTrackMatch = stem.match(/^(?:(?:cd|disc|disk)\s*)?\d{1,2}[-._]0*(\d{1,3})(?:[\s._-]+|\s+|$)/i);
  if (discTrackMatch) {
    const val = parseInt(discTrackMatch[1], 10);
    if (val > 0 && val < 1000) return val;
  }

  // 2. Bracketed or parenthesized numbers: e.g. "[01] Title", "(01) Title"
  const bracketMatch = stem.match(/^(?:\[|\()0*(\d{1,3})(?:\]|\))(?:[\s._-]+|\s+|$)/);
  if (bracketMatch) {
    const val = parseInt(bracketMatch[1], 10);
    if (val > 0 && val < 1000) return val;
  }

  // 3. 3-digit disc+track pattern (iTunes/ID3 convention): e.g. "101 Title", "102 - Title", "205 Title"
  const threeDigitMatch = stem.match(/^([1-9])(0[1-9]|[1-9]\d)(?:[\s._-]+|\s+|$)/);
  if (threeDigitMatch) {
    const val = parseInt(threeDigitMatch[2], 10);
    if (val > 0 && val < 100) return val;
  }

  // 4. Vinyl side designations: e.g. "A1 Title", "A01 - Title", "B2 Title"
  const vinylMatch = stem.match(/^(?:side\s*)?([a-dA-D])0*(\d{1,2})(?:[\s._-]+|\s+|$)/i);
  if (vinylMatch) {
    const side = vinylMatch[1].toUpperCase();
    const trackInSide = parseInt(vinylMatch[2], 10);
    if (trackInSide > 0 && trackInSide < 100) {
      const sideOffset = (side.charCodeAt(0) - 65) * 100; // A=0, B=100, C=200, D=300
      return sideOffset + trackInSide;
    }
  }

  // 5. Leading track number: e.g. "01 - Title", "01. Title", "01 Title", "Track 01 - Title", "01_Title"
  const leadingMatch = stem.match(/^(?:track\s*)?0*(\d{1,3})(?:[\s._-]+|\s+|$)/i);
  if (leadingMatch) {
    const val = parseInt(leadingMatch[1], 10);
    if (val > 0 && val < 1000) return val;
  }

  // 6. Delimited track number: "Artist - 01 - Title" or "Artist - 01 Title"
  const middleMatch = stem.match(/\s+-\s+0*(\d{1,3})(?:\s+-\s+|\s+|$)/);
  if (middleMatch) {
    const val = parseInt(middleMatch[1], 10);
    if (val > 0 && val < 1000) return val;
  }

  return null;
}

/** Returns the track's embedded `track_no` if valid (> 0), or falls back to
 * extracting the track number from the file path/name. */
export function getEffectiveTrackNo(track?: { track_no?: number | null; path?: string } | null): number | null {
  if (!track) return null;
  if (track.track_no != null && track.track_no > 0) {
    return track.track_no;
  }
  return extractTrackNo(track.path);
}

/** Canonical comparator for ordering tracks within an album or multi-disc release.
 * 1. Disc number (if present and different)
 * 2. Effective track number (embedded tag or extracted from filename)
 *    - Numbered tracks (1..N) strictly precede unnumbered tracks without cycles.
 * 3. Unnumbered tracks fallback: natural directory ➔ filename ➔ full path ➔ title ➔ ID */
export function compareAlbumTracks(a: Track, b: Track): number {
  if (a.id === b.id) return 0;

  // 1. Disc number
  const discA = extractDiscNo(a.path);
  const discB = extractDiscNo(b.path);
  if (discA !== null && discB !== null && discA !== discB) {
    return discA - discB;
  }

  // 2. Effective track number
  const numA = getEffectiveTrackNo(a);
  const numB = getEffectiveTrackNo(b);

  if (numA !== null && numB !== null) {
    if (numA !== numB) return numA - numB;
  } else if (numA !== null && numB === null) {
    // Numbered tracks ALWAYS precede unnumbered tracks (strict transitivity, zero cycles)
    return -1;
  } else if (numA === null && numB !== null) {
    // Unnumbered tracks ALWAYS follow numbered tracks
    return 1;
  }

  // 3. If both are unnumbered (or have identical numbers):
  // Compare folder / directory first so subfolders (e.g. CD1 vs CD2) stay grouped
  if (a.folder || b.folder) {
    const folderCmp = stringCollator.compare(a.folder || "", b.folder || "");
    if (folderCmp !== 0) return folderCmp;
  }

  // 4. Natural filename order (basename stem)
  const stemA = (a.path.split(/[/\\]/).pop() || "").replace(/\.[^.]+$/, "");
  const stemB = (b.path.split(/[/\\]/).pop() || "").replace(/\.[^.]+$/, "");
  const stemCmp = stringCollator.compare(stemA, stemB);
  if (stemCmp !== 0) return stemCmp;

  // 5. Full path order
  const pathCmp = stringCollator.compare(a.path, b.path);
  if (pathCmp !== 0) return pathCmp;

  // 6. Title collator
  const titleCmp = stringCollator.compare(a.title || "", b.title || "");
  if (titleCmp !== 0) return titleCmp;

  return a.id - b.id;
}

/** Canonical deterministic multi-column sort engine for playlist tables and facets.
 * Applies the user's selected primary column, then breaks ties with stable album/track logic. */
export function sortPlaylistTracks(
  tracks: Track[],
  sortCol: SortCol | null,
  sortDir: SortDir = "asc",
): Track[] {
  if (!sortCol) return tracks;
  const isAsc = sortDir === "asc";

  return [...tracks].sort((a, b) => {
    let cmp = 0;
    if (sortCol === "track_number") {
      cmp = stringCollator.compare(a.album || "", b.album || "");
      if (cmp === 0) {
        cmp = compareAlbumTracks(a, b);
      }
    } else if (sortCol === "title") {
      cmp = stringCollator.compare(a.title || "", b.title || "");
      if (cmp === 0) {
        cmp = stringCollator.compare(a.album_artist || a.artist || "", b.album_artist || b.artist || "");
      }
      if (cmp === 0) {
        cmp = stringCollator.compare(a.album || "", b.album || "");
      }
      if (cmp === 0) {
        cmp = compareAlbumTracks(a, b);
      }
    } else if (sortCol === "filename") {
      const stemA = (a.path.split(/[/\\]/).pop() || "").replace(/\.[^.]+$/, "");
      const stemB = (b.path.split(/[/\\]/).pop() || "").replace(/\.[^.]+$/, "");
      cmp = stringCollator.compare(stemA, stemB);
      if (cmp === 0) {
        cmp = compareAlbumTracks(a, b);
      }
    } else if (sortCol === "artist") {
      cmp = stringCollator.compare(a.artist || "", b.artist || "");
      if (cmp === 0) {
        cmp = stringCollator.compare(a.album || "", b.album || "");
      }
      if (cmp === 0) {
        cmp = compareAlbumTracks(a, b);
      }
    } else if (sortCol === "album") {
      cmp = stringCollator.compare(a.album || "", b.album || "");
      if (cmp === 0) {
        cmp = compareAlbumTracks(a, b);
      }
    } else if (sortCol === "album_artist") {
      cmp = stringCollator.compare(a.album_artist || a.artist || "", b.album_artist || b.artist || "");
      if (cmp === 0) {
        cmp = stringCollator.compare(a.album || "", b.album || "");
      }
      if (cmp === 0) {
        cmp = compareAlbumTracks(a, b);
      }
    } else if (sortCol === "year") {
      cmp = (a.year ?? 0) - (b.year ?? 0);
      if (cmp === 0) {
        cmp = stringCollator.compare(a.album || "", b.album || "");
      }
      if (cmp === 0) {
        cmp = compareAlbumTracks(a, b);
      }
    } else if (sortCol === "genre") {
      cmp = stringCollator.compare(a.genre || "", b.genre || "");
      if (cmp === 0) {
        cmp = stringCollator.compare(a.album || "", b.album || "");
      }
      if (cmp === 0) {
        cmp = compareAlbumTracks(a, b);
      }
    } else if (sortCol === "bitrate") {
      cmp = (a.bitrate_kbps ?? 0) - (b.bitrate_kbps ?? 0);
      if (cmp === 0) {
        cmp = stringCollator.compare(a.title || "", b.title || "");
      }
      if (cmp === 0) {
        cmp = compareAlbumTracks(a, b);
      }
    } else if (sortCol === "duration") {
      cmp = (a.duration_ms ?? 0) - (b.duration_ms ?? 0);
      if (cmp === 0) {
        cmp = stringCollator.compare(a.title || "", b.title || "");
      }
      if (cmp === 0) {
        cmp = compareAlbumTracks(a, b);
      }
    } else if (sortCol === "play_count") {
      cmp = (a.play_count ?? 0) - (b.play_count ?? 0);
      if (cmp === 0) {
        cmp = (a.last_played_at ?? 0) - (b.last_played_at ?? 0);
      }
      if (cmp === 0) {
        cmp = stringCollator.compare(a.title || "", b.title || "");
      }
      if (cmp === 0) {
        cmp = compareAlbumTracks(a, b);
      }
    }

    if (cmp !== 0) {
      return isAsc ? cmp : -cmp;
    }
    return a.id - b.id;
  });
}

const VARIOUS_ARTISTS_NAMES = new Set(["various artists", "va", "разные исполнители"]);

function isVariousArtistsLabel(s: string): boolean {
  return VARIOUS_ARTISTS_NAMES.has(s.trim().toLowerCase());
}

/** The one place that decides whether an album's artist tag means "an
 * actual artist" or "no single artist" — every caller that used to
 * hand-roll this comparison (App.tsx had it duplicated ~6 times, each
 * slightly differently) should go through this instead. */
export function isCompilationArtist(name: string | undefined | null): boolean {
  if (!name) return false;
  return isVariousArtistsLabel(name) || name === "Unknown Artist";
}

/** Groups tracks into albums the way a listener thinks of them: same album
 * title *within the same folder* is one album (so `CD1`/`CD2` subfolders of
 * one release merge into a single entry), while the same title in two
 * unrelated folders stays two separate albums instead of merging into one.
 * `rootFolder`, if given, restricts grouping to tracks under that path
 * (case-insensitive, `\` and `/` treated the same). */
export function groupAlbums(tracks: Track[], rootFolder?: string | null): AlbumItem[] {
  interface Accumulator {
    key: string;
    name: string;
    year?: number;
    sampleTrackId: number;
    hasArt: boolean;
    artHash?: string | null;
    trackIds: number[];
    explicitAlbumArtists: Set<string>;
    trackArtists: Set<string>;
    searchTokens: Set<string>;
    codec?: string;
    sampleRate?: number;
    bitrate?: number;
  }

  const map = new Map<string, Accumulator>();
  const filtered = rootFolder
    ? tracks.filter((t) => {
        const normRoot = rootFolder.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        const normTrack = (t.folder || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        return normTrack === normRoot || normTrack.startsWith(normRoot + "/");
      })
    : tracks;

  for (const t of filtered) {
    const albName = (t.album || "").trim() || tr("Без альбома");
    const cleanFolder = (t.folder || "")
      .replace(/\\/g, "/")
      .replace(/\/+$/, "")
      .replace(/\/(cd|disc|диск)\s*\d+$/i, "")
      .toLowerCase();

    const groupKey = albName !== "Без альбома" ? `${albName.toLowerCase()}:::${cleanFolder}` : `__no_album__:::${cleanFolder}`;

    let acc = map.get(groupKey);
    if (!acc) {
      acc = {
        key: groupKey,
        name: albName,
        year: t.year || undefined,
        sampleTrackId: t.id,
        hasArt: Boolean(t.has_art),
        artHash: t.art_hash,
        trackIds: [t.id],
        explicitAlbumArtists: new Set(),
        trackArtists: new Set(),
        searchTokens: new Set([t.title || "", t.artist || "", albName, t.folder || ""]),
        codec: t.codec || undefined,
        sampleRate: t.sample_rate || undefined,
        bitrate: t.bitrate_kbps || undefined,
      };
      map.set(groupKey, acc);
    } else {
      acc.trackIds.push(t.id);
      if (!acc.year && t.year) acc.year = t.year;
      if (!acc.hasArt && t.has_art) {
        acc.hasArt = true;
        acc.sampleTrackId = t.id;
        acc.artHash = t.art_hash;
      }
      if (!acc.codec && t.codec) {
        acc.codec = t.codec;
        acc.sampleRate = t.sample_rate || undefined;
        acc.bitrate = t.bitrate_kbps || undefined;
      }
      if (t.title) acc.searchTokens.add(t.title);
      if (t.artist) acc.searchTokens.add(t.artist);
    }

    const albArt = (t.album_artist || "").trim();
    if (albArt && !isVariousArtistsLabel(albArt)) {
      acc.explicitAlbumArtists.add(albArt);
    }
    const art = (t.artist || "").trim();
    if (art) acc.trackArtists.add(art);
  }

  const list: AlbumItem[] = [];
  for (const acc of map.values()) {
    let finalArtist = tr("Разные исполнители");
    let isCompilation = false;

    if (acc.explicitAlbumArtists.size === 1) {
      finalArtist = Array.from(acc.explicitAlbumArtists)[0];
    } else if (acc.explicitAlbumArtists.size > 1) {
      isCompilation = true;
    } else if (acc.trackArtists.size === 1) {
      finalArtist = Array.from(acc.trackArtists)[0];
    } else if (acc.trackArtists.size > 1) {
      isCompilation = true;
    }

    let formatBadge: string | undefined = undefined;
    const c = (acc.codec || "").toLowerCase();
    const sr = acc.sampleRate;
    const br = acc.bitrate;
    if (c === "dsd") {
      formatBadge = "DSD";
    } else if (sr && sr >= 88200 && (c === "flac" || c === "wav" || c === "alac" || c === "aiff")) {
      formatBadge = `Hi-Res ${Math.round(sr / 1000)}k`;
    } else if (c === "flac" || c === "alac") {
      formatBadge = "Lossless";
    } else if (c === "wav" || c === "aiff") {
      formatBadge = "WAV";
    } else if (c === "mp3") {
      formatBadge = br ? `MP3 ${br}k` : "MP3";
    } else if (c === "aac" || c === "m4a") {
      formatBadge = br ? `AAC ${br}k` : "AAC";
    } else if (c === "opus" || c === "ogg") {
      formatBadge = br ? `${c.toUpperCase()} ${br}k` : c.toUpperCase();
    }

    list.push({
      key: acc.key,
      name: acc.name,
      artist: finalArtist,
      year: acc.year,
      trackCount: acc.trackIds.length,
      sampleTrackId: acc.sampleTrackId,
      hasArt: acc.hasArt,
      artHash: acc.artHash,
      trackIds: acc.trackIds,
      isCompilation,
      searchTokens: (() => {
        const raw = Array.from(acc.searchTokens).join(" ").toLowerCase();
        const folded = foldDiacritics(raw);
        return folded !== raw ? `${raw} ${folded}` : raw;
      })(),
      codec: acc.codec,
      sampleRate: acc.sampleRate,
      bitrate: acc.bitrate,
      formatBadge,
    });
  }
  return list;
}

export function sortAlbums(list: AlbumItem[], by: AlbumSort): AlbumItem[] {
  return list.slice().sort((a, b) => {
    if (by === "artist") {
      const c = stringCollator.compare(a.artist, b.artist);
      return c !== 0 ? c : stringCollator.compare(a.name, b.name);
    }
    if (by === "album") return stringCollator.compare(a.name, b.name);
    if (by === "year_desc") return (b.year || 0) - (a.year || 0);
    if (by === "year_asc") return (a.year || 0) - (b.year || 0);
    return 0;
  });
}

export function findAlbum(list: AlbumItem[], key: string): AlbumItem | null {
  return list.find((a) => a.key === key) ?? null;
}

/** Client-side mirror of the backend's `build_where` filter matching
 * (src-tauri/src/library/query.rs) — case-insensitive, folder prefix-aware,
 * multiple values of the same kind OR together. Needed because
 * Showcase groups albums and facets from a full track list fetched once,
 * so active facet filters have to be applied client-side before grouping
 * instead of via backend queries that exclude current facet kinds. */
export function matchesFilters(t: Track, filters: FacetFilter[]): boolean {
  if (filters.length === 0) return true;
  const byKind = new Map<string, string[]>();
  for (const f of filters) {
    const arr = byKind.get(f.kind) ?? [];
    arr.push(f.value);
    byKind.set(f.kind, arr);
  }
  for (const [kind, values] of byKind) {
    if (kind === "folder") {
      const normTrack = (t.folder || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
      const match = values.some((v) => {
        const normV = v.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
        return normTrack === normV || normTrack.startsWith(normV + "/");
      });
      if (!match) return false;
    } else if (kind === "artist") {
      const trackArt = (t.artist || "").trim().toLowerCase();
      if (!values.some((v) => v.trim().toLowerCase() === trackArt)) return false;
    } else if (kind === "albumArtist") {
      const trackArt = (t.album_artist || t.artist || "").trim().toLowerCase();
      if (!values.some((v) => v.trim().toLowerCase() === trackArt)) return false;
    } else if (kind === "album") {
      const trackAlb = (t.album || "").trim().toLowerCase();
      if (!values.some((v) => v.trim().toLowerCase() === trackAlb)) return false;
    } else if (kind === "genre") {
      const trackGenre = (t.genre || "").trim().toLowerCase();
      if (!values.some((v) => v.trim().toLowerCase() === trackGenre)) return false;
    } else if (kind === "year") {
      if (!values.some((v) => Number(v) === t.year)) return false;
    }
  }
  return true;
}

/** Groups tracks into distinct values for Showcase non-album entity tabs
 * (folder, artist, albumArtist, genre, year), respecting all active filters. */
export function groupFacetItems(tracks: Track[], kind: FacetKind): FacetValue[] {
  const map = new Map<string, { count: number; sample_track_id: number; has_art: boolean }>();
  for (const t of tracks) {
    let val = "";
    if (kind === "folder") {
      val = t.folder || "";
    } else if (kind === "artist") {
      val = t.artist?.trim() || "";
    } else if (kind === "albumArtist") {
      val = (t.album_artist || t.artist)?.trim() || "";
    } else if (kind === "album") {
      val = t.album?.trim() || "";
    } else if (kind === "genre") {
      val = t.genre?.trim() || "";
    } else if (kind === "year") {
      val = t.year ? String(t.year) : "";
    }

    if (!val) continue;

    const existing = map.get(val);
    if (!existing) {
      map.set(val, {
        count: 1,
        sample_track_id: t.id,
        has_art: Boolean(t.has_art),
      });
    } else {
      existing.count += 1;
      if (!existing.has_art && t.has_art) {
        existing.has_art = true;
        existing.sample_track_id = t.id;
      }
    }
  }

  const result: FacetValue[] = [];
  for (const [value, data] of map.entries()) {
    result.push({
      value,
      count: data.count,
      sample_track_id: data.sample_track_id,
      has_art: data.has_art,
    });
  }
  return result;
}

/** The one place that turns an album into facet filters — centralizes the
 * "is this artist real or a various-artists placeholder" call that used to
 * be copy-pasted (with slightly different conditions each time) across
 * several handlers in App.tsx. */
export function albumFilters(album: AlbumItem, rootFolder?: string | null): FacetFilter[] {
  const filters: FacetFilter[] = [];
  if (rootFolder) filters.push({ kind: "folder", value: rootFolder });
  if (!album.isCompilation && !isCompilationArtist(album.artist)) {
    filters.push({ kind: "albumArtist", value: album.artist });
  }
  if (album.name && album.name !== "Без альбома") {
    filters.push({ kind: "album", value: album.name });
  }
  return filters;
}
