import { memo, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { player } from "../api";
import type { PlaybackOrder, Track } from "../types";
import { dbToLinear, fmtDb, fmtTime, linearToDb } from "../lib/visual";
import { useSettings } from "../lib/settings";
import { WaveformSeekbar } from "./WaveformSeekbar";
import { ClassicSeekbar } from "./ClassicSeekbar";
import { MenuPortal, useMenu, type MenuItem } from "./Dropdown";
import { tr, trf, useLanguage } from "../lib/i18n";
import { appStorage } from "../lib/appStorage";
import { QueueListIcon } from "./icons";

interface Props {
  currentTrack: Track | null;
  vizOn: boolean;
  onToggleViz: () => void;
  explicitQueueCount?: number;
  onOpenUpNext?: () => void;
}

export const TransportBar = memo(function TransportBar({
  currentTrack,
  vizOn,
  onToggleViz,
  explicitQueueCount = 0,
  onOpenUpNext,
}: Props) {
  useLanguage();
  const [settings] = useSettings();
  const [playing, setPlaying] = useState(false);
  const [positionMs, setPositionMs] = useState(0);
  const [durationMs, setDurationMs] = useState(0);
  const [isExclusive, setIsExclusive] = useState(false);
  const [exclusiveStatus, setExclusiveStatus] = useState("shared");
  const [stopAfterCurrent, setStopAfterCurrent] = useState(false);
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [nextPreview, setNextPreview] = useState<string | null>(null);
  const [prevPreview, setPrevPreview] = useState<string | null>(null);

  const [volumeDb, setVolumeDb] = useState(() => {
    try {
      const saved = appStorage.getItem("wavedrift.volumeDb.v1");
      if (saved !== null) {
        const parsed = parseFloat(saved);
        if (!isNaN(parsed) && parsed >= -100 && parsed <= 0) return parsed;
      }
    } catch {
      /* ignore */
    }
    return 0;
  });
  const [order, setOrder] = useState<PlaybackOrder>("default");
  const seekingRef = useRef(false);
  const modeMenu = useMenu();

  const [zoom, setZoom] = useState(() => {
    try {
      const saved = appStorage.getItem("wavedrift_ui_zoom");
      if (saved) {
        const p = parseInt(saved, 10);
        if (p >= 70 && p <= 160) return p;
      }
    } catch {}
    return 100;
  });
  const [zoomOpen, setZoomOpen] = useState(false);
  const zoomPopoverRef = useRef<HTMLDivElement | null>(null);

  const applyZoom = (newZoom: number) => {
    const clamped = Math.max(70, Math.min(160, Math.round(newZoom)));
    setZoom(clamped);
    try {
      appStorage.setItem("wavedrift_ui_zoom", String(clamped));
      const canvas = document.getElementById("workspaceCanvas");
      if (canvas) {
        canvas.style.zoom = String(clamped / 100);
      }
    } catch {}
  };

  useEffect(() => {
    const canvas = document.getElementById("workspaceCanvas");
    if (canvas) {
      canvas.style.zoom = String(zoom / 100);
    }
  }, [zoom]);

  useEffect(() => {
    if (!zoomOpen) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (zoomPopoverRef.current && !zoomPopoverRef.current.contains(e.target as Node)) {
        setZoomOpen(false);
      }
    };
    window.addEventListener("pointerdown", handleClickOutside);
    return () => window.removeEventListener("pointerdown", handleClickOutside);
  }, [zoomOpen]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey) {
        if (e.key === "=" || e.key === "+") {
          e.preventDefault();
          applyZoom(zoom + 5);
        } else if (e.key === "-") {
          e.preventDefault();
          applyZoom(zoom - 5);
        } else if (e.key === "0") {
          e.preventDefault();
          applyZoom(100);
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [zoom]);

  const refreshState = async () => {
    try {
      const s = await player.snapshot();
      setPlaying(s.playing);
      setPositionMs(s.position_ms);
      setDurationMs(s.duration_ms);
      setIsExclusive(Boolean(s.is_exclusive));
      setExclusiveStatus(s.exclusive_status || "shared");

      const qs = await player.queueSnapshot();
      setOrder(qs.order);
      setStopAfterCurrent(qs.stop_after_current);
      setAutoAdvance(qs.auto_advance);
      if (appStorage.getItem("wavedrift.volumeDb.v1") === null && s.volume > 0) {
        setVolumeDb(linearToDb(s.volume));
      }
    } catch (e) {
      /* ignore */
    }
  };

  useEffect(() => {
    let active = true;
    try {
      const saved = appStorage.getItem("wavedrift.volumeDb.v1");
      if (saved !== null) {
        const parsed = parseFloat(saved);
        if (!isNaN(parsed) && parsed >= -100 && parsed <= 0) {
          player.setVolume(dbToLinear(parsed));
        }
      }
    } catch {}

    refreshState();

    const unlistenProgress = listen<{ position_ms: number; duration_ms: number }>(
      "player:progress",
      (e) => {
        if (!seekingRef.current && active) {
          setPositionMs(e.payload.position_ms);
          if (e.payload.duration_ms > 0) setDurationMs(e.payload.duration_ms);
        }
      },
    );

    const unlistenTrack = listen("player:track_changed", () => {
      if (active) refreshState();
    });

    const unlistenState = listen<string>("player:state", () => {
      if (active) refreshState();
    });

    return () => {
      active = false;
      unlistenProgress.then((u) => u());
      unlistenTrack.then((u) => u());
      unlistenState.then((u) => u());
    };
  }, []);

  const cycleShuffle = async () => {
    let next: PlaybackOrder = "shuffle";
    if (order === "shuffle") next = "random";
    else if (order === "random") next = "default";
    else next = "shuffle";
    setOrder(next);
    await player.setPlaybackOrder(next);
  };

  const cycleRepeat = async () => {
    let next: PlaybackOrder = "repeat_playlist";
    if (order === "repeat_playlist") next = "repeat_track";
    else if (order === "repeat_track") next = "default";
    else next = "repeat_playlist";
    setOrder(next);
    await player.setPlaybackOrder(next);
  };

  const toggleStopAfterCurrent = async () => {
    const nextVal = !stopAfterCurrent;
    setStopAfterCurrent(nextVal);
    await player.setStopAfterCurrent(nextVal);
  };

  const toggleAutoAdvance = async () => {
    const nextVal = !autoAdvance;
    setAutoAdvance(nextVal);
    await player.setAutoAdvance(nextVal);
  };

  const handleNextHover = async () => {
    try {
      if (stopAfterCurrent) {
        setNextPreview(tr("Остановка (включен Стоп после трека)"));
        return;
      }
      if (!autoAdvance) {
        setNextPreview(tr("Остановка (выключен автопереход)"));
        return;
      }
      const t = await player.peekNext();
      if (t) {
        setNextPreview(trf("Далее: {0} — {1}", t.title, t.artist));
      } else {
        setNextPreview(tr("Конец плейлиста"));
      }
    } catch {}
  };

  const handlePrevHover = async () => {
    try {
      const t = await player.peekPrev();
      if (t) {
        setPrevPreview(trf("Назад: {0} — {1}", t.title, t.artist));
      } else {
        setPrevPreview(tr("В начало трека"));
      }
    } catch {}
  };

  const openModeMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const items: MenuItem[] = [
      {
        label: tr("Порядок воспроизведения"),
        value: "header_order",
        children: [
          { label: tr("Прямой (до конца списка)"), value: "order_default", selected: order === "default" },
          { label: tr("Повтор плейлиста"), value: "order_repeat_playlist", selected: order === "repeat_playlist" },
          { label: tr("Повтор одного трека"), value: "order_repeat_track", selected: order === "repeat_track" },
          { label: tr("Случайный порядок (Shuffle)"), value: "order_shuffle", selected: order === "shuffle" },
          { label: tr("Случайный выбор (Random)"), value: "order_random", selected: order === "random" },
        ],
      },
      { label: "", value: "sep1", sep: true },
      {
        label: tr("Остановить после этого трека (SAC)"),
        value: "toggle_sac",
        selected: stopAfterCurrent,
      },
      {
        label: tr("Автопереход к следующей дорожке"),
        value: "toggle_auto_advance",
        selected: autoAdvance,
      },
      {
        label: tr("Останавливаться после каждого трека"),
        value: "toggle_single",
        selected: !autoAdvance,
      },
      { label: "", value: "sep2", sep: true },
      { label: tr("Стоп (сброс в начало)"), value: "act_stop" },
      { label: tr("Перемотка: назад на 5 сек"), value: "act_rewind_5" },
      { label: tr("Перемотка: вперед на 5 сек"), value: "act_forward_5" },
      { label: tr("Спектроанализатор (F9)"), value: "act_toggle_viz", selected: vizOn },
    ];

    modeMenu.openAtPoint(e.clientX, e.clientY, items, async (val) => {
      if (val === "order_default") {
        setOrder("default");
        await player.setPlaybackOrder("default");
      } else if (val === "order_repeat_playlist") {
        setOrder("repeat_playlist");
        await player.setPlaybackOrder("repeat_playlist");
      } else if (val === "order_repeat_track") {
        setOrder("repeat_track");
        await player.setPlaybackOrder("repeat_track");
      } else if (val === "order_shuffle") {
        setOrder("shuffle");
        await player.setPlaybackOrder("shuffle");
      } else if (val === "order_random") {
        setOrder("random");
        await player.setPlaybackOrder("random");
      } else if (val === "toggle_sac") {
        await toggleStopAfterCurrent();
      } else if (val === "toggle_auto_advance") {
        await toggleAutoAdvance();
      } else if (val === "toggle_single") {
        const nextVal = autoAdvance;
        setAutoAdvance(!nextVal);
        await player.setAutoAdvance(!nextVal);
      } else if (val === "act_stop") {
        await player.stop();
      } else if (val === "act_rewind_5") {
        await player.seekRelative(-5000);
      } else if (val === "act_forward_5") {
        await player.seekRelative(5000);
      } else if (val === "act_toggle_viz") {
        onToggleViz();
      }
    });
  };

  const applyVolume = (db: number) => {
    const clamped = Math.max(-100, Math.min(0, Math.round(db * 10) / 10));
    setVolumeDb(clamped);
    player.setVolume(dbToLinear(clamped));
    try {
      appStorage.setItem("wavedrift.volumeDb.v1", String(clamped));
    } catch {}
  };

  return (
    <div className="header-player-row">
      {/* ── Блок кнопок управления (ModernUI / Fluent 2 Transport Controls) ── */}
      <div className="player-buttons-group">
        {/* Случайный порядок */}
        <button
          onClick={cycleShuffle}
          onContextMenu={openModeMenu}
          title={
            order === "random"
              ? tr("Порядок: случайный выбор (Random) (ПКМ: меню)")
              : order === "shuffle"
              ? tr("Порядок: случайный порядок (Shuffle) (ПКМ: меню)")
              : tr("Случайный порядок (Shuffle) (ПКМ: меню)")
          }
          className={`ctrl-btn relative ${
            order === "shuffle" || order === "random" ? "active" : ""
          }`}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="16 3 21 3 21 8" />
            <line x1="4" y1="20" x2="21" y2="3" />
            <polyline points="21 16 21 21 16 21" />
            <line x1="15" y1="15" x2="21" y2="21" />
            <line x1="4" y1="4" x2="9" y2="9" />
          </svg>
          {order === "random" && (
            <span className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent)] text-black font-mono text-xs font-black leading-none pointer-events-none select-none shadow-sm">
              R
            </span>
          )}
        </button>

        {/* Предыдущий трек */}
        <button
          onClick={(e) => {
            if (e.shiftKey || positionMs <= 2000) {
              player.prev();
            } else {
              player.seek(0);
            }
          }}
          onMouseEnter={handlePrevHover}
          title={prevPreview ? trf("{0} (Shift+клик: принудительно предыдущий)", prevPreview) : tr("Предыдущий трек")}
          className="ctrl-btn"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polygon points="19 20 9 12 19 4 19 20" fill="currentColor" stroke="none" />
            <line x1="5" y1="19" x2="5" y2="5" strokeWidth="2.5" />
          </svg>
        </button>

        {/* Главная кнопка Play / Pause */}
        <button
          onClick={() => player.togglePause()}
          title={playing ? tr("Пауза (Пробел)") : tr("Воспроизведение (Пробел)")}
          className="ctrl-btn ctrl-btn-play"
          id="topPlayBtn"
        >
          {playing ? (
            <svg id="topPlayIcon" width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <rect x="6" y="4" width="4" height="16" rx="1.5" />
              <rect x="14" y="4" width="4" height="16" rx="1.5" />
            </svg>
          ) : (
            <svg id="topPlayIcon" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" style={{ marginLeft: "2px" }}>
              <polygon points="6 4 20 12 6 20" />
            </svg>
          )}
        </button>

        {/* Следующий трек */}
        <button
          onClick={() => player.next()}
          onMouseEnter={handleNextHover}
          title={nextPreview ? nextPreview : tr("Следующий трек")}
          className="ctrl-btn"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polygon points="5 4 15 12 5 20 5 4" fill="currentColor" stroke="none" />
            <line x1="19" y1="5" x2="19" y2="19" strokeWidth="2.5" />
          </svg>
        </button>

        {/* Повтор трека / плейлиста */}
        <button
          onClick={cycleRepeat}
          onContextMenu={openModeMenu}
          title={
            order === "repeat_track"
              ? tr("Порядок: повтор одного трека (ПКМ: меню)")
              : order === "repeat_playlist"
              ? tr("Порядок: повтор плейлиста (ПКМ: меню)")
              : tr("Повтор (Repeat) (ПКМ: меню)")
          }
          className={`ctrl-btn relative ${
            order === "repeat_playlist" || order === "repeat_track" ? "active" : ""
          }`}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <polyline points="17 1 21 5 17 9" />
            <path d="M3 11V9a4 4 0 0 1 4-4h14" />
            <polyline points="7 23 3 19 7 15" />
            <path d="M21 13v2a4 4 0 0 1-4 4H3" />
          </svg>
          {order === "repeat_track" && (
            <span className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent)] text-black font-mono text-xs font-black leading-none pointer-events-none select-none shadow-sm">
              1
            </span>
          )}
          {stopAfterCurrent && (
            <span className="absolute -top-0.5 -right-0.5 flex h-2 w-2 rounded-full bg-amber-400 border-0 shadow-[0_0_6px_rgba(251,191,36,0.9)]" title={tr("SAC (Остановка после трека) активна")} />
          )}
        </button>
        {onOpenUpNext && (
          <button
            type="button"
            onClick={onOpenUpNext}
            title={
              explicitQueueCount > 0
                ? trf("Очередь «Далее» (вручную добавлено: {0})", explicitQueueCount)
                : tr("Очередь воспроизведения «Далее» (Up Next)")
            }
            className={`ctrl-btn relative ${explicitQueueCount > 0 ? "active" : ""}`}
          >
            <QueueListIcon className="w-[15px] h-[15px]" />
            {explicitQueueCount > 0 && (
              <span className="absolute -bottom-1 -right-1 flex min-w-[16px] h-4 px-1 items-center justify-center rounded-full bg-[var(--accent)] text-black font-mono text-xs font-black leading-none pointer-events-none select-none shadow-sm tabular-nums">
                {explicitQueueCount > 99 ? "99+" : explicitQueueCount}
              </span>
            )}
          </button>
        )}
      </div>

      {/* ── Центральная область: Инфо о треке + Сикбар (Seekbar Deck) ── */}
      <div className="seek-container-deck">
        <div className="track-title-strip">
          <div className="flex items-center gap-2 min-w-0 flex-1 mr-4 overflow-hidden">
            <span
              id="topPlayingTitle"
              className="truncate text-[13.5px] tracking-tight flex items-center gap-2 min-w-0 h-[24px]"
              title={
                currentTrack
                  ? trf("{0} — {1}{2}", currentTrack.title || tr("Трек"), currentTrack.artist || tr("Неизвестный исполнитель"), currentTrack.codec
                        ? ` • ${currentTrack.codec.toUpperCase()}${
                            currentTrack.sample_rate ? ` ${(currentTrack.sample_rate / 1000).toFixed(1)} kHz` : ""
                          }${currentTrack.bitrate_kbps ? ` ${currentTrack.bitrate_kbps} kbps` : ""}`
                        : "")
                  : undefined
              }
            >
              {currentTrack ? (
                <>
                  <span className="font-semibold text-[var(--text-primary)] truncate text-[14px]">
                    {currentTrack.title || currentTrack.path?.split(/[\\/]/).pop()?.replace(/\.[^/.]+$/, "") || tr("Трек")}
                  </span>
                  <span className="text-[var(--text-muted)] opacity-60 select-none flex-none">·</span>
                  <span className="text-[var(--text-secondary)] font-normal truncate text-[13px]">
                    {currentTrack.artist || tr("Неизвестный исполнитель")}
                  </span>
                </>
              ) : (
                <span className="text-[var(--text-muted)] italic font-normal text-[13px]">{tr("Ничего не играет")}</span>
              )}
            </span>
            {isExclusive && (
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[12px] font-mono font-bold tracking-wider bg-emerald-500/15 text-emerald-400 border-0 flex-none select-none shadow-sm"
                title={`WASAPI Exclusive: ${exclusiveStatus}`}
              >
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400 animate-pulse shadow-[0_0_6px_rgba(52,211,153,0.8)]" />
                <span>EXCLUSIVE</span>
              </span>
            )}
          </div>

          {/* Таймкоды */}
          <span className="flex-none tabular-nums font-mono text-[13px] font-semibold tracking-tight text-[var(--text-secondary)] select-none inline-flex items-center h-[24px]" id="topTimeLabel">
            <span className="text-[var(--text-primary)] font-bold">{fmtTime(positionMs)}</span>
            <span className="mx-1.5 text-[var(--text-muted)] opacity-60">/</span>
            <span className="text-[var(--text-secondary)] font-medium">{fmtTime(durationMs || currentTrack?.duration_ms || 0)}</span>
          </span>
        </div>

        {/* Сикбар: Waveform или Classic Slider */}
        {settings.seekbarStyle === "classic" ? (
          <div className="classic-slider-container" id="topClassicBox" style={{ display: "flex" }}>
            <ClassicSeekbar
              positionMs={positionMs}
              durationMs={durationMs || currentTrack?.duration_ms || 0}
              onSeek={(ms) => {
                setPositionMs(ms);
                player.seek(ms);
              }}
            />
          </div>
        ) : (
          <div className="waveform-container" id="topWaveBox">
            <WaveformSeekbar
              trackId={currentTrack?.id ?? null}
              positionMs={positionMs}
              durationMs={durationMs || currentTrack?.duration_ms || 0}
              onSeek={(ms) => {
                setPositionMs(ms);
                player.seek(ms);
              }}
            />
          </div>
        )}
      </div>

      {/* ── Блок громкости и масштаба (Volume Cockpit) ── */}
      <div
        className="volume-cockpit-group select-none"
        onWheel={(e) => {
          e.preventDefault();
          const step = settings.volumeStepDb || 1.0;
          const delta = e.deltaY < 0 ? step : -step;
          applyVolume(volumeDb + delta);
        }}
      >
        {/* Верхняя строка: Zoom Trigger (слева) + dB значение (справа) */}
        <div className="volume-meta-row">
          {/* UI Optics: Zoom Trigger & Popover */}
          <div className="zoom-trigger-wrap flex-none inline-flex items-center h-[24px]" ref={zoomPopoverRef}>
            <button
              type="button"
              id="btn-zoom-trigger"
              className={`zoom-trigger-pill ${zoomOpen ? "is-open" : ""} ${zoom !== 100 ? "is-custom" : !zoomOpen ? "is-compact" : ""}`}
              onClick={() => setZoomOpen((v) => !v)}
              title={tr("Масштабирование интерфейса (Ctrl + Колёсико / Ctrl +/-)")}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" className="flex-none opacity-80">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
              {(zoom !== 100 || zoomOpen) && <span id="ui-zoom-trigger-text">{zoom}%</span>}
            </button>

            {zoomOpen && (
              <div className="zoom-popover" id="zoom-popover" style={{ display: "flex" }} onClick={(e) => e.stopPropagation()}>
                <div className="zoom-popover-header">
                  <div className="zoom-popover-title">
                    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <circle cx="11" cy="11" r="8" />
                      <line x1="21" y1="21" x2="16.65" y2="16.65" />
                    </svg>
                    <span>{tr("Масштабирование")}</span>
                  </div>
                  <button
                    type="button"
                    className="zoom-popover-reset"
                    id="btn-zoom-reset"
                    onClick={() => applyZoom(100)}
                    title={tr("Сбросить на 100% (Ctrl + 0)")}
                  >
                    <span>{tr("Сброс 100%")}</span>
                    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="flex-none">
                      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                      <path d="M3 3v5h5" />
                    </svg>
                  </button>
                </div>

                {/* Quick Presets */}
                <div className="zoom-presets-row">
                  {[80, 90, 100, 110, 125, 150].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      className={`zoom-preset-chip ${zoom === preset ? "active" : ""}`}
                      onClick={() => applyZoom(preset)}
                    >
                      {preset}%
                    </button>
                  ))}
                </div>

                {/* Precision Slider Bar */}
                <div className="zoom-slider-bar">
                  <button
                    type="button"
                    className="zoom-step-btn"
                    onClick={() => applyZoom(zoom - 5)}
                    title={tr("Уменьшить (Ctrl + -)")}
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                  </button>
                  <div className="zoom-slider-track-wrap">
                    <input
                      type="range"
                      className="zoom-range-input"
                      id="ui-zoom-slider"
                      min={70}
                      max={160}
                      step={5}
                      value={zoom}
                      onChange={(e) => applyZoom(Number(e.target.value))}
                    />
                  </div>
                  <button
                    type="button"
                    className="zoom-step-btn"
                    onClick={() => applyZoom(zoom + 5)}
                    title={tr("Увеличить (Ctrl + +)")}
                  >
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                      <line x1="12" y1="5" x2="12" y2="19" />
                      <line x1="5" y1="12" x2="19" y2="12" />
                    </svg>
                  </button>
                  <div className="zoom-input-box">
                    <input
                      type="text"
                      className="zoom-number-input"
                      id="ui-zoom-input"
                      value={zoom}
                      maxLength={3}
                      onChange={(e) => {
                        const val = parseInt(e.target.value, 10);
                        if (!isNaN(val)) applyZoom(val);
                      }}
                    />
                    <span className="zoom-input-suffix">%</span>
                  </div>
                </div>

                <div className="zoom-popover-footer">
                  <span>{tr("Горячие клавиши:")} <code>Ctrl</code> + <code>{tr("Колёсико")}</code> {tr("или")} <code>Ctrl</code> <code>+/-</code></span>
                </div>
              </div>
            )}
          </div>

          {/* dB индикатор громкости (цвет темы, двойной клик — сброс) */}
          <span
            id="topVolDb"
            onDoubleClick={() => applyVolume(0)}
            title={trf("{0} (двойной клик — сброс на 0.0 дБ, колёсико — шаг {1} дБ)", fmtDb(volumeDb), settings.volumeStepDb || 1.0)}
            className="volume-db-label"
          >
            {fmtDb(volumeDb)}
          </span>
        </div>

        {/* Нижняя строка (по центру вейвформы): чистый ползунок громкости */}
        <div className="volume-slider-row">
          <input
            type="range"
            min={-100}
            max={0}
            step={0.5}
            value={volumeDb}
            onDoubleClick={() => applyVolume(0)}
            onChange={(e) => applyVolume(Number(e.target.value))}
            title={trf("Громкость: {0} (двойной клик — сброс на 0.0 дБ)", fmtDb(volumeDb))}
            className="ui-range-slider volume-slider-clean"
            style={{
              width: "100px",
              background: `linear-gradient(to right, var(--accent) 0%, var(--accent) ${volumeDb + 100}%, rgba(255, 255, 255, 0.12) ${volumeDb + 100}%, rgba(255, 255, 255, 0.12) 100%)`,
            }}
          />
        </div>
      </div>

      <MenuPortal menu={modeMenu.menu} onClose={modeMenu.close} />
    </div>
  );
});
