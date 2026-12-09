import { lyricsApi } from "../api";
import type { Track } from "../types";

export interface LyricLine {
  timeMs: number;
  text: string;
}

export interface ParsedLyrics {
  source: "embedded" | "sidecar_lrc" | "sidecar_txt" | "lrclib";
  isSynced: boolean;
  lines: LyricLine[];
  plainText: string;
  offsetMs?: number;
}

const lyricsCache = new Map<string, ParsedLyrics | null>();

/**
 * Parses timestamp string into milliseconds.
 * Formats supported: [mm:ss.xx], [mm:ss.xxx], [mm:ss], [m:ss.xx], [hh:mm:ss.xx], [hh:mm:ss]
 */
export function parseTimestamp(timeStr: string): number | null {
  const match = timeStr.match(/^(?:(\d{1,2}):)?(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?$/);
  if (!match) return null;
  const hours = match[1] ? parseInt(match[1], 10) : 0;
  const mins = parseInt(match[2], 10);
  const secs = parseInt(match[3], 10);
  let ms = 0;
  if (match[4]) {
    const rawMs = match[4];
    if (rawMs.length === 1) ms = parseInt(rawMs, 10) * 100;
    else if (rawMs.length === 2) ms = parseInt(rawMs, 10) * 10;
    else ms = parseInt(rawMs.slice(0, 3), 10);
  }
  return hours * 3600 * 1000 + mins * 60 * 1000 + secs * 1000 + ms;
}

/**
 * Parses raw LRC string or plain text into structured LyricLine array.
 */
export function parseLrc(raw: string, source: ParsedLyrics["source"]): ParsedLyrics {
  const lines = raw.split(/\r?\n/);
  const parsedLines: LyricLine[] = [];
  const plainTextLines: string[] = [];
  let hasTimestamps = false;

  // Extract global [offset:+/-ms] tag if present (standard LRC offset in milliseconds)
  const offsetMatch = raw.match(/\[offset:\s*([+-]?\d+)\s*\]/i);
  const globalOffsetMs = offsetMatch ? parseInt(offsetMatch[1], 10) || 0 : 0;

  const tagRegex = /\[(?:(\d{1,2}):)?\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Check if line contains timestamp tags e.g. [01:23.45] or [00:01:23.45]
    const matches = Array.from(trimmed.matchAll(tagRegex));
    if (matches.length > 0) {
      hasTimestamps = true;
      const text = trimmed.replace(tagRegex, "").trim();
      for (const m of matches) {
        const timeStr = m[0].slice(1, -1);
        const timeMs = parseTimestamp(timeStr);
        if (timeMs !== null) {
          parsedLines.push({
            timeMs: Math.max(0, timeMs + globalOffsetMs),
            text,
          });
        }
      }
      if (text) {
        plainTextLines.push(text);
      }
    } else {
      // Check if it's metadata tag like [ar:Artist], [ti:Title], [al:Album], [offset:123], [by:...]
      if (/^\[[a-zA-Z]+:[^\]]*\]$/.test(trimmed)) {
        continue;
      }
      plainTextLines.push(trimmed);
      parsedLines.push({ timeMs: -1, text: trimmed });
    }
  }

  if (hasTimestamps) {
    // Keep only lines with valid timestamps and sort by time
    const syncedOnly = parsedLines
      .filter((l) => l.timeMs >= 0)
      .sort((a, b) => a.timeMs - b.timeMs);
    return {
      source,
      isSynced: true,
      lines: syncedOnly,
      plainText: syncedOnly.map((l) => l.text).filter(Boolean).join("\n"),
      offsetMs: globalOffsetMs,
    };
  }

  return {
    source,
    isSynced: false,
    lines: parsedLines.map((l) => ({ timeMs: -1, text: l.text })),
    plainText: plainTextLines.join("\n"),
  };
}

/**
 * Finds the index of the active lyric line for the given playback position in milliseconds.
 * Includes an intelligent lead-in offset (~120ms) so that lines highlight smoothly
 * right as vocal onsets begin rather than lagging behind 200ms ticker updates.
 */
