import { getFacetPlural } from "./FacetColumn";
import { ReplayGainLibraryBadge } from "./ReplayGainPill";
import { folderBaseName, formatBytes } from "../lib/playlistHelpers";
import { getIntlLocale, tr, trf, useLanguage } from "../lib/i18n";

interface LibraryPopoverProps {
  total: number;
  folders: string[];
  folderStats: Record<string, { track_count: number; total_bytes: number }>;
  isScanning: boolean;
  onRescanPick: (target: string) => void;
  onClearCachePick: (target: string) => void;
}

export function LibraryPopover({
  total,
  folders,
  folderStats,
  isScanning,
  onRescanPick,
  onClearCachePick,
}: LibraryPopoverProps) {
  useLanguage();
  const statAll = folderStats["__all"];
  const allCount = statAll?.track_count ?? total;
  const allBytes = statAll?.total_bytes ?? 0;

  return (
    <div data-library-pop className="absolute left-[calc(100%+8px)] top-0 z-50 w-[470px] max-w-[calc(100vw-64px)] max-h-[min(560px,calc(100vh-140px))] flex flex-col rounded-2xl border-0 bg-[var(--bg-surface-elevated)] p-3.5 shadow-2xl backdrop-blur-md">
      <div className="flex flex-none items-center justify-between mb-1.5">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-lg bg-[var(--accent)]/15 border-0 flex items-center justify-center text-[var(--accent)]">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
            </svg>
          </div>
          <h3 className="font-display text-sm font-semibold text-[var(--text)]">{tr("Библиотека")}</h3>
        </div>
        <ReplayGainLibraryBadge isScanning={isScanning} />
      </div>
      <p className="mb-2.5 flex-none text-[12.5px] leading-relaxed text-[var(--text-dim)]">
        {tr("Сканирование файлов, расчёт ReplayGain и очистка кэша обложек по каждой папке отдельно.")}
      </p>

      <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-2">
        <div className="rounded-xl border-0 bg-[var(--bg-surface)] p-2.5 flex items-center justify-between gap-2.5 hover:bg-[var(--bg-surface-hover)] transition-all shadow-sm">
          <div className="flex-1 flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-[var(--accent)]/10 border-0 flex items-center justify-center text-[var(--accent)] flex-none">
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="3" width="20" height="18" rx="3" />
                <path d="M7 8h10M7 12h10M7 16h6" />
              </svg>
            </div>
            <div className="min-w-0">
              <h4 className="text-[13.5px] font-bold text-[var(--text)] truncate">{tr("Вся библиотека")}</h4>
              <p className="text-[12px] text-[var(--text-dim)] font-mono truncate">
                {tr("Все отслеживаемые каталоги (")}{folders.length})
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-none">
            <span className="text-[12px] font-mono text-[var(--accent)] px-2 py-0.5 bg-[var(--accent)]/10 border-0 rounded-lg whitespace-nowrap tabular-nums">
              {allCount.toLocaleString(getIntlLocale())} {getFacetPlural("track", allCount)} {allBytes > 0 ? `(${formatBytes(allBytes)})` : ""}
            </span>

            <button
              onClick={() => onRescanPick("__all")}
              disabled={isScanning}
              title={tr("Пересканировать все папки")}
              className="flex h-7 w-7 flex-none items-center justify-center rounded-lg text-[var(--text-dim)] hover:bg-[var(--accent)]/20 hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40 transition-colors border-0"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={isScanning ? "animate-spin" : ""}>
                <path d="M17 2l4 4-4 4M3 11V9a4 4 0 014-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 01-4 4H3" />
              </svg>
            </button>
            <button
              onClick={() => onClearCachePick("__all")}
              title={tr("Очистить кэш обложек для всех папок")}
              className="flex h-7 w-7 flex-none items-center justify-center rounded-lg text-[var(--text-dim)] hover:bg-red-500/20 hover:text-red-400 transition-colors border-0"
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M3 6h18M8 6V4a1 1 0 011-1h6a1 1 0 011 1v2m2 0v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6h14z" />
              </svg>
            </button>
          </div>
        </div>

        {folders.map((f) => {
          const stat = folderStats[f];
          const count = stat?.track_count ?? 0;
          const bytes = stat?.total_bytes ?? 0;
          return (
            <div key={f} className="rounded-xl border-0 bg-[var(--bg-surface)] p-2.5 flex items-center justify-between gap-2.5 hover:bg-[var(--bg-surface-hover)] transition-all shadow-sm">
              <div className="flex-1 flex items-center gap-2.5 min-w-0">
                <div className="w-7 h-7 rounded-lg bg-[var(--bg-well)] border-0 flex items-center justify-center text-[var(--accent)] flex-none">
                  <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                  </svg>
                </div>
                <div className="min-w-0">
                  <h4 className="text-[13.5px] font-bold text-[var(--text)] truncate">{folderBaseName(f)}</h4>
                  <p className="text-xs text-[var(--text-dim)] font-mono truncate" title={f}>
                    {f}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2 flex-none">
                <span className="text-[12px] font-mono text-[var(--accent)] px-2 py-0.5 bg-[var(--accent)]/10 border-0 rounded-lg whitespace-nowrap tabular-nums">
                  {count.toLocaleString(getIntlLocale())} {getFacetPlural("track", count)} {bytes > 0 ? `(${formatBytes(bytes)})` : ""}
                </span>

                <button
                  onClick={() => onRescanPick(f)}
                  disabled={isScanning}
                  title={trf("Пересканировать: {0}", f)}
                  className="flex h-7 w-7 flex-none items-center justify-center rounded-lg text-[var(--text-dim)] hover:bg-[var(--accent)]/20 hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40 transition-colors border-0"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={isScanning ? "animate-spin" : ""}>
                    <path d="M17 2l4 4-4 4M3 11V9a4 4 0 014-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 01-4 4H3" />
                  </svg>
                </button>
                <button
                  onClick={() => onClearCachePick(f)}
                  title={trf("Очистить кэш: {0}", f)}
                  className="flex h-7 w-7 flex-none items-center justify-center rounded-lg text-[var(--text-dim)] hover:bg-red-500/20 hover:text-red-400 transition-colors border-0"
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M3 6h18M8 6V4a1 1 0 011-1h6a1 1 0 011 1v2m2 0v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6h14z" />
                  </svg>
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

interface FoldersPopoverProps {
  folders: string[];
  folderStats: Record<string, { track_count: number; total_bytes: number }>;
  total: number;
  isScanning: boolean;
  clearingLibrary: boolean;
  onCleanOrphans: () => void;
  onRescanPick: (target: string) => void;
  onRemoveFolder: (folder: string) => void;
  onAddFolder: () => void;
  onAddFiles: () => void;
}

export function FoldersPopover({
  folders,
  folderStats,
  total,
  isScanning,
  clearingLibrary,
  onCleanOrphans,
  onRescanPick,
  onRemoveFolder,
  onAddFolder,
  onAddFiles,
}: FoldersPopoverProps) {
  useLanguage();
  return (
    <div data-folders-pop className="absolute left-[calc(100%+8px)] top-0 z-50 w-[470px] max-w-[calc(100vw-64px)] max-h-[min(560px,calc(100vh-140px))] flex flex-col rounded-2xl border-0 bg-[var(--bg-surface-elevated)] p-3.5 shadow-2xl backdrop-blur-md">
      <div className="flex flex-none items-center justify-between mb-1.5">
        <div className="flex items-center gap-2">
          <div className="w-6 h-6 rounded-lg bg-[var(--accent)]/15 border-0 flex items-center justify-center text-[var(--accent)]">
            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
          </div>
          <h3 className="font-display text-sm font-semibold text-[var(--text)]">{tr("Отслеживаемые папки")}</h3>
        </div>
        <span
          title={tr("Служба Windows автоматически отслеживает новые и изменённые файлы")}
          className="font-mono text-[12px] px-2 py-0.5 rounded-lg bg-emerald-500/10 border-0 text-emerald-400 font-semibold"
        >
          {tr("Автоскан: активен")}
        </span>
      </div>
      <p className="mb-2.5 flex-none text-[12.5px] leading-relaxed text-[var(--text-dim)]">
        {tr("Плеер следит только за этими папками и сам добавляет новые треки — весь диск не сканируется.")}
      </p>
      {folders.length === 0 ? (
        <div className="flex flex-col gap-1.5 rounded-xl bg-[var(--bg-surface)] p-4 text-center text-[12.5px] text-[var(--text-dim)] border-0 mb-2">
          <span>{tr("Пока ничего не выбрано")}</span>
          {total > 0 && (
            <button
              disabled={clearingLibrary}
              onClick={onCleanOrphans}
              className="mt-1 flex w-full items-center justify-center gap-1.5 rounded-xl border-0 bg-red-500/15 px-2.5 py-1.5 text-xs font-semibold text-red-400 hover:bg-red-500 hover:text-white transition-colors disabled:opacity-50"
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="flex-none">
                <polyline points="3 6 5 6 21 6" />
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
              </svg>
              <span>{clearingLibrary ? tr("Очистка...") : trf("Очистить библиотеку от старых сканов ({0})", total)}</span>
            </button>
          )}
        </div>
      ) : (
        <div className="flex-1 min-h-0 overflow-y-auto pr-1 space-y-2 mb-3">
          {folders.map((f) => {
            const stat = folderStats[f];
            const count = stat?.track_count ?? 0;
            const bytes = stat?.total_bytes ?? 0;
            return (
              <div
                key={f}
                className="rounded-xl border-0 bg-[var(--bg-surface)] p-2.5 flex items-center justify-between gap-2.5 hover:bg-[var(--bg-surface-hover)] transition-all shadow-sm"
              >
                <div className="flex-1 flex items-center gap-2.5 min-w-0">
                  <div className="w-7 h-7 rounded-lg bg-[var(--bg-well)] border-0 flex items-center justify-center text-[var(--accent)] flex-none">
                    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                    </svg>
                  </div>
                  <div className="min-w-0">
                    <h4 className="text-[13.5px] font-bold text-[var(--text)] truncate">{folderBaseName(f)}</h4>
                    <p className="text-xs text-[var(--text-dim)] font-mono truncate" title={f}>
                      {f}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-2 flex-none">
                  <span className="text-[12px] font-mono text-[var(--accent)] px-2 py-0.5 bg-[var(--accent)]/10 border-0 rounded-lg whitespace-nowrap tabular-nums">
                    {count.toLocaleString(getIntlLocale())} {getFacetPlural("track", count)} {bytes > 0 ? `(${formatBytes(bytes)})` : ""}
                  </span>

                  <button
                    onClick={() => onRescanPick(f)}
                    disabled={isScanning}
                    title={trf("Пересканировать: {0}", f)}
                    className="flex h-7 w-7 flex-none items-center justify-center rounded-lg text-[var(--text-dim)] hover:bg-[var(--accent)]/20 hover:text-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-40 transition-colors border-0"
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className={isScanning ? "animate-spin" : ""}>
                      <path d="M17 2l4 4-4 4M3 11V9a4 4 0 014-4h14M7 22l-4-4 4-4M21 13v2a4 4 0 01-4 4H3" />
                    </svg>
                  </button>

                  <button
                    title={tr("Убрать папку")}
                    className="flex h-7 w-7 flex-none items-center justify-center rounded-lg text-[var(--text-dim)] hover:bg-red-500/20 hover:text-red-400 transition-colors border-0"
                    onClick={() => onRemoveFolder(f)}
                  >
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <path d="M18 6L6 18M6 6l12 12" />
                    </svg>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
      <div className="flex flex-none gap-2 pt-2">
        <button
          onClick={onAddFolder}
          className="flex-1 flex items-center justify-center gap-1.5 rounded-xl border-0 bg-white/5 py-2 text-xs text-[var(--text-dim)] hover:bg-[var(--accent)]/15 hover:text-[var(--accent)] transition-all"
        >
          <span className="text-sm font-bold">+</span>
          <span>{tr("Папку…")}</span>
        </button>
        <button
          onClick={onAddFiles}
          className="flex-1 flex items-center justify-center gap-1.5 rounded-xl border-0 bg-white/5 py-2 text-xs text-[var(--text-dim)] hover:bg-[var(--accent)]/15 hover:text-[var(--accent)] transition-all"
        >
          <span className="text-sm font-bold">+</span>
          <span>{tr("Файлы…")}</span>
        </button>
      </div>
    </div>
  );
}
