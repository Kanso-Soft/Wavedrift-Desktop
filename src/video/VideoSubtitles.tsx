import React, { useEffect } from "react";
import type { SubtitleCue } from "./subtitles";
import type { SubtitleTrackInfo } from "../api";
import type { VideoSettings } from "./videoSettings";
import { tr, useLanguage } from "../lib/i18n";
import { CheckIcon, CloseIcon } from "../components/icons";

interface SubtitleOverlayProps {
  activeCue?: SubtitleCue | null;
  activeCues?: SubtitleCue[] | null;
  settings: VideoSettings;
}

export const SubtitleOverlay: React.FC<SubtitleOverlayProps> = ({ activeCue, activeCues, settings }) => {
  useLanguage();
  if (!settings.subtitlesEnabled) return null;

  const cuesToRender = (activeCues && activeCues.length > 0)
    ? activeCues
    : (activeCue && activeCue.text ? [activeCue] : []);

  if (cuesToRender.length === 0) return null;

  return (
    <div className="absolute inset-x-0 bottom-16 pointer-events-none flex flex-col items-center justify-end px-6 z-20 select-none gap-2">
      {cuesToRender.map((cue) => (
        <div
          key={cue.id}
          className="inline-block max-w-[85%] text-center font-sans font-medium leading-relaxed px-4 py-1.5 rounded-lg bg-black/85 shadow-lg transition-all duration-100"
          style={{
            fontSize: `${settings.subtitleFontSize}px`,
            color: settings.subtitleColor,
            textShadow: "0 2px 4px rgba(0, 0, 0, 0.95), 0 0 2px #000",
          }}
        >
          {cue.text.split("\n").map((line, idx) => (
            <div key={idx}>{line}</div>
          ))}
        </div>
      ))}
    </div>
  );
};

interface SubtitleDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  tracks: SubtitleTrackInfo[];
  selectedTrackId: string | null;
  onSelectTrack: (trackId: string | null) => void;
  onLoadExternalFile: () => void;
  settings: VideoSettings;
  onUpdateSettings: (patch: Partial<VideoSettings>) => void;
}