export function getActiveLyricIndex(lines: LyricLine[], positionMs: number, leadInOffsetMs = 120): number {
  if (!lines || lines.length === 0) return -1;
  const targetTime = positionMs + leadInOffsetMs;
  let active = -1;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].timeMs >= 0 && lines[i].timeMs <= targetTime) {
      active = i;
    } else if (lines[i].timeMs > targetTime) {
      break;
    }
  }
  return active;
}

/**
 * Fetches lyrics for a track with 3-tier lookup:
 * 1. Local sidecar .lrc or embedded synchronized tags (highest priority for synced)
 * 2. Online LRCLIB API (fetches synced lyrics if local is unsynced or missing)
 * 3. Local embedded plain unsynced text / .txt fallback (if online has no synced lyrics)
 */
export async function getTrackLyrics(track: Track, forceRefresh = false): Promise<ParsedLyrics | null> {
  if (!track || !track.path) return null;
  const cacheKey = `${track.id}:${track.path}`;

  if (!forceRefresh && lyricsCache.has(cacheKey)) {
    return lyricsCache.get(cacheKey) ?? null;
  }

  // 1. Check local sidecar and embedded tags
  let localParsed: ParsedLyrics | null = null;
  try {
    const local = await lyricsApi.getLocalLyrics(track.path);
    if (local && local.raw_text.trim()) {
      localParsed = parseLrc(local.raw_text, local.source);
      // If local lyrics are already synced (e.g. sidecar .lrc), return immediately!
      if (localParsed.isSynced) {
        lyricsCache.set(cacheKey, localParsed);
        return localParsed;
      }
    }
  } catch (err) {
    console.debug("[lyrics] local lookup error:", err);
  }

  // 2. If local is missing or only plain unsynced text, try online LRCLIB for synced lyrics!
  try {
    const cleanTitle = (track.title || "").replace(/\([^)]*\)|\[[^\]]*\]/g, "").trim();
    const cleanArtist = (track.artist || "").replace(/\([^)]*\)|\[[^\]]*\]/g, "").trim();

    if (cleanTitle && cleanArtist) {
      const params = new URLSearchParams({
        track_name: cleanTitle,
        artist_name: cleanArtist,
      });
      if (track.album) params.set("album_name", track.album);
      if (track.duration_ms > 0) params.set("duration", String(Math.round(track.duration_ms / 1000)));

      const fetchWithTimeout = async (url: string) => {
        const ac = new AbortController();
        const tid = window.setTimeout(() => ac.abort(), 10000);
        try {
          return await fetch(url, { signal: ac.signal });
        } finally {
          window.clearTimeout(tid);
        }
      };

      const resp = await fetchWithTimeout(`https://lrclib.net/api/get?${params.toString()}`);
      if (resp.ok) {
        const data = await resp.json();
        if (data.syncedLyrics) {
          const parsed = parseLrc(data.syncedLyrics, "lrclib");
          lyricsCache.set(cacheKey, parsed);
          return parsed;
        }
        if (!localParsed && data.plainLyrics) {
          const parsed = parseLrc(data.plainLyrics, "lrclib");
          lyricsCache.set(cacheKey, parsed);
          return parsed;
        }
      } else if (resp.status === 404) {
        // Search query fallback
        const searchResp = await fetchWithTimeout(`https://lrclib.net/api/search?q=${encodeURIComponent(`${cleanArtist} ${cleanTitle}`)}`);
        if (searchResp.ok) {
          const results = await searchResp.json();
          if (Array.isArray(results) && results.length > 0) {
            const best = results[0];
            if (best.syncedLyrics) {
              const parsed = parseLrc(best.syncedLyrics, "lrclib");
              lyricsCache.set(cacheKey, parsed);
              return parsed;
            }
            if (!localParsed && best.plainLyrics) {
              const parsed = parseLrc(best.plainLyrics, "lrclib");
              lyricsCache.set(cacheKey, parsed);
              return parsed;
            }
          }
        }
      }
    }
  } catch (err) {
    console.debug("[lyrics] lrclib lookup error:", err);
  }

  // 3. Fallback to local unsynced plain text if online search didn't find synced lyrics
  if (localParsed) {
    lyricsCache.set(cacheKey, localParsed);
    return localParsed;
  }

  lyricsCache.set(cacheKey, null);
  return null;
}
