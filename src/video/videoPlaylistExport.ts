import { save as saveFileDialog, open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { system } from "../api";
import {
  getVideoPlaylists,
  saveVideoPlaylists,
  type VideoPlaylist,
} from "./videoSettings";
import { tr, trf } from "../lib/i18n";

export interface WaveDriftCinemaPlaylistExport {
  version: 1;
  generator: "WaveDrift Cinema";
  exportedAt: number;
  playlists: Array<{
    id: string;
    name: string;
    paths: string[];
    createdAt: number;
  }>;
}

export interface VideoPlaylistMergeReport {
  createdCount: number;
  mergedCount: number;
  totalVideosCount: number;
  message: string;
}

/**
 * Exports all Cinema video playlists into a chosen JSON file
 */
export async function exportAllVideoPlaylistsToFile(): Promise<{ exportedCount: number; totalItems: number } | null> {
  const playlists = getVideoPlaylists();
  if (playlists.length === 0) {
    throw new Error(tr("Нет сохраненных видеоплейлистов для экспорта"));
  }

  const exportData: WaveDriftCinemaPlaylistExport = {
    version: 1,
    generator: "WaveDrift Cinema",
    exportedAt: Date.now(),
    playlists,
  };

  const jsonContent = JSON.stringify(exportData, null, 2);
  const now = new Date();
  const dateStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const defaultPath = `wavedrift-cinema-playlists-${dateStr}.json`;

  const selectedPath = await saveFileDialog({
    title: tr("Экспорт видеоплейлистов Wavedrift Cinema"),
    defaultPath,
    filters: [
      {
        name: "Wavedrift Cinema Playlists (*.json)",
        extensions: ["json"],
      },
    ],
  });

  if (!selectedPath) return null;

  await system.writeTextFile(selectedPath, jsonContent);

  const totalItems = playlists.reduce((acc, p) => acc + (p.paths?.length || 0), 0);
  return { exportedCount: playlists.length, totalItems };
}

/**
 * Prompts user to pick a JSON file and imports Cinema video playlists with conflict-free merge
 */
export async function promptAndImportVideoPlaylists(): Promise<VideoPlaylistMergeReport | null> {
  const selectedPath = await openFileDialog({
    title: tr("Импорт видеоплейлистов Wavedrift Cinema"),
    multiple: false,
    filters: [
      {
        name: "Wavedrift Cinema Playlists (*.json)",
        extensions: ["json"],
      },
    ],
  });

  if (!selectedPath || typeof selectedPath !== "string") return null;

  const content = (await system.readTextFile(selectedPath)).replace(/^\uFEFF/, "");

  let parsed: any;
  try {
    parsed = JSON.parse(content);
  } catch {
    throw new Error(tr("Выбранный файл не является валидным JSON"));
  }

  let incomingPlaylists: any[] = [];
  if (Array.isArray(parsed)) {
    incomingPlaylists = parsed;
  } else if (parsed && Array.isArray(parsed.playlists)) {
    incomingPlaylists = parsed.playlists;
  } else {
    throw new Error(tr("В файле не найдены видеоплейлисты"));
  }

  if (incomingPlaylists.length === 0) {
    throw new Error(tr("Файл не содержит видеоплейлистов"));
  }

  const currentPlaylists = getVideoPlaylists();
  const playlistMap = new Map<string, VideoPlaylist>();
  for (const pl of currentPlaylists) {
    playlistMap.set(pl.name.toLowerCase().trim(), pl);
  }

  let createdCount = 0;
  let mergedCount = 0;
  let totalVideosCount = 0;

  for (const inc of incomingPlaylists) {
    const name = String(inc.name || tr("Импортированный плейлист")).trim();
    let rawPaths: string[] = [];

    if (Array.isArray(inc.paths)) {
      rawPaths = inc.paths;
    } else if (Array.isArray(inc.items)) {
      rawPaths = inc.items.map((it: any) => (typeof it === "string" ? it : it?.path)).filter(Boolean);
    }

    const paths: string[] = Array.from(
      new Set(
        rawPaths
          .filter((p) => typeof p === "string" && p.trim().length > 0)
          .map((p) => p.trim())
      )
    );

    const key = name.toLowerCase().trim();
    const existing = playlistMap.get(key);

    if (existing) {
      // Merge paths without duplicates
      const existingPathsSet = new Set(existing.paths || []);
      let added = 0;
      for (const p of paths) {
        if (!existingPathsSet.has(p)) {
          existing.paths.push(p);
          existingPathsSet.add(p);
          added++;
        }
      }
      mergedCount++;
      totalVideosCount += added;
    } else {
      // Create new
      const newPl: VideoPlaylist = {
        id: `vpl_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        name,
        paths,
        createdAt: inc.createdAt || Date.now(),
      };
      currentPlaylists.push(newPl);
      playlistMap.set(key, newPl);
      createdCount++;
      totalVideosCount += paths.length;
    }
  }

  saveVideoPlaylists(currentPlaylists);

  const parts: string[] = [];
  if (createdCount > 0) parts.push(trf("создано {0}", createdCount));
  if (mergedCount > 0) parts.push(trf("обновлено {0}", mergedCount));

  return {
    createdCount,
    mergedCount,
    totalVideosCount,
    message: trf("Импорт завершен: {0} ({1} видео)", parts.join(", "), totalVideosCount),
  };
}
