import { memo, useEffect, useRef, useState } from "react";
import { fmtTime } from "../lib/visual";
import { useSettings } from "../lib/settings";
import { tr, useLanguage } from "../lib/i18n";
import { CheckIcon } from "./icons";

interface Props {
  positionMs: number;
  durationMs: number;
  onSeek: (ms: number) => void;
  className?: string;
}

export const ClassicSeekbar = memo(function ClassicSeekbar({
  positionMs,
  durationMs,
  onSeek,
  className = "",
}: Props) {
  useLanguage();
  const [, saveSettings] = useSettings();
  const trackRef = useRef<HTMLDivElement>(null);
  const [hoverPct, setHoverPct] = useState<number | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    if (!contextMenu) return;
    const handleDown = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent) {
        if (e.key === "Escape") setContextMenu(null);
      } else {
        setContextMenu(null);
      }
    };
    const timer = setTimeout(() => {
      window.addEventListener("pointerdown", handleDown);
      window.addEventListener("keydown", handleDown);
    }, 0);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", handleDown);
      window.removeEventListener("keydown", handleDown);
    };
  }, [contextMenu]);

  const isDraggingRef = useRef(false);
  const [dragging, setDragging] = useState(false);

  const progress = durationMs > 0 ? Math.max(0, Math.min(1, positionMs / durationMs)) : 0;
  // While dragging, the thumb follows the cursor (hoverPct) instead of the
  // real playback position — the actual seek only commits
  // on release (see handlePointerUp), so it shouldn't visually snap back to
  // the pre-drag position on every frame while you're still dragging.
  const displayProgress = dragging && hoverPct !== null ? hoverPct : progress;
  const progressPct = displayProgress * 100;

  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    isDraggingRef.current = true;
    setDragging(true);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);

    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setHoverPct(ratio);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const rect = trackRef.current?.getBoundingClientRect();
    if (!rect) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setHoverPct(ratio);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (e.button === 0) {
      if (isDraggingRef.current) {
        const rect = trackRef.current?.getBoundingClientRect();
        if (rect && durationMs > 0) {
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          onSeek(Math.round(ratio * durationMs));
        }
      }
      isDraggingRef.current = false;
      setDragging(false);
      try {
        (e.target as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {}
    }
  };

  const handlePointerLeave = () => {
    if (!isDraggingRef.current) {
      setHoverPct(null);
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY });
  };

  const hoverMs = hoverPct !== null && durationMs > 0 ? Math.round(hoverPct * durationMs) : null;

  return (
    <div
      ref={trackRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      onContextMenu={handleContextMenu}
      className={`group relative flex h-full w-full cursor-pointer select-none items-center ${className}`}
    >
      {/* Background Track Line */}
      <div className="classic-slider-track">
        {/* Played Fill Line */}
        <div
          className="classic-slider-fill"
          id="classicFill"
          style={{ width: `${progressPct}%` }}
        />

        {/* Circular Thumb / Dot */}
        <div
          className="classic-slider-thumb"
          id="classicThumb"
          style={{ left: `${progressPct}%` }}
        />
      </div>

      {/* Hover Time Badge */}
      {hoverMs !== null && (
        <div
          className="pointer-events-none absolute -top-5 -translate-x-1/2 rounded-lg bg-[var(--panel-3)]/95 backdrop-blur-md px-2 py-0.5 font-mono text-xs tabular-nums font-semibold text-[var(--cyan)] shadow-2xl border-0 z-20"
          style={{ left: `${(hoverPct ?? 0) * 100}%` }}
        >
          {fmtTime(hoverMs)}
        </div>
      )}

      {/* Context Menu on Right Click */}
      {contextMenu && (
        <div
          className="fixed z-50 min-w-[240px] rounded-2xl border-0 bg-[var(--bg-surface-elevated,var(--panel-2))] backdrop-blur-2xl p-1.5 text-[13.5px] text-[var(--text-primary,var(--text))] shadow-2xl select-none"
          style={{
            left: Math.min(window.innerWidth - 250, contextMenu.x),
            top: Math.min(window.innerHeight - 160, contextMenu.y),
          }}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-[var(--text-muted,var(--text-faint))]">
            {tr("Стиль полосы перемотки")}
          </div>
          <button
            type="button"
            onClick={() => {
              saveSettings({ seekbarStyle: "waveform" });
              setContextMenu(null);
            }}
            className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 min-h-[34px] text-[13.5px] font-medium text-left text-[var(--text-primary,var(--text))] hover:bg-[var(--bg-surface-hover,var(--panel-3))] hover:text-white transition-colors"
          >
            <span>{tr("Волновой минибар (Новый)")}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              saveSettings({ seekbarStyle: "classic" });
              setContextMenu(null);
            }}
            className="flex w-full items-center justify-between rounded-lg bg-[var(--status-accent-bg,rgba(47,216,230,0.14))] px-3 py-1.5 min-h-[34px] text-[13.5px] font-semibold text-[var(--cyan,#2fd8e6)] text-left transition-colors"
          >
            <span>{tr("Классический слайдер (Старый)")}</span>
            <CheckIcon className="h-4 w-4 text-[var(--cyan,#2fd8e6)]" />
          </button>
        </div>
      )}
    </div>
  );
});
