import { memo, useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { player } from "../api";
import { useSettings } from "../lib/settings";
import { useWindowVisibility, isWindowCurrentlyVisible } from "../hooks/useWindowVisibility";
import { getAppSeekbarTheme, APP_THEMES, type AppThemeKey } from "../lib/themes";
import { fmtTime } from "../lib/visual";
import type { SpectrumPayload } from "../types";
import { tr, useLanguage } from "../lib/i18n";
import { CheckIcon } from "./icons";

interface Props {
  trackId: number | null;
  positionMs: number;
  durationMs: number;
  onSeek: (ms: number) => void;
  className?: string;
}

export interface SeekbarTheme {
  id: string;
  name: string;
  bg: string;
  border: string;
  playhead: string;
  text: string;
  gradientStops: [number, string][];
  centerline?: string;
  waveUnplayed?: string;
  wavePlayed?: string;
  rmsUnplayed?: string;
  rmsPlayed?: string;
  lineUnplayed?: string;
  linePlayed?: string;
}

export const SEEKBAR_THEMES: Record<string, SeekbarTheme> = {
  stock: {
    id: "stock",
    name: "Wavedrift Стоковая (Неон / Спектр)",
    bg: "#080a12",
    border: "rgba(0, 242, 254, 0.2)",
    playhead: "#00f2fe",
    text: "#00f2fe",
    gradientStops: [
      [0, "#5ef5ff"],
      [0.35, "#2fd8e6"],
      [0.65, "#2fd8e6"],
      [1, "#148694"],
    ],
  },
  neon: {
    id: "neon",
    name: "Wavedrift Неон (Cyan / Violet)",
    bg: "#0a0d16",
    border: "rgba(139, 92, 246, 0.25)",
    playhead: "#c084fc",
    text: "#a855f7",
    gradientStops: [
      [0, "#e879f9"],
      [0.35, "#c084fc"],
      [0.65, "#c084fc"],
      [1, "#7e22ce"],
    ],
  },
  obsidian: {
    id: "obsidian",
    name: "Obsidian Монохром (Хром)",
    bg: "#07080d",
    border: "rgba(255, 255, 255, 0.12)",
    playhead: "#ffffff",
    text: "#ffffff",
    gradientStops: [
      [0, "#ffffff"],
      [0.35, "#e2e8f0"],
      [0.65, "#e2e8f0"],
      [1, "#94a3b8"],
    ],
  },
  emerald: {
    id: "emerald",
    name: "Изумрудный VFD (Киберпанк)",
    bg: "#05130b",
    border: "rgba(52, 211, 153, 0.25)",
    playhead: "#34d399",
    text: "#34d399",
    gradientStops: [
      [0, "#34d399"],
      [0.35, "#10b981"],
      [0.65, "#10b981"],
      [1, "#047857"],
    ],
  },
  sunset: {
    id: "sunset",
    name: "Тёплый янтарь (Sunset)",
    bg: "#140a04",
    border: "rgba(245, 158, 11, 0.25)",
    playhead: "#fbbf24",
    text: "#fbbf24",
    gradientStops: [
      [0, "#fde047"],
      [0.35, "#f59e0b"],
      [0.65, "#f59e0b"],
      [1, "#b45309"],
    ],
  },
};

// Backward-compatibility alias
(SEEKBAR_THEMES as any).foobar = SEEKBAR_THEMES.sunset;

const MAX_WAVEFORM_CACHE = 200;
const waveformCache = new Map<number, number[]>();

function generateFallbackData(numPoints = 800): number[] {
  const result = new Array(numPoints * 2);
  for (let i = 0; i < numPoints; i++) {
    const t = i / numPoints;
    // Harmonic envelope with musical sections (verse, chorus, breakdown, outro)
    const env = Math.sin(t * Math.PI) * 0.55 + 0.45;
    const structure = Math.sin(t * 12) * 0.18 + Math.cos(t * 28) * 0.12 + 0.65;
    const beat = Math.abs(Math.sin(t * 180 * Math.PI)) * 0.14;
    const micro = Math.sin(i * 0.63) * 0.08;
    const peak = Math.max(0.12, Math.min(0.96, (structure * env + beat + micro) * 0.9));
    const rms = Math.max(0.06, peak * 0.65);
    result[i * 2] = Math.round(peak * 255);
    result[i * 2 + 1] = Math.round(rms * 255);
  }
  return result;
}

export const WaveformSeekbar = memo(function WaveformSeekbar({
  trackId,
  positionMs,
  durationMs,
  onSeek,
  className = "",
}: Props) {
  useLanguage();
  const [settings, saveSettings] = useSettings();
  const isWindowVisible = useWindowVisibility();
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [peaks, setPeaks] = useState<number[]>(() => {
    if (trackId && waveformCache.has(trackId)) {
      return waveformCache.get(trackId)!;
    }
    return generateFallbackData(800);
  });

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

  // Live spectrum state
  const targetSpectrumRef = useRef<number[]>(new Array(80).fill(0));
  const currentSpectrumRef = useRef<number[]>(new Array(80).fill(0));
  const animFrameIdRef = useRef<number | null>(null);

  const rawTheme = settings.seekbarTheme === "stock" ? "wavedrift" : settings.seekbarTheme;
  const isAutoTheme = !rawTheme || rawTheme === "auto";
  const theme = isAutoTheme
    ? getAppSeekbarTheme((settings.appTheme || "wavedrift") as AppThemeKey)
    : (rawTheme in APP_THEMES
       ? getAppSeekbarTheme(rawTheme as AppThemeKey)
       : (SEEKBAR_THEMES[rawTheme] || getAppSeekbarTheme((settings.appTheme || "wavedrift") as AppThemeKey)));

  const isSpectrumMode = settings.seekbarMode === "spectrum";

  // Fetch or cache waveform when track changes
  useEffect(() => {
    if (!trackId) {
      setPeaks(generateFallbackData(800));
      return;
    }

    if (waveformCache.has(trackId)) {
      setPeaks(waveformCache.get(trackId)!);
      return;
    }

    let active = true;
    player
      .getWaveform(trackId)
      .then((data) => {
        if (!active) return;
        if (data && data.length > 0) {
          if (waveformCache.size >= MAX_WAVEFORM_CACHE) {
            const oldest = waveformCache.keys().next().value;
            if (oldest !== undefined) waveformCache.delete(oldest);
          }
          waveformCache.set(trackId, data);
          setPeaks(data);
        } else {
          setPeaks(generateFallbackData(800));
        }
      })
      .catch((err) => {
        console.warn("Failed to load waveform:", err);
        if (active) {
          setPeaks(generateFallbackData(800));
        }
      });

    return () => {
      active = false;
    };
  }, [trackId]);

  // Listen to live spectrum when in spectrum mode
  useEffect(() => {
    if (!isSpectrumMode) return;

    let active = true;
    const unlisten = listen<SpectrumPayload | number[]>("player:spectrum", (e) => {
      if (!active) return;
      if (Array.isArray(e.payload)) {
        targetSpectrumRef.current = e.payload;
      } else if (e.payload && Array.isArray(e.payload.bars)) {
        targetSpectrumRef.current = e.payload.bars;
      }
    });

    const unlistenState = listen<string>("player:state", (e) => {
      if (!active) return;
      if (e.payload === "paused" || e.payload === "stopped" || e.payload === "track_ended") {
        targetSpectrumRef.current.fill(0);
      }
    });

    return () => {
      active = false;
      unlisten.then((u) => u());
      unlistenState.then((u) => u());
    };
  }, [isSpectrumMode]);

  // Main draw routine: High-Precision Dynamic Studio Audiogram (Continuous Organic & Hi-Res Bars)
  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const rect = container.getBoundingClientRect();
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);

    if (w <= 0 || h <= 0) return;

    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const midY = Math.round(h / 2);
    const progress = durationMs > 0 ? Math.max(0, Math.min(1, positionMs / durationMs)) : 0;
    const displayProgress = dragging && hoverPct !== null ? hoverPct : progress;
    const currentPx = Math.round(displayProgress * w);
    const hoverPx = hoverPct !== null ? Math.round(hoverPct * w) : null;

    const cs = typeof window !== "undefined" ? getComputedStyle(document.documentElement) : null;
    const accentColor = cs?.getPropertyValue("--accent")?.trim() || theme.playhead || "#2fd8e6";

    // Clear canvas
    ctx.clearRect(0, 0, w, h);

    if (isSpectrumMode) {
      // --- LIVE SPECTRUM MINIBAR ---
      const bars = currentSpectrumRef.current;
      const target = targetSpectrumRef.current;
      const numBars = Math.min(bars.length, Math.max(24, Math.floor(w / (5 * dpr))));

      for (let b = 0; b < numBars; b++) {
        const tVal = target[b] ?? 0;
        if (tVal > bars[b]) {
          bars[b] += (tVal - bars[b]) * 0.45;
        } else {
          bars[b] = Math.max(0, bars[b] * 0.88);
        }
      }

      const barSlotW = w / numBars;
      const barW = Math.max(2 * dpr, barSlotW * 0.72);
      const radius = Math.min(2 * dpr, barW / 2);

      const specGrad = ctx.createLinearGradient(0, h, 0, 0);
      const cTheme = (theme as any).colors || {
        cyan: theme.playhead || "#00f2fe",
        indigo: theme.gradientStops?.[Math.floor(((theme.gradientStops?.length) || 1) / 2)]?.[1] || "#7c3aed",
        violet: theme.gradientStops?.[((theme.gradientStops?.length) || 1) - 1]?.[1] || "#c084fc",
      };
      specGrad.addColorStop(0, cTheme.cyan);
      specGrad.addColorStop(0.55, cTheme.indigo);
      specGrad.addColorStop(1, cTheme.violet);

      const isWave = (settings.seekbarSpectrumStyle || "bars") === "wave";

      if (isWave) {
        const pts: { x: number; y: number }[] = [];
        for (let b = 0; b < numBars; b++) {
          const val = bars[b] || 0;
          const x = Math.round(b * barSlotW + barSlotW / 2);
          const y = Math.round(h - 2 * dpr - val * (h - 6 * dpr));
          pts.push({ x, y });
        }
        if (pts.length >= 2) {
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(0, h);
          ctx.lineTo(pts[0].x, pts[0].y);
          for (let i = 0; i < pts.length - 1; i++) {
            const p0 = pts[Math.max(0, i - 1)];
            const p1 = pts[i];
            const p2 = pts[i + 1];
            const p3 = pts[Math.min(pts.length - 1, i + 2)];
            const cp1x = p1.x + (p2.x - p0.x) / 6;
            const cp1y = p1.y + (p2.y - p0.y) / 6;
            const cp2x = p2.x - (p3.x - p1.x) / 6;
            const cp2y = p2.y - (p3.y - p1.y) / 6;
            ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
          }
          ctx.lineTo(w, h);
          ctx.closePath();
          ctx.fillStyle = specGrad;
          ctx.globalAlpha = 0.85;
          ctx.fill();

          ctx.strokeStyle = cTheme.cyan;
          ctx.lineWidth = Math.max(1.2, 1.8 * dpr);
          ctx.stroke();
          ctx.restore();
        }
      } else {
        for (let b = 0; b < numBars; b++) {
          const bx = b * barSlotW + (barSlotW - barW) / 2;
          const val = bars[b] || 0;
          const barH = Math.max(2 * dpr, val * (h - 6 * dpr));
          const by = h - barH - 2 * dpr;
          const isPlayed = (b * barSlotW) <= currentPx;

          ctx.fillStyle = specGrad;
          ctx.globalAlpha = isPlayed ? 1.0 : 0.25;

          if (ctx.roundRect) {
            ctx.beginPath();
            ctx.roundRect(bx, by, barW, barH, [radius, radius, 0, 0]);
            ctx.fill();
          } else {
            ctx.fillRect(bx, by, barW, barH);
          }
        }
      }
      ctx.globalAlpha = 1.0;
    } else {
      // --- RESTORED ARCHIVE CONTINUOUS WAVEFORM (DEFAULT) ---
      // Cosine S-curve interpolation + 72% RMS / 28% Peak dynamic scaling
      // Solves "кирпич" on loud master-limited tracks (preserves organic musical dynamics)
      const isPairs = peaks.length >= 800;
      const numPoints = isPairs ? Math.floor(peaks.length / 2) : peaks.length;
      const maxHalfH = midY - 2 * dpr;

      // Vertical Gradient adapted to theme colors:
      // Cohesive single-hue shading without contrasting center stripes (crest -> accent body -> base)
      const waveGrad = ctx.createLinearGradient(0, midY - maxHalfH, 0, midY + maxHalfH);
      if (theme.gradientStops && theme.gradientStops.length > 0) {
        for (const [stop, col] of theme.gradientStops) {
          waveGrad.addColorStop(stop, col);
        }
      } else {
        waveGrad.addColorStop(0, accentColor);
        waveGrad.addColorStop(0.35, accentColor);
        waveGrad.addColorStop(0.65, accentColor);
        waveGrad.addColorStop(1, accentColor);
      }

      const waveStyle = settings.seekbarWaveStyle || "continuous";

      if (waveStyle === "bars") {
        // Discrete Hi-Res Bars (SoundCloud / Spotify gold standard)
        const barW = Math.max(2.0 * dpr, 2.0);
        const gap = Math.max(1.0 * dpr, 1.0);
        const step = barW + gap;
        const numBars = Math.floor(w / step);
        const playedBars = Math.floor(numBars * displayProgress);
        const radius = Math.min(2 * dpr, barW / 2);

        for (let b = 0; b < numBars; b++) {
          const frac = numBars > 1 ? b / (numBars - 1) : 0;
          const cPt = Math.floor(frac * (numPoints - 1));
          const p = isPairs ? (peaks[cPt * 2] || 0) / 255 : (peaks[cPt] || 0) / 255;
          const r = isPairs ? (peaks[cPt * 2 + 1] || 0) / 255 : p * 0.65;

          // Non-linear musical energy: blend RMS (75%) and Peak (25%) with power curve
          const rawEnergy = r * 0.75 + p * 0.25;
          const energy = Math.pow(Math.min(1.0, Math.max(0.04, rawEnergy)), 1.65);
          const halfH = Math.max(1.5 * dpr, Math.round(energy * maxHalfH));

          const x = b * step;
          const barH = halfH * 2;
          const barY = midY - halfH;

          const isPlayed = b <= playedBars;
          const isHovered = hoverPx !== null && x <= hoverPx && x > currentPx;

          if (isPlayed) {
            ctx.fillStyle = waveGrad;
            ctx.globalAlpha = 1.0;
          } else if (isHovered) {
            ctx.fillStyle = accentColor;
            ctx.globalAlpha = 0.55;
          } else {
            ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
            ctx.globalAlpha = 1.0;
          }

          if (ctx.roundRect) {
            ctx.beginPath();
            ctx.roundRect(x, barY, barW, barH, radius);
            ctx.fill();
          } else {
            ctx.fillRect(x, barY, barW, barH);
          }
        }
        ctx.globalAlpha = 1.0;
      } else {
        // --- CLEAN SCULPTED CONTINUOUS WAVEFORM ---
        // Single unified organic wave driven by non-linear dynamic expansion (NO outer box!)
        const sampleWave = (frac: number) => {
          const exact = frac * (numPoints - 1);
          const i0 = Math.floor(exact);
          const i1 = Math.min(numPoints - 1, i0 + 1);
          const t = exact - i0;

          let p0 = 0.15;
          let p1 = 0.15;
          let r0 = 0.08;
          let r1 = 0.08;

          if (isPairs) {
            p0 = (peaks[i0 * 2] || 0) / 255;
            p1 = (peaks[i1 * 2] || 0) / 255;
            r0 = (peaks[i0 * 2 + 1] || 0) / 255;
            r1 = (peaks[i1 * 2 + 1] || 0) / 255;
          } else {
            p0 = (peaks[i0] || 0) / 255;
            p1 = (peaks[i1] || 0) / 255;
            r0 = p0 * 0.65;
            r1 = p1 * 0.65;
          }

          const pRaw = p0 + (p1 - p0) * t;
          const rRaw = r0 + (r1 - r0) * t;
          const rawEnergy = rRaw * 0.75 + pRaw * 0.25;
          const energy = Math.pow(Math.min(1.0, Math.max(0.04, rawEnergy)), 1.65);
          const halfPeak = Math.max(1.5 * dpr, Math.round(energy * maxHalfH));
          return halfPeak;
        };

        // PASS 1: Unplayed section (currentPx to w) - single clean wave at 22% opacity
        if (currentPx < w) {
          const startX = Math.max(0, currentPx);
          ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
          ctx.globalAlpha = 1.0;
          for (let x = startX; x < w; x++) {
            const frac = w > 1 ? x / (w - 1) : 0;
            const halfPeak = sampleWave(frac);
            ctx.fillRect(x, midY - halfPeak, 1, halfPeak * 2);
          }
        }

        // PASS 2: Hover scrub preview (between currentPx and hoverPx)
        if (hoverPx !== null && hoverPx > currentPx && !dragging) {
          const endHover = Math.min(w, hoverPx);
          ctx.fillStyle = accentColor;
          ctx.globalAlpha = 0.55;
          for (let x = currentPx; x < endHover; x++) {
            const frac = w > 1 ? x / (w - 1) : 0;
            const halfPeak = sampleWave(frac);
            ctx.fillRect(x, midY - halfPeak, 1, halfPeak * 2);
          }
        }

        // PASS 3: Played section (0 to currentPx) - single vibrant theme gradient
        if (currentPx > 0) {
          const endX = Math.min(w, currentPx);
          ctx.fillStyle = waveGrad;
          ctx.globalAlpha = 1.0;
          for (let x = 0; x < endX; x++) {
            const frac = w > 1 ? x / (w - 1) : 0;
            const halfPeak = sampleWave(frac);
            ctx.fillRect(x, midY - halfPeak, 1, halfPeak * 2);
          }
        }

        ctx.globalAlpha = 1.0;
      }
    }

    // Modern precision playhead needle beacon (with bright neon halo)
    if (durationMs > 0 && currentPx >= 0 && currentPx <= w) {
      // Glow halo needle
      ctx.strokeStyle = accentColor;
      ctx.globalAlpha = dragging ? 0.85 : 0.55;
      ctx.lineWidth = (dragging ? 5 : 3.5) * dpr;
      ctx.beginPath();
      ctx.moveTo(currentPx, 0);
      ctx.lineTo(currentPx, h);
      ctx.stroke();

      // Crisp solid white needle core
      ctx.globalAlpha = 1.0;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = (dragging ? 2 : 1.5) * dpr;
      ctx.beginPath();
      ctx.moveTo(currentPx, 0);
      ctx.lineTo(currentPx, h);
      ctx.stroke();
    }

    // Hover vertical dashed line (only when hovering without active dragging)
    if (!dragging && hoverPx !== null && hoverPx >= 0 && hoverPx <= w) {
      ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
      ctx.lineWidth = 1 * dpr;
      ctx.setLineDash([2 * dpr, 2 * dpr]);
      ctx.beginPath();
      ctx.moveTo(hoverPx, 0);
      ctx.lineTo(hoverPx, h);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }, [peaks, positionMs, durationMs, hoverPct, dragging, isSpectrumMode, theme, settings.seekbarWaveStyle, settings.seekbarSpectrumStyle]);

  // Animation loop for Live Spectrum mode
  useEffect(() => {
    if (!isSpectrumMode || !isWindowVisible) {
      if (!isSpectrumMode && isWindowVisible) {
        draw();
      }
      return;
    }

    let running = true;
    const targetFps = settings.visualizerFps || 60;
    const interval = 1000 / targetFps;
    let lastTime = 0;

    const loop = (time: number) => {
      if (!running || !isWindowCurrentlyVisible()) return;
      if (time - lastTime >= interval) {
        lastTime = time;
        draw();
      }
      animFrameIdRef.current = requestAnimationFrame(loop);
    };

    animFrameIdRef.current = requestAnimationFrame(loop);

    return () => {
      running = false;
      if (animFrameIdRef.current !== null) {
        cancelAnimationFrame(animFrameIdRef.current);
      }
    };
  }, [isSpectrumMode, isWindowVisible, draw, settings.visualizerFps]);

  // Redraw on static dependencies if in waveform mode or restored
  useEffect(() => {
    if (!isSpectrumMode && isWindowVisible) {
      draw();
    }
  }, [draw, isSpectrumMode, isWindowVisible]);

  // Window resize handler
  useEffect(() => {
    const handleResize = () => draw();
    window.addEventListener("resize", handleResize);
    return () => window.removeEventListener("resize", handleResize);
  }, [draw]);

  // Close context menu on outside click or Esc
  useEffect(() => {
    if (!contextMenu) return;
    const handleClick = () => setContextMenu(null);
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("click", handleClick);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("click", handleClick);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [contextMenu]);

  // Pointer event handlers for seeking. Dragging only moves
  // the preview playhead (hoverPct, drawn separately below) — the actual
  // backend seek fires once, on release, instead of on every pixel of
  // movement (which used to re-seek/flush the audio engine dozens of times
  // per drag and produced an ugly stutter/scrub sound).
  const handlePointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return; // Only primary button seeks
    e.preventDefault();
    isDraggingRef.current = true;
    setDragging(true);
    (e.target as HTMLElement).setPointerCapture(e.pointerId);

    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setHoverPct(ratio);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setHoverPct(ratio);
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    if (e.button === 0) {
      if (isDraggingRef.current) {
        const rect = containerRef.current?.getBoundingClientRect();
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

  const handleContextMenu = (e: React.PointerEvent | React.MouseEvent) => {
    e.preventDefault();
    setContextMenu({ x: e.clientX, y: e.clientY });
  };

  const hoverMs = hoverPct !== null && durationMs > 0 ? Math.round(hoverPct * durationMs) : null;

  return (
    <div
      ref={containerRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerLeave={handlePointerLeave}
      onContextMenu={handleContextMenu}
      className={`group relative h-full w-full select-none rounded-[var(--radius-sm)] overflow-hidden transition-all ${
        dragging
          ? "cursor-grabbing"
          : "cursor-pointer"
      } ${className}`}
    >
      <canvas ref={canvasRef} id="topWaveformCanvas" className="h-full w-full block" />

      {/* Floating Hover Time Badge */}
      {hoverMs !== null && (
        <div
          className={`pointer-events-none absolute -top-6 -translate-x-1/2 rounded-lg px-2 py-0.5 font-mono text-xs tabular-nums font-bold shadow-2xl z-10 transition-all border-0 ${
            dragging
              ? "bg-[var(--accent)] text-[#0b0f19] shadow-[0_0_16px_rgba(0,242,254,0.6)] scale-110 -top-7"
              : "bg-[var(--panel-3)]/95 backdrop-blur-md text-white shadow-md"
          }`}
          style={{ left: `${(hoverPct ?? 0) * 100}%` }}
        >
          {fmtTime(hoverMs)}
        </div>
      )}

      {/* Context Menu (Right Click) */}
      {contextMenu && (
        <div
          className="fixed z-50 min-w-[260px] rounded-2xl border-0 bg-[var(--bg-surface-elevated,var(--panel-2))] backdrop-blur-2xl p-1.5 text-[13.5px] text-[var(--text-primary,var(--text))] shadow-2xl select-none"
          style={{
            left: Math.min(window.innerWidth - 270, contextMenu.x),
            top: Math.min(window.innerHeight - 380, contextMenu.y),
          }}
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="px-3 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-[var(--text-muted,var(--text-faint))]">
            {tr("Режим сикбара")}
          </div>
          <button
            type="button"
            onClick={() => {
              saveSettings({ seekbarMode: "waveform" });
              setContextMenu(null);
            }}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 min-h-[34px] text-[13.5px] text-left transition-colors ${
              !isSpectrumMode
                ? "bg-[var(--status-accent-bg,rgba(47,216,230,0.14))] text-[var(--cyan,#2fd8e6)] font-semibold"
                : "text-[var(--text-primary,var(--text))] hover:bg-[var(--bg-surface-hover,var(--panel-3))] hover:text-white"
            }`}
          >
            <span>{tr("Волна (Спектрограмма)")}</span>
            {!isSpectrumMode && <CheckIcon className="h-4 w-4 text-[var(--cyan,#2fd8e6)]" />}
          </button>
          <button
            type="button"
            onClick={() => {
              saveSettings({ seekbarMode: "spectrum" });
              setContextMenu(null);
            }}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 min-h-[34px] text-[13.5px] text-left transition-colors ${
              isSpectrumMode
                ? "bg-[var(--status-accent-bg,rgba(47,216,230,0.14))] text-[var(--cyan,#2fd8e6)] font-semibold"
                : "text-[var(--text-primary,var(--text))] hover:bg-[var(--bg-surface-hover,var(--panel-3))] hover:text-white"
            }`}
          >
            <span>{tr("Живой спектр")}</span>
            {isSpectrumMode && <CheckIcon className="h-4 w-4 text-[var(--cyan,#2fd8e6)]" />}
          </button>

          {!isSpectrumMode ? (
            <>
              <div className="my-1.5 mx-1 h-px bg-white/[0.08]" />
              <div className="px-3 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-[var(--text-muted,var(--text-faint))]">
                {tr("Стиль звуковой волны")}
              </div>
              <button
                type="button"
                onClick={() => {
                  saveSettings({ seekbarWaveStyle: "continuous" });
                  setContextMenu(null);
                }}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 min-h-[34px] text-[13.5px] text-left transition-colors ${
                  (settings.seekbarWaveStyle || "continuous") === "continuous"
                    ? "bg-[var(--status-accent-bg,rgba(47,216,230,0.14))] text-[var(--cyan,#2fd8e6)] font-semibold"
                    : "text-[var(--text-primary,var(--text))] hover:bg-[var(--bg-surface-hover,var(--panel-3))] hover:text-white"
                }`}
              >
                <span>{tr("Рельефная студийная волна (DAW)")}</span>
                {(settings.seekbarWaveStyle || "continuous") === "continuous" && <CheckIcon className="h-4 w-4 text-[var(--cyan,#2fd8e6)]" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  saveSettings({ seekbarWaveStyle: "bars" });
                  setContextMenu(null);
                }}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 min-h-[34px] text-[13.5px] text-left transition-colors ${
                  settings.seekbarWaveStyle === "bars"
                    ? "bg-[var(--status-accent-bg,rgba(47,216,230,0.14))] text-[var(--cyan,#2fd8e6)] font-semibold"
                    : "text-[var(--text-primary,var(--text))] hover:bg-[var(--bg-surface-hover,var(--panel-3))] hover:text-white"
                }`}
              >
                <span>{tr("Студийные полосы (Hi-Res Bars)")}</span>
                {settings.seekbarWaveStyle === "bars" && <CheckIcon className="h-4 w-4 text-[var(--cyan,#2fd8e6)]" />}
              </button>
            </>
          ) : (
            <>
              <div className="my-1.5 mx-1 h-px bg-white/[0.08]" />
              <div className="px-3 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-[var(--text-muted,var(--text-faint))]">
                {tr("Стиль живого спектра")}
              </div>
              <button
                type="button"
                onClick={() => {
                  saveSettings({ seekbarSpectrumStyle: "bars" });
                  setContextMenu(null);
                }}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 min-h-[34px] text-[13.5px] text-left transition-colors ${
                  (settings.seekbarSpectrumStyle || "bars") === "bars"
                    ? "bg-[var(--status-accent-bg,rgba(47,216,230,0.14))] text-[var(--cyan,#2fd8e6)] font-semibold"
                    : "text-[var(--text-primary,var(--text))] hover:bg-[var(--bg-surface-hover,var(--panel-3))] hover:text-white"
                }`}
              >
                <span>{tr("Столбцы (Bands)")}</span>
                {(settings.seekbarSpectrumStyle || "bars") === "bars" && <CheckIcon className="h-4 w-4 text-[var(--cyan,#2fd8e6)]" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  saveSettings({ seekbarSpectrumStyle: "wave" });
                  setContextMenu(null);
                }}
                className={`flex w-full items-center justify-between rounded-lg px-3 py-1.5 min-h-[34px] text-[13.5px] text-left transition-colors ${
                  settings.seekbarSpectrumStyle === "wave"
                    ? "bg-[var(--status-accent-bg,rgba(47,216,230,0.14))] text-[var(--cyan,#2fd8e6)] font-semibold"
                    : "text-[var(--text-primary,var(--text))] hover:bg-[var(--bg-surface-hover,var(--panel-3))] hover:text-white"
                }`}
              >
                <span>{tr("Волна (Огибающая)")}</span>
                {settings.seekbarSpectrumStyle === "wave" && <CheckIcon className="h-4 w-4 text-[var(--cyan,#2fd8e6)]" />}
              </button>
            </>
          )}

          <div className="my-1.5 mx-1 h-px bg-white/[0.08]" />

          <div className="px-3 py-1.5 font-mono text-xs font-semibold uppercase tracking-wider text-[var(--text-muted,var(--text-faint))]">
            {tr("Стиль перемотки")}
          </div>
          <button
            type="button"
            onClick={() => {
              saveSettings({ seekbarStyle: "classic" });
              setContextMenu(null);
            }}
            className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 min-h-[34px] text-[13.5px] font-medium text-left text-[var(--text-primary,var(--text))] hover:bg-[var(--bg-surface-hover,var(--panel-3))] hover:text-white transition-colors"
          >
            <span>{tr("Классический тонкий слайдер")}</span>
          </button>
        </div>
      )}    </div>
  );
});
