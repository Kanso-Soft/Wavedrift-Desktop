import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { player } from "../api";
import { useSettings } from "../lib/settings";
import { useWindowVisibility, isWindowCurrentlyVisible } from "../hooks/useWindowVisibility";
import { APP_THEMES, hexToRgba, type AppThemeKey } from "../lib/themes";
import type { SpectrumPayload } from "../types";
import { tr, useLanguage } from "../lib/i18n";
import { appStorage } from "../lib/appStorage";

interface Props {
  visible: boolean;
  sampleRate: number;
}

const BAND_OPTIONS = [10, 20, 40, 80, 160] as const;
type BandOption = (typeof BAND_OPTIONS)[number];

export const BG_THEMES = {
  studio: {
    id: "studio",
    name: "Obsidian Studio (Стандарт)",
    top: "#0f1019",
    mid: "#090a10",
    bottom: "#050609",
    grid: "rgba(150, 160, 255, 0.05)",
    gridDash: [2, 5],
    topLine: "rgba(255, 80, 100, 0.2)",
    footerBg: "rgba(5, 6, 9, 0.85)",
    footerBorder: "rgba(150, 160, 255, 0.08)",
    meterBayBg: "rgba(4, 5, 8, 0.5)",
    meterSlotBg: "rgba(255, 255, 255, 0.03)",
    aura: true,
  },
  carbon: {
    id: "carbon",
    name: "Charcoal Slate",
    top: "#161720",
    mid: "#101118",
    bottom: "#0c0d12",
    grid: "rgba(255, 255, 255, 0.04)",
    gridDash: [] as number[],
    topLine: "rgba(255, 80, 100, 0.16)",
    footerBg: "rgba(10, 11, 16, 0.85)",
    footerBorder: "rgba(255, 255, 255, 0.06)",
    meterBayBg: "rgba(8, 9, 14, 0.6)",
    meterSlotBg: "rgba(255, 255, 255, 0.03)",
    aura: false,
  },
  oled: {
    id: "oled",
    name: "Pure OLED Dark",
    top: "#000000",
    mid: "#000000",
    bottom: "#000000",
    grid: "rgba(255, 255, 255, 0.03)",
    gridDash: [2, 6],
    topLine: "rgba(255, 60, 80, 0.16)",
    footerBg: "rgba(0, 0, 0, 0.9)",
    footerBorder: "rgba(255, 255, 255, 0.05)",
    meterBayBg: "rgba(8, 8, 8, 0.6)",
    meterSlotBg: "rgba(255, 255, 255, 0.02)",
    aura: false,
  },
  aura: {
    id: "aura",
    name: "Cyber Aura",
    top: "#0b0c1a",
    mid: "#070814",
    bottom: "#04050a",
    grid: "rgba(47, 216, 230, 0.06)",
    gridDash: [3, 4],
    topLine: "rgba(177, 88, 240, 0.22)",
    footerBg: "rgba(4, 5, 10, 0.9)",
    footerBorder: "rgba(47, 216, 230, 0.1)",
    meterBayBg: "rgba(6, 7, 16, 0.65)",
    meterSlotBg: "rgba(47, 216, 230, 0.04)",
    aura: true,
  },
  emerald: {
    id: "emerald",
    name: "Emerald Matrix",
    top: "#06130b",
    mid: "#040c07",
    bottom: "#020704",
    grid: "rgba(52, 211, 153, 0.06)",
    gridDash: [2, 4],
    topLine: "rgba(52, 211, 153, 0.25)",
    footerBg: "rgba(2, 7, 4, 0.9)",
    footerBorder: "rgba(52, 211, 153, 0.1)",
    meterBayBg: "rgba(3, 10, 6, 0.6)",
    meterSlotBg: "rgba(52, 211, 153, 0.03)",
    aura: true,
  },
  amber: {
    id: "amber",
    name: "Amber Sunset",
    top: "#140a04",
    mid: "#0e0703",
    bottom: "#080402",
    grid: "rgba(245, 158, 11, 0.06)",
    gridDash: [2, 4],
    topLine: "rgba(245, 158, 11, 0.25)",
    footerBg: "rgba(8, 4, 2, 0.9)",
    footerBorder: "rgba(245, 158, 11, 0.1)",
    meterBayBg: "rgba(12, 6, 3, 0.6)",
    meterSlotBg: "rgba(245, 158, 11, 0.03)",
    aura: true,
  },
  tokyo: {
    id: "tokyo",
    name: "Tokyo Night",
    top: "#101222",
    mid: "#0b0d18",
    bottom: "#070810",
    grid: "rgba(122, 162, 247, 0.06)",
    gridDash: [2, 4],
    topLine: "rgba(247, 118, 142, 0.25)",
    footerBg: "rgba(7, 8, 16, 0.9)",
    footerBorder: "rgba(122, 162, 247, 0.1)",
    meterBayBg: "rgba(10, 12, 24, 0.6)",
    meterSlotBg: "rgba(122, 162, 247, 0.03)",
    aura: true,
  },
} as const;

export type BgThemeKey = keyof typeof BG_THEMES;

const RIGHT_AXIS = 46;
const METER_WIDTH = 50;
const BOTTOM_AXIS = 22;
const DB_LEVELS = ["0 dB", "-10", "-20", "-30", "-40", "-50", "-60", "FL"];

// Standard studio octave landmarks for clean, readable frequency axis
const MAJOR_OCTAVE_FREQS = [30, 60, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];

function formatFrequency(f: number): string {
  if (f < 950) {
    return Math.round(f).toString();
  }
  const khz = f / 1000;
  if (khz < 10) {
    const formatted = khz.toFixed(1);
    return formatted.endsWith(".0") ? `${Math.round(khz)}K` : `${formatted}K`;
  }
  return `${Math.round(khz)}K`;
}

