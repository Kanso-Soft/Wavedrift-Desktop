import React, { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import type { ScannedVideoItem } from "../api";
import { tr, useLanguage } from "../lib/i18n";
import { CloseIcon } from "../components/icons";

interface VideoFoldersProps {
  watchedFolders: string[];
  scannedVideos: ScannedVideoItem[];
  onAddFolder: (path: string) => void;
  onRemoveFolder: (path: string) => void;
  onRescan: () => void;
  isScanning: boolean;
  onPlayVideos: (paths: string[], startPath?: string) => void;
  onEnqueueVideos: (paths: string[]) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(1)} ${units[i]}`;
}

export const VideoFolders: React.FC<VideoFoldersProps> = ({
  watchedFolders,
  scannedVideos,
  onAddFolder,
  onRemoveFolder,
  onRescan,
  isScanning,
  onPlayVideos,
  onEnqueueVideos,
}) => {
  useLanguage();
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());

  const handleSelectFolder = async () => {
    try {
      const selected = await open({
        directory: true,
        multiple: false,
        title: tr("Выберите папку с видеофайлами для библиотеки"),
      });
      if (typeof selected === "string" && selected.trim()) {
        onAddFolder(selected);
      }
    } catch (e) {
      console.error("Failed to pick folder:", e);
    }
  };

  const toggleExpand = (folder: string) => {
    setExpandedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folder)) {
        next.delete(folder);
      } else {
        next.add(folder);
      }
      return next;
    });
  };

  // Group scanned videos by watched folder
  const folderStats = watchedFolders.map((wf) => {
    const normWf = wf.replace(/\\/g, "/").toLowerCase();
    const videos = scannedVideos.filter((v) => {
      const normVf = v.folder.replace(/\\/g, "/").toLowerCase();
      return normVf.startsWith(normWf);
    });
    const totalBytes = videos.reduce((acc, v) => acc + v.size_bytes, 0);
    const folderName = wf.replace(/\\/g, "/").split("/").filter(Boolean).pop() || wf;

    return {
      path: wf,
      name: folderName,
      videos,
      totalBytes,
    };
  });

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden text-[var(--text)]">
      {/* Header & Actions */}
      <div className="p-3.5 border-0 flex flex-col gap-2.5 flex-none bg-[var(--bg-surface)]">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <svg className="w-4.5 h-4.5 text-[var(--accent)] flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
            </svg>
            <span className="text-[14px] font-bold text-white">{tr("Каталоги видео")}</span>
            <span className="text-[13px] text-zinc-400 font-mono tabular-nums">({watchedFolders.length})</span>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={handleSelectFolder}
              className="h-8 px-3.5 bg-[var(--accent)] text-[#0b0f19] rounded-xl text-[12.5px] font-bold flex items-center gap-1.5 transition-transform hover:brightness-110 active:scale-95 shadow border-0 cursor-pointer"
            >
              <span>+</span> {tr("Папка")}
            </button>
            <button
              onClick={onRescan}
              disabled={isScanning}
              className={`h-8 px-3 bg-white/5 hover:bg-white/10 text-white rounded-xl text-[12.5px] font-semibold flex items-center gap-1.5 transition-colors border-0 cursor-pointer ${
                isScanning ? "animate-pulse opacity-60" : ""
              }`}
              title={tr("Пересканировать каталоги")}
            >
              <svg className={`w-3.5 h-3.5 ${isScanning ? "animate-spin" : ""}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="23 4 23 10 17 10"/>
                <polyline points="1 20 1 14 7 14"/>
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>
              </svg>
              <span>{isScanning ? tr("Сканирование...") : tr("Обновить")}</span>
            </button>
          </div>
        </div>

        <p className="text-[13px] text-zinc-300 leading-relaxed">
          {tr("Укажите папки на диске с фильмами, сериалами или записями для отдельной видеотеки Cinema.")}
        </p>
      </div>

      {/* Folders List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2.5">
        {watchedFolders.length === 0 ? (
          <div className="h-full flex flex-col items-center justify-center text-[var(--text-dim)] text-center p-6 gap-3">
            <div className="w-12 h-12 rounded-2xl bg-[var(--bg-surface)] border-0 flex items-center justify-center text-[var(--accent)]">
              <svg className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
                <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
              </svg>
            </div>
            <p className="text-[13px] text-zinc-300">{tr("Каталоги видео не добавлены")}</p>
            <button
              onClick={handleSelectFolder}
              className="px-4 py-2 bg-[var(--accent)] text-[#0b0f19] rounded-xl text-[12.5px] font-bold hover:brightness-110 active:scale-95 transition-all shadow-md border-0 cursor-pointer"
            >
              {tr("+ Добавить папку с видео")}
            </button>
          </div>
        ) : (
          folderStats.map((item) => {
            const isExpanded = expandedFolders.has(item.path);
            return (
              <div
                key={item.path}
                className="rounded-2xl border-0 bg-[var(--bg-surface)] !p-0 overflow-hidden shadow-sm transition-all"
              >
                {/* Folder Card Header */}
                <div className="p-3.5 flex items-center justify-between gap-2 hover:bg-white/[0.03] transition-colors">
                  <div
                    onClick={() => toggleExpand(item.path)}
                    className="flex-1 flex items-center gap-2.5 cursor-pointer min-w-0"
                  >
                    <svg className="w-4 h-4 text-[var(--accent)] flex-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
                    </svg>
                    <div className="min-w-0">
                      <h4 className="text-[14px] font-semibold text-white truncate">{item.name}</h4>
                      <p className="text-[12.5px] text-zinc-400 font-mono truncate" title={item.path}>
                        {item.path}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 flex-none">
                    <span className="studio-badge-accent font-mono text-[12.5px] tabular-nums font-semibold px-2.5 py-1">
                      {item.videos.length} {tr("видео (")}{formatBytes(item.totalBytes)})
                    </span>

                    {item.videos.length > 0 && (
                      <button
                        onClick={() => onPlayVideos(item.videos.map((v) => v.path))}
                        className="w-8 h-8 rounded-xl hover:bg-white/10 text-zinc-400 hover:text-white transition-colors border-0 flex items-center justify-center cursor-pointer"
                        title={tr("Воспроизвести всю папку")}
                      >
                        <svg className="w-4 h-4 fill-current ml-0.5" viewBox="0 0 24 24">
                          <polygon points="5 3 19 12 5 21 5 3"/>
                        </svg>
                      </button>
                    )}

                    <button
                      onClick={() => onRemoveFolder(item.path)}
                      className="w-8 h-8 rounded-xl hover:bg-[var(--accent)]/15 text-zinc-400 hover:text-[var(--accent)] transition-colors flex items-center justify-center border-0 cursor-pointer"
                      title={tr("Удалить папку из списка")}
                    >
                      <CloseIcon className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Expanded file list */}
                {isExpanded && (
                  <div className="border-0 bg-[var(--bg-well)] p-2 space-y-1 max-h-60 overflow-y-auto">
                    {item.videos.length === 0 ? (
                      <p className="text-[12.5px] text-zinc-400 italic px-2 py-1">
                        {tr("Видеофайлы не найдены")}
                      </p>
                    ) : (
                      item.videos.map((v) => (
                        <div
                          key={v.path}
                          className="group flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg hover:bg-white/5 text-[12.5px] transition-colors"
                        >
                          <span
                            onClick={() => onPlayVideos(item.videos.map((vid) => vid.path), v.path)}
                            className="truncate text-[var(--text)] hover:text-[var(--accent)] cursor-pointer flex-1"
                            title={v.name}
                          >
                            {v.name}
                          </span>
                          <div className="flex items-center gap-2 flex-none">
                            <span className="text-[12.5px] font-mono text-zinc-300 tabular-nums">
                              {formatBytes(v.size_bytes)}
                            </span>
                            <button
                              onClick={() => onEnqueueVideos([v.path])}
                              className="opacity-0 group-hover:opacity-100 text-[var(--text-dim)] hover:text-white p-0.5 rounded transition-opacity border-0 cursor-pointer"
                              title={tr("Добавить в очередь")}
                            >
                              +
                            </button>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
};
