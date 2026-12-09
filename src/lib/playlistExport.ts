import { save as saveFileDialog, open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { library, system, type TrackResolveQuery } from "../api";
import type { Track } from "../types";
import type { PlaylistTab } from "../App";
import { tr, trf } from ".//i18n";

export interface ExportedTrackItem {
  path: string;
  title?: string;
  artist?: string;
  album?: string;
  albumArtist?: string;
  durationMs?: number;
  trackNo?: number;
  originalId?: number;
}

export interface ExportedPlaylist {
  id?: string;
  name: string;
  tracks: ExportedTrackItem[];
}

export interface WaveDriftPlaylistExport {
  version: 1;
  generator: "WaveDrift";
  exportedAt: number;
  playlists: ExportedPlaylist[];
}

export interface ParsedPlaylist {
  name: string;
  tracks: ExportedTrackItem[];
}

export interface ResolvedPlaylist {
  name: string;
  resolvedTrackIds: number[];
  resolvedTrackPaths: string[];
  totalCount: number;
  matchedCount: number;
  unmatchedCount: number;
}

export interface MergeReport {
  identical: Array<{ name: string; trackCount: number }>;
  merged: Array<{ name: string; addedCount: number; totalCount: number }>;
  alreadyIncluded: Array<{ name: string; trackCount: number }>;
  created: Array<{ name: string; trackCount: number }>;
  unmatchedTracks: number;
}

/**
 * Converts Track objects into exportable metadata items
 */
export function tracksToExportItems(tracks: Track[]): ExportedTrackItem[] {
  return tracks.map((t) => ({
    path: t.path,
    title: t.title || undefined,
    artist: t.artist || undefined,
    album: t.album || undefined,
    albumArtist: t.album_artist || undefined,
    durationMs: t.duration_ms || undefined,
    trackNo: t.track_no || undefined,
    originalId: t.id,
  }));
}

/**
 * Exports a single playlist tab to a JSON file chosen by the user
 */
export async function exportSinglePlaylistToFile(tab: PlaylistTab, loadedTracks?: Track[]): Promise<boolean> {
  const ids = tab.trackIds ?? [];
  let tracks: Track[] = [];

  if (loadedTracks && loadedTracks.length === ids.length) {
    tracks = loadedTracks;
  } else if (ids.length > 0) {
    tracks = await library.tracksByIds(ids);
  }

  const exportData: WaveDriftPlaylistExport = {
    version: 1,
    generator: "WaveDrift",
    exportedAt: Date.now(),
    playlists: [
      {
        id: tab.id,
        name: tab.name,
        tracks: tracksToExportItems(tracks),
      },
    ],
  };

  const jsonContent = JSON.stringify(exportData, null, 2);
  const sanitizedName = tab.name.replace(/[/\\?%*:|"<>]/g, "_").trim() || "Playlist";
  const defaultPath = `${sanitizedName}.wavedrift-playlist.json`;

  const selectedPath = await saveFileDialog({
    title: trf("Экспорт плейлиста «{0}»", tab.name),
    defaultPath,
    filters: [
      { name: "WaveDrift Playlist (*.json, *.wdp)", extensions: ["json", "wdp"] },
      { name: tr("Стандартный плейлист (*.m3u8, *.m3u)"), extensions: ["m3u8", "m3u"] },
      { name: tr("Все файлы (*.*)"), extensions: ["*"] },
    ],
  });

  if (!selectedPath) {
    return false;
  }

  if (selectedPath.toLowerCase().endsWith(".m3u") || selectedPath.toLowerCase().endsWith(".m3u8")) {
    const lines = ["#EXTM3U"];
    for (const t of tracks) {
      const durSec = t.duration_ms ? Math.round(t.duration_ms / 1000) : -1;
      const artist = t.artist || "Unknown Artist";
      const title = t.title || "Unknown Title";
      lines.push(`#EXTINF:${durSec},${artist} - ${title}`);
      lines.push(t.path);
    }
    await system.writeTextFile(selectedPath, lines.join("\r\n"));
  } else {
    await system.writeTextFile(selectedPath, jsonContent);
  }
  return true;
}

/**
 * Exports all custom playlists (and Default tab if it has tracks) to a single JSON bundle
 */
export async function exportAllPlaylistsToFile(allTabs: PlaylistTab[]): Promise<{ exportedCount: number } | null> {
  const eligibleTabs = allTabs.filter(
    (t) =>
      !t.isSelection &&
      !t.isPlayingSelection &&
      ((t.trackIds && t.trackIds.length > 0) || (!t.isDefault && !t.isFavorites)),
  );

  if (eligibleTabs.length === 0) {
    return null;
  }

  const exportedPlaylists: ExportedPlaylist[] = [];

  for (const tab of eligibleTabs) {
    const ids = tab.trackIds ?? [];
    let tracks: Track[] = [];
    if (ids.length > 0) {
      tracks = await library.tracksByIds(ids);
    }
    exportedPlaylists.push({
      id: tab.id,
      name: tab.name,
      tracks: tracksToExportItems(tracks),
    });
  }

  const exportData: WaveDriftPlaylistExport = {
    version: 1,
    generator: "WaveDrift",
    exportedAt: Date.now(),
    playlists: exportedPlaylists,
  };

  const jsonContent = JSON.stringify(exportData, null, 2);
  const dateStr = new Date().toISOString().slice(0, 10);
  const defaultPath = `WaveDrift_Playlists_${dateStr}.json`;

  const selectedPath = await saveFileDialog({
    title: tr("Экспорт всех плейлистов WaveDrift"),
    defaultPath,
    filters: [
      { name: "WaveDrift Playlist Bundle (*.json, *.wdp)", extensions: ["json", "wdp"] },
      { name: tr("Все файлы (*.*)"), extensions: ["*"] },
    ],
  });

  if (!selectedPath) {
    return null;
  }

  await system.writeTextFile(selectedPath, jsonContent);
  return { exportedCount: exportedPlaylists.length };
}

/**
 * Parses raw file content (JSON or M3U/M3U8) into ParsedPlaylist array
 */
export function parsePlaylistFileContent(content: string, filePath: string): ParsedPlaylist[] {
  const cleanContent = content.trim().replace(/^\uFEFF/, "");
  const baseName = filePath.replace(/\\/g, "/").split("/").pop()?.replace(/\.[^/.]+$/, "") || tr("Импортированный плейлист");

  // Try parsing as JSON first
  if (cleanContent.startsWith("{") || cleanContent.startsWith("[")) {
    try {
      const parsed = JSON.parse(cleanContent);

      // Format 1: WaveDriftPlaylistExport bundle { version: 1, playlists: [...] }
      if (parsed && Array.isArray(parsed.playlists)) {
        return parsed.playlists.map((p: any) => ({
          name: (typeof p.name === "string" && p.name.trim()) ? p.name.trim() : baseName,
          tracks: Array.isArray(p.tracks) ? p.tracks.filter((t: any) => t && typeof t.path === "string") : [],
        }));
      }

      // Format 2: Single playlist object { name: "...", tracks: [...] }
      if (parsed && typeof parsed === "object" && Array.isArray(parsed.tracks)) {
        return [
          {
            name: (typeof parsed.name === "string" && parsed.name.trim()) ? parsed.name.trim() : baseName,
            tracks: parsed.tracks.filter((t: any) => t && typeof t.path === "string"),
          },
        ];
      }

      // Format 3: Raw array of playlists [{ name: "...", tracks: [...] }]
      if (Array.isArray(parsed) && parsed.length > 0 && parsed[0]?.tracks) {
        return parsed.map((p: any, idx: number) => ({
          name: (typeof p.name === "string" && p.name.trim()) ? p.name.trim() : `${baseName} ${idx + 1}`,
          tracks: Array.isArray(p.tracks) ? p.tracks.filter((t: any) => t && typeof t.path === "string") : [],
        }));
      }

      // Format 4: Array of tracks [{ path: "...", title: "..." }]
      if (Array.isArray(parsed) && parsed.length > 0 && (parsed[0]?.path || parsed[0]?.title)) {
        return [
          {
            name: baseName,
            tracks: parsed.filter((t: any) => t && typeof t.path === "string"),
          },
        ];
      }
    } catch {
      // Fall through to M3U parser
    }
  }

  // Parse as M3U / M3U8
  return [parseM3uContent(cleanContent, baseName)];
}

/**
 * Parses M3U or M3U8 playlist format
 */
export function parseM3uContent(content: string, defaultName: string): ParsedPlaylist {
  const lines = content.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const tracks: ExportedTrackItem[] = [];

  let pendingTitle: string | undefined;
  let pendingArtist: string | undefined;
  let pendingDurationMs: number | undefined;

  for (const line of lines) {
    if (line.startsWith("#EXTM3U")) {
      continue;
    }

    if (line.startsWith("#EXTINF:")) {
      // Format: #EXTINF:180,Artist Name - Track Title
      const rawInf = line.slice(8);
      const commaIdx = rawInf.indexOf(",");
      if (commaIdx !== -1) {
        const durSeconds = parseFloat(rawInf.slice(0, commaIdx));
        if (!isNaN(durSeconds) && durSeconds > 0) {
          pendingDurationMs = Math.round(durSeconds * 1000);
        }
        const titlePart = rawInf.slice(commaIdx + 1).trim();
        const hyphenIdx = titlePart.indexOf(" - ");
        if (hyphenIdx !== -1) {
          pendingArtist = titlePart.slice(0, hyphenIdx).trim();
          pendingTitle = titlePart.slice(hyphenIdx + 3).trim();
        } else {
          pendingTitle = titlePart;
        }
      }
      continue;
    }

    if (line.startsWith("#")) {
      // Ignore other comments/directives
      continue;
    }

    // This line is a file path
    tracks.push({
      path: line,
      title: pendingTitle,
      artist: pendingArtist,
      durationMs: pendingDurationMs,
    });

    pendingTitle = undefined;
    pendingArtist = undefined;
    pendingDurationMs = undefined;
  }

  return {
    name: defaultName,
    tracks,
  };
}

/**
 * Resolves imported tracks through the backend library_resolve_playlist_tracks command
 */
export async function resolvePlaylistTracks(parsed: ParsedPlaylist): Promise<ResolvedPlaylist> {
  const queries: TrackResolveQuery[] = parsed.tracks.map((t) => ({
    path: t.path,
    title: t.title,
    artist: t.artist,
    album: t.album,
    duration_ms: t.durationMs,
  }));

  if (queries.length === 0) {
    return {
      name: parsed.name,
      resolvedTrackIds: [],
      resolvedTrackPaths: [],
      totalCount: 0,
      matchedCount: 0,
      unmatchedCount: 0,
    };
  }

  const results = await library.resolvePlaylistTracks(queries);

  const resolvedTrackIds: number[] = [];
  const resolvedTrackPaths: string[] = [];
  let matchedCount = 0;
  let unmatchedCount = 0;

  for (let i = 0; i < results.length; i++) {
    const res = results[i];
    if (res && res.matched && res.track_id != null) {
      resolvedTrackIds.push(res.track_id);
      resolvedTrackPaths.push(res.resolved_path || res.input_path);
      matchedCount++;
    } else {
      unmatchedCount++;
    }
  }

  return {
    name: parsed.name,
    resolvedTrackIds,
    resolvedTrackPaths,
    totalCount: parsed.tracks.length,
    matchedCount,
    unmatchedCount,
  };
}

/**
 * Applies the Smooth Merge and 1-to-1 exact match logic:
 * - If 1-to-1 exact match: NO DUPLICATE TAB, NO MODIFICATION (skipped cleanly)
 * - If name match with extra/differing tracks: Smooth merge (appends only new tracks without duplicates)
 * - If new name: Creates new playlist tab
 */
export function applySmoothPlaylistMerge(
  currentTabs: PlaylistTab[],
  resolvedPlaylists: ResolvedPlaylist[],
  targetTabId?: string,
): { updatedTabs: PlaylistTab[]; report: MergeReport; affectedTabIds: string[] } {
  const updatedTabs = [...currentTabs];
  const affectedTabIds: string[] = [];
  const report: MergeReport = {
    identical: [],
    merged: [],
    alreadyIncluded: [],
    created: [],
    unmatchedTracks: 0,
  };

  for (const resolved of resolvedPlaylists) {
    report.unmatchedTracks += resolved.unmatchedCount;

    // If importing into a specific existing tab target
    if (targetTabId) {
      const targetIndex = updatedTabs.findIndex((t) => t.id === targetTabId);
      if (targetIndex !== -1) {
        const targetTab = updatedTabs[targetIndex];
        const existingIds = targetTab.trackIds ?? [];
        const existingPaths = targetTab.trackPaths ?? [];

        // Check exact match
        const isExact =
          existingIds.length === resolved.resolvedTrackIds.length &&
          existingIds.every((id, idx) => id === resolved.resolvedTrackIds[idx]);

        if (isExact) {
          report.identical.push({ name: targetTab.name, trackCount: existingIds.length });
          continue;
        }

        // Smooth merge
        const existingSet = new Set(existingIds);
        const existingPathSet = new Set(existingPaths.map((p) => p.toLowerCase()));
        const toAddIds: number[] = [];
        const toAddPaths: string[] = [];

        for (let i = 0; i < resolved.resolvedTrackIds.length; i++) {
          const id = resolved.resolvedTrackIds[i];
          const p = resolved.resolvedTrackPaths[i];
          if (!existingSet.has(id) && (!p || !existingPathSet.has(p.toLowerCase()))) {
            existingSet.add(id);
            toAddIds.push(id);
            if (p) {
              existingPathSet.add(p.toLowerCase());
              toAddPaths.push(p);
            }
          }
        }

        if (toAddIds.length === 0) {
          report.alreadyIncluded.push({ name: targetTab.name, trackCount: existingIds.length });
        } else {
          updatedTabs[targetIndex] = {
            ...targetTab,
            trackIds: [...existingIds, ...toAddIds],
            trackPaths: [...existingPaths, ...toAddPaths],
          };
          affectedTabIds.push(targetTab.id);
          report.merged.push({
            name: targetTab.name,
            addedCount: toAddIds.length,
            totalCount: existingIds.length + toAddIds.length,
          });
        }
        continue;
      }
    }

    // General import: match by tab name (case-insensitive) among custom & default tabs
    const targetNameNorm = resolved.name.trim().toLowerCase();
    const existingIndex = updatedTabs.findIndex(
      (t) =>
        !t.isSelection &&
        !t.isPlayingSelection &&
        t.name.trim().toLowerCase() === targetNameNorm,
    );

    if (existingIndex !== -1) {
      const existingTab = updatedTabs[existingIndex];
      const existingIds = existingTab.trackIds ?? [];
      const existingPaths = existingTab.trackPaths ?? [];

      // 1. Exact 1-to-1 match check
      const isExact =
        existingIds.length === resolved.resolvedTrackIds.length &&
        existingIds.every((id, idx) => id === resolved.resolvedTrackIds[idx]);

      if (isExact) {
        report.identical.push({ name: existingTab.name, trackCount: existingIds.length });
        continue;
      }

      // 2. Smooth merge (append non-duplicate tracks)
      const existingSet = new Set(existingIds);
      const existingPathSet = new Set(existingPaths.map((p) => p.toLowerCase()));
      const toAddIds: number[] = [];
      const toAddPaths: string[] = [];

      for (let i = 0; i < resolved.resolvedTrackIds.length; i++) {
        const id = resolved.resolvedTrackIds[i];
        const p = resolved.resolvedTrackPaths[i];
        if (!existingSet.has(id) && (!p || !existingPathSet.has(p.toLowerCase()))) {
          existingSet.add(id);
          toAddIds.push(id);
          if (p) {
            existingPathSet.add(p.toLowerCase());
            toAddPaths.push(p);
          }
        }
      }

      if (toAddIds.length === 0) {
        report.alreadyIncluded.push({ name: existingTab.name, trackCount: existingIds.length });
      } else {
        updatedTabs[existingIndex] = {
          ...existingTab,
          trackIds: [...existingIds, ...toAddIds],
          trackPaths: [...existingPaths, ...toAddPaths],
        };
        affectedTabIds.push(existingTab.id);
        report.merged.push({
          name: existingTab.name,
          addedCount: toAddIds.length,
          totalCount: existingIds.length + toAddIds.length,
        });
      }
    } else {
      // 3. New playlist creation
      const newId = `pl_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const newTab: PlaylistTab = {
        id: newId,
        name: resolved.name,
        trackIds: resolved.resolvedTrackIds,
        trackPaths: resolved.resolvedTrackPaths,
        search: "",
      };
      updatedTabs.push(newTab);
      affectedTabIds.push(newId);
      report.created.push({ name: resolved.name, trackCount: resolved.resolvedTrackIds.length });
    }
  }

  return { updatedTabs, report, affectedTabIds };
}

/**
 * Builds user-facing localized feedback message based on merge results
 */
export function formatMergeReport(report: MergeReport): string {
  const parts: string[] = [];

  if (report.created.length === 1 && report.merged.length === 0 && report.identical.length === 0 && report.alreadyIncluded.length === 0) {
    const c = report.created[0];
    return trf("Создан плейлист «{0}» ({1} треков)", c.name, c.trackCount);
  }

  if (report.merged.length === 1 && report.created.length === 0 && report.identical.length === 0 && report.alreadyIncluded.length === 0) {
    const m = report.merged[0];
    return trf("«{0}» плавно объединен: добавлено {1} треков (всего {2})", m.name, m.addedCount, m.totalCount);
  }

  if (report.identical.length === 1 && report.created.length === 0 && report.merged.length === 0 && report.alreadyIncluded.length === 0) {
    const id = report.identical[0];
    return trf("«{0}» совпадает 1-в-1 с текущим (пропущен без дублирования)", id.name);
  }

  if (report.alreadyIncluded.length === 1 && report.created.length === 0 && report.merged.length === 0 && report.identical.length === 0) {
    const ai = report.alreadyIncluded[0];
    return trf("Все треки уже присутствуют в плейлисте «{0}»", ai.name);
  }

  if (report.created.length > 0) {
    parts.push(trf("создано: {0}", report.created.length));
  }
  if (report.merged.length > 0) {
    const totalAdded = report.merged.reduce((acc, m) => acc + m.addedCount, 0);
    parts.push(trf("объединено: {0} (+{1} треков)", report.merged.length, totalAdded));
  }
  if (report.identical.length > 0) {
    parts.push(trf("без изменений (1-в-1): {0}", report.identical.length));
  }
  if (report.alreadyIncluded.length > 0) {
    parts.push(trf("уже в плейлисте: {0}", report.alreadyIncluded.length));
  }

  if (parts.length === 0) {
    return tr("В выбранном файле нет подходящих треков для импорта");
  }

  let msg = trf("Импорт завершен: {0}", parts.join(", "));
  if (report.unmatchedTracks > 0) {
    msg += trf(" ({0} файлов не найдено)", report.unmatchedTracks);
  }
  return msg;
}

/**
 * High-level function to pick, read and import playlists
 */
export async function promptAndImportPlaylists(
  currentTabs: PlaylistTab[],
  targetTabId?: string,
): Promise<{ updatedTabs: PlaylistTab[]; message: string; affectedTabIds: string[] } | null> {
  const selectedPath = await openFileDialog({
    title: targetTabId ? tr("Импортировать треки в этот плейлист") : tr("Импортировать плейлисты WaveDrift / M3U"),
    multiple: false,
    filters: [
      { name: tr("Плейлисты (*.json, *.wdp, *.m3u, *.m3u8)"), extensions: ["json", "wdp", "m3u", "m3u8"] },
      { name: tr("Все файлы (*.*)"), extensions: ["*"] },
    ],
  });

  if (!selectedPath || typeof selectedPath !== "string") {
    return null;
  }

  const content = await system.readTextFile(selectedPath);
  const parsedPlaylists = parsePlaylistFileContent(content, selectedPath);

  if (parsedPlaylists.length === 0) {
    return {
      updatedTabs: currentTabs,
      message: tr("Файл плейлиста пуст или поврежден"),
      affectedTabIds: [],
    };
  }

  const resolvedPlaylists: ResolvedPlaylist[] = [];
  for (const p of parsedPlaylists) {
    const resolved = await resolvePlaylistTracks(p);
    resolvedPlaylists.push(resolved);
  }

  const { updatedTabs, report, affectedTabIds } = applySmoothPlaylistMerge(
    currentTabs,
    resolvedPlaylists,
    targetTabId,
  );

  const message = formatMergeReport(report);
  return { updatedTabs, message, affectedTabIds };
}