export function Visualizer({ visible, sampleRate }: Props) {
  useLanguage();
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 });

  // Band count state (persisted in localStorage)
  const [bandCount, setBandCount] = useState<BandOption>(() => {
    const saved = Number(appStorage.getItem("wavedrift_spectrum_bars"));
    if (BAND_OPTIONS.includes(saved as BandOption)) return saved as BandOption;
    return 80;
  });

  const bandCountRef = useRef<number>(bandCount);
  bandCountRef.current = bandCount;

  // Spectrum source: pre_dsp (raw/native) vs post_dsp (after DSP chain)
  const [spectrumSource, setSpectrumSource] = useState<"pre_dsp" | "post_dsp">(() => {
    const saved = appStorage.getItem("wavedrift_spectrum_source");
    return saved === "pre_dsp" ? "pre_dsp" : "post_dsp";
  });
  const spectrumSourceRef = useRef<"pre_dsp" | "post_dsp">(spectrumSource);
  spectrumSourceRef.current = spectrumSource;

  // Interactive badge bounds on canvas for direct click-to-toggle
  const badgeBoundsRef = useRef<{ x: number; y: number; w: number; h: number } | null>(null);
  const badgeHoverRef = useRef(false);

  const [settings, saveSettings] = useSettings();

  const handleSelectSource = (src: "pre_dsp" | "post_dsp") => {
    setSpectrumSource(src);
    spectrumSourceRef.current = src;
    appStorage.setItem("wavedrift_spectrum_source", src);
    saveSettings({ visualizerSource: src });
    player.setSpectrumSource(src).catch((err) => {
      console.error("[Visualizer] Failed to set spectrum source:", err);
    });
    setContextMenu(null);
  };

  // Sync spectrum source with backend on mount and change
  useEffect(() => {
    player.setSpectrumSource(spectrumSource).catch((err) => {
      console.error("[Visualizer] Failed to sync spectrum source:", err);
    });
  }, [spectrumSource]);

  // Background style theme state (persisted in localStorage and settings)
  const [bgTheme, setBgTheme] = useState<BgThemeKey>(() => {
    const saved = appStorage.getItem("wavedrift_viz_theme");
    if (saved && saved in BG_THEMES) return saved as BgThemeKey;
    return (settings.visualizerTheme as BgThemeKey) || "studio";
  });
  const bgThemeRef = useRef<BgThemeKey>(bgTheme);
  bgThemeRef.current = bgTheme;

  // Visualizer style: bars (columns) vs wave (smooth continuous envelope)
  const [vizStyle, setVizStyle] = useState<"bars" | "wave">(() => {
    const saved = appStorage.getItem("wavedrift_viz_style");
    if (saved === "wave" || saved === "bars") return saved;
    return settings.visualizerStyle || "bars";
  });
  const vizStyleRef = useRef<"bars" | "wave">(vizStyle);
  vizStyleRef.current = vizStyle;

  const handleSelectStyle = (st: "bars" | "wave") => {
    setVizStyle(st);
    vizStyleRef.current = st;
    appStorage.setItem("wavedrift_viz_style", st);
    saveSettings({ visualizerStyle: st });
    setContextMenu(null);
  };

  // Bidirectional synchronization with settings
  useEffect(() => {
    if (settings.visualizerStyle && settings.visualizerStyle !== vizStyle) {
      setVizStyle(settings.visualizerStyle);
      vizStyleRef.current = settings.visualizerStyle;
    }
  }, [settings.visualizerStyle]);

  useEffect(() => {
    if (settings.visualizerTheme && settings.visualizerTheme in BG_THEMES && settings.visualizerTheme !== bgTheme) {
      setBgTheme(settings.visualizerTheme as BgThemeKey);
      bgThemeRef.current = settings.visualizerTheme as BgThemeKey;
    }
  }, [settings.visualizerTheme]);

  useEffect(() => {
    if (settings.visualizerBars && BAND_OPTIONS.includes(settings.visualizerBars as BandOption) && settings.visualizerBars !== bandCount) {
      setBandCount(settings.visualizerBars as BandOption);
      bandCountRef.current = settings.visualizerBars;
    }
  }, [settings.visualizerBars]);

  useEffect(() => {
    if (settings.visualizerSource && settings.visualizerSource !== spectrumSource) {
      setSpectrumSource(settings.visualizerSource);
      spectrumSourceRef.current = settings.visualizerSource;
    }
  }, [settings.visualizerSource]);

  const spectrumThemeRef = useRef<AppThemeKey>(
    (settings.seekbarTheme && settings.seekbarTheme !== "auto" && settings.seekbarTheme !== "stock" && settings.seekbarTheme in APP_THEMES)
      ? (settings.seekbarTheme as AppThemeKey)
      : ((settings.appTheme || "wavedrift") as AppThemeKey)
  );
  useEffect(() => {
    const rawKey = settings.seekbarTheme;
    if (rawKey && rawKey !== "auto" && rawKey !== "stock" && rawKey in APP_THEMES) {
      spectrumThemeRef.current = rawKey as AppThemeKey;
    } else {
      spectrumThemeRef.current = (settings.appTheme || "wavedrift") as AppThemeKey;
    }
  }, [settings.seekbarTheme, settings.appTheme]);
  const fpsRef = useRef(settings.visualizerFps || 60);
  useEffect(() => {
    fpsRef.current = settings.visualizerFps || 60;
  }, [settings.visualizerFps]);

  const isWindowVisible = useWindowVisibility();

  const renderSceneRef = useRef<((now: number, isResize: boolean) => void) | null>(null);

  // Context menu state
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    activeSubmenu: "bands" | "theme" | "source" | "style" | null;
  } | null>(null);

  const targetBarsRef = useRef<number[]>(new Array(bandCount).fill(0));
  const currentBarsRef = useRef<number[]>(new Array(bandCount).fill(0));
  const peakBarsRef = useRef<number[]>(new Array(bandCount).fill(0));
  const peakHoldBarsRef = useRef<number[]>(new Array(bandCount).fill(0));

  const targetLRef = useRef(0);
  const targetRRef = useRef(0);
  const targetPeakLRef = useRef(0);
  const targetPeakRRef = useRef(0);
  const currentLRef = useRef(0);
  const currentRRef = useRef(0);
  const peakLRef = useRef(0);
  const peakRRef = useRef(0);
  const peakHoldLRef = useRef(0);
  const peakHoldRRef = useRef(0);

  const sampleRateRef = useRef(sampleRate);
  sampleRateRef.current = sampleRate || 44100;

  // Sync band count with backend on mount and change
  useEffect(() => {
    player.setSpectrumBars(bandCount).catch(() => {});
    appStorage.setItem("wavedrift_spectrum_bars", String(bandCount));

    targetBarsRef.current = new Array(bandCount).fill(0);
    currentBarsRef.current = new Array(bandCount).fill(0);
    peakBarsRef.current = new Array(bandCount).fill(0);
    peakHoldBarsRef.current = new Array(bandCount).fill(0);
  }, [bandCount]);

  // Robust canvas dimension synchronization that survives minimize/unminimize/restore/resize
  const syncCanvasSize = useCallback(() => {
    const el = containerRef.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;

    const rect = el.getBoundingClientRect();
    const rawW = rect.width || el.clientWidth;
    const rawH = rect.height || el.clientHeight;

    // Do not resize or crush canvas when the window is minimized or collapsed
    if (rawW < 50 || rawH < 30) return;

    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = Math.round(rawW * dpr);
    const h = Math.round(rawH * dpr);

    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
      sizeRef.current = { w, h, dpr };
    }
    // CRITICAL: Immediately paint the frame synchronously so the canvas is NEVER left black/cleared!
    renderSceneRef.current?.(performance.now(), true);
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    const canvas = canvasRef.current;
    if (!el || !canvas) return;

    // Initial sync
    syncCanvasSize();
    const initRaf = requestAnimationFrame(syncCanvasSize);

    // 1. ResizeObserver for layout changes
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const { width, height } = entry.contentRect;
      // Filter out transient 0x0 sizes when minimizing
      if (width < 50 || height < 30) return;
      syncCanvasSize();
    });
    ro.observe(el);

    // 2. Window resize (triggered by Windows WM_SIZE on restore/unminimize)
    const onWindowResize = () => {
      syncCanvasSize();
    };
    window.addEventListener("resize", onWindowResize);

    // 3. Document visibility change (triggered when unminimizing from taskbar or switching virtual desktops)
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        syncCanvasSize();
        setTimeout(syncCanvasSize, 50);
        setTimeout(syncCanvasSize, 150);
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    // 4. Focus change (when restoring minimized window via taskbar click or Alt+Tab)
    const onFocus = () => {
      syncCanvasSize();
      setTimeout(syncCanvasSize, 50);
    };
    window.addEventListener("focus", onFocus);

    // 5. Canvas context restoration (D3D11 device loss recovery)
    const onContextLost = (e: Event) => {
      e.preventDefault();
    };
    const onContextRestored = () => {
      syncCanvasSize();
    };
    canvas.addEventListener("contextlost", onContextLost);
    canvas.addEventListener("contextrestored", onContextRestored);

    return () => {
      cancelAnimationFrame(initRaf);
      ro.disconnect();
      window.removeEventListener("resize", onWindowResize);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", onFocus);
      canvas.removeEventListener("contextlost", onContextLost);
      canvas.removeEventListener("contextrestored", onContextRestored);
    };
  }, [syncCanvasSize]);

  // Listen to spectrum & stereo levels from backend
  useEffect(() => {
    let active = true;
    const unlistenSpectrum = listen<SpectrumPayload | number[]>("player:spectrum", (e) => {
      if (!active) return;
      if (Array.isArray(e.payload)) {
        targetBarsRef.current = e.payload;
      } else if (e.payload && Array.isArray(e.payload.bars)) {
        targetBarsRef.current = e.payload.bars;
        targetLRef.current = e.payload.left;
        targetRRef.current = e.payload.right;
        targetPeakLRef.current = e.payload.peak_left ?? e.payload.left;
        targetPeakRRef.current = e.payload.peak_right ?? e.payload.right;
      }
    });

    const unlistenState = listen<string>("player:state", (e) => {
      if (!active) return;
      if (e.payload === "paused" || e.payload === "stopped" || e.payload === "track_ended") {
        targetBarsRef.current.fill(0);
        targetLRef.current = 0;
        targetRRef.current = 0;
        targetPeakLRef.current = 0;
        targetPeakRRef.current = 0;
      }
    });

    return () => {
      active = false;
      unlistenSpectrum.then((u) => u());
      unlistenState.then((u) => u());
    };
  }, []);

  const menuRef = useRef<HTMLDivElement>(null);

  // Close context menu on outside click, right click elsewhere, or escape
  useEffect(() => {
    if (!contextMenu) return;
    const handleOutside = (e: MouseEvent | PointerEvent) => {
      if (menuRef.current && menuRef.current.contains(e.target as Node)) {
        return;
      }
      setContextMenu(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };

    // Defer listener registration by one tick so the triggering contextmenu/click doesn't immediately close it
    const timer = setTimeout(() => {
      window.addEventListener("pointerdown", handleOutside);
      window.addEventListener("contextmenu", handleOutside);
      window.addEventListener("keydown", handleKeyDown);
    }, 0);

    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", handleOutside);
      window.removeEventListener("contextmenu", handleOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [contextMenu]);

  // Animation render loop with delta-time physics
  useEffect(() => {
    if (!visible || !isWindowVisible) return;
    let raf = 0;
    let lastTime = performance.now();

    function renderScene(now: number, isResize: boolean) {
      if (!isWindowCurrentlyVisible()) return;

      const canvas = canvasRef.current;
      const container = containerRef.current;
      if (!canvas || !container) return;

      const cW = container.clientWidth;
      const cH = container.clientHeight;
      // If window is minimized or container is collapsed, don't draw
      if (cW < 50 || cH < 30) return;

      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const expectedW = Math.round(cW * dpr);
      const expectedH = Math.round(cH * dpr);

      // Self-healing: if canvas buffer got desynchronized from DOM container, fix immediately
      if (canvas.width !== expectedW || canvas.height !== expectedH) {
        canvas.width = expectedW;
        canvas.height = expectedH;
        sizeRef.current = { w: expectedW, h: expectedH, dpr };
      }

      const ctx = canvas.getContext("2d");
      if (!ctx) return;

      // During active window/splitter resize, use steady frame delta to prevent physics jumps
      const dt = isResize ? 0.016 : Math.min(0.033, Math.max(0.001, (now - lastTime) / 1000));
      if (!isResize) {
        lastTime = now;
      }

      const { w, h } = sizeRef.current;
      if (w <= 0 || h <= 0) return;

      const activeTheme = APP_THEMES[spectrumThemeRef.current] || APP_THEMES.wavedrift;
      const theme = BG_THEMES[bgThemeRef.current] || BG_THEMES.studio;
      const accentColor = activeTheme.colors.cyan || "#2fd8e6";

      // 1. Deep Studio Canvas Gradient (adapts to active theme in studio mode)
      const themeTop = bgThemeRef.current === "studio" ? activeTheme.colors.panel2 : theme.top;
      const themeMid = bgThemeRef.current === "studio" ? activeTheme.colors.panel : theme.mid;
      const themeBottom = bgThemeRef.current === "studio" ? activeTheme.colors.bg : theme.bottom;

      const bgGrad = ctx.createLinearGradient(0, 0, 0, h);
      bgGrad.addColorStop(0, themeTop);
      bgGrad.addColorStop(0.55, themeMid);
      bgGrad.addColorStop(1, themeBottom);
      ctx.fillStyle = bgGrad;
      ctx.fillRect(0, 0, w, h);

      const rightAxis = Math.round(RIGHT_AXIS * dpr);
      const meterW = Math.round(METER_WIDTH * dpr);
      const bottomAxis = Math.round(BOTTOM_AXIS * dpr);

      const plotW = Math.max(1, w - rightAxis - meterW - Math.round(8 * dpr));
      const plotH = Math.max(1, h - bottomAxis);

      const steps = DB_LEVELS.length - 1;
      const thinLineWidth = Math.max(0.5, 0.75 * dpr);

      // 2. Audio-Reactive Ambient Underglow
      const target = targetBarsRef.current;
      const current = currentBarsRef.current;
      const peaks = peakBarsRef.current;
      const peakHold = peakHoldBarsRef.current;
      const n = Math.min(target.length, bandCountRef.current);

      if (theme.aura) {
        let sumEnergy = 0;
        for (let i = 0; i < n; i++) sumEnergy += current[i] ?? 0;
        const avgEnergy = sumEnergy / Math.max(1, n);

        if (avgEnergy > 0.005) {
          const auraAlpha = Math.min(0.14, avgEnergy * 0.28);
          const auraGrad = ctx.createRadialGradient(
            plotW * 0.45,
            plotH,
            Math.max(10, plotW * 0.05),
            plotW * 0.45,
            plotH,
            plotW * 0.7
          );
          auraGrad.addColorStop(0, hexToRgba(accentColor, auraAlpha));
          auraGrad.addColorStop(0.45, hexToRgba(accentColor, auraAlpha * 0.4));
          auraGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
          ctx.fillStyle = auraGrad;
          ctx.fillRect(0, 0, plotW, plotH);
        }
      }

      // 3. Pro-Audio Micro-Dashed dB Grid
      if (theme.gridDash.length > 0) ctx.setLineDash(theme.gridDash);
      else ctx.setLineDash([]);

      ctx.lineWidth = thinLineWidth;
      ctx.font = `600 ${Math.round(9.5 * dpr)}px "IBM Plex Mono", ui-monospace, monospace`;

      // Adaptive text stride: prevent vertical collision when dock is compact
      const minLabelSpacing = Math.round(15 * dpr);
      const levelStepPx = plotH / steps;
      const labelStride = levelStepPx < minLabelSpacing ? 2 : 1;

      for (let i = 0; i < DB_LEVELS.length; i++) {
        const y = Math.round((plotH * i) / steps);
        ctx.strokeStyle = i === 0 ? theme.topLine : theme.grid;
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotW, y);
        ctx.stroke();

        // Right-aligned dB text in pro studio font (thinned adaptively to never overlap)
        const shouldDrawText = i % labelStride === 0 || i === steps;
        if (shouldDrawText) {
          ctx.textAlign = "right";
          ctx.fillStyle = i === 0 ? "rgba(255, 140, 150, 0.95)" : "rgba(214, 217, 240, 0.92)";
          if (i === 0) {
            ctx.textBaseline = "top";
            ctx.fillText(DB_LEVELS[i], w - Math.round(5 * dpr), 2 * dpr);
          } else if (i === steps) {
            ctx.textBaseline = "bottom";
            ctx.fillText(DB_LEVELS[i], w - Math.round(5 * dpr), plotH - 2 * dpr);
          } else {
            ctx.textBaseline = "middle";
            ctx.fillText(DB_LEVELS[i], w - Math.round(5 * dpr), y);
          }
        }
      }
      ctx.setLineDash([]);

      // 4. Spectrum bars + subtle column lines + peak caps
      const slotW = plotW / n;

      // Uniform physics ballistics: fast attack + constant gravity decay
      const attackRate = 1.0 - Math.exp(-dt * 34.0);
      const decaySpeed = dt * 1.35;

      for (let i = 0; i < n; i++) {
        const t = target[i] ?? 0;
        let cur = current[i] ?? 0;

        if (t > cur) {
          cur += (t - cur) * attackRate;
        } else {
          cur = Math.max(t, cur - decaySpeed);
        }
        current[i] = cur;

        let pk = peaks[i] ?? 0;
        let hold = peakHold[i] ?? 0;
        if (cur >= pk) {
          pk = cur;
          hold = 0.22; // hold peak for 220ms
        } else if (hold > 0) {
          hold -= dt;
        } else {
          pk = Math.max(0, pk - dt * 0.95);
        }
        peaks[i] = pk;
        peakHold[i] = hold;
      }

      const isWave = vizStyleRef.current === "wave";

      if (isWave) {
        // --- 4. WAVE / ENVELOPE MODE (Continuous Smooth Spline) ---
        // Faint vertical column division lines for reference
        for (let i = 0; i < n; i++) {
          const x1 = Math.round((i + 1) * slotW);
          ctx.strokeStyle = theme.grid;
          ctx.beginPath();
          ctx.moveTo(x1, 0);
          ctx.lineTo(x1, plotH);
          ctx.stroke();
        }

        // Catmull-Rom spline helper
        const drawSpline = (pList: { x: number; y: number }[]) => {
          if (pList.length < 2) return;
          ctx.moveTo(pList[0].x, pList[0].y);
          for (let i = 0; i < pList.length - 1; i++) {
            const p0 = pList[Math.max(0, i - 1)];
            const p1 = pList[i];
            const p2 = pList[i + 1];
            const p3 = pList[Math.min(pList.length - 1, i + 2)];

            const cp1x = p1.x + (p2.x - p0.x) / 6;
            const cp1y = p1.y + (p2.y - p0.y) / 6;
            const cp2x = p2.x - (p3.x - p1.x) / 6;
            const cp2y = p2.y - (p3.y - p1.y) / 6;

            ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
          }
        };

        const pts: { x: number; y: number }[] = [];
        for (let i = 0; i < n; i++) {
          const cur = current[i] ?? 0;
          const x = Math.round((i + 0.5) * slotW);
          const bh = cur > 0.002 ? Math.min(plotH, cur * plotH * 0.98) : 0;
          pts.push({ x, y: plotH - bh });
        }

        if (pts.length > 0) {
          const curvePts = [
            { x: 0, y: pts[0].y },
            ...pts,
            { x: plotW, y: pts[pts.length - 1].y },
          ];

          // 1. Smooth gradient fill under wave
          ctx.beginPath();
          ctx.moveTo(0, plotH);
          drawSpline(curvePts);
          ctx.lineTo(plotW, plotH);
          ctx.closePath();

          const waveFillGrad = ctx.createLinearGradient(0, 0, 0, plotH);
          waveFillGrad.addColorStop(0, hexToRgba(accentColor, 0.35));
          waveFillGrad.addColorStop(0.6, hexToRgba(accentColor, 0.10));
          waveFillGrad.addColorStop(1, hexToRgba(accentColor, 0.0));
          ctx.fillStyle = waveFillGrad;
          ctx.fill();

          // 2. Luminous neon wave line on top
          ctx.beginPath();
          drawSpline(curvePts);
          ctx.strokeStyle = accentColor;
          ctx.lineWidth = Math.max(1.5, 2.2 * dpr);
          ctx.shadowColor = accentColor;
          ctx.shadowBlur = Math.round(5 * dpr);
          ctx.stroke();
          ctx.shadowBlur = 0;

          // 3. Peak hold dashed trajectory
          const peakPts: { x: number; y: number }[] = [];
          for (let i = 0; i < n; i++) {
            const pk = peaks[i] ?? 0;
            if (pk > 0.01) {
              const px = Math.round(i * slotW + slotW / 2);
              const py = Math.max(1, Math.min(plotH - 2, plotH - pk * plotH * 0.98));
              peakPts.push({ x: px, y: py });
            }
          }
          if (peakPts.length > 1) {
            ctx.beginPath();
            drawSpline(peakPts);
            ctx.strokeStyle = hexToRgba(accentColor, 0.8);
            ctx.lineWidth = Math.max(1, 1.25 * dpr);
            ctx.setLineDash([Math.round(3 * dpr), Math.round(3 * dpr)]);
            ctx.stroke();
            ctx.setLineDash([]);
          }

          // 4. Subtle peak indicator dots with glow halo
          for (let i = 0; i < peakPts.length; i++) {
            const p = peakPts[i];
            ctx.fillStyle = hexToRgba(accentColor, 0.28);
            ctx.beginPath();
            ctx.arc(p.x, p.y, Math.max(2.5, 3.2 * dpr), 0, Math.PI * 2);
            ctx.fill();

            ctx.fillStyle = accentColor;
            ctx.beginPath();
            ctx.arc(p.x, p.y, Math.max(1.2, 1.6 * dpr), 0, Math.PI * 2);
            ctx.fill();
          }
        }
      } else {
        // --- 4. BARS MODE (Default Vertical Discrete Bars) ---
        for (let i = 0; i < n; i++) {
          const cur = current[i] ?? 0;
          const pk = peaks[i] ?? 0;
          const x0 = Math.round(i * slotW);
          const x1 = Math.round((i + 1) * slotW);
          const slotWidth = Math.max(1, x1 - x0);
          const currentBarW = Math.max(1, slotWidth - Math.max(1, Math.round(1 * dpr)));

          // Faint vertical column division line
          ctx.strokeStyle = theme.grid;
          ctx.beginPath();
          ctx.moveTo(x1, 0);
          ctx.lineTo(x1, plotH);
          ctx.stroke();

          const bh = cur > 0.002 ? Math.min(plotH, cur * plotH * 0.98) : 0;

          // Draw vertical bar with signature monochrome studio accent gradient (neon at top, deep at bottom)
          if (bh >= 1) {
            const grad = ctx.createLinearGradient(0, plotH - bh, 0, plotH);
            grad.addColorStop(0, accentColor); // top: bright neon accent
            grad.addColorStop(0.55, hexToRgba(accentColor, 0.70)); // middle: vibrant accent
            grad.addColorStop(1, hexToRgba(accentColor, 0.25)); // bottom: deep accent
            ctx.fillStyle = grad;

            if (currentBarW >= 3 && ctx.roundRect) {
              ctx.beginPath();
              ctx.roundRect(x0, plotH - bh, currentBarW, bh, [Math.min(2, currentBarW / 2), Math.min(2, currentBarW / 2), 0, 0]);
              ctx.fill();
            } else {
              ctx.fillRect(x0, plotH - bh, currentBarW, bh);
            }
          }

          // Draw thin peak hold cap (horizontal accent tick) only when separated from current bar
          if (pk > cur + 0.006 && pk > 0.015) {
            const py = Math.max(1, Math.min(plotH - 2, plotH - pk * plotH * 0.98));
            ctx.fillStyle = accentColor;
            ctx.fillRect(x0, py, currentBarW, Math.max(1, Math.round(1 * dpr)));
          }
        }
      }

      // 4b. Studio Source Mode Badge (rendered in dock header HTML)
      // 5. Dedicated Recessed Stereo VU Bay
      const bayX = plotW + Math.round(5 * dpr);
      const bayW = meterW + Math.round(2 * dpr);

      // Recessed bay card container
      ctx.fillStyle = theme.meterBayBg;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(bayX, 2 * dpr, bayW, plotH - 4 * dpr, 4 * dpr);
      } else {
        ctx.rect(bayX, 2 * dpr, bayW, plotH - 4 * dpr);
      }
      ctx.fill();
      ctx.strokeStyle = "rgba(150, 160, 255, 0.08)";
      ctx.lineWidth = thinLineWidth;
      ctx.stroke();

      const chanW = Math.max(4, Math.floor((meterW - Math.round(10 * dpr)) / 2));
      const chanL_X = bayX + Math.round(4 * dpr);
      const chanR_X = chanL_X + chanW + Math.round(4 * dpr);

      // Background grooves for channels
      ctx.fillStyle = theme.meterSlotBg;
      ctx.fillRect(chanL_X, 8 * dpr, chanW, plotH - 12 * dpr);
      ctx.fillRect(chanR_X, 8 * dpr, chanW, plotH - 12 * dpr);

      const tL = targetLRef.current;
      const tR = targetRRef.current;
      if (tL > currentLRef.current) currentLRef.current += (tL - currentLRef.current) * attackRate;
      else currentLRef.current = Math.max(tL, currentLRef.current - decaySpeed);

      if (tR > currentRRef.current) currentRRef.current += (tR - currentRRef.current) * attackRate;
      else currentRRef.current = Math.max(tR, currentRRef.current - decaySpeed);

      const curL = currentLRef.current;
      const curR = currentRRef.current;

      if (curL >= peakLRef.current) {
        peakLRef.current = curL;
        peakHoldLRef.current = 0.35;
      } else if (peakHoldLRef.current > 0) {
        peakHoldLRef.current -= dt;
      } else {
        peakLRef.current = Math.max(0, peakLRef.current - dt * 0.9);
      }

      if (curR >= peakRRef.current) {
        peakRRef.current = curR;
        peakHoldRRef.current = 0.35;
      } else if (peakHoldRRef.current > 0) {
        peakHoldRRef.current -= dt;
      } else {
        peakRRef.current = Math.max(0, peakRRef.current - dt * 0.9);
      }

      // Studio Clip LEDs at top of meter channels (flashes red when transient peak approaches 0 dBFS / clipping)
      const drawClipLed = (cx: number, active: boolean) => {
        const cy = Math.round(5 * dpr);
        const r = Math.max(1.5, 2 * dpr);
        ctx.beginPath();
        ctx.arc(cx + chanW / 2, cy, r, 0, Math.PI * 2);
        if (active) {
          ctx.fillStyle = "#ff3b5c";
          ctx.shadowColor = "#ff3b5c";
          ctx.shadowBlur = 4 * dpr;
          ctx.fill();
          ctx.shadowBlur = 0;
        } else {
          ctx.fillStyle = "rgba(255, 60, 70, 0.18)";
          ctx.fill();
        }
      };

      drawClipLed(chanL_X, targetPeakLRef.current >= 0.988);
      drawClipLed(chanR_X, targetPeakRRef.current >= 0.988);

      const drawMeterBar = (bx: number, cur: number, peak: number) => {
        // Map linear amplitude (0..1) → dBFS → 0..1 on the same -70..0 scale as the spectrum
        const toScale = (v: number) => v > 0.0001 ? Math.max(0, (20 * Math.log10(v) + 70) / 70) : 0;
        const bh = Math.min(plotH, toScale(cur) * plotH * 0.98);
        if (bh >= 1) {
          const grad = ctx.createLinearGradient(0, plotH - bh, 0, plotH);
          grad.addColorStop(0, accentColor);
          grad.addColorStop(1, hexToRgba(accentColor, 0.45));
          ctx.fillStyle = grad;

          if (ctx.roundRect) {
            ctx.beginPath();
            ctx.roundRect(bx, plotH - bh, chanW, bh, [Math.min(2, chanW / 2), Math.min(2, chanW / 2), 0, 0]);
            ctx.fill();
          } else {
            ctx.fillRect(bx, plotH - bh, chanW, bh);
          }
        }
        if (peak > cur + 0.006 && peak > 0.015) {
          const py = Math.max(1, Math.min(plotH - 2, plotH - toScale(peak) * plotH * 0.98));
          ctx.fillStyle = accentColor;
          ctx.fillRect(bx, py, chanW, Math.max(1, Math.round(1.5 * dpr)));
        }
      };

      drawMeterBar(chanL_X, curL, peakLRef.current);
      drawMeterBar(chanR_X, curR, peakRRef.current);

      // Stereo channel labels (L and R)
      ctx.fillStyle = "rgba(148, 152, 192, 0.75)";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      ctx.font = `${Math.round(8 * dpr)}px "IBM Plex Mono", ui-monospace, monospace`;
      ctx.fillText("L", chanL_X + chanW / 2, plotH + 5 * dpr);
      ctx.fillText("R", chanR_X + chanW / 2, plotH + 5 * dpr);

      // 6. Dedicated Frequency Footer Dock
      ctx.fillStyle = theme.footerBg;
      ctx.fillRect(0, plotH, w, bottomAxis);

      ctx.strokeStyle = theme.footerBorder;
      ctx.lineWidth = thinLineWidth;
      ctx.beginPath();
      ctx.moveTo(0, plotH);
      ctx.lineTo(w, plotH);
      ctx.stroke();

      ctx.fillStyle = "rgba(214, 217, 240, 0.92)";
      ctx.font = `600 ${Math.round(9 * dpr)}px "IBM Plex Mono", ui-monospace, monospace`;

      const fMin = 20;
      const fMax = 20000;
      let lastLabelEnd = -999;

      for (let i = 0; i < n; i++) {
        const freq = n > 1 ? fMin * Math.pow(fMax / fMin, i / (n - 1)) : 1000;
        const tickX = Math.round(i * slotW + slotW / 2);

        // Tick mark on every single band division
        ctx.strokeStyle = "rgba(150, 160, 255, 0.22)";
        ctx.beginPath();
        ctx.moveTo(tickX, plotH);
        ctx.lineTo(tickX, plotH + Math.round(3 * dpr));
        ctx.stroke();

        const isMajor = MAJOR_OCTAVE_FREQS.some((lm) => Math.abs(lm - freq) / lm < 0.09);
        const label = formatFrequency(freq);
        const labelW = ctx.measureText(label).width;
        const startX = tickX - labelW / 2;
        const endX = tickX + labelW / 2;

        const minSpacing = Math.round(20 * dpr);
        const canFit = startX > lastLabelEnd + minSpacing;
        const shouldDraw = (n <= 20 && canFit) || (isMajor && canFit);

        if (shouldDraw && tickX > 14 * dpr && tickX < plotW - 14 * dpr) {
          ctx.fillText(label, tickX, plotH + Math.round(5 * dpr));
          lastLabelEnd = endX;
        }
      }
    }

    renderSceneRef.current = renderScene;

    function frame(now: number) {
      if (!isWindowCurrentlyVisible()) return;
      raf = requestAnimationFrame(frame);
      const targetFps = fpsRef.current || 60;
      const minInterval = 1000 / targetFps;
      if (now - lastTime < minInterval - 1.0) return;

      renderScene(now, false);
    }

    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      renderSceneRef.current = null;
    };
  }, [visible, isWindowVisible]);

  const handleCanvasMouseMove = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas || !badgeBoundsRef.current) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = (e.clientX - rect.left) * (canvas.width / rect.width);
    const y = (e.clientY - rect.top) * (canvas.height / rect.height);
    const b = badgeBoundsRef.current;
    const pad = 4 * (sizeRef.current.dpr || 1);
    const isInside = x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad;
    if (isInside !== badgeHoverRef.current) {
      badgeHoverRef.current = isInside;
      canvas.style.cursor = isInside ? "pointer" : "default";
    }
  };

  const handleCanvasMouseLeave = () => {
    if (badgeHoverRef.current) {
      badgeHoverRef.current = false;
      if (canvasRef.current) canvasRef.current.style.cursor = "default";
    }
  };

  const handleCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    if (contextMenu) {
      setContextMenu(null);
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas || !badgeBoundsRef.current) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = (e.clientX - rect.left) * (canvas.width / rect.width);
    const y = (e.clientY - rect.top) * (canvas.height / rect.height);
    const b = badgeBoundsRef.current;
    const pad = 4 * (sizeRef.current.dpr || 1);
    if (x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad) {
      const nextSource = spectrumSourceRef.current === "pre_dsp" ? "post_dsp" : "pre_dsp";
      handleSelectSource(nextSource);
    }
  };

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY, activeSubmenu: null });
  };

  const handleSelectBands = (b: BandOption) => {
    setBandCount(b);
    bandCountRef.current = b;
    appStorage.setItem("wavedrift_spectrum_bars", String(b));
    saveSettings({ visualizerBars: b });
    player.setSpectrumBars(b).catch(() => {});
    setContextMenu(null);
  };

  const handleSelectTheme = (t: BgThemeKey) => {
    setBgTheme(t);
    bgThemeRef.current = t;
    appStorage.setItem("wavedrift_viz_theme", t);
    saveSettings({ visualizerTheme: t });
    setContextMenu(null);
  };

  if (!visible) return null;

  return (
    <div
      ref={containerRef}
      onContextMenu={handleContextMenu}
      className="relative h-full w-full select-none bg-[#050609]"
    >
      <canvas
        ref={canvasRef}
        onClick={handleCanvasClick}
        onMouseMove={handleCanvasMouseMove}
        onMouseLeave={handleCanvasMouseLeave}
        onContextMenu={handleContextMenu}
        className="h-full w-full block"
      />

      {/* Studio Context Menu */}
      {contextMenu &&
        createPortal(
          <div
            ref={menuRef}
            className="fixed z-[99999] min-w-[210px] rounded-2xl border-0 bg-[var(--bg-surface-elevated)] p-1.5 text-xs text-[var(--text)] shadow-2xl backdrop-blur-2xl"
            style={{
              left: Math.max(8, Math.min(contextMenu.x, window.innerWidth - 230)),
              top: Math.max(8, Math.min(contextMenu.y, window.innerHeight - 240)),
            }}
            onPointerDown={(e) => e.stopPropagation()}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
            }}
          >
            {/* Bands flyout submenu */}
            <div
              className="relative"
              onMouseEnter={() => setContextMenu((prev) => (prev ? { ...prev, activeSubmenu: "bands" } : null))}
            >
              <div className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 cursor-pointer hover:bg-[var(--bg-surface-hover)] hover:text-white transition-colors">
                <span>Bands ({bandCount})</span>
                <svg className="w-3 h-3 text-[var(--text-faint)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="9 18 15 12 9 6"/></svg>
              </div>

              {contextMenu.activeSubmenu === "bands" && (
                <div
                  className="absolute left-full -top-1 pl-1 min-w-[130px]"
                  style={{
                    left: contextMenu.x > window.innerWidth - 330 ? "auto" : "100%",
                    right: contextMenu.x > window.innerWidth - 330 ? "100%" : "auto",
                    paddingLeft: contextMenu.x > window.innerWidth - 330 ? 0 : "4px",
                    paddingRight: contextMenu.x > window.innerWidth - 330 ? "4px" : 0,
                  }}
                >
                  <div className="rounded-2xl border-0 bg-[var(--bg-surface-elevated)] p-1.5 shadow-2xl backdrop-blur-2xl">
                    {BAND_OPTIONS.map((opt) => {
                      const isSelected = opt === bandCount;
                      return (
                        <button
                          key={opt}
                          type="button"
                          className={`flex w-full items-center rounded-lg px-3 py-1 text-left text-xs transition cursor-pointer ${
                            isSelected ? "bg-[var(--accent)]/15 text-[var(--accent)] font-semibold" : "text-[var(--text-dim)] hover:bg-[var(--bg-surface-hover)] hover:text-white"
                          }`}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            handleSelectBands(opt);
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectBands(opt);
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            handleSelectBands(opt);
                          }}
                        >
                          <span className="w-4 text-center font-bold text-[var(--accent)]">
                            {isSelected ? "•" : ""}
                          </span>
                          <span>{opt} {tr("полос")}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Display Style flyout submenu: Bars vs Wave */}
            <div
              className="relative"
              onMouseEnter={() => setContextMenu((prev) => (prev ? { ...prev, activeSubmenu: "style" } : null))}
            >
              <div className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 cursor-pointer hover:bg-[var(--bg-surface-hover)] hover:text-white transition-colors">
                <span>
                  {tr("Стиль")}{" "}
                  <span className="text-xs font-semibold text-[var(--accent)]">
                    {vizStyle === "wave" ? tr("волна") : tr("полосы")}
                  </span>
                </span>
                <svg className="w-3 h-3 text-[var(--text-faint)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="9 18 15 12 9 6"/></svg>
              </div>

              {contextMenu.activeSubmenu === "style" && (
                <div
                  className="absolute left-full -top-1 pl-1 min-w-[170px]"
                  style={{
                    left: contextMenu.x > window.innerWidth - 370 ? "auto" : "100%",
                    right: contextMenu.x > window.innerWidth - 370 ? "100%" : "auto",
                    paddingLeft: contextMenu.x > window.innerWidth - 370 ? 0 : "4px",
                    paddingRight: contextMenu.x > window.innerWidth - 370 ? "4px" : 0,
                  }}
                >
                  <div className="rounded-2xl border-0 bg-[var(--bg-surface-elevated)] p-1.5 shadow-2xl backdrop-blur-2xl">
                    {[
                      { id: "bars", label: tr("Столбцы (Bands)") },
                      { id: "wave", label: tr("Волна (Огибающая)") },
                    ].map((st) => {
                      const isSelected = st.id === vizStyle;
                      return (
                        <button
                          key={st.id}
                          type="button"
                          className={`flex w-full items-center rounded-lg px-3 py-1.5 text-left text-xs transition cursor-pointer ${
                            isSelected ? "bg-[var(--accent)]/15 text-[var(--accent)] font-semibold" : "text-[var(--text-dim)] hover:bg-[var(--bg-surface-hover)] hover:text-white"
                          }`}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            handleSelectStyle(st.id as "bars" | "wave");
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectStyle(st.id as "bars" | "wave");
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            handleSelectStyle(st.id as "bars" | "wave");
                          }}
                        >
                          <span className="w-4 text-center font-bold text-[var(--accent)]">
                            {isSelected ? "•" : ""}
                          </span>
                          <span>{st.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Background Theme flyout submenu */}
            <div
              className="relative"
              onMouseEnter={() => setContextMenu((prev) => (prev ? { ...prev, activeSubmenu: "theme" } : null))}
            >
              <div className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 cursor-pointer hover:bg-[var(--bg-surface-hover)] hover:text-white transition-colors">
                <span>{tr("Стиль фона")}</span>
                <svg className="w-3 h-3 text-[var(--text-faint)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="9 18 15 12 9 6"/></svg>
              </div>

              {contextMenu.activeSubmenu === "theme" && (
                <div
                  className="absolute left-full -top-1 pl-1 min-w-[190px]"
                  style={{
                    left: contextMenu.x > window.innerWidth - 390 ? "auto" : "100%",
                    right: contextMenu.x > window.innerWidth - 390 ? "100%" : "auto",
                    paddingLeft: contextMenu.x > window.innerWidth - 390 ? 0 : "4px",
                    paddingRight: contextMenu.x > window.innerWidth - 390 ? "4px" : 0,
                  }}
                >
                  <div className="rounded-2xl border-0 bg-[var(--bg-surface-elevated)] p-1.5 shadow-2xl backdrop-blur-2xl">
                    {(Object.keys(BG_THEMES) as BgThemeKey[]).map((key) => {
                      const t = BG_THEMES[key];
                      const isSelected = key === bgTheme;
                      return (
                        <button
                          key={key}
                          type="button"
                          className={`flex w-full items-center rounded-lg px-3 py-1.5 text-left text-xs transition cursor-pointer ${
                            isSelected ? "bg-[var(--accent)]/15 text-[var(--accent)] font-semibold" : "text-[var(--text-dim)] hover:bg-[var(--bg-surface-hover)] hover:text-white"
                          }`}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            handleSelectTheme(key);
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectTheme(key);
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            handleSelectTheme(key);
                          }}
                        >
                          <span className="w-4 text-center font-bold text-[var(--accent)]">
                            {isSelected ? "•" : ""}
                          </span>
                          <span>{tr(t.name)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Spectrum source: pre-DSP / post-DSP */}
            <div
              className="relative"
              onMouseEnter={() => setContextMenu((prev) => (prev ? { ...prev, activeSubmenu: "source" } : null))}
            >
              <div
                className="flex w-full items-center justify-between rounded-lg px-3 py-1.5 cursor-pointer hover:bg-[var(--bg-surface-hover)] hover:text-white transition-colors"
                onClick={(e) => {
                  e.stopPropagation();
                  handleSelectSource(spectrumSource === "pre_dsp" ? "post_dsp" : "pre_dsp");
                }}
                title={tr("Нажмите для быстрого переключения (до DSP / после DSP)")}
              >
                <span>
                  {tr("Источник")}{" "}
                  <span className="text-xs font-semibold text-[var(--accent)]">
                    {spectrumSource === "pre_dsp" ? tr("до DSP") : tr("после DSP")}
                  </span>
                </span>
                <svg className="w-3 h-3 text-[var(--text-faint)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"><polyline points="9 18 15 12 9 6"/></svg>
              </div>

              {contextMenu.activeSubmenu === "source" && (
                <div
                  className="absolute left-full -top-1 pl-1 min-w-[170px]"
                  style={{
                    left: contextMenu.x > window.innerWidth - 370 ? "auto" : "100%",
                    right: contextMenu.x > window.innerWidth - 370 ? "100%" : "auto",
                    paddingLeft: contextMenu.x > window.innerWidth - 370 ? 0 : "4px",
                    paddingRight: contextMenu.x > window.innerWidth - 370 ? "4px" : 0,
                  }}
                >
                  <div className="rounded-2xl border-0 bg-[var(--bg-surface-elevated)] p-1.5 shadow-2xl backdrop-blur-2xl">
                    {(["post_dsp", "pre_dsp"] as const).map((src) => {
                      const isSelected = src === spectrumSource;
                      return (
                        <button
                          key={src}
                          type="button"
                          className={`flex w-full items-center rounded-lg px-3 py-1.5 text-left text-xs transition cursor-pointer ${
                            isSelected ? "bg-[var(--accent)]/15 text-[var(--accent)] font-semibold" : "text-[var(--text-dim)] hover:bg-[var(--bg-surface-hover)] hover:text-white"
                          }`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleSelectSource(src);
                          }}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            handleSelectSource(src);
                          }}
                        >
                          <span className="w-4 text-center font-bold text-[var(--accent)]">
                            {isSelected ? "•" : ""}
                          </span>
                          <span>{src === "pre_dsp" ? tr("До DSP (нативный)") : tr("После DSP (обработанный)")}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>,
          (typeof document !== "undefined" && (document.fullscreenElement as HTMLElement)) || document.body
        )}
    </div>
  );
}