export const SubtitleDrawer: React.FC<SubtitleDrawerProps> = ({
  isOpen,
  onClose,
  tracks,
  selectedTrackId,
  onSelectTrack,
  onLoadExternalFile,
  settings,
  onUpdateSettings,
}) => {
  useLanguage();
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="absolute right-0 top-0 bottom-0 w-96 max-w-[92vw] bg-[var(--panel)] border-l-0 z-40 p-5 flex flex-col shadow-[-8px_0_32px_rgba(0,0,0,0.8)] animate-in slide-in-from-right duration-200 text-[var(--text)]">
      <div className="flex items-center justify-between pb-3.5 border-0">
        <h3 className="text-[15px] font-bold text-white tracking-wide flex items-center gap-2">
          <svg className="w-4 h-4 text-[var(--accent)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="2" y="4" width="20" height="16" rx="2" ry="2"/>
            <path d="M7 15h4M15 15h2M7 11h2M13 11h4"/>
          </svg>
          <span>{tr("Субтитры")}</span>
        </h3>
        <button
          onClick={onClose}
          className="text-[var(--text-dim)] hover:text-[var(--text)] p-1.5 rounded-xl hover:bg-white/5 transition-colors flex items-center justify-center border-0"
        >
          <CloseIcon className="h-4 w-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto space-y-4 py-4 text-[12.5px]">
        {/* Toggle master */}
        <div className="flex items-center justify-between bg-[var(--panel-2)]/70 p-3 rounded-2xl border-0 shadow-sm">
          <span className="text-[13.5px] font-bold text-white">{tr("Отображать субтитры")}</span>
          <button
            onClick={() => onUpdateSettings({ subtitlesEnabled: !settings.subtitlesEnabled })}
            className={`w-11 h-6 flex items-center rounded-full p-1 transition-colors border-0 ${
              settings.subtitlesEnabled ? "bg-[var(--accent)] justify-end" : "bg-[var(--panel-3)] justify-start"
            }`}
          >
            <div className="w-4 h-4 rounded-full bg-[#0b0f19] shadow-sm" />
          </button>
        </div>

        {/* Tracks List */}
        <div>
          <div className="text-[13.5px] font-bold text-white uppercase tracking-wider mb-2 px-1">
            {tr("Дорожки (")}{tracks.length})
          </div>
          <div className="space-y-1.5">
            <button
              onClick={() => onSelectTrack(null)}
              className={`w-full text-left px-3 py-2.5 rounded-xl transition-all flex items-center justify-between border-0 ${
                selectedTrackId === null
                  ? "bg-[var(--accent)]/15 text-[var(--accent)] font-semibold shadow-sm"
                  : "bg-[var(--panel-2)]/50 text-[var(--text)] hover:bg-[var(--panel-2)]"
              }`}
            >
              <span className="text-[13px]">{tr("Отключить субтитры")}</span>
              {selectedTrackId === null && <CheckIcon className="h-3.5 w-3.5 text-[var(--accent)] flex-none" />}
            </button>

            {tracks.map((t) => (
              <button
                key={t.id}
                onClick={() => onSelectTrack(t.id)}
                className={`w-full text-left px-3 py-2.5 rounded-xl transition-all flex items-center justify-between border-0 ${
                  selectedTrackId === t.id
                    ? "bg-[var(--accent)]/15 text-[var(--accent)] font-semibold shadow-sm"
                    : "bg-[var(--panel-2)]/50 text-[var(--text)] hover:bg-[var(--panel-2)]"
                }`}
              >
                <div className="truncate pr-2">
                  <div className="font-bold text-[13px] text-white truncate">{t.title}</div>
                  <div className="text-[12.5px] text-zinc-300 mt-0.5">{t.language} · {t.format.toUpperCase()}</div>
                </div>
                {selectedTrackId === t.id && <CheckIcon className="h-3.5 w-3.5 text-[var(--accent)] flex-none" />}
              </button>
            ))}
          </div>

          <button
            onClick={onLoadExternalFile}
            className="w-full mt-3 py-2.5 px-3 rounded-xl bg-white/5 hover:bg-white/10 text-white border-0 text-[12.5px] font-semibold transition-colors flex items-center justify-center gap-2 shadow-sm"
          >
            <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
            </svg>
            <span>{tr("Загрузить файл (.srt / .vtt)...")}</span>
          </button>
        </div>

        {/* Delay Offset Sync */}
        <div className="bg-[var(--panel-2)]/60 p-4 rounded-2xl border-0 space-y-3 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-white">{tr("Сдвиг тайминга:")}</span>
            <span className="font-mono text-[12.5px] text-[var(--accent)] font-bold tabular-nums">
              {settings.subtitleDelayMs > 0 ? `+${settings.subtitleDelayMs}` : settings.subtitleDelayMs} ms
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => onUpdateSettings({ subtitleDelayMs: settings.subtitleDelayMs - 200 })}
              className="px-2.5 py-1 bg-white/5 hover:bg-white/10 rounded-xl text-[var(--text)] border-0 text-[12.5px] font-mono tabular-nums shadow-sm"
            >
              -200ms
            </button>
            <input
              type="range"
              min={-5000}
              max={5000}
              step={100}
              value={settings.subtitleDelayMs}
              onChange={(e) => onUpdateSettings({ subtitleDelayMs: parseInt(e.target.value, 10) })}
              className="flex-1 accent-[var(--accent)] cursor-pointer"
            />
            <button
              onClick={() => onUpdateSettings({ subtitleDelayMs: settings.subtitleDelayMs + 200 })}
              className="px-2.5 py-1 bg-white/5 hover:bg-white/10 rounded-xl text-[var(--text)] border-0 text-[12.5px] font-mono tabular-nums shadow-sm"
            >
              +200ms
            </button>
          </div>
          {settings.subtitleDelayMs !== 0 && (
            <button
              onClick={() => onUpdateSettings({ subtitleDelayMs: 0 })}
              className="text-[12.5px] text-zinc-300 hover:text-white underline block text-center w-full pt-1 transition-colors border-0"
            >
              {tr("Сбросить сдвиг (0 ms)")}
            </button>
          )}
        </div>

        {/* Font size */}
        <div className="bg-[var(--panel-2)]/60 p-4 rounded-2xl border-0 space-y-3 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[13px] font-semibold text-white">{tr("Размер шрифта:")}</span>
            <span className="font-mono text-[12.5px] text-[var(--accent)] font-bold tabular-nums">{settings.subtitleFontSize}px</span>
          </div>
          <input
            type="range"
            min={16}
            max={44}
            step={2}
            value={settings.subtitleFontSize}
            onChange={(e) => onUpdateSettings({ subtitleFontSize: parseInt(e.target.value, 10) })}
            className="w-full accent-[var(--accent)] cursor-pointer"
          />
        </div>

        {/* Color */}
        <div className="bg-[var(--panel-2)]/60 p-4 rounded-2xl border-0 flex items-center justify-between shadow-sm">
          <span className="text-[13px] font-semibold text-white">{tr("Цвет текста:")}</span>
          <div className="flex gap-2">
            {["#ffffff", "#fef08a", "#67e8f9", "#86efac"].map((color) => (
              <button
                key={color}
                onClick={() => onUpdateSettings({ subtitleColor: color })}
                className={`w-7 h-7 rounded-full border-2 transition-transform shadow ${
                  settings.subtitleColor === color ? "scale-110 border-[var(--accent)] shadow-[0_0_8px_var(--accent)]" : "border-transparent"
                }`}
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
