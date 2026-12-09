import { memo } from "react";
import { useIsReplayGainScanning } from "./ReplayGainPill";
import { tr, trf, useLanguage } from "../lib/i18n";

interface SlimNavRailProps {
  layoutMode: "studio" | "showcase";
  onSetLayoutMode: (mode: "studio" | "showcase") => void;
  onTransferToShowcase: () => void;
  isDragging: boolean;
  isShowcaseHovered: boolean;
  converterOpen: boolean;
  onOpenConverter: () => void;
  libraryOpen: boolean;
  onToggleLibrary: () => void;
  foldersOpen: boolean;
  onToggleFolders: () => void;
  favoritesOpen: boolean;
  onOpenFavorites: () => void;
  favoritesCount: number;
  cinemaEnabled: boolean;
  onOpenCinema: () => void;
  onToggleLyrics: () => void;
  isLyricsOpen: boolean;
  settingsOpen: boolean;
  onOpenSettings: () => void;
  isScanning: boolean;
  foldersCount: number;
  rescanBtnRef: React.RefObject<HTMLButtonElement | null>;
  foldersBtnRef: React.RefObject<HTMLButtonElement | null>;
  libraryPopoverContent: React.ReactNode;
  foldersPopoverContent: React.ReactNode;
}

export const SlimNavRail = memo(function SlimNavRail({
  layoutMode,
  onSetLayoutMode,
  onTransferToShowcase,
  isDragging,
  isShowcaseHovered,
  converterOpen,
  onOpenConverter,
  libraryOpen,
  onToggleLibrary,
  foldersOpen,
  onToggleFolders,
  favoritesOpen,
  onOpenFavorites,
  favoritesCount,
  cinemaEnabled,
  onOpenCinema,
  onToggleLyrics,
  isLyricsOpen,
  settingsOpen,
  onOpenSettings,
  isScanning,
  foldersCount,
  rescanBtnRef,
  foldersBtnRef,
  libraryPopoverContent,
  foldersPopoverContent,
}: SlimNavRailProps) {
  useLanguage();
  const isRgScanning = useIsReplayGainScanning();
  return (
    <aside className="slim-nav-rail select-none flex-none" aria-label={tr("Панель навигации")}>
      {/* ── Верхняя группа: Режимы и Инструменты ── */}
      <div className="rail-group">
        {/* Режим Студии (Фасетные фильтры) */}
        <button
          id="btnModeStudio"
          type="button"
          onClick={() => onSetLayoutMode("studio")}
          title={tr("Студия — колонки и плейлисты")}
          className={`rail-btn ${layoutMode === "studio" ? "active" : ""}`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="4" y1="21" x2="4" y2="14" />
            <line x1="4" y1="10" x2="4" y2="3" />
            <line x1="12" y1="21" x2="12" y2="12" />
            <line x1="12" y1="8" x2="12" y2="3" />
            <line x1="20" y1="21" x2="20" y2="16" />
            <line x1="20" y1="12" x2="20" y2="3" />
            <line x1="1" y1="14" x2="7" y2="14" />
            <line x1="9" y1="8" x2="15" y2="8" />
            <line x1="17" y1="16" x2="23" y2="16" />
          </svg>
        </button>

        {/* Режим Витрины (Сетка альбомов) */}
        <button
          id="btnModeShowcase"
          type="button"
          data-drop-showcase="true"
          onClick={onTransferToShowcase}
          title={tr("Витрина альбомов (нажмите или перетащите сюда треки)")}
          className={`rail-btn ${
            isDragging && isShowcaseHovered
              ? "active ring-2 ring-[var(--accent)] animate-pulse"
              : layoutMode === "showcase"
              ? "active"
              : ""
          }`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="3" y="3" width="7" height="7" rx="1.5" />
            <rect x="14" y="3" width="7" height="7" rx="1.5" />
            <rect x="14" y="14" width="7" height="7" rx="1.5" />
            <rect x="3" y="14" width="7" height="7" rx="1.5" />
          </svg>
        </button>

        <div className="rail-divider" />

        {/* Библиотека (Рескан, ReplayGain, Кэш) */}
        <div className="relative">
          <button
            ref={rescanBtnRef}
            type="button"
            onClick={onToggleLibrary}
            disabled={foldersCount === 0}
            title={tr("Библиотека — сканирование папок, ReplayGain и обложки")}
            className={`rail-btn ${libraryOpen ? "active" : ""} disabled:opacity-40 disabled:cursor-not-allowed`}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20" />
              <path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z" />
            </svg>
            {(isScanning || isRgScanning) && (
              <span className="absolute top-1 right-1 flex h-2 w-2 rounded-full bg-[var(--accent)] animate-ping" />
            )}
          </button>
          {libraryPopoverContent}
        </div>

        {/* Папки */}
        <div className="relative">
          <button
            ref={foldersBtnRef}
            type="button"
            onClick={onToggleFolders}
            title={trf("Отслеживаемые каталоги ({0})", foldersCount)}
            className={`rail-btn ${foldersOpen ? "active" : ""}`}
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
            </svg>
            {foldersCount > 0 && (
              <span className="rail-dot-indicator" title={trf("{0} папок", foldersCount)} />
            )}
          </button>
          {foldersPopoverContent}
        </div>

        {/* Избранное */}
        <button
          type="button"
          onClick={onOpenFavorites}
          title={trf("Избранное (альбомы и треки){0}", favoritesCount > 0 ? ` [${favoritesCount}]` : "")}
          className={`rail-btn ${favoritesOpen ? "active" : ""}`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
          </svg>
          {favoritesCount > 0 && (
            <span className="rail-dot-indicator text-amber-400" />
          )}
        </button>

        {/* Конвертер аудио */}
        <button
          type="button"
          onClick={onOpenConverter}
          title={tr("Пакетный конвертер аудио (FLAC, MP3, Opus, WAV)")}
          className={`rail-btn ${converterOpen ? "active" : ""}`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2" />
          </svg>
        </button>

        {/* Текст песни и караоке */}
        <button
          id="btnTopKaraoke"
          type="button"
          onClick={onToggleLyrics}
          title={tr("Синхронизированный текст песни и караоке")}
          className={`rail-btn ${isLyricsOpen ? "active" : ""}`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
            <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
            <line x1="12" y1="19" x2="12" y2="23" />
            <line x1="8" y1="23" x2="16" y2="23" />
          </svg>
        </button>

        {/* Wavedrift Cinema Video Player */}
        {cinemaEnabled && (
          <button
            type="button"
            onClick={onOpenCinema}
            title={tr("Wavedrift Cinema — видеоплеер и клипы (F8)")}
            className="rail-btn relative"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="2" y="2" width="20" height="20" rx="2.5" />
              <line x1="7" y1="2" x2="7" y2="22" />
              <line x1="17" y1="17" x2="22" y2="17" />
              <line x1="2" y1="12" x2="22" y2="12" />
              <line x1="2" y1="7" x2="7" y2="7" />
              <line x1="2" y1="17" x2="7" y2="17" />
              <line x1="17" y1="17" x2="22" y2="17" />
              <line x1="17" y1="7" x2="22" y2="7" />
            </svg>
            <span className="rail-badge-beta">β</span>
          </button>
        )}
      </div>

      {/* ── Нижняя группа: Настройки ── */}
      <div className="rail-group">
        <button
          type="button"
          onClick={onOpenSettings}
          title={tr("Настройки Wavedrift (Ctrl+P, Ctrl+,)")}
          className={`rail-btn ${settingsOpen ? "active" : ""}`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
        </button>
      </div>
    </aside>
  );
});
