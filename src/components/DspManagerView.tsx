import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { listen } from "@tauri-apps/api/event";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import type { WavedriftSettings } from "../lib/settings";
import {
  AVAILABLE_DSPS,
  BUILTIN_DSP_PRESETS,
  EQ31_FREQUENCIES_HZ,
  EQ_FREQUENCIES,
  EQ18_FREQUENCIES_HZ,
  createDspInstance,
  formatDspSummary,
  formatDspTargetLabel,
  isDspItemRoutedToDevice,
  cloneDspChain,
  filterAndOrganizeDspCatalog,
  getDspCatalogKey,
  healVstItemFromScanned,
  inferVstFormat,
  loadDspCatalogPrefs,
  mergeDspCatalogWithScannedVst,
  saveDspCatalogPrefs,
  doesDeviceMatch,
  type DspCatalogPrefs,
  type OrganizedDspCatalogItem,
  normalizeDeviceKey,
  calculateGraphicEqResponse,
  calculate18BandResponse,
  analyzeGraphicCurveStats,
  exportGraphicEqApo,
  parseGraphicEqApo,
  parseEqualizerApoConfig,
  exportEqualizerApoConfig,
  type AvailableDspDef,
  type DspCategory,
  type DspItemConfig,
  type DspPreset,
  type ParametricBand,
} from "../lib/dsp";
import {
  vstApi,
  type AudioDeviceInfo,
  type VstPluginInfo,
  type VstStateChangedPayload,
  replaygainApi,
  type ReplayGainProgressPayload,
  type ReplayGainStatus,
  type ReplayGainTrackInfo,
  system,
  player,
} from "../api";
import { ParametricEqCanvas } from "./ParametricEqCanvas";
import { AutoEqModal } from "./AutoEqModal";
import { SavedProfilesModal } from "./SavedProfilesModal";
import { GlobalFreqResponseModal } from "./GlobalFreqResponseModal";
import { ModalShell } from "./ModalShell";
import {
  type CustomEqProfile,
  readApoFileToProfile,
  saveEqProfile,
  saveApoTextFile,
} from "../lib/eqProfiles";
import { formatError } from "../lib/errors";
import { tr, trf, getIntlLocale, useLanguage } from "../lib/i18n";
import { appDialog } from "../lib/appDialog";
import { CheckIcon, CloseIcon, FolderIcon, SlidersIcon } from "./icons";

interface Props {
  settings: WavedriftSettings;
  updateSettings: (patch: Partial<WavedriftSettings>) => void;
  activeOutputDevice?: string | null;
  outputDevices?: AudioDeviceInfo[];
}

function SpeakerIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
      <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
    </svg>
  );
}

function EditIcon({ className = "h-3 w-3 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

function ShieldIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
    </svg>
  );
}

function HeadphonesIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3" />
    </svg>
  );
}

function InfoIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <path d="M12 16v-4" />
      <path d="M12 8h.01" />
    </svg>
  );
}

function RefreshIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
    </svg>
  );
}

function SearchIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function ZapIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
    </svg>
  );
}

function PlugIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 2v6m7-2l-4 4m-8-4l4 4" />
      <rect x="5" y="10" width="14" height="8" rx="2" />
      <line x1="12" y1="18" x2="12" y2="22" />
    </svg>
  );
}

function ActivityIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
    </svg>
  );
}

function SaveIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
      <polyline points="17 21 17 13 7 13 7 21" />
      <polyline points="7 3 7 8 15 8" />
    </svg>
  );
}

function LockIcon({ className = "h-3 w-3 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

function UnlockIcon({ className = "h-3 w-3 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 9.9-1" />
    </svg>
  );
}

function CopyIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
      <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
    </svg>
  );
}

function StopIcon({ className = "h-3 w-3 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <rect x="4" y="4" width="16" height="16" rx="2" />
    </svg>
  );
}

function StarIcon({ className = "h-3.5 w-3.5 flex-none", filled = false }: { className?: string; filled?: boolean }) {
  useLanguage();
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill={filled ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2" />
    </svg>
  );
}

function EyeIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" />
      <line x1="1" y1="1" x2="23" y2="23" />
    </svg>
  );
}

function DspIcon({ icon, type, category, className = "h-4 w-4 flex-none" }: { icon?: string; type?: string; category?: string; className?: string }) {
  useLanguage();
  if (category === "vst" || type?.startsWith("vst") || icon === "plug") {
    return <PlugIcon className={className} />;
  }
  if (category === "resample" || icon === "zap") {
    return <ZapIcon className={className} />;
  }
  if (category === "dynamics" || icon === "shield" || icon === "clip") {
    return <ShieldIcon className={className} />;
  }
  if (icon === "headphones") {
    return <HeadphonesIcon className={className} />;
  }
  if (icon === "activity") {
    return <ActivityIcon className={className} />;
  }
  return <SlidersIcon className={className} />;
}

const CATEGORY_TABS: { key: "all" | DspCategory; label: string }[] = [
  { key: "all", label: "Все" },
  { key: "resample", label: "Ресемпл" },
  { key: "eq", label: "EQ" },
  { key: "spatial", label: "Простр." },
  { key: "dynamics", label: "Динамика" },
  { key: "channel", label: "Каналы" },
  { key: "vst", label: "VST / VST3" },
];

const EQ_GRID_FREQS = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const EQ_GRID_GAINS = [12, 6, 0, -6, -12];

interface EqCurveVisualizerProps {
  frequencies: number[];
  bands: number[];
  preamp: number;
  mode: "graphic" | "legacy18";
  hoveredBandIdx: number | null;
  onHoverBand?: (idx: number | null) => void;
  maxDb?: number;
  idPrefix?: string;
  enabled?: boolean;
}

export const EqCurveVisualizer = memo(function EqCurveVisualizer({
  frequencies,
  bands,
  preamp,
  mode,
  hoveredBandIdx,
  onHoverBand,
  maxDb = 18,
  idPrefix = "eq_viz",
  enabled = true,
}: EqCurveVisualizerProps) {
  useLanguage();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ width: number; height: number }>({
    width: 800,
    height: 140,
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 50 && rect.height > 30) {
        setSize({
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
      }
    };
    updateSize();
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry && entry.contentRect.width > 50 && entry.contentRect.height > 30) {
        setSize({
          width: Math.round(entry.contentRect.width),
          height: Math.round(entry.contentRect.height),
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 180 logarithmically spaced sample points from 20 to 20000 Hz
  const sampleFreqs = useMemo(() => {
    const count = 180;
    const pts: number[] = [];
    const minLog = Math.log10(20);
    const maxLog = Math.log10(20000);
    for (let i = 0; i < count; i++) {
      const norm = i / (count - 1);
      pts.push(Math.pow(10, minLog + norm * (maxLog - minLog)));
    }
    return pts;
  }, []);

  const padLeft = 72;
  const padRight = 22;
  const padTop = 18;
  const padBottom = 30;
  const graphW = Math.max(10, size.width - padLeft - padRight);
  const graphH = Math.max(10, size.height - padTop - padBottom);

  const minLog = Math.log10(20);
  const maxLog = Math.log10(20000);

  const freqToX = useCallback(
    (f: number) => {
      const clamped = Math.max(20, Math.min(20000, f));
      const norm = (Math.log10(clamped) - minLog) / (maxLog - minLog);
      return padLeft + norm * graphW;
    },
    [minLog, maxLog, padLeft, graphW]
  );

  const visualMaxDb = maxDb + 3;
  const minDb = -visualMaxDb;
  const gainToY = useCallback(
    (g: number) => {
      const clamped = Math.max(minDb, Math.min(visualMaxDb, g));
      const norm = (visualMaxDb - clamped) / (visualMaxDb - minDb);
      return padTop + norm * graphH;
    },
    [visualMaxDb, minDb, padTop, graphH]
  );

  const zeroY = gainToY(0);

  const geqStats = useMemo(() => {
    if (mode === "graphic") {
      return analyzeGraphicCurveStats(frequencies, bands, preamp);
    }
    const resp = calculate18BandResponse(bands, preamp, sampleFreqs);
    let maxP = -120;
    let sumLin = 0;
    let cnt = 0;
    for (let i = 0; i < sampleFreqs.length; i++) {
      const v = resp[i] ?? 0;
      if (v > maxP) maxP = v;
      if (sampleFreqs[i] >= 200 && sampleFreqs[i] <= 4000) {
        sumLin += Math.pow(10, v / 10);
        cnt++;
      }
    }
    const effP = Math.round(maxP * 10) / 10;
    const loud = cnt > 0 ? Math.round(10 * Math.log10(Math.max(1e-12, sumLin / cnt)) * 10) / 10 : 0;
    return {
      rawPeakDb: Math.round((maxP - preamp) * 10) / 10,
      effectivePeakDb: effP,
      clippingDb: Math.max(0, effP),
      recommendedPreampDb: 0,
      loudnessOffsetDb: loud,
      matchedPreampDb: 0,
    };
  }, [mode, frequencies, bands, preamp, sampleFreqs]);

  // Compute curve data
  const curveData = useMemo(() => {
    const responseDb =
      mode === "legacy18"
        ? calculate18BandResponse(bands, preamp, sampleFreqs)
        : calculateGraphicEqResponse(frequencies, bands, preamp, sampleFreqs);

    const pts = sampleFreqs.map((f, i) => ({
      x: freqToX(f),
      y: gainToY(responseDb[i] ?? 0),
    }));

    const dPath = pts.reduce((acc, pt, i) => {
      return i === 0
        ? `M ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`
        : `${acc} L ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`;
    }, "");

    const dArea = `${dPath} L ${(padLeft + graphW).toFixed(1)} ${zeroY.toFixed(1)} L ${padLeft.toFixed(1)} ${zeroY.toFixed(1)} Z`;

    return { dPath, dArea, responseDb };
  }, [mode, frequencies, bands, preamp, sampleFreqs, freqToX, gainToY, padLeft, graphW, zeroY]);

  const activeBandFreq = hoveredBandIdx !== null ? frequencies[hoveredBandIdx] : undefined;
  const activeBandGain = hoveredBandIdx !== null ? (bands[hoveredBandIdx] ?? 0) : undefined;
  const isDenseBands = frequencies.length > 32;

  const gradId = `curveGrad_${idPrefix}_${mode}`;
  const clipId = `curveClip_${idPrefix}_${mode}`;

  return (
    <div
      ref={containerRef}
      className="relative h-44 w-full select-none overflow-hidden rounded-xl border-0 bg-[#07080f] shadow-inner mb-2"
    >
      {/* Live Peak / Clipping & Loudness HUD Badge */}
      <div
        className={`pointer-events-none absolute top-3 left-[78px] z-10 flex items-center gap-2 rounded-xl border px-3 py-1.5 text-[12px] backdrop-blur-md shadow-xl tabular-nums ${
          geqStats.clippingDb > 0.05
            ? "border-rose-400/40 bg-rose-950/85 text-rose-200"
            : "border-white/15 bg-[#070b16]/90 text-slate-200"
        }`}
      >
        {geqStats.clippingDb > 0.05 ? (
          <span className="font-mono font-bold text-rose-300">
            {tr("Клиппинг:")} +{geqStats.clippingDb.toFixed(1)} dB
          </span>
        ) : (
          <span className="font-mono font-semibold text-emerald-300">
            {tr("Пик:")} {geqStats.effectivePeakDb >= 0 ? "+" : ""}
            {geqStats.effectivePeakDb.toFixed(1)} dB
          </span>
        )}
        <span className="text-white/30">•</span>
        <span className="font-mono text-slate-300">
          {tr("Громк.:")} {geqStats.loudnessOffsetDb >= 0 ? "+" : ""}
          {geqStats.loudnessOffsetDb.toFixed(1)} dB
        </span>
        {!enabled && (
          <span className="rounded bg-rose-500/30 px-1.5 py-0.5 text-[12px] font-bold text-rose-200">
            {tr("БАЙПАС")}
          </span>
        )}
      </div>

      {/* Live Badge info on hover or general */}
      <div className="pointer-events-none absolute top-3 right-3.5 z-10 flex items-center gap-2 rounded-xl border border-white/20 bg-[#070b16]/95 px-3 py-1.5 text-[12.5px] backdrop-blur-md shadow-2xl">
        <span className="text-slate-400 font-medium">Preamp:</span>
        <span className="font-mono text-cyan-300 font-bold">
          {preamp >= 0 ? `+${preamp.toFixed(1)}` : preamp.toFixed(1)} dB
        </span>
        {activeBandFreq !== undefined && (
          <>
            <span className="text-white/40">•</span>
            <span className="font-bold text-white">
              {activeBandFreq >= 1000 ? `${(activeBandFreq / 1000).toFixed(1)}k` : activeBandFreq} {tr("Гц:")}
            </span>
            <span className="font-mono text-emerald-300 font-bold">
              {(activeBandGain ?? 0) >= 0 ? `+${(activeBandGain ?? 0).toFixed(1)}` : (activeBandGain ?? 0).toFixed(1)} dB
            </span>
          </>
        )}
      </div>

      <svg
        viewBox={`0 0 ${size.width} ${size.height}`}
        className="h-full w-full block"
      >
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--cyan)" stopOpacity="0.28" />
            <stop offset="60%" stopColor="var(--cyan)" stopOpacity="0.06" />
            <stop offset="100%" stopColor="transparent" stopOpacity="0" />
          </linearGradient>
          <clipPath id={clipId}>
            <rect x={padLeft} y={padTop} width={graphW} height={graphH} rx="4" />
          </clipPath>
        </defs>

        <rect
          x={padLeft}
          y={padTop}
          width={graphW}
          height={graphH}
          fill="none"
          stroke="white"
          strokeOpacity="0.12"
          strokeWidth="1"
          rx="4"
        />

        {/* Frequency Grid Lines & Crisp Labels */}
        {EQ_GRID_FREQS.map((f) => {
          const x = freqToX(f);
          return (
            <g key={f}>
              <line
                x1={x}
                y1={padTop}
                x2={x}
                y2={padTop + graphH}
                stroke="white"
                strokeOpacity="0.10"
                strokeWidth="1"
              />
              <text
                x={x}
                y={size.height - 8}
                fill="#f1f5f9"
                fontSize="12"
                fontWeight="600"
                textAnchor="middle"
                fontFamily="monospace"
              >
                {f >= 1000 ? `${f / 1000}k` : f}
              </text>
            </g>
          );
        })}

        {/* Gain Grid Lines & Crisp Labels */}
        {EQ_GRID_GAINS.map((g) => {
          if (Math.abs(g) > maxDb) return null;
          const y = gainToY(g);
          const isZero = g === 0;
          return (
            <g key={g}>
              <line
                x1={padLeft}
                y1={y}
                x2={padLeft + graphW}
                y2={y}
                stroke={isZero ? "#00f0ff" : "white"}
                strokeOpacity={isZero ? 0.6 : 0.10}
                strokeDasharray={isZero ? undefined : "3 3"}
                strokeWidth={isZero ? "1.5" : "0.75"}
              />
              <text
                x={padLeft - 14}
                y={y + 4}
                fill={isZero ? "#00f0ff" : "#f1f5f9"}
                fontSize="12"
                textAnchor="end"
                fontFamily="monospace"
                fontWeight={isZero ? "bold" : "600"}
              >
                {g > 0 ? `+${g}` : g} dB
              </text>
            </g>
          );
        })}

        {/* Clipped Curve Layer */}
        <g clipPath={`url(#${clipId})`}>
          {/* Area Gradient Fill */}
          <path d={curveData.dArea} fill={`url(#${gradId})`} />

          {/* Live Continuous Glowing Response Curve */}
          <path
            d={curveData.dPath}
            fill="none"
            stroke="var(--cyan)"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className="drop-shadow-[0_0_8px_rgba(34,211,238,0.55)]"
          />
        </g>

        {/* Band Node Markers:
            If dense (e.g. 120+ AutoEq bands), DO NOT draw all dots to prevent overlap!
            Only draw subtle dots if <= 32 bands. */}
        {!isDenseBands &&
          frequencies.map((f, idx) => {
            const gain = bands[idx] ?? 0;
            const x = freqToX(f);
            const y = gainToY(Math.max(-maxDb, Math.min(maxDb, gain + preamp)));
            const isHovered = hoveredBandIdx === idx;
            return (
              <g
                key={f}
                onMouseEnter={() => onHoverBand?.(idx)}
                onMouseLeave={() => onHoverBand?.(null)}
                className="cursor-pointer"
              >
                <circle cx={x} cy={y} r="6" fill="transparent" pointerEvents="all" />
                {isHovered && (
                  <circle
                    cx={x}
                    cy={y}
                    r="5.5"
                    fill="none"
                    stroke="var(--cyan)"
                    strokeWidth="1.2"
                    strokeDasharray="2 2"
                    pointerEvents="none"
                  />
                )}
                <circle
                  cx={x}
                  cy={y}
                  r={isHovered ? "3.5" : "2"}
                  fill={isHovered ? "#ffffff" : "var(--cyan)"}
                  stroke="#07080f"
                  strokeWidth="0.8"
                  pointerEvents="none"
                />
              </g>
            );
          })}

        {/* Active hovered band highlight (especially for dense 120+ AutoEq profiles) */}
        {hoveredBandIdx !== null &&
          frequencies[hoveredBandIdx] !== undefined &&
          (() => {
            const hf = frequencies[hoveredBandIdx];
            const hg = (bands[hoveredBandIdx] ?? 0) + preamp;
            const hx = freqToX(hf);
            const hy = gainToY(hg);
            return (
              <g pointerEvents="none">
                <circle cx={hx} cy={hy} r="7" fill="var(--cyan)" opacity="0.25" />
                <circle cx={hx} cy={hy} r="4.5" fill="none" stroke="white" strokeWidth="1.2" />
                <circle cx={hx} cy={hy} r="2.8" fill="var(--cyan)" />
              </g>
            );
          })()}
      </svg>
    </div>
  );
});

export const DspManagerView = memo(function DspManagerView({
  settings,
  updateSettings,
  activeOutputDevice: propActiveOutputDevice,
  outputDevices: propOutputDevices,
}: Props) {
  useLanguage();
  const [subTab, setSubTab] = useState<"chain" | "vst_paths">("chain");
  const [search, setSearch] = useState("");
  const [activeCategory, setActiveCategory] = useState<"all" | DspCategory>("all");
  const [catalogPrefs, setCatalogPrefs] = useState<DspCatalogPrefs>(() => loadDspCatalogPrefs());
  const [showHiddenCatalog, setShowHiddenCatalog] = useState(false);
  const [onlyPinnedCatalog, setOnlyPinnedCatalog] = useState(false);
  const [fxContextMenu, setFxContextMenu] = useState<
    | { kind: "available"; entry: OrganizedDspCatalogItem; x: number; y: number }
    | { kind: "active"; item: DspItemConfig; idx: number; x: number; y: number }
    | null
  >(null);
  const fxContextMenuRef = useRef<HTMLDivElement | null>(null);
  const [activeSearch, setActiveSearch] = useState("");
  const [activeFilter, setActiveFilter] = useState<"all" | "enabled" | "bypass">("all");
  const [configuringDsp, setConfiguringDsp] = useState<DspItemConfig | null>(null);
  const [hoveredGraphicBandIdx, setHoveredGraphicBandIdx] = useState<number | null>(null);
  const [hovered18BandIdx, setHovered18BandIdx] = useState<number | null>(null);
  const [graphicManualMode, setGraphicManualMode] = useState(false);
  const [editingGraphicFreqIdx, setEditingGraphicFreqIdx] = useState<number | null>(null);
  const [editingGraphicFreqValue, setEditingGraphicFreqValue] = useState("");
  const [editingGraphicGainIdx, setEditingGraphicGainIdx] = useState<number | null>(null);
  const [editingGraphicGainValue, setEditingGraphicGainValue] = useState("");
  const [geqLoudnessMatchBefore, setGeqLoudnessMatchBefore] = useState<{
    preamp: number;
    normalizePeaks: boolean;
  } | null>(null);
  const [savePresetModalOpen, setSavePresetModalOpen] = useState(false);
  const activeListRef = useRef<HTMLDivElement | null>(null);
  const availableListRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (subTab !== "chain") return;
    const elements = [activeListRef.current, availableListRef.current].filter(
      (el): el is HTMLDivElement => Boolean(el),
    );
    const onWheel = (e: WheelEvent) => {
      if (e.ctrlKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      const el = e.currentTarget as HTMLDivElement;
      if (el.scrollHeight <= el.clientHeight) return;
      const rawPx = e.deltaMode === 1 ? e.deltaY * 32 : e.deltaY;
      if (Math.abs(rawPx) <= 44) return;
      const dir = Math.sign(rawPx);
      const canDown = dir > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1;
      const canUp = dir < 0 && el.scrollTop > 0;
      if (!canDown && !canUp) return;
      e.preventDefault();
      el.scrollTop += dir * 44;
    };
    elements.forEach((el) => el.addEventListener("wheel", onWheel, { passive: false }));
    return () => {
      elements.forEach((el) => el.removeEventListener("wheel", onWheel));
    };
  }, [subTab]);
  const [editingProfileId, setEditingProfileId] = useState<string | null>(null);
  const [newPresetName, setNewPresetName] = useState("");
  const [profileTargetDeviceDraft, setProfileTargetDeviceDraft] = useState<string>("");
  const [localOutputDevices, setLocalOutputDevices] = useState<AudioDeviceInfo[]>([]);
  const [deviceMenuState, setDeviceMenuState] = useState<{
    itemId: string;
    left: number;
    top: number;
    openUpward: boolean;
  } | null>(null);
  const [descTooltipState, setDescTooltipState] = useState<{
    title: string;
    desc: string;
    categoryLabel: string;
    left: number;
    top: number;
    openUpward: boolean;
  } | null>(null);
  const deviceMenuRef = useRef<HTMLDivElement | null>(null);
  const [scanningVst, setScanningVst] = useState(false);
  const [scanStats, setScanStats] = useState<
    { total: number; vst3: number; vst2: number; x64: number } | { error: string } | null
  >(null);
  const scanResult = scanStats
    ? "error" in scanStats
      ? trf("Ошибка сканирования VST: {0}", scanStats.error)
      : trf(
          "Сканирование завершено: найдено {0} плагинов ({1} VST3, {2} VST2, {3} нативных 64-bit)",
          scanStats.total,
          scanStats.vst3,
          scanStats.vst2,
          scanStats.x64,
        )
    : null;
  const [scannedPlugins, setScannedPlugins] = useState<VstPluginInfo[]>([]);
  const [draggedActiveIdx, setDraggedActiveIdx] = useState<number | null>(null);
  const [dragOverActiveIdx, setDragOverActiveIdx] = useState<number | null>(null);
  const [copiedNotification, setCopiedNotification] = useState<string | null>(null);
  const [autoEqModalOpen, setAutoEqModalOpen] = useState(false);
  const [savedProfilesModalOpen, setSavedProfilesModalOpen] = useState(false);
  const [freqResponseModalOpen, setFreqResponseModalOpen] = useState(false);
  const [vstOpening, setVstOpening] = useState(false);
  const [vstSaveStatus, setVstSaveStatus] = useState<string | null>(null);
  const [rgStatus, setRgStatus] = useState<ReplayGainStatus | null>(null);
  const [rgProgress, setRgProgress] = useState<ReplayGainProgressPayload | null>(null);
  const [rgTrackInfo, setRgTrackInfo] = useState<ReplayGainTrackInfo | null>(null);
  const [rgAnalyzingTrack, setRgAnalyzingTrack] = useState(false);
  const [rgTrackError, setRgTrackError] = useState<string | null>(null);
  const graphicFileInputRef = useRef<HTMLInputElement | null>(null);

  const activeChain = settings.dspChain ?? [];
  const customPresets = settings.dspCustomPresets ?? [];

  const resolvedOutputDevices = propOutputDevices && propOutputDevices.length > 0 ? propOutputDevices : localOutputDevices;
  const effectiveOutputDevice = useMemo(() => {
    if (propActiveOutputDevice !== undefined && propActiveOutputDevice !== null) {
      return propActiveOutputDevice;
    }
    if (settings.audioDeviceId) return settings.audioDeviceId;
    const def = resolvedOutputDevices.find((d) => d.is_default);
    return def?.name ?? resolvedOutputDevices[0]?.name ?? null;
  }, [propActiveOutputDevice, settings.audioDeviceId, resolvedOutputDevices]);

  useEffect(() => {
    if (propOutputDevices && propOutputDevices.length > 0) return;
    player.listOutputDevices().then(setLocalOutputDevices).catch(() => {});
  }, [propOutputDevices]);

  useEffect(() => {
    if (!deviceMenuState) return;
    const onPointerDown = (e: MouseEvent) => {
      if (deviceMenuRef.current && !deviceMenuRef.current.contains(e.target as Node)) {
        setDeviceMenuState(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        setDeviceMenuState(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [deviceMenuState]);

  const routedEnabledCount = useMemo(
    () => activeChain.filter((d) => d.enabled && isDspItemRoutedToDevice(d, effectiveOutputDevice)).length,
    [activeChain, effectiveOutputDevice]
  );
  const totalEnabledCount = useMemo(
    () => activeChain.filter((d) => d.enabled).length,
    [activeChain]
  );

  useEffect(() => {
    if (!fxContextMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (fxContextMenuRef.current?.contains(e.target as Node)) return;
      setFxContextMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setFxContextMenu(null);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [fxContextMenu]);

  // Trigger real VST scan
  const performVstScan = useCallback(async (customPaths?: string[]) => {
    setScanningVst(true);
    try {
      const paths = customPaths ?? settings.vstSearchPaths ?? [];
      const rawPlugins = await vstApi.scanPlugins(paths);
      const plugins = Array.isArray(rawPlugins) ? rawPlugins : [];
      setScannedPlugins(plugins);
      const vst3Count = plugins.filter((p) => p.format === "VST3").length;
      const vst2Count = plugins.filter((p) => p.format === "VST2").length;
      const x64Count = plugins.filter((p) => p.is_64bit).length;
      setScanStats({ total: plugins.length, vst3: vst3Count, vst2: vst2Count, x64: x64Count });
    } catch (err) {
      console.warn("VST scan error:", err);
      setScanStats({ error: formatError(err) });
    } finally {
      setScanningVst(false);
    }
  }, [settings.vstSearchPaths]);

  // Initial scan only on mount
  useEffect(() => {
    performVstScan();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listen for background VST state chunks saved (e.g. from editor closing or user tweaks)
  useEffect(() => {
    const unlistenPromise = listen<VstStateChangedPayload>("vst:state_changed", (event) => {
      const { instance_id, state_base64 } = event.payload;
      if (!state_base64) return;

      updateSettings({
        dspChain: (settings.dspChain ?? []).map((item) =>
          item.id === instance_id
            ? { ...item, params: { ...item.params, stateBase64: state_base64 } }
            : item
        ),
      });

      setConfiguringDsp((prev) =>
        prev && prev.id === instance_id
          ? { ...prev, params: { ...prev.params, stateBase64: state_base64 } }
          : prev
      );
    });

    return () => {
      unlistenPromise.then((unlisten) => unlisten());
    };
  }, [settings.dspChain, updateSettings]);

  // Track ReplayGain status and real-time scanning progress
  useEffect(() => {
    let active = true;
    const fetchStatus = () => {
      replaygainApi
        .getStatus()
        .then((st) => {
          if (active) setRgStatus(st);
        })
        .catch(() => {});
    };

    fetchStatus();
    const interval = setInterval(fetchStatus, 3000);

    const unlistenProgressPromise = listen<ReplayGainProgressPayload>(
      "replaygain:progress",
      (event) => {
        if (active) {
          setRgProgress(event.payload);
          setRgStatus((prev) =>
            prev
              ? { ...prev, is_scanning: true }
              : { is_scanning: true, scanned: event.payload.current, total: event.payload.total }
          );
        }
      }
    );

    const unlistenCompletePromise = listen("replaygain:complete", () => {
      if (active) {
        setRgProgress(null);
        fetchStatus();
      }
    });

    return () => {
      active = false;
      clearInterval(interval);
      unlistenProgressPromise.then((un) => un());
      unlistenCompletePromise.then((un) => un());
    };
  }, []);

  // Load current playing track's ReplayGain measurements when the ReplayGain dialog is open
  useEffect(() => {
    if (configuringDsp?.dspType !== "replaygain") {
      setRgTrackError(null);
      return;
    }
    let active = true;
    const refreshTrackInfo = () => {
      replaygainApi
        .getTrackInfo()
        .then((info) => {
          if (active) setRgTrackInfo(info);
        })
        .catch(() => {});
    };
    refreshTrackInfo();
    const unlistenTrackStarted = listen("player:track_changed", refreshTrackInfo);
    const unlistenRgComplete = listen("replaygain:complete", refreshTrackInfo);
    return () => {
      active = false;
      unlistenTrackStarted.then((un) => un());
      unlistenRgComplete.then((un) => un());
    };
  }, [configuringDsp?.dspType]);

  // Dynamically merge discovered VST plugins into available DSPs
  const combinedAvailableDsps = useMemo(
    () => mergeDspCatalogWithScannedVst(AVAILABLE_DSPS, scannedPlugins, "plug"),
    [scannedPlugins]
  );

  const updateCatalogPrefs = useCallback(
    (updater: (prev: DspCatalogPrefs) => DspCatalogPrefs) => {
      setCatalogPrefs((prev) => {
        const next = updater(prev);
        saveDspCatalogPrefs(next);
        return next;
      });
    },
    []
  );

  const togglePinCatalogKey = useCallback(
    (key: string) => {
      const k = key.toLowerCase();
      updateCatalogPrefs((prev) => {
        const exists = prev.pinnedKeys.some((x) => x.toLowerCase() === k);
        return {
          ...prev,
          pinnedKeys: exists
            ? prev.pinnedKeys.filter((x) => x.toLowerCase() !== k)
            : [...prev.pinnedKeys, key],
        };
      });
    },
    [updateCatalogPrefs]
  );

  const toggleHideCatalogKey = useCallback(
    (key: string) => {
      const k = key.toLowerCase();
      updateCatalogPrefs((prev) => {
        const exists = prev.hiddenKeys.some((x) => x.toLowerCase() === k);
        return {
          ...prev,
          hiddenKeys: exists
            ? prev.hiddenKeys.filter((x) => x.toLowerCase() !== k)
            : [...prev.hiddenKeys, key],
        };
      });
    },
    [updateCatalogPrefs]
  );

  // Organized & deduplicated FX catalog (Reaper-style Hide / Pin / Deduplicate VST2+VST3)
  const organizedCatalog = useMemo(
    () =>
      filterAndOrganizeDspCatalog(combinedAvailableDsps, catalogPrefs, {
        category: activeCategory,
        search,
        showHidden: showHiddenCatalog,
        onlyPinned: onlyPinnedCatalog,
      }),
    [combinedAvailableDsps, catalogPrefs, activeCategory, search, showHiddenCatalog, onlyPinnedCatalog]
  );

  useEffect(() => {
    if (showHiddenCatalog && organizedCatalog.hiddenCount === 0) {
      setShowHiddenCatalog(false);
    }
  }, [showHiddenCatalog, organizedCatalog.hiddenCount]);

  useEffect(() => {
    if (onlyPinnedCatalog && organizedCatalog.pinnedCount === 0) {
      setOnlyPinnedCatalog(false);
    }
  }, [onlyPinnedCatalog, organizedCatalog.pinnedCount]);

  // Filtered active DSPs for left column
  const filteredActiveChain = useMemo(() => {
    const q = activeSearch.trim().toLowerCase();
    return activeChain.filter((item) => {
      if (activeFilter === "enabled" && !item.enabled) return false;
      if (activeFilter === "bypass" && item.enabled) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.dspType.toLowerCase().includes(q) ||
        formatDspSummary(item).toLowerCase().includes(q)
      );
    });
  }, [activeChain, activeSearch, activeFilter]);

  // Add DSP to active chain
  const handleAddDsp = (def: AvailableDspDef) => {
    const newInst = createDspInstance(def);
    updateSettings({ dspChain: [...activeChain, newInst] });
  };

  // Duplicate active DSP module cleanly (with fresh instance id)
  const handleDuplicateDsp = (item: DspItemConfig, insertAfterIdx?: number) => {
    const cloned = cloneDspChain([item], true)[0];
    const next = [...activeChain];
    if (typeof insertAfterIdx === "number" && insertAfterIdx >= 0 && insertAfterIdx < next.length) {
      next.splice(insertAfterIdx + 1, 0, cloned);
    } else {
      next.push(cloned);
    }
    updateSettings({ dspChain: next });
  };

  const handleMoveActiveToBoundary = (idx: number, where: "top" | "bottom") => {
    if (idx < 0 || idx >= activeChain.length) return;
    const next = [...activeChain];
    const [moved] = next.splice(idx, 1);
    if (where === "top") next.unshift(moved);
    else next.push(moved);
    updateSettings({ dspChain: next });
  };

  // Remove DSP from active chain
  const handleRemoveDsp = (id: string) => {
    vstApi.closeEditor(id).catch(() => {});
    const target = activeChain.find((x) => x.id === id);
    if (target?.dspType === "replaygain") {
      updateSettings({ autoScanReplayGain: false });
      system.setAutoScanReplayGain(false).catch(() => {});
    }
    updateSettings({ dspChain: activeChain.filter((x) => x.id !== id) });
    if (configuringDsp?.id === id) {
      setConfiguringDsp(null);
    }
  };

  // Toggle single DSP power in chain
  const handleToggleDsp = (id: string) => {
    const target = activeChain.find((x) => x.id === id);
    const turningOn = Boolean(target && !target.enabled);
    updateSettings({
      dspChain: activeChain.map((x) =>
        x.id === id ? { ...x, enabled: !x.enabled } : x
      ),
    });
    setConfiguringDsp((prev) =>
      prev && prev.id === id ? { ...prev, enabled: !prev.enabled } : prev,
    );
    if (target?.dspType === "replaygain") {
      if (turningOn) {
        if (settings.autoScanReplayGain) {
          showNotification(
            tr("ReplayGain включён — фоновое сканирование библиотеки активно."),
          );
        } else {
          showNotification(
            tr("ReplayGain включён. Фоновый авто-скан выключен — для расчета новых треков запустите сканирование в настройках ReplayGain."),
          );
        }
      } else {
        updateSettings({ autoScanReplayGain: false });
        system.setAutoScanReplayGain(false).catch(() => {});
        showNotification(tr("ReplayGain выключен."));
      }
    }
  };

  // Move up / down
  const handleMoveUp = (idx: number) => {
    if (idx <= 0) return;
    const next = [...activeChain];
    const temp = next[idx - 1];
    next[idx - 1] = next[idx];
    next[idx] = temp;
    updateSettings({ dspChain: next });
  };

  const handleMoveDown = (idx: number) => {
    if (idx >= activeChain.length - 1) return;
    const next = [...activeChain];
    const temp = next[idx + 1];
    next[idx + 1] = next[idx];
    next[idx] = temp;
    updateSettings({ dspChain: next });
  };

  // Clear all active
  const handleClearChain = () => {
    for (const item of activeChain) {
      if (item.dspType?.startsWith("vst_")) {
        vstApi.closeEditor(item.id).catch(() => {});
      }
    }
    updateSettings({ dspChain: [] });
    setConfiguringDsp(null);
  };

  // DSP Profiles & Output Device Routing handlers
  const handleActivateProfile = (profile: DspPreset, isBuiltin = false) => {
    for (const oldItem of activeChain) {
      if (oldItem.dspType?.startsWith("vst_")) {
        vstApi.closeEditor(oldItem.id).catch(() => {});
      }
    }
    const nextChain = cloneDspChain(profile.chain, isBuiltin);
    if (isBuiltin) {
      updateSettings({
        dspChain: nextChain,
      });
    } else {
      updateSettings({
        activeDspProfileId: profile.id,
        dspChain: nextChain,
        fallbackDspProfileId:
          !profile.targetDevice || normalizeDeviceKey(profile.targetDevice) === "all"
            ? profile.id
            : settings.fallbackDspProfileId ?? null,
      });
    }
    setConfiguringDsp(null);
  };

  const openCreateProfileModal = () => {
    setEditingProfileId(null);
    setNewPresetName("");
    setProfileTargetDeviceDraft("");
    setSavePresetModalOpen(true);
  };

  const openEditProfileModal = (profile: DspPreset) => {
    setEditingProfileId(profile.id);
    setNewPresetName(profile.name);
    setProfileTargetDeviceDraft(profile.targetDevice ?? "");
    setSavePresetModalOpen(true);
  };

  const handleSavePreset = () => {
    const trimmed = newPresetName.trim();
    if (!trimmed) return;
    const normalizedTarget = profileTargetDeviceDraft.trim() || null;

    if (editingProfileId) {
      const updatedList = customPresets.map((p) =>
        p.id === editingProfileId
          ? {
              ...p,
              name: trimmed,
              targetDevice: normalizedTarget,
              chain:
                p.id === settings.activeDspProfileId
                  ? cloneDspChain(activeChain, false)
                  : p.chain,
            }
          : p,
      );
      updateSettings({
        dspCustomPresets: updatedList,
        fallbackDspProfileId:
          editingProfileId === settings.activeDspProfileId && !normalizedTarget
            ? editingProfileId
            : settings.fallbackDspProfileId,
      });
      showNotification(trf("Профиль «{0}» обновлён.", trimmed));
    } else {
      const newPreset: DspPreset = {
        id: `preset_custom_${Date.now()}`,
        name: trimmed,
        targetDevice: normalizedTarget,
        chain: cloneDspChain(activeChain, false),
      };
      updateSettings({
        dspCustomPresets: [...customPresets, newPreset],
        activeDspProfileId: newPreset.id,
        fallbackDspProfileId: !normalizedTarget ? newPreset.id : settings.fallbackDspProfileId,
      });
      showNotification(trf("Профиль «{0}» сохранён и активирован.", trimmed));
    }
    setEditingProfileId(null);
    setNewPresetName("");
    setProfileTargetDeviceDraft("");
    setSavePresetModalOpen(false);
  };

  const handleDeleteProfile = (id: string) => {
    const target = customPresets.find((p) => p.id === id);
    if (!target) return;
    const remaining = customPresets.filter((p) => p.id !== id);
    const patch: Partial<WavedriftSettings> = { dspCustomPresets: remaining };
    if (settings.activeDspProfileId === id) {
      const nextFallback = remaining.find((p) => p.id === settings.fallbackDspProfileId) ?? remaining[0] ?? null;
      patch.activeDspProfileId = nextFallback ? nextFallback.id : null;
      if (nextFallback) {
        patch.dspChain = cloneDspChain(nextFallback.chain, false);
      }
    }
    if (settings.fallbackDspProfileId === id) {
      const nextUnbound = remaining.find((p) => !p.targetDevice) ?? null;
      patch.fallbackDspProfileId = nextUnbound?.id ?? null;
    }
    updateSettings(patch);
    setSavePresetModalOpen(false);
    setEditingProfileId(null);
    showNotification(trf("Профиль «{0}» удалён.", target.name));
  };

  const handleSetItemTargetDevices = (itemId: string, nextTargets?: string[]) => {
    const cleanTargets =
      nextTargets && nextTargets.length > 0 ? nextTargets : undefined;
    updateSettings({
      dspChain: activeChain.map((x) =>
        x.id === itemId ? { ...x, targetDevices: cleanTargets } : x,
      ),
    });
  };

  // Update specific DSP params
  const handleUpdateConfiguringParams = (patch: Record<string, any>) => {
    if (!configuringDsp) return;
    const updated = {
      ...configuringDsp,
      params: { ...configuringDsp.params, ...patch },
    };
    setConfiguringDsp(updated);
    updateSettings({
      dspChain: activeChain.map((x) => (x.id === updated.id ? updated : x)),
    });
  };

  const handleOpenVstGui = async (dsp: DspItemConfig) => {
    const effective = healVstItemFromScanned(dsp, scannedPlugins);
    if (effective !== dsp) {
      handleUpdateConfiguringParams({
        dllPath: effective.params.dllPath,
        format: effective.params.format,
        is64bit: effective.params.is64bit,
      });
    }
    const dllPath = effective.params?.dllPath || effective.params?.path;
    if (!dllPath) {
      await appDialog.alert({
        title: tr("Путь не указан"),
        message: tr("Не указан путь к файлу плагина (DLL/VST3)!"),
        tone: "warning",
      });
      return;
    }
    setVstOpening(true);
    try {
      await vstApi.openEditor(
        effective.id,
        dllPath,
        effective.name,
        effective.params?.stateBase64
      );
      setVstSaveStatus(tr("Окно плагина открыто"));
      setTimeout(() => setVstSaveStatus(null), 4000);
    } catch (e) {
      await appDialog.alert({
        title: tr("Ошибка VST"),
        message: trf("Ошибка открытия окна VST: {0}", String(e)),
        tone: "error",
      });
    } finally {
      setVstOpening(false);
    }
  };

  const handleEmergencyResetDsp = async () => {
    const ok = await appDialog.confirm({
      title: tr("Сброс DSP в Безопасный режим"),
      message: tr("Вы действительно хотите сбросить DSP в Безопасный режим?\n\nМастер DSP будет выключен (режим ОБХОД), все плагины будут отключены, а маркеры сбоев сброшены."),
      confirmLabel: tr("Сбросить DSP"),
      tone: "danger",
    });
    if (!ok) {
      return;
    }
    try {
      await system.resetSafeMode();
      await player.setDspChain([]);
    } catch {}

    updateSettings({
      dspMasterEnabled: false,
      dspChain: (settings.dspChain ?? []).map((item) => ({ ...item, enabled: false })),
    });
    setVstSaveStatus(tr("Выполнен аварийный сброс DSP (Безопасный режим активирован)"));
    setTimeout(() => setVstSaveStatus(null), 4000);
  };

  const handleSyncVstState = async (dsp: DspItemConfig) => {
    try {
      const state = await vstApi.getState(dsp.id);
      if (state) {
        handleUpdateConfiguringParams({ stateBase64: state });
        setVstSaveStatus(trf("Настройки зафиксированы ({0} КБ)", (state.length * 0.75 / 1024).toFixed(1)));
      } else {
        setVstSaveStatus(tr("Плагин использует настройки по умолчанию"));
      }
      setTimeout(() => setVstSaveStatus(null), 3500);
    } catch (e) {
      setVstSaveStatus(trf("Ошибка: {0}", String(e)));
    }
  };

  const handleAddVstPath = async () => {
    const p = await appDialog.prompt({
      title: tr("Добавить каталог VST"),
      message: tr("Введите путь к каталогу с VST-плагинами:"),
      placeholder: "C:\\Program Files\\Common Files\\VST3",
      monospace: true,
      confirmLabel: tr("Добавить"),
    });
    if (!p || !p.trim()) return;
    const trimmed = p.trim();
    const paths = settings.vstSearchPaths ?? [];
    if (!paths.includes(trimmed)) {
      const next = [...paths, trimmed];
      updateSettings({ vstSearchPaths: next });
      performVstScan(next);
    }
  };

  const handleRemoveVstPath = (pathToRemove: string) => {
    const paths = settings.vstSearchPaths ?? [];
    const next = paths.filter((p) => p !== pathToRemove);
    updateSettings({ vstSearchPaths: next });
    performVstScan(next);
  };

  const showNotification = (msg: string) => {
    setCopiedNotification(msg);
    setTimeout(() => setCopiedNotification(null), 2500);
  };

  const handleAddGraphicBand = useCallback(() => {
    if (!configuringDsp) return;
    const currentFreqs: number[] = [...(configuringDsp.params.frequencies ?? EQ31_FREQUENCIES_HZ)];
    const currentBands: number[] = [...(configuringDsp.params.bands ?? Array(currentFreqs.length).fill(0))];

    const pairs = currentFreqs.map((f, i) => ({ freq: f, gain: currentBands[i] ?? 0 })).sort((a, b) => a.freq - b.freq);

    let maxGap = -1;
    let insertFreq = 1000;

    const leftGap = Math.log10(pairs[0].freq) - Math.log10(20);
    if (leftGap > maxGap && leftGap > 0.3) {
      maxGap = leftGap;
      insertFreq = Math.round(Math.pow(10, (Math.log10(20) + Math.log10(pairs[0].freq)) / 2));
    }

    for (let i = 0; i < pairs.length - 1; i++) {
      const gap = Math.log10(pairs[i + 1].freq) - Math.log10(pairs[i].freq);
      if (gap > maxGap) {
        maxGap = gap;
        insertFreq = Math.round(Math.pow(10, (Math.log10(pairs[i].freq) + Math.log10(pairs[i + 1].freq)) / 2));
      }
    }

    const rightGap = Math.log10(20000) - Math.log10(pairs[pairs.length - 1].freq);
    if (rightGap > maxGap && rightGap > 0.3) {
      maxGap = rightGap;
      insertFreq = Math.round(Math.pow(10, (Math.log10(pairs[pairs.length - 1].freq) + Math.log10(20000)) / 2));
    }

    insertFreq = Math.max(20, Math.min(20000, insertFreq));
    pairs.push({ freq: insertFreq, gain: 0.0 });
    pairs.sort((a, b) => a.freq - b.freq);

    handleUpdateConfiguringParams({
      frequencies: pairs.map((p) => p.freq),
      bands: pairs.map((p) => p.gain),
    });
    showNotification(trf("Добавлена новая полоса: {0} Гц (0 dB)", insertFreq));
  }, [configuringDsp, handleUpdateConfiguringParams]);

  const handleDeleteGraphicBand = useCallback((bandIdx: number) => {
    if (!configuringDsp) return;
    const currentFreqs: number[] = [...(configuringDsp.params.frequencies ?? EQ31_FREQUENCIES_HZ)];
    const currentBands: number[] = [...(configuringDsp.params.bands ?? Array(currentFreqs.length).fill(0))];

    if (currentFreqs.length <= 2) {
      showNotification(tr("Нельзя удалить: требуется минимум 2 частотные полосы"));
      return;
    }

    const removedFreq = currentFreqs[bandIdx];
    currentFreqs.splice(bandIdx, 1);
    currentBands.splice(bandIdx, 1);

    handleUpdateConfiguringParams({
      frequencies: currentFreqs,
      bands: currentBands,
    });
    showNotification(trf("Полоса {0} Гц удалена", removedFreq));
  }, [configuringDsp, handleUpdateConfiguringParams]);

  const handleCommitGraphicFreqEdit = useCallback((bandIdx: number, valStr: string) => {
    setEditingGraphicFreqIdx(null);
    if (!configuringDsp) return;
    const parsed = parseFloat(valStr.replace(",", ".").trim());
    if (isNaN(parsed) || parsed < 10 || parsed > 24000) {
      showNotification(tr("Частота должна быть числом от 10 до 24000 Гц"));
      return;
    }

    const currentFreqs: number[] = [...(configuringDsp.params.frequencies ?? EQ31_FREQUENCIES_HZ)];
    const currentBands: number[] = [...(configuringDsp.params.bands ?? Array(currentFreqs.length).fill(0))];

    currentFreqs[bandIdx] = Math.round(parsed * 10) / 10;
    const pairs = currentFreqs.map((f, i) => ({ freq: f, gain: currentBands[i] ?? 0 }));
    pairs.sort((a, b) => a.freq - b.freq);

    handleUpdateConfiguringParams({
      frequencies: pairs.map((p) => p.freq),
      bands: pairs.map((p) => p.gain),
    });
  }, [configuringDsp, handleUpdateConfiguringParams]);

  const handleCommitGraphicGainEdit = useCallback((bandIdx: number, valStr: string) => {
    setEditingGraphicGainIdx(null);
    if (!configuringDsp) return;
    const parsed = parseFloat(valStr.replace(",", ".").trim());
    if (isNaN(parsed)) return;
    const clamped = Math.max(-18, Math.min(18, Math.round(parsed * 10) / 10));

    const currentBands: number[] = [...(configuringDsp.params.bands ?? Array(31).fill(0))];
    currentBands[bandIdx] = clamped;

    handleUpdateConfiguringParams({
      bands: currentBands,
    });
  }, [configuringDsp, handleUpdateConfiguringParams]);

  const handleApplyAutoEqParametric = useCallback(
    (bands: ParametricBand[], preamp: number, modelName: string, source: string) => {
      const existingIdx = activeChain.findIndex((item) => item.dspType === "equalizer_apo_param");
      let nextChain: DspItemConfig[];

      if (existingIdx !== -1) {
        nextChain = activeChain.map((item, idx) => {
          if (idx === existingIdx) {
            return {
              ...item,
              name: `Equalizer APO — ${modelName} (${source})`,
              enabled: true,
              params: {
                ...item.params,
                preamp,
                bands,
              },
            };
          }
          return item;
        });
      } else {
        const def = AVAILABLE_DSPS.find((d) => d.type === "equalizer_apo_param");
        if (def) {
          const newInst = createDspInstance(def);
          newInst.name = `Equalizer APO — ${modelName} (${source})`;
          newInst.params = { preamp, bands };
          nextChain = [...activeChain, newInst];
        } else {
          nextChain = activeChain;
        }
      }

      updateSettings({ dspChain: nextChain });
      if (configuringDsp && configuringDsp.dspType === "equalizer_apo_param") {
        setConfiguringDsp({
          ...configuringDsp,
          name: `Equalizer APO — ${modelName} (${source})`,
          params: { ...configuringDsp.params, preamp, bands },
        });
      }
      showNotification(trf("Профиль AutoEq \"{0}\" ({1}) успешно применен!", modelName, source));
    },
    [activeChain, configuringDsp, updateSettings]
  );

  const handleApplyAutoEqGraphic = useCallback(
    (bands: number[], preamp: number, modelName: string, source: string, frequencies?: number[]) => {
      const existingIdx = activeChain.findIndex(
        (item) => item.dspType === "equalizer_31" || item.dspType === "equalizer_apo_graphic"
      );
      let nextChain: DspItemConfig[];
      const bandCount = frequencies?.length ?? bands.length;
      const cleanName = `GraphicEQ — ${modelName} (${source})`;

      if (existingIdx !== -1) {
        nextChain = activeChain.map((item, idx) => {
          if (idx === existingIdx) {
            return {
              ...item,
              name: cleanName,
              enabled: true,
              params: {
                ...item.params,
                preamp,
                bands,
                ...(frequencies ? { frequencies } : {}),
              },
            };
          }
          return item;
        });
      } else {
        const def = AVAILABLE_DSPS.find((d) => d.type === "equalizer_apo_graphic") ?? AVAILABLE_DSPS.find((d) => d.type === "equalizer_31");
        if (def) {
          const newInst = createDspInstance(def);
          newInst.name = cleanName;
          newInst.params = { preamp, bands, ...(frequencies ? { frequencies } : {}) };
          nextChain = [...activeChain, newInst];
        } else {
          nextChain = activeChain;
        }
      }

      updateSettings({ dspChain: nextChain });
      if (
        configuringDsp &&
        (configuringDsp.dspType === "equalizer_31" || configuringDsp.dspType === "equalizer_apo_graphic")
      ) {
        setConfiguringDsp({
          ...configuringDsp,
          name: cleanName,
          params: { ...configuringDsp.params, preamp, bands, ...(frequencies ? { frequencies } : {}) },
        });
      }
      showNotification(trf("Профиль GraphicEQ \"{0}\" ({1}) успешно применен ({2} полос)!", modelName, source, bandCount));
    },
    [activeChain, configuringDsp, updateSettings]
  );

  const handleApplyCustomProfile = useCallback(
    (profile: CustomEqProfile) => {
      if (profile.eqType === "parametric" && profile.bands) {
        handleApplyAutoEqParametric(
          profile.bands,
          profile.preamp,
          profile.name,
          profile.source.toUpperCase(),
        );
      } else if (profile.eqType === "graphic" && profile.graphicBands) {
        handleApplyAutoEqGraphic(
          profile.graphicBands,
          profile.preamp,
          profile.name,
          profile.source.toUpperCase(),
          profile.graphicFrequencies,
        );
      }
    },
    [handleApplyAutoEqParametric, handleApplyAutoEqGraphic]
  );

  return (
    <div className="flex flex-1 min-h-0 min-w-0 flex-col space-y-2 text-[13.5px]">
      {/* Compact Unified Header: Title, Segmented Sub-tabs, AutoEq & Master Power */}
      <div className="flex flex-none flex-wrap items-center justify-between gap-2 border-b border-white/5 pb-2">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <h3 className="text-[15px] font-bold text-white tracking-tight whitespace-nowrap">
            {tr("DSP Менеджер и VST")}
          </h3>

          <div className="studio-segmented-track p-0.5 flex-none" style={{ width: "auto" }}>
            <button
              onClick={() => setSubTab("chain")}
              className={`studio-segmented-item gap-1.5 px-3 py-1 text-[12px] font-semibold whitespace-nowrap ${subTab === "chain" ? "active" : ""}`}
            >
              <SlidersIcon className="h-3.5 w-3.5 flex-none" />
              <span>{tr("Цепочка (")}{activeChain.length})</span>
            </button>
            <button
              onClick={() => setSubTab("vst_paths")}
              className={`studio-segmented-item gap-1.5 px-3 py-1 text-[12px] font-semibold whitespace-nowrap ${subTab === "vst_paths" ? "active" : ""}`}
            >
              <FolderIcon className="h-3.5 w-3.5 flex-none" />
              <span>{tr("Папки VST (")}{scannedPlugins.length})</span>
            </button>
          </div>

          <button
            onClick={() => setAutoEqModalOpen(true)}
            className="flex items-center gap-1.5 rounded-xl border-0 shadow-sm bg-cyan-500/15 hover:bg-cyan-500/25 px-3 h-7 text-[12px] font-semibold text-cyan-300 transition-all cursor-pointer whitespace-nowrap flex-none"
            title={tr("Открыть базу профилей AutoEq (наушники с замерами Oratory1990, Crinacle и др.)")}
          >
            <HeadphonesIcon className="h-3.5 w-3.5 flex-none" />
            <span>AutoEq</span>
          </button>

          {subTab === "vst_paths" && (
            <button
              onClick={() => performVstScan()}
              disabled={scanningVst}
              className="flex items-center gap-1.5 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border-0 shadow-sm px-3 h-7 text-[12px] font-semibold text-cyan-300 transition-all disabled:opacity-50 cursor-pointer whitespace-nowrap flex-none"
            >
              <RefreshIcon className={`h-3.5 w-3.5 flex-none ${scanningVst ? "animate-spin" : ""}`} />
              <span>{scanningVst ? tr("Сканирование…") : tr("Пересканировать")}</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {/* Emergency Safe Mode / Reset Button */}
          <button
            onClick={handleEmergencyResetDsp}
            title={tr("Экстренный сброс DSP в Безопасный режим: отключает мастер DSP, выгружает плагины и очищает маркеры сбоев")}
            className="flex items-center gap-1.5 rounded-xl border-0 shadow-sm bg-[var(--bg-surface)] hover:bg-amber-500/15 px-3 h-7.5 text-[12px] font-bold text-amber-300 transition-colors active:bg-amber-500/25 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <ShieldIcon className="h-3.5 w-3.5 text-amber-400" />
            <span>{tr("Сброс (Safe Mode)")}</span>
          </button>

          {/* Master Power Switch */}
          <div className="flex items-center gap-2 bg-[var(--panel-2)]/80 border-0 shadow-sm px-3 h-7.5 rounded-xl shrink-0">
            <span className="text-[12px] font-bold text-white whitespace-nowrap">
              {tr("Мастер:")}
            </span>
            <label
              className="ui-switch flex-none cursor-pointer scale-90"
              title={settings.dspMasterEnabled ? tr("Отключить обработку DSP (Bypass)") : tr("Включить обработку DSP")}
            >
              <input
                type="checkbox"
                checked={settings.dspMasterEnabled}
                onChange={() => updateSettings({ dspMasterEnabled: !settings.dspMasterEnabled })}
              />
              <span className="ui-slider-toggle" />
            </label>
            <span className={`text-[12px] font-mono font-bold uppercase tracking-wider ${settings.dspMasterEnabled ? "text-cyan-300" : "text-[var(--text-muted)]"}`}>
              {settings.dspMasterEnabled ? "Active" : "Bypass"}
            </span>
          </div>
        </div>
      </div>

      {copiedNotification && (
        <div className="rounded-xl border-0 shadow-sm bg-emerald-500/15 px-3 py-1.5 text-[12.5px] text-emerald-300 animate-in fade-in">
          {copiedNotification}
        </div>
      )}

      {subTab === "chain" ? (
        <>
          {/* Active DSP Profiles & Device Auto-Switch Strip */}
          <div className="flex flex-none items-center justify-between gap-2 rounded-xl border-0 bg-[#131726] px-2.5 py-1.5 shadow-sm min-w-0">
            <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-x-auto no-scrollbar">
              <span className="text-[12px] font-bold uppercase tracking-wider text-white/60 mr-0.5 select-none whitespace-nowrap">
                {tr("Профили:")}
              </span>
              {customPresets.map((prof) => {
                const isActive = prof.id === settings.activeDspProfileId;
                const hasDeviceBind = Boolean(
                  prof.targetDevice && normalizeDeviceKey(prof.targetDevice) !== "all",
                );
                const enabledCnt = prof.chain.filter((x) => x.enabled).length;
                return (
                  <div
                    key={prof.id}
                    className={`inline-flex items-center rounded-xl transition-all max-w-[230px] ${
                      isActive
                        ? "bg-[var(--accent)]/18 text-white ring-1 ring-[var(--accent)]/45 shadow-sm"
                        : "bg-white/5 text-white/75 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleActivateProfile(prof, false)}
                      title={
                        hasDeviceBind
                          ? trf("{0} • Авто-включение для «{1}»", tr(prof.name), prof.targetDevice)
                          : trf("{0} • Общий профиль (ALL)", tr(prof.name))
                      }
                      className="flex items-center gap-1.5 px-2.5 py-1 text-[12.5px] font-semibold bg-transparent border-0 cursor-pointer min-w-0"
                    >
                      {hasDeviceBind ? (
                        <SpeakerIcon className="h-3.5 w-3.5 text-emerald-300 flex-none" />
                      ) : (
                        <SlidersIcon className="h-3.5 w-3.5 text-cyan-300 flex-none" />
                      )}
                      <span className="truncate">{tr(prof.name)}</span>
                      <span className="text-[12px] font-mono opacity-65 tabular-nums flex-none">
                        {enabledCnt}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditProfileModal(prof)}
                      title={tr("Переименовать, привязать к устройству или удалить профиль")}
                      className="flex h-6 w-6 mr-1 items-center justify-center rounded-lg text-white/50 hover:bg-white/10 hover:text-white bg-transparent border-0 cursor-pointer flex-none"
                    >
                      <EditIcon className="h-3 w-3" />
                    </button>
                  </div>
                );
              })}

              <button
                type="button"
                onClick={openCreateProfileModal}
                title={tr("Создать новый профиль из текущей цепочки DSP")}
                className="inline-flex items-center gap-1 rounded-xl bg-white/8 hover:bg-white/15 px-2.5 py-1 text-[12.5px] font-semibold text-cyan-300 border-0 cursor-pointer whitespace-nowrap transition-colors"
              >
                <span>{tr("+ Профиль")}</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5 flex-none min-w-0">
              <div
                className="flex items-center gap-1.5 rounded-xl bg-[#090b14] px-2.5 py-1 text-[12px] text-white/75 max-w-[220px] min-w-0"
                title={effectiveOutputDevice ? trf("Текущее устройство вывода: {0}", effectiveOutputDevice) : tr("Устройство вывода не определено")}
              >
                <SpeakerIcon className="h-3.5 w-3.5 text-cyan-300 flex-none" />
                <span className="truncate">
                  {effectiveOutputDevice ?? tr("Системный выход")}
                </span>
              </div>

              <button
                type="button"
                onClick={() =>
                  updateSettings({
                    autoSwitchDspProfileByDevice: settings.autoSwitchDspProfileByDevice === false,
                  })
                }
                title={tr("Автоматически переключать профиль при смене устройства вывода (наушники / колонки)")}
                className={`inline-flex items-center gap-1.5 rounded-xl px-2.5 py-1 text-[12px] font-semibold border-0 cursor-pointer whitespace-nowrap transition-colors ${
                  settings.autoSwitchDspProfileByDevice !== false
                    ? "bg-emerald-500/18 text-emerald-300"
                    : "bg-white/5 text-white/55 hover:text-white"
                }`}
              >
                <span>{tr("Авто по выходу")}</span>
              </button>
            </div>
          </div>

          {/* Main 2-Column Layout: Symmetrical & High-Density */}
          <div className="grid grid-cols-2 grid-rows-[minmax(0,1fr)] gap-3 flex-1 min-h-0 min-w-0">
            {/* LEFT COLUMN: Active DSPs */}
            <div className="flex flex-col min-w-0 min-h-0 rounded-2xl border-0 shadow-md bg-[#090b14] relative z-10 hover:z-30 focus-within:z-30">
              {/* Column Header */}
              <div className="flex items-center justify-between border-b border-white/5 bg-[#131726] px-3 py-1.5 select-none h-9.5 flex-none rounded-t-2xl relative z-30">
                <div className="flex items-center gap-1.5">
                  <span className="text-[13px] font-bold text-white">{tr("Активные DSP")}</span>
                  <span
                    className={`font-mono text-[12.5px] font-semibold tracking-tight tabular-nums transition-colors ${
                      activeChain.length > 0 ? "text-cyan-400" : "text-white/40"
                    }`}
                  >
                    ({activeChain.length})
                  </span>
                  <div
                    className="fast-tooltip fast-tooltip-multiline fast-tooltip-left ml-0.5 flex items-center justify-center h-5 w-5 rounded-full bg-white/5 hover:bg-white/10 text-white/40 hover:text-cyan-300 cursor-help transition-colors"
                    data-tooltip={tr("Порядок обработки эффектов: сверху вниз (первый эффект в списке обрабатывается первым)")}
                    aria-label={tr("Порядок обработки эффектов: сверху вниз (первый эффект в списке обрабатывается первым)")}
                  >
                    <InfoIcon className="h-3.5 w-3.5" />
                  </div>
                </div>
                {activeChain.length > 0 && (
                  <button
                    onClick={handleClearChain}
                    className="text-[12px] text-red-400 hover:text-red-300 hover:underline font-semibold cursor-pointer"
                  >
                    {tr("Очистить")}
                  </button>
                )}
              </div>

              {/* Search & Status Filter (Compact) */}
              <div className="p-1.5 border-b border-white/8 space-y-1 bg-[#0c0e17] select-none flex-none">
                <div className="relative flex items-center">
                  <SearchIcon className="absolute left-2.5 h-3.5 w-3.5 text-white/40 pointer-events-none" />
                  <input
                    type="text"
                    value={activeSearch}
                    onChange={(e) => setActiveSearch(e.target.value)}
                    placeholder={tr("Поиск в активной цепочке…")}
                    className="w-full h-7.5 rounded-lg border-0 shadow-sm bg-[var(--bg-well)] pl-8 pr-7 text-[12px] text-white placeholder-white/40 outline-none focus:ring-1 focus:ring-[var(--cyan)] transition-colors"
                  />
                  {activeSearch && (
                    <button
                      onClick={() => setActiveSearch("")}
                      className="absolute right-2 text-xs text-white/50 hover:text-white transition-colors"
                    >
                      <CloseIcon className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                  {[
                    { key: "all", label: trf("Все ({0})", activeChain.length) },
                    { key: "enabled", label: trf("Активно ({0})", activeChain.filter((x) => x.enabled).length) },
                    { key: "bypass", label: trf("Обход ({0})", activeChain.filter((x) => !x.enabled).length) },
                  ].map((chip) => (
                    <button
                      key={chip.key}
                      onClick={() => setActiveFilter(chip.key as "all" | "enabled" | "bypass")}
                      className={`rounded-md px-2 py-0.5 text-[12px] font-semibold transition-all whitespace-nowrap cursor-pointer shrink-0 tabular-nums ${
                        activeFilter === chip.key
                          ? "bg-[var(--cyan)] text-black font-bold shadow-sm"
                          : "bg-white/5 text-[var(--text-secondary)] hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      {chip.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Active DSP List */}
              <div
                ref={activeListRef}
                className="dsp-scroll-area flex-1 min-h-0 overflow-y-auto p-2 space-y-1.5 rounded-b-2xl"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  const keyOrType = e.dataTransfer.getData("application/dsp-type");
                  if (keyOrType) {
                    const def = combinedAvailableDsps.find(
                      (d) => getDspCatalogKey(d) === keyOrType || d.type === keyOrType
                    );
                    if (def) handleAddDsp(def);
                  }
                }}
              >
                {activeChain.length === 0 ? (
                  <div className="flex h-52 flex-col items-center justify-center text-center p-4">
                    <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/5 text-white/50 mb-2">
                      <SlidersIcon className="h-6 w-6 opacity-60 text-cyan-300" />
                    </div>
                    <span className="font-bold text-[13.5px] text-white">
                      {tr("Цепочка обработки пуста")}
                    </span>
                    <span className="text-[12.5px] mt-1 text-white/70 max-w-[260px] leading-relaxed">
                      {tr("Нажмите кнопку «+» у любого доступного эффекта справа, чтобы активировать его")}
                    </span>
                  </div>
                ) : filteredActiveChain.length === 0 ? (
                  <div className="flex h-44 flex-col items-center justify-center text-center p-4 text-[var(--text-secondary)]">
                    <SearchIcon className="h-6 w-6 text-white/30 mb-2" />
                    <span className="font-semibold text-[13px] text-white">
                      {tr("Ничего не найдено в цепочке")}
                    </span>
                    <span className="text-[12px] text-[var(--text-faint)] mt-0.5">
                      {tr("Попробуйте изменить поисковый запрос или сбросить фильтр")}
                    </span>
                    <button
                      onClick={() => { setActiveSearch(""); setActiveFilter("all"); }}
                      className="mt-2 text-[12px] text-[var(--cyan)] hover:underline font-semibold cursor-pointer"
                    >
                      {tr("Сбросить фильтры")}
                    </button>
                  </div>
                ) : (
                  filteredActiveChain.map((item) => {
                    const realIdx = activeChain.findIndex((x) => x.id === item.id);
                    const isConfiguring = configuringDsp?.id === item.id;
                    const isRouted = isDspItemRoutedToDevice(item, effectiveOutputDevice);
                    const targetLabel = formatDspTargetLabel(item.targetDevices);
                    const isAllTarget = targetLabel === "ALL";
                    return (
                      <div
                        key={item.id}
                        draggable
                        onDragStart={() => setDraggedActiveIdx(realIdx)}
                        onDragOver={(e) => {
                          e.preventDefault();
                          setDragOverActiveIdx(realIdx);
                        }}
                        onDragEnd={() => {
                          if (
                            draggedActiveIdx !== null &&
                            dragOverActiveIdx !== null &&
                            draggedActiveIdx !== dragOverActiveIdx
                          ) {
                            const next = [...activeChain];
                            const [moved] = next.splice(draggedActiveIdx, 1);
                            next.splice(dragOverActiveIdx, 0, moved);
                            updateSettings({ dspChain: next });
                          }
                          setDraggedActiveIdx(null);
                          setDragOverActiveIdx(null);
                        }}
                        onDoubleClick={() => setConfiguringDsp(item)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setFxContextMenu({
                            kind: "active",
                            item,
                            idx: realIdx,
                            x: e.clientX,
                            y: e.clientY,
                          });
                        }}
                        title={
                          item.dspType === "replaygain"
                            ? tr("ReplayGain 2.0 (EBU R128): Нормализация громкости треков. Двойной клик для настроек.")
                            : undefined
                        }
                        className={`group flex flex-col rounded-xl border-0 px-2.5 py-1.5 transition-all shadow-sm snap-start ${
                          !item.enabled
                            ? "opacity-60 bg-white/[0.02]"
                            : !isRouted
                            ? "opacity-75 bg-[#111522]"
                            : isConfiguring
                            ? "bg-cyan-500/15 shadow-md ring-1 ring-cyan-500/40"
                            : "bg-[#131726] hover:bg-[#181d30]"
                        }`}
                      >
                        {/* Row 1: Order badge, Switch, Full Name, Bypass/Route Status, Reorder & Remove */}
                        <div className="flex items-center justify-between gap-1.5 min-w-0">
                          <div className="flex items-center gap-1.5 min-w-0 flex-1">
                            <span className="flex h-5.5 w-5.5 flex-none items-center justify-center rounded-md bg-white/10 font-mono text-[12px] font-bold text-white/90 tabular-nums">
                              {realIdx + 1}
                            </span>
                            <label
                              onClick={(e) => {
                                e.stopPropagation();
                              }}
                              title={item.enabled ? tr("Выключить (Bypass)") : tr("Включить")}
                              className="ui-switch flex-none cursor-pointer scale-85 -mx-0.5"
                            >
                              <input
                                type="checkbox"
                                checked={item.enabled}
                                onChange={() => handleToggleDsp(item.id)}
                              />
                              <span className="ui-slider-toggle" />
                            </label>
                            <span
                              className="font-bold text-[12.5px] text-white truncate min-w-0 flex-1 leading-tight"
                              title={tr(item.name)}
                            >
                              {tr(item.name)}
                            </span>
                            {!item.enabled ? (
                              <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[12px] font-bold text-amber-300 flex-none border-0 leading-none">
                                Bypass
                              </span>
                            ) : !isRouted ? (
                              <span
                                className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[12px] font-semibold text-amber-300 flex-none border-0 whitespace-nowrap leading-none"
                                title={trf("Привязан к «{0}», сейчас активен другой выход", targetLabel)}
                              >
                                {tr("Другой выход")}
                              </span>
                            ) : null}
                          </div>

                          <div className="flex items-center gap-1 flex-none">
                            <div className="flex items-center gap-0.5 bg-white/5 rounded-md p-0.5">
                              <button
                                disabled={realIdx === 0}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleMoveUp(realIdx);
                                }}
                                title={tr("Переместить выше")}
                                className="flex h-5.5 w-5.5 items-center justify-center rounded bg-transparent text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-20 font-bold text-[12px] cursor-pointer transition-colors"
                              >
                                ↑
                              </button>
                              <button
                                disabled={realIdx === activeChain.length - 1}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleMoveDown(realIdx);
                                }}
                                title={tr("Переместить ниже")}
                                className="flex h-5.5 w-5.5 items-center justify-center rounded bg-transparent text-white/80 hover:bg-white/10 hover:text-white disabled:opacity-20 font-bold text-[12px] cursor-pointer transition-colors"
                              >
                                ↓
                              </button>
                            </div>

                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                handleRemoveDsp(item.id);
                              }}
                              title={tr("Удалить из активных")}
                              className="flex h-6 w-6 flex-none items-center justify-center rounded-md text-white/60 hover:bg-rose-500/20 hover:text-rose-400 transition-colors cursor-pointer"
                            >
                              <CloseIcon className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>

                        {/* Row 2: Strict Single-Line Summary Pill, Routing Target & Actions */}
                        <div className="flex flex-nowrap items-center justify-between gap-1.5 mt-1 text-[12px] min-w-0">
                          <div className="flex items-center min-w-0 flex-1 overflow-hidden">
                            <span
                              className="rounded bg-cyan-500/15 border-0 px-2 py-0.5 text-[12px] font-mono font-semibold text-cyan-300 block max-w-full truncate min-w-0"
                              title={formatDspSummary(item)}
                            >
                              {formatDspSummary(item)}
                            </span>
                          </div>

                          <div className="flex items-center gap-1 flex-none">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                const rect = e.currentTarget.getBoundingClientRect();
                                const openUpward = rect.bottom + 240 > window.innerHeight;
                                setDeviceMenuState((prev) =>
                                  prev?.itemId === item.id
                                    ? null
                                    : {
                                        itemId: item.id,
                                        left: Math.min(rect.left, window.innerWidth - 290),
                                        top: openUpward ? rect.top - 6 : rect.bottom + 6,
                                        openUpward,
                                      },
                                );
                              }}
                              title={
                                isAllTarget
                                  ? tr("Применяется ко всем источникам звука (ALL). Нажмите, чтобы выбрать конкретные устройства.")
                                  : trf("Выходные устройства: {0}", item.targetDevices?.join(", "))
                              }
                              className={`flex h-6 px-2 items-center justify-center gap-1 rounded-md border-0 text-[12px] font-bold max-w-[122px] cursor-pointer transition-colors ${
                                isAllTarget
                                  ? "bg-white/8 text-white/85 hover:bg-white/15"
                                  : isRouted
                                  ? "bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30"
                                  : "bg-amber-500/20 text-amber-300 hover:bg-amber-500/30"
                              }`}
                            >
                              <SpeakerIcon className="h-3.5 w-3.5 flex-none" />
                              <span className="truncate">{targetLabel}</span>
                            </button>

                            {item.dspType.startsWith("vst_") && (
                              <button
                                onClick={(e) => {
                                  e.stopPropagation();
                                  handleOpenVstGui(item);
                                }}
                                disabled={vstOpening}
                                title={tr("Открыть графический интерфейс VST (GUI)")}
                                className="flex h-6 px-2 items-center justify-center gap-1 rounded-md border-0 bg-cyan-500/20 text-cyan-300 hover:bg-cyan-500/30 hover:text-white transition-colors text-[12px] font-bold whitespace-nowrap cursor-pointer"
                              >
                                <SlidersIcon className="h-3.5 w-3.5 flex-none" />
                                <span>GUI</span>
                              </button>
                            )}

                            <button
                              onClick={() => setConfiguringDsp(item)}
                              title={tr("Настроить параметры эффекта")}
                              className={`flex h-6 px-2.5 items-center justify-center gap-1 rounded-md border-0 transition-all text-[12px] font-bold whitespace-nowrap cursor-pointer ${
                                isConfiguring
                                  ? "bg-[var(--cyan)] text-black font-bold shadow-sm"
                                  : "bg-white/10 text-white hover:bg-white/20"
                              }`}
                            >
                              <SlidersIcon className="h-3.5 w-3.5 flex-none opacity-80" />
                              <span>{tr("Настроить")}</span>
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* RIGHT COLUMN: Available DSPs */}
            <div className="flex flex-col min-w-0 min-h-0 rounded-2xl border-0 shadow-md bg-[#090b14] relative z-10 hover:z-30 focus-within:z-30">
              {/* Column Header */}
              <div className="flex items-center justify-between gap-2 border-b border-white/5 bg-[#131726] px-3 py-1.5 select-none h-9.5 flex-none rounded-t-2xl">
                <div className="flex items-center gap-1.5 min-w-0 whitespace-nowrap">
                  <span className="font-bold text-[13px] text-white">
                    {showHiddenCatalog ? tr("Скрытые DSP") : tr("Доступные DSP")}
                  </span>
                  <span className="font-mono text-[12.5px] font-semibold text-white/50 tracking-tight tabular-nums">
                    ({organizedCatalog.items.length})
                  </span>
                </div>
                <div className="flex items-center gap-1 flex-none">
                  <button
                    type="button"
                    onClick={() =>
                      updateCatalogPrefs((prev) => ({
                        ...prev,
                        hideDuplicates: !prev.hideDuplicates,
                      }))
                    }
                    title={tr("Скрывать дубликаты VST2/VST3 одного и того же плагина")}
                    className={`h-6 rounded-md px-2 text-[12px] font-semibold transition-colors cursor-pointer whitespace-nowrap tabular-nums ${
                      catalogPrefs.hideDuplicates
                        ? "bg-cyan-500/20 text-cyan-300"
                        : "bg-white/5 text-white/60 hover:bg-white/10 hover:text-white"
                    }`}
                  >
                    {tr("Без дублей")}
                    {catalogPrefs.hideDuplicates && organizedCatalog.duplicateCollapsedCount > 0
                      ? ` (-${organizedCatalog.duplicateCollapsedCount})`
                      : ""}
                  </button>
                  {catalogPrefs.hideDuplicates && (
                    <button
                      type="button"
                      onClick={() =>
                        updateCatalogPrefs((prev) => ({
                          ...prev,
                          preferredFormat: prev.preferredFormat === "VST3" ? "VST2" : "VST3",
                        }))
                      }
                      title={tr("Приоритетный формат при скрытии дубликатов (VST3 / VST2)")}
                      className="h-6 rounded-md px-1.5 font-mono text-[12px] font-bold bg-white/8 text-white/85 hover:bg-white/15 hover:text-cyan-300 transition-colors cursor-pointer"
                    >
                      {catalogPrefs.preferredFormat}
                    </button>
                  )}
                </div>
              </div>

              {/* Search & Category Tabs (Compact Single-Row Always) */}
              <div className="p-1.5 border-b border-white/8 space-y-1 bg-[#0c0e17] select-none flex-none">
                <div className="relative flex items-center">
                  <SearchIcon className="absolute left-2.5 h-3.5 w-3.5 text-white/40 pointer-events-none" />
                  <input
                    type="text"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder={tr("Поиск DSP эффекта, эквалайзера или VST…")}
                    className="w-full h-7.5 rounded-lg border-0 shadow-sm bg-[var(--bg-well)] pl-8 pr-7 text-[12px] text-white placeholder-white/40 outline-none focus:ring-1 focus:ring-[var(--cyan)] transition-colors"
                  />
                  {search && (
                    <button
                      onClick={() => setSearch("")}
                      className="absolute right-2 text-xs text-white/50 hover:text-white transition-colors"
                    >
                      <CloseIcon className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar">
                  {CATEGORY_TABS.map((tab) => (
                    <button
                      key={tab.key}
                      onClick={() => {
                        setActiveCategory(tab.key);
                        setShowHiddenCatalog(false);
                      }}
                      className={`rounded-md px-2 py-0.5 text-[12px] font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer ${
                        activeCategory === tab.key && !showHiddenCatalog
                          ? "bg-[var(--cyan)] text-black font-bold shadow-sm"
                          : "bg-white/5 text-[var(--text-secondary)] hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      {tr(tab.label)}
                    </button>
                  ))}
                  {organizedCatalog.pinnedCount > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setOnlyPinnedCatalog((v) => !v);
                        setShowHiddenCatalog(false);
                      }}
                      title={tr("Показать только закреплённые в избранном")}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px] font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                        onlyPinnedCatalog && !showHiddenCatalog
                          ? "bg-amber-400/90 text-black font-bold shadow-sm"
                          : "bg-white/5 text-amber-300/85 hover:bg-white/10"
                      }`}
                    >
                      <StarIcon className="h-3 w-3" filled={onlyPinnedCatalog} />
                      <span>{organizedCatalog.pinnedCount}</span>
                    </button>
                  )}
                  {(organizedCatalog.hiddenCount > 0 || showHiddenCatalog) && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowHiddenCatalog((v) => !v);
                        setOnlyPinnedCatalog(false);
                      }}
                      title={showHiddenCatalog ? tr("Вернуться к обычному списку") : tr("Показать скрытые эффекты и дубли")}
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px] font-semibold transition-all whitespace-nowrap shrink-0 cursor-pointer tabular-nums ${
                        showHiddenCatalog
                          ? "bg-rose-400/90 text-black font-bold shadow-sm"
                          : "bg-white/5 text-white/70 hover:bg-white/10 hover:text-white"
                      }`}
                    >
                      <EyeOffIcon className="h-3 w-3" />
                      <span>
                        {tr("Скрытые")} ({organizedCatalog.hiddenCount})
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {/* Available DSP List (Slim 1-Line Rows + Info Circle + Reaper Pin/Hide/ContextMenu) */}
              <div
                ref={availableListRef}
                onScroll={() => setDescTooltipState(null)}
                className="dsp-scroll-area flex-1 min-h-0 overflow-y-auto p-1.5 space-y-1 rounded-b-2xl"
              >
                {organizedCatalog.items.length === 0 ? (
                  <div className="flex h-44 flex-col items-center justify-center text-center p-4 text-[var(--text-secondary)]">
                    <SearchIcon className="h-6 w-6 text-white/30 mb-2" />
                    <span className="font-semibold text-[13px] text-white">
                      {showHiddenCatalog ? tr("Скрытых эффектов нет") : tr("Ничего не найдено")}
                    </span>
                    <span className="text-[12px] text-[var(--text-faint)] mt-0.5">
                      {tr("Кликните правой кнопкой по любому эффекту или используйте иконки для управления списком")}
                    </span>
                  </div>
                ) : (
                  organizedCatalog.items.map((entry) => {
                    const { def, key, isHidden, isPinned, duplicateFormats } = entry;
                    const showTooltip = (target: HTMLElement) => {
                      const rect = target.getBoundingClientRect();
                      const openUpward = rect.bottom + 140 > window.innerHeight;
                      const left = Math.max(12, Math.min(rect.right - 310, window.innerWidth - 332));
                      setDescTooltipState({
                        title: tr(def.name),
                        desc: tr(def.desc),
                        categoryLabel: tr(def.categoryLabel),
                        left,
                        top: openUpward ? rect.top - 8 : rect.bottom + 8,
                        openUpward,
                      });
                    };
                    return (
                      <div
                        key={key}
                        draggable
                        onDragStart={(e) => {
                          e.dataTransfer.setData("application/dsp-type", key);
                        }}
                        onDoubleClick={() => handleAddDsp(def)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setDescTooltipState(null);
                          setFxContextMenu({
                            kind: "available",
                            entry,
                            x: e.clientX,
                            y: e.clientY,
                          });
                        }}
                        className={`group flex items-center justify-between gap-1.5 rounded-lg border-0 px-2.5 py-1.5 transition-colors cursor-pointer snap-start ${
                          isHidden
                            ? "bg-white/[0.03] opacity-75 hover:opacity-100 hover:bg-[#181d30]"
                            : "bg-[#131726] hover:bg-[#181d30]"
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-0 flex-1">
                          <DspIcon icon={def.icon} type={def.type} category={def.category} className="h-3.5 w-3.5 text-[var(--cyan)] flex-none" />
                          <span className="font-semibold text-[12.5px] text-white group-hover:text-[var(--cyan)] truncate min-w-0 flex-1 leading-snug">
                            {tr(def.name)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 flex-none">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              togglePinCatalogKey(key);
                            }}
                            title={isPinned ? tr("Убрать из избранного") : tr("Закрепить вверху списка")}
                            className={`flex h-6 w-6 flex-none items-center justify-center rounded-md border-0 transition-all cursor-pointer ${
                              isPinned
                                ? "bg-amber-400/15 text-amber-300 opacity-100"
                                : "bg-transparent text-white/40 opacity-0 group-hover:opacity-100 hover:bg-white/10 hover:text-amber-300"
                            }`}
                          >
                            <StarIcon className="h-3.5 w-3.5" filled={isPinned} />
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleHideCatalogKey(key);
                            }}
                            title={isHidden ? tr("Вернуть в список") : tr("Скрыть из списка")}
                            className={`flex h-6 w-6 flex-none items-center justify-center rounded-md border-0 transition-all cursor-pointer ${
                              isHidden
                                ? "bg-emerald-500/15 text-emerald-300 opacity-100 hover:bg-emerald-500/25"
                                : "bg-transparent text-white/40 opacity-0 group-hover:opacity-100 hover:bg-rose-500/15 hover:text-rose-300"
                            }`}
                          >
                            {isHidden ? <EyeIcon className="h-3.5 w-3.5" /> : <EyeOffIcon className="h-3.5 w-3.5" />}
                          </button>
                          <span
                            className="rounded bg-white/7 px-1.5 py-0.5 text-[12px] text-white/75 flex-none font-medium leading-none"
                            title={
                              duplicateFormats.length > 1 && catalogPrefs.hideDuplicates
                                ? trf("Доступны форматы: {0}", duplicateFormats.join(" + "))
                                : undefined
                            }
                          >
                            {tr(def.categoryLabel)}
                            {duplicateFormats.length > 1 && catalogPrefs.hideDuplicates ? " •" : ""}
                          </span>
                          <button
                            type="button"
                            aria-label={trf("Описание эффекта «{0}»", tr(def.name))}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (descTooltipState?.title === tr(def.name)) {
                                setDescTooltipState(null);
                              } else {
                                showTooltip(e.currentTarget);
                              }
                            }}
                            onMouseEnter={(e) => showTooltip(e.currentTarget)}
                            onMouseLeave={() => setDescTooltipState(null)}
                            onFocus={(e) => showTooltip(e.currentTarget)}
                            onBlur={() => setDescTooltipState(null)}
                            className="flex h-6 w-6 flex-none items-center justify-center rounded-full border-0 bg-white/6 text-white/55 hover:bg-cyan-500/20 hover:text-cyan-300 transition-colors cursor-help"
                          >
                            <InfoIcon className="h-3.5 w-3.5" />
                          </button>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              handleAddDsp(def);
                            }}
                            title={trf("Добавить «{0}» в активную цепочку", tr(def.name))}
                            className="flex h-6 w-6 flex-none items-center justify-center rounded-md border-0 bg-white/10 text-white hover:bg-[var(--cyan)] hover:text-black font-bold text-sm transition-all active:scale-95 cursor-pointer"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          {/* Bottom Bar: Global Frequency Response (АЧХ) & Quick Builtin Templates */}
          <div className="flex flex-none flex-wrap items-center justify-between rounded-xl border-0 shadow-sm bg-[#131726] px-3 py-1.5 gap-2 min-w-0 relative z-20">
            {/* Left side: Global АЧХ Button */}
            <div className="flex items-center gap-2">
              <button
                onClick={() => setFreqResponseModalOpen(true)}
                className="flex h-8 items-center gap-1.5 rounded-lg border-0 shadow-sm bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 px-3 text-[12.5px] font-bold transition-colors duration-150 group cursor-pointer whitespace-nowrap"
                title={tr("Открыть полный график суммарной АЧХ всей цепочки DSP и VST для текущего выхода")}
              >
                <ActivityIcon className="h-4 w-4 text-cyan-300 group-hover:opacity-80 transition-opacity" />
                <span>{tr("Суммарная АЧХ")}</span>
                {totalEnabledCount > 0 && (
                  <span className="rounded-full bg-cyan-400/20 px-2 py-0.5 text-[12px] text-cyan-200 font-mono font-bold tabular-nums">
                    {routedEnabledCount !== totalEnabledCount
                      ? `${routedEnabledCount}/${totalEnabledCount}`
                      : routedEnabledCount}
                  </span>
                )}
              </button>
            </div>

            {/* Right side: Built-in quick templates & Save Profile */}
            <div className="flex flex-wrap items-center gap-1.5">
              {BUILTIN_DSP_PRESETS.map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => handleActivateProfile(tpl, true)}
                  title={tr(tpl.description || tpl.name)}
                  className="h-8 rounded-lg border-0 shadow-sm bg-white/6 px-2.5 text-[12px] font-semibold text-white/80 hover:bg-white/12 hover:text-white transition-all cursor-pointer whitespace-nowrap"
                >
                  {tpl.id === "preset_flat" ? tr("Чистый звук") : tr("Сброс на SoX")}
                </button>
              ))}

              <button
                onClick={openCreateProfileModal}
                title={tr("Сохранить текущую связку модулей как отдельный профиль (с опциональной привязкой к выходу)")}
                className="flex h-8 items-center gap-1.5 rounded-lg border-0 shadow-sm bg-white/10 hover:bg-white/15 px-3 text-[12.5px] font-bold text-white transition-all active:scale-95 cursor-pointer whitespace-nowrap"
              >
                <SaveIcon className="h-3.5 w-3.5" />
                <span>{tr("Сохранить как профиль…")}</span>
              </button>
            </div>
          </div>
        </>
      ) : (
        /* VST Directories and Plugins Sub-view */
        <div className="flex-1 space-y-4 overflow-y-auto p-1">
          <div className="rounded-xl border-0 shadow-sm bg-emerald-500/10 p-4">
            <div className="flex items-center justify-between mb-1">
              <span className="text-[14px] font-bold text-emerald-300 flex items-center gap-1.5">
                <SlidersIcon className="h-4 w-4 text-emerald-300 flex-none" />
                <span>{tr("Нативный 64-bit VST2 / VST3 Хост")}</span>
              </span>
              <span className="rounded-md bg-emerald-500/20 border-0 shadow-sm px-2.5 py-0.5 text-[12px] font-bold text-emerald-200">
                AMD64 Native
              </span>
            </div>
            <p className="text-[13px] leading-relaxed text-emerald-100/90 font-medium">
              {tr("Wavedrift проверяет 64-битные плагины VST2 и VST3 перед загрузкой — работают iZotope, FabFilter и другие.")}
            </p>
          </div>

          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-[13.5px] font-bold text-white/80">
                {tr("Каталогов поиска VST")}
              </span>
              <div className="flex items-center gap-2 flex-shrink-0">
                <button
                  onClick={handleAddVstPath}
                  className="h-8.5 min-w-[155px] rounded-lg border border-white/10 shadow-sm bg-white/10 px-3.5 text-[12.5px] font-bold text-white hover:bg-white/15 hover:border-white/20 active:scale-[0.98] transition-all cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap flex-shrink-0 select-none"
                >
                  <span className="text-[var(--cyan)] font-extrabold text-sm leading-none">+</span>
                  <span className="leading-none">{tr("Добавить папку…")}</span>
                </button>
                <button
                  onClick={() => performVstScan()}
                  disabled={scanningVst}
                  className="h-8.5 min-w-[155px] rounded-lg border-0 shadow-sm bg-[var(--cyan)] px-3.5 text-[12.5px] font-bold text-black hover:brightness-110 active:scale-[0.98] transition-all disabled:opacity-50 cursor-pointer flex items-center justify-center gap-1.5 whitespace-nowrap flex-shrink-0 select-none"
                >
                  <RefreshIcon className={`h-3.5 w-3.5 flex-none ${scanningVst ? "animate-spin" : ""}`} />
                  <span className="leading-none">{scanningVst ? tr("Сканирование…") : tr("Пересканировать VST")}</span>
                </button>
              </div>
            </div>

            {scanResult && (
              <div
                className={`flex items-center gap-2 rounded-xl border-0 shadow-sm px-3.5 py-2.5 text-[13px] font-medium animate-in fade-in ${
                  scanResult.includes("Ошибка") || scanResult.includes("Помилка") || scanResult.includes("Error")
                    ? "bg-red-500/15 text-red-300"
                    : "bg-emerald-500/15 text-emerald-300"
                }`}
              >
                {!(scanResult.includes("Ошибка") || scanResult.includes("Помилка") || scanResult.includes("Error")) && <CheckIcon className="h-4 w-4" />}
                <span>{scanResult}</span>
              </div>
            )}

            <div className="space-y-2">
              {(settings.vstSearchPaths ?? []).map((dir, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between rounded-xl border-0 shadow-sm bg-[var(--bg-well)] px-4 py-2.5 text-[13px] hover:bg-[#181d30] transition-all"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-mono text-white text-[13px] truncate">
                      {dir}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 ml-3">
                    <span className="rounded-md bg-white/10 border-0 shadow-sm px-2.5 py-0.5 text-[12px] font-bold text-cyan-300 flex-none">
                      {idx < 3 ? tr("Системный") : tr("Пользовательский")}
                    </span>
                    {idx >= 3 && (
                      <button
                        onClick={() => handleRemoveVstPath(dir)}
                        className="text-white/50 hover:text-red-400 p-1 cursor-pointer transition-colors"
                        title={tr("Удалить путь")}
                      >
                        <CloseIcon className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* List of Scanned VST Plugins */}
          <div className="space-y-3 pt-2">
            <div className="flex items-center justify-between">
              <span className="text-[13.5px] font-bold text-white/80">
                {tr("Обнаруженные плагины (")}{scannedPlugins.length})
              </span>
              <span className="text-[12.5px] font-medium text-white/60">
                {tr("Нажмите «+ Добавить» для активации в цепочке")}
              </span>
            </div>

            <div className="space-y-1.5 max-h-[360px] overflow-y-auto pr-1">
              {scannedPlugins.length === 0 ? (
                <div className="p-4 text-center text-[13px] text-white/50 font-medium">
                  {scanningVst ? tr("Идет поиск плагинов в каталогах…") : tr("Плагины не найдены. Добавьте каталог и нажмите «Пересканировать VST».")}
                </div>
              ) : (
                scannedPlugins.map((p) => (
                  <div
                    key={p.id + p.path}
                    className="flex items-center justify-between rounded-xl border-0 shadow-sm bg-[var(--bg-well)] p-3 text-[13px] hover:bg-[#181d30] transition-all"
                  >
                    <div className="min-w-0 flex-1 pr-3">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-[14px] text-white truncate">{p.name}</span>
                        <span className="rounded-md bg-white/10 px-2 py-0.5 font-mono text-[12px] font-bold text-cyan-300">
                          {p.format}
                        </span>
                        <span
                          className={`rounded-md px-2 py-0.5 font-mono text-[12px] font-bold ${
                            p.is_64bit
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-yellow-500/20 text-yellow-300"
                          }`}
                        >
                          {p.is_64bit ? "x64 Native" : "x86 (32-bit)"}
                        </span>
                        {p.vendor && (
                          <span className="text-[12.5px] text-white/60 font-medium">
                            {p.vendor}
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[12px] text-white/60 truncate mt-1">
                        {p.path}
                      </div>
                    </div>

                    <button
                      onClick={() => {
                        const def: AvailableDspDef = {
                          type: `vst_scanned_${p.id}`,
                          name: p.name,
                          desc: `${p.vendor} ${p.format} (${p.is_64bit ? "64-bit" : "32-bit"})`,
                          category: "vst",
                          categoryLabel: p.format,
                          icon: "plug",
                          hasConfig: true,
                          defaultParams: {
                            dllPath: p.path,
                            latency: 128,
                            is64bit: p.is_64bit,
                            format: p.format,
                          },
                        };
                        handleAddDsp(def);
                        showNotification(trf("Плагин «{0}» добавлен в активную цепочку DSP!", p.name));
                      }}
                      className="h-8 rounded-lg border-0 shadow-sm bg-white/10 px-3.5 text-[12.5px] font-bold text-cyan-300 hover:bg-[var(--cyan)] hover:text-black transition-all flex-none cursor-pointer active:scale-95"
                    >
                      {tr("+ Добавить")}
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Floating Configuration Popover for clicked DSP (...) */}
      {configuringDsp && (
        <ModalShell
          isOpen={!!configuringDsp}
          onClose={() => {
            setConfiguringDsp(null);
            setGraphicManualMode(false);
            setEditingGraphicFreqIdx(null);
            setEditingGraphicGainIdx(null);
            setHovered18BandIdx(null);
          }}
          title={trf("Настройка: {0}", configuringDsp.name.replace(/\s*\(31\s*полос[а-я]*\)/gi, ""))}
          subtitle={tr("Изменения сразу слышны при воспроизведении")}
          icon={<SlidersIcon className="h-5 w-5 text-[var(--accent)]" />}
          headerActions={
            (configuringDsp.dspType.startsWith("equalizer_apo") ||
              configuringDsp.dspType === "equalizer_31") ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 border border-emerald-500/25 px-2.5 py-0.5 text-[12px] font-semibold text-emerald-300 shadow-sm whitespace-nowrap">
                <CheckIcon className="h-3 w-3" />
                <span>{tr("Equalizer APO совместимый")}</span>
              </span>
            ) : undefined
          }
          size={
            configuringDsp.dspType === "equalizer_apo_param" ||
            configuringDsp.dspType === "equalizer_31" ||
            configuringDsp.dspType === "equalizer_apo_graphic"
              ? "wide"
              : configuringDsp.dspType.startsWith("vst_") ||
                configuringDsp.dspType === "equalizer_18"
              ? "dialog"
              : "compact"
          }
          footer={
            <>
              <div className="flex items-center gap-2 text-[12px] text-[var(--text-faint)]">
                <span className="relative flex h-2 w-2">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                </span>
                <span>{tr("Изменения применяются сразу")}</span>
              </div>
              <button
                onClick={() => {
                  setConfiguringDsp(null);
                  setGraphicManualMode(false);
                  setEditingGraphicFreqIdx(null);
                  setEditingGraphicGainIdx(null);
                  setHovered18BandIdx(null);
                }}
                className="rounded-xl bg-[var(--accent)] px-6 py-2.5 text-[14px] font-bold text-[#0b0f19] hover:brightness-110 active:scale-95 transition-all shadow-md cursor-pointer"
              >
                {tr("Готово")}
              </button>
            </>
          }
        >
              {/* 1. Equalizer APO Parametric EQ (Interactive Canvas) */}
              {configuringDsp.dspType === "equalizer_apo_param" && (
                <div className="space-y-4">
                  <ParametricEqCanvas
                    bands={(configuringDsp.params.bands as ParametricBand[]) ?? []}
                    preamp={configuringDsp.params.preamp ?? 0}
                    enabled={configuringDsp.enabled}
                    onToggleEnabled={() => handleToggleDsp(configuringDsp.id)}
                    autoNormalize={Boolean(configuringDsp.params.autoNormalize)}
                    onAutoNormalizeChange={(v) => handleUpdateConfiguringParams({ autoNormalize: v })}
                    onBandsChange={(b) => handleUpdateConfiguringParams({ bands: b })}
                    onPreampChange={(p) => handleUpdateConfiguringParams({ preamp: p })}
                    onImportApo={(text) => {
                      const parsed = parseEqualizerApoConfig(text);
                      if (parsed.bands.length > 0) {
                        handleUpdateConfiguringParams({
                          bands: parsed.bands,
                          preamp: parsed.preamp,
                        });
                        showNotification(trf("Импортировано {0} полос Equalizer APO!", parsed.bands.length));
                      } else if (parsed.graphicEqBands) {
                        showNotification(tr("В тексте найдена директива GraphicEQ. Для её использования откройте графический эквалайзер."));
                      } else if (parsed.preamp !== 0) {
                        handleUpdateConfiguringParams({ preamp: parsed.preamp });
                        showNotification(trf("Импортирован уровень Preamp: {0}{1} dB", parsed.preamp > 0 ? "+" : "", parsed.preamp));
                      } else {
                        showNotification(tr("Не удалось распознать директивы Filter в тексте Equalizer APO."));
                      }
                    }}
                    onExportApo={() => {
                      const apoText = exportEqualizerApoConfig(
                        (configuringDsp.params.bands as ParametricBand[]) ?? [],
                        configuringDsp.params.preamp ?? 0
                      );
                      navigator.clipboard.writeText(apoText);
                      showNotification(tr("Конфигурация Equalizer APO скопирована в буфер обмена!"));
                    }}
                    onOpenAutoEq={() => setAutoEqModalOpen(true)}
                    onOpenSavedProfiles={() => setSavedProfilesModalOpen(true)}
                  />

                  {/* Pre-made Audiophile Target Curves */}
                  <div className="rounded-xl border border-white/5 bg-[var(--bg-surface)] p-3 shadow-md">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[13px] font-semibold text-white">
                        {tr("Целевые кривые АЧХ")}
                      </span>
                      <span className="text-[12px] text-[var(--text-faint)]">
                        {tr("Быстрые референсы для наушников")}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-2 mt-2">
                      <button
                        onClick={() =>
                          handleUpdateConfiguringParams({
                            preamp: -3.5,
                            bands: [
                              { id: "b1", enabled: true, type: "LS", freq: 105, gain: 4.5, q: 0.71 },
                              { id: "b2", enabled: true, type: "PK", freq: 200, gain: -1.0, q: 1.41 },
                              { id: "b3", enabled: true, type: "PK", freq: 1250, gain: -1.5, q: 2.0 },
                              { id: "b4", enabled: true, type: "PK", freq: 3000, gain: 2.5, q: 1.5 },
                              { id: "b5", enabled: true, type: "HS", freq: 9000, gain: 2.0, q: 0.71 },
                            ],
                          })
                        }
                        className="rounded-xl border border-white/5 bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] p-2.5 text-left hover:border-[var(--cyan)]/30 hover:text-[var(--cyan)] transition-all shadow-sm cursor-pointer"
                      >
                        <div className="font-semibold text-white text-[12.5px]">{tr("Кривая Хармана (OE/IE)")}</div>
                        <div className="text-xs text-[var(--text-secondary)]">Harman Target 2019 reference</div>
                      </button>

                      <button
                        onClick={() =>
                          handleUpdateConfiguringParams({
                            preamp: -3.0,
                            bands: [
                              { id: "b1", enabled: true, type: "LS", freq: 80, gain: 5.0, q: 0.71 },
                              { id: "b2", enabled: true, type: "PK", freq: 160, gain: 2.0, q: 1.2 },
                              { id: "b3", enabled: true, type: "PK", freq: 1000, gain: 0, q: 1.0 },
                              { id: "b4", enabled: true, type: "HS", freq: 8000, gain: 3.5, q: 0.71 },
                            ],
                          })
                        }
                        className="rounded-xl border border-white/5 bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] p-2.5 text-left hover:border-[var(--cyan)]/30 hover:text-[var(--cyan)] transition-all shadow-sm cursor-pointer"
                      >
                        <div className="font-semibold text-white text-[12.5px]">{tr("V-образный бас & воздух")}</div>
                        <div className="text-xs text-[var(--text-secondary)]">{tr("Глубокий суббас и прозрачный верх")}</div>
                      </button>

                      <button
                        onClick={() =>
                          handleUpdateConfiguringParams({
                            preamp: -1.5,
                            bands: [
                              { id: "b1", enabled: true, type: "HP", freq: 35, gain: 0, q: 0.707 },
                              { id: "b2", enabled: true, type: "PK", freq: 300, gain: -2.0, q: 2.0 },
                              { id: "b3", enabled: true, type: "PK", freq: 2500, gain: 3.0, q: 1.41 },
                              { id: "b4", enabled: true, type: "PK", freq: 5000, gain: 2.0, q: 2.0 },
                            ],
                          })
                        }
                        className="rounded-xl border border-white/5 bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] p-2.5 text-left hover:border-[var(--cyan)]/30 hover:text-[var(--cyan)] transition-all shadow-sm cursor-pointer"
                      >
                        <div className="font-semibold text-white text-[12.5px]">{tr("Вокальный фокус")}</div>
                        <div className="text-xs text-[var(--text-secondary)]">{tr("Разборчивость речи и солиста")}</div>
                      </button>

                      <button
                        onClick={() =>
                          handleUpdateConfiguringParams({
                            preamp: 0,
                            bands: [
                              { id: "b1", enabled: true, type: "PK", freq: 1000, gain: 0, q: 1.41 },
                            ],
                          })
                        }
                        className="rounded-xl border border-white/5 bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] p-2.5 text-left hover:border-[var(--cyan)]/30 hover:text-[var(--cyan)] transition-all shadow-sm cursor-pointer"
                      >
                        <div className="font-semibold text-white text-[12.5px]">{tr("Плоская АЧХ (Сброс)")}</div>
                        <div className="text-xs text-[var(--text-secondary)]">{tr("Линейная исходная характеристика")}</div>
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* 2. Graphic EQ / Equalizer APO GraphicEQ */}
              {(configuringDsp.dspType === "equalizer_31" || configuringDsp.dspType === "equalizer_apo_graphic") && (() => {
                const geqFreqs: number[] = configuringDsp.params.frequencies ?? EQ31_FREQUENCIES_HZ;
                const geqBands: number[] = configuringDsp.params.bands ?? Array(geqFreqs.length).fill(0);
                const geqPreamp: number = configuringDsp.params.preamp ?? 0;
                const geqStats = analyzeGraphicCurveStats(geqFreqs, geqBands, geqPreamp);
                const geqAutoNorm = Boolean(configuringDsp.params.autoNormalize);
                const geqMatchActive = geqLoudnessMatchBefore !== null;

                return (
                <div className="space-y-4">
                  {/* Preamp slider & APO Import/Export Toolbar */}
                  <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-white/5 pb-2.5">
                    <div
                      className="flex items-center gap-2 bg-[var(--bg-surface)] border border-white/5 rounded-xl px-3 py-1.5 shadow-sm"
                      onWheel={(e) => {
                        e.preventDefault();
                        setGeqLoudnessMatchBefore(null);
                        const next = Math.max(-24, Math.min(18, Math.round((geqPreamp + (e.deltaY < 0 ? 0.5 : -0.5)) * 10) / 10));
                        handleUpdateConfiguringParams({ preamp: next, autoNormalize: false });
                      }}
                      title={tr("Двойной клик по значению — сбросить Preamp в 0 dB")}
                    >
                      <span className="text-[12.5px] text-[var(--text-secondary)] font-medium">Preamp:</span>
                      <button
                        type="button"
                        onDoubleClick={() => {
                          setGeqLoudnessMatchBefore(null);
                          handleUpdateConfiguringParams({ preamp: 0, autoNormalize: false });
                        }}
                        className="font-mono text-[13px] text-[var(--cyan)] font-bold tabular-nums cursor-pointer"
                      >
                        {geqPreamp >= 0 ? "+" : ""}
                        {geqPreamp.toFixed(1)} dB
                      </button>
                      <input
                        type="range"
                        min={-24}
                        max={18}
                        step={0.1}
                        value={Math.max(-24, Math.min(18, geqPreamp))}
                        onChange={(e) => {
                          setGeqLoudnessMatchBefore(null);
                          handleUpdateConfiguringParams({
                            preamp: parseFloat(e.target.value),
                            autoNormalize: false,
                          });
                        }}
                        className="w-24 ui-range-slider cursor-pointer"
                      />
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const next = !geqAutoNorm;
                          setGeqLoudnessMatchBefore(null);
                          handleUpdateConfiguringParams({
                            autoNormalize: next,
                            ...(next ? { preamp: geqStats.recommendedPreampDb } : {}),
                          });
                        }}
                        title={tr("Автоматически снижать Preamp до -0.1 dBFS, если АЧХ пикует выше нуля")}
                        className={`rounded-lg border-0 px-2.5 py-1 text-[12px] font-semibold transition-all shadow-sm cursor-pointer ${
                          geqAutoNorm
                            ? "bg-emerald-500/20 text-emerald-300"
                            : "bg-white/5 text-[var(--text-muted)] hover:text-white hover:bg-white/10"
                        }`}
                      >
                        {tr("Авто -0.1 dB")}
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          if (!geqMatchActive) {
                            setGeqLoudnessMatchBefore({
                              preamp: geqPreamp,
                              normalizePeaks: Boolean(configuringDsp.params.normalizePeaks ?? true),
                            });
                            handleUpdateConfiguringParams({
                              preamp: geqStats.matchedPreampDb,
                              autoNormalize: false,
                              normalizePeaks: false,
                            });
                          } else if (geqLoudnessMatchBefore) {
                            handleUpdateConfiguringParams({
                              preamp: geqLoudnessMatchBefore.preamp,
                              normalizePeaks: geqLoudnessMatchBefore.normalizePeaks,
                            });
                            setGeqLoudnessMatchBefore(null);
                          }
                        }}
                        title={tr("Подогнать громкость к 0 dB (200 Гц–4 кГц) для честного A/B-сравнения (допускает пики >0 dBFS под защитой лимитера)")}
                        className={`rounded-lg border-0 px-2.5 py-1 text-[12px] font-semibold transition-all shadow-sm cursor-pointer ${
                          geqMatchActive
                            ? "bg-violet-500/25 text-violet-200"
                            : "bg-white/5 text-[var(--text-muted)] hover:text-white hover:bg-white/10"
                        }`}
                      >
                        {tr("Уровнять A/B")}
                      </button>

                      <button
                        type="button"
                        onClick={() => handleToggleDsp(configuringDsp.id)}
                        title={tr("Быстрое переключение A (с эквалайзером) / B (чистый байпас)")}
                        className={`rounded-lg border-0 px-2.5 py-1 text-[12px] font-bold transition-all shadow-sm cursor-pointer ${
                          configuringDsp.enabled
                            ? "bg-cyan-500/20 text-cyan-200 hover:bg-cyan-500/30"
                            : "bg-rose-500/20 text-rose-200 hover:bg-rose-500/30"
                        }`}
                      >
                        {configuringDsp.enabled ? tr("A: EQ ВКЛ") : tr("B: Байпас")}
                      </button>
                      {/* Hidden File Picker for GraphicEQ */}
                      <input
                        type="file"
                        ref={graphicFileInputRef}
                        accept=".txt,.csv"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          try {
                            const prof = await readApoFileToProfile(file);
                            if (prof.graphicBands && prof.graphicBands.length > 0) {
                              handleUpdateConfiguringParams({
                                bands: prof.graphicBands,
                                frequencies: prof.graphicFrequencies,
                                preamp: prof.preamp,
                              });
                              showNotification(trf("GraphicEQ профиль \"{0}\" успешно загружен ({1} полос)!", prof.name, prof.graphicBands.length));
                            } else {
                              showNotification(tr("В выбранном файле не найдена конфигурация GraphicEQ."));
                            }
                          } catch (err) {
                            showNotification(tr("Ошибка чтения файла: ") + formatError(err));
                          }
                          e.target.value = "";
                        }}
                      />

                      <button
                        onClick={() => graphicFileInputRef.current?.click()}
                        title={tr("Выбрать и загрузить локальный файл GraphicEQ (.txt, .csv)")}
                        className="rounded-lg border-0 bg-cyan-500/15 px-2.5 py-1 text-[12.5px] font-medium text-cyan-300 hover:bg-cyan-500/25 transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
                      >
                        <FolderIcon className="h-3.5 w-3.5" />
                        <span>{tr("Файл GraphicEQ")}</span>
                      </button>

                      <button
                        onClick={() => setSavedProfilesModalOpen(true)}
                        title={tr("Открыть менеджер сохраненных профилей")}
                        className="rounded-lg border-0 bg-white/5 px-2.5 py-1 text-[12.5px] text-white hover:bg-white/10 transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
                      >
                        <CopyIcon className="h-3.5 w-3.5" />
                        <span>{tr("Мои профили")}</span>
                      </button>

                      <button
                        onClick={async () => {
                          const defaultName = trf("Пресет GraphicEQ {0}", new Date().toLocaleDateString(getIntlLocale()));
                          const name = await appDialog.prompt({
                            title: tr("Сохранение пресета"),
                            message: tr("Введите название пресета для сохранения:"),
                            defaultValue: defaultName,
                            confirmLabel: tr("Сохранить"),
                          });
                          if (name && name.trim()) {
                            const bandCount = (configuringDsp.params.frequencies as number[] | undefined)?.length ?? 31;
                            saveEqProfile({
                              name: name.trim(),
                              eqType: "graphic",
                              source: "manual",
                              preamp: configuringDsp.params.preamp ?? 0,
                              graphicBands: configuringDsp.params.bands ?? Array(bandCount).fill(0),
                              notes: trf("{0}-полосный графический эквалайзер", bandCount),
                            });
                            showNotification(trf("Пресет \"{0}\" сохранен в список!", name.trim()));
                          }
                        }}
                        title={tr("Сохранить текущие полосы в список ваших профилей")}
                        className="rounded-lg border-0 bg-white/5 px-2.5 py-1 text-[12.5px] text-white hover:bg-white/10 transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
                      >
                        <SaveIcon className="h-3.5 w-3.5" />
                        <span>{tr("Сохранить")}</span>
                      </button>

                      <button
                        onClick={() => setAutoEqModalOpen(true)}
                        className="rounded-lg border-0 bg-cyan-500/15 px-2.5 py-1 text-[12.5px] font-semibold text-cyan-300 hover:bg-cyan-500/25 transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
                        title={tr("Открыть базу профилей AutoEq (6000+ моделей)")}
                      >
                        <HeadphonesIcon className="h-3.5 w-3.5" />
                        <span>{tr("База AutoEq")}</span>
                      </button>

                      <button
                        onClick={() => {
                          const freqs = configuringDsp.params.frequencies as number[] | undefined;
                          const apo = exportGraphicEqApo(
                            configuringDsp.params.bands ?? Array(freqs?.length ?? 31).fill(0),
                            configuringDsp.params.preamp ?? 0,
                            freqs
                          );
                          navigator.clipboard.writeText(apo);
                          showNotification(tr("GraphicEQ скопирован в буфер для Equalizer APO!"));
                        }}
                        className="rounded-lg border-0 bg-white/5 px-2.5 py-1 text-[12.5px] text-white hover:bg-white/10 transition-colors shadow-sm cursor-pointer"
                        title={tr("Скопировать директиву GraphicEQ для config.txt Equalizer APO")}
                      >
                        {tr("Копировать")}
                      </button>

                      <button
                        onClick={async () => {
                          try {
                            const freqs = configuringDsp.params.frequencies as number[] | undefined;
                            const apo = exportGraphicEqApo(
                              configuringDsp.params.bands ?? Array(freqs?.length ?? 31).fill(0),
                              configuringDsp.params.preamp ?? 0,
                              freqs
                            );
                            const savedPath = await saveApoTextFile(apo, "EqualizerAPO_GraphicEQ.txt");
                            if (savedPath) {
                              showNotification(tr("Конфигурация Equalizer APO сохранена в .txt!"));
                            }
                          } catch (err) {
                            showNotification(tr("Ошибка сохранения файла: ") + formatError(err));
                          }
                        }}
                        className="rounded-lg border-0 bg-white/5 px-2.5 py-1 text-[12.5px] text-white hover:bg-white/10 transition-colors shadow-sm cursor-pointer"
                        title={tr("Экспортировать полноценный конфигурационный .txt файл для Equalizer APO")}
                      >
                        {tr("Экспорт .txt")}
                      </button>

                      <button
                        onClick={async () => {
                          const input = await appDialog.prompt({
                            title: tr("Импорт GraphicEQ APO"),
                            message: tr("Вставьте строку GraphicEQ: 20 0; 25 1.5; ..."),
                            placeholder: "GraphicEQ: 20 0; 25 1.5; 31.5 2.0; ...",
                            multiline: true,
                            monospace: true,
                            confirmLabel: tr("Импортировать"),
                          });
                          if (input && input.trim()) {
                            const parsed = parseGraphicEqApo(input.trim());
                            const nextPreamp = parsed.preamp ?? (configuringDsp.params.preamp ?? 0);
                            const normStats = geqAutoNorm
                              ? analyzeGraphicCurveStats(parsed.frequencies, parsed.bands, nextPreamp)
                              : null;
                            handleUpdateConfiguringParams({
                              bands: parsed.bands,
                              frequencies: parsed.frequencies,
                              preamp: normStats ? normStats.recommendedPreampDb : nextPreamp,
                            });
                            showNotification(trf("GraphicEQ ({0} полос) импортирован из строки Equalizer APO!", parsed.bands.length));
                          }
                        }}
                        className="rounded-lg border-0 bg-white/5 px-2.5 py-1 text-[12.5px] text-white hover:bg-white/10 transition-colors shadow-sm cursor-pointer"
                        title={tr("Импортировать строку GraphicEQ из Equalizer APO")}
                      >
                        {tr("Импорт APO")}
                      </button>

                      <button
                        onClick={() => {
                          const bandCount = (configuringDsp.params.frequencies as number[] | undefined)?.length ?? 31;
                          setGeqLoudnessMatchBefore(null);
                          handleUpdateConfiguringParams({
                            bands: Array(bandCount).fill(0),
                            preamp: 0,
                          });
                          showNotification(tr("Полосы GraphicEQ сброшены в 0 dB"));
                        }}
                        title={tr("Сбросить всю АЧХ и Preamp в 0 dB")}
                        className="rounded-lg border-0 px-2.5 py-1 text-[12.5px] font-semibold transition-all shadow-sm bg-white/5 text-[var(--text-muted)] hover:text-white hover:bg-white/10 cursor-pointer"
                      >
                        {tr("Сброс 0 dB")}
                      </button>

                      {/* Manual Mode Toggle */}
                      <button
                        onClick={() => setGraphicManualMode((prev) => !prev)}
                        title={
                          graphicManualMode
                            ? tr("Выключить ручной режим (заблокировать ползунки от случайных изменений)")
                            : tr("Включить ручной режим (разблокировать ползунки, добавление полос и редактирование частот)")
                        }
                        className={`rounded-lg border-0 px-3 py-1 text-xs font-semibold flex items-center gap-1.5 transition-all shadow-sm ${
                          graphicManualMode
                            ? "bg-amber-500/25 text-amber-300 shadow-md"
                            : "bg-white/5 text-[var(--text-muted)] hover:text-white hover:bg-white/10"
                        }`}
                      >
                        {graphicManualMode ? <UnlockIcon className="h-3 w-3" /> : <LockIcon className="h-3 w-3" />}
                        <span>{graphicManualMode ? tr("Ручной режим: ВКЛ") : tr("Ручной режим")}</span>
                      </button>

                      {/* + Полоса (Manual mode only) */}
                      {graphicManualMode && (
                        <button
                          onClick={handleAddGraphicBand}
                          title={tr("Добавить новую частотную полосу в наибольший промежуток")}
                          className="rounded-lg border-0 bg-cyan-500/15 px-2.5 py-1 text-xs font-semibold text-cyan-300 hover:bg-cyan-500/25 transition-colors flex items-center gap-1 shadow-sm animate-in fade-in duration-150"
                        >
                          <span>+</span>
                          <span>{tr("Полоса")}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Dynamic Frequency Response (АЧХ) Visualizer for GraphicEQ */}
                  <EqCurveVisualizer
                    frequencies={geqFreqs}
                    bands={geqBands}
                    preamp={geqPreamp}
                    mode="graphic"
                    hoveredBandIdx={hoveredGraphicBandIdx}
                    onHoverBand={setHoveredGraphicBandIdx}
                    idPrefix="geq"
                    enabled={configuringDsp.enabled}
                  />

                  {/* Vertical Sliders — dynamic band count */}
                  {(() => {
                    const freqs: number[] = configuringDsp.params.frequencies ?? EQ31_FREQUENCIES_HZ;
                    const bandCount = freqs.length;
                    const formatFreqLabel = (f: number): string =>
                      f >= 1000 ? (f % 1000 === 0 ? `${f / 1000}k` : `${(f / 1000).toFixed(f >= 10000 ? 0 : f % 100 === 0 ? 1 : 2)}k`) : String(f);
                    return (
                      <div className="overflow-x-auto pb-2">
                        <div
                          className="grid gap-1 pt-2"
                          style={{
                            gridTemplateColumns: `repeat(${bandCount}, minmax(32px, 1fr))`,
                            minWidth: `${Math.max(bandCount * 34, 400)}px`,
                          }}
                        >
                          {freqs.map((freq, bandIdx) => {
                            const val = configuringDsp.params.bands?.[bandIdx] ?? 0;
                            const isHovered = hoveredGraphicBandIdx === bandIdx;
                            const isEditingFreq = editingGraphicFreqIdx === bandIdx;
                            const isEditingGain = editingGraphicGainIdx === bandIdx;

                            return (
                              <div
                                key={`${freq}-${bandIdx}`}
                                className={`group relative flex flex-col items-center gap-1 transition-colors rounded-lg py-1 px-0.5 ${
                                  isHovered ? "bg-white/10" : ""
                                } ${!graphicManualMode ? "opacity-75" : ""}`}
                                onMouseEnter={() => setHoveredGraphicBandIdx(bandIdx)}
                                onMouseLeave={() => setHoveredGraphicBandIdx(null)}
                              >
                                {/* Delete button in manual mode (if > 2 bands) */}
                                {graphicManualMode && freqs.length > 2 && (
                                  <button
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleDeleteGraphicBand(bandIdx);
                                    }}
                                    title={trf("Удалить полосу {0}", formatFreqLabel(freq))}
                                    className="opacity-0 group-hover:opacity-100 transition-opacity absolute -top-3 z-20 flex h-4 w-4 items-center justify-center rounded-full bg-red-500/20 text-xs text-red-400 hover:bg-red-500 hover:text-white"
                                  >
                                    <CloseIcon className="h-2.5 w-2.5" />
                                  </button>
                                )}

                                {/* Gain value or inline input */}
                                {isEditingGain ? (
                                  <input
                                    autoFocus
                                    type="number"
                                    min={-18}
                                    max={18}
                                    step={0.1}
                                    value={editingGraphicGainValue}
                                    onChange={(e) => setEditingGraphicGainValue(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") handleCommitGraphicGainEdit(bandIdx, editingGraphicGainValue);
                                      if (e.key === "Escape") setEditingGraphicGainIdx(null);
                                    }}
                                    onBlur={() => handleCommitGraphicGainEdit(bandIdx, editingGraphicGainValue)}
                                    className="w-11 rounded border border-white/20 bg-[#07080f] px-0.5 py-0 text-center font-mono text-[12px] text-white outline-none focus:ring-1 focus:ring-[var(--cyan)] shadow-md z-30 font-bold"
                                  />
                                ) : (
                                  <button
                                    type="button"
                                    disabled={!graphicManualMode}
                                    onClick={() => {
                                      if (!graphicManualMode) return;
                                      setEditingGraphicGainIdx(bandIdx);
                                      setEditingGraphicGainValue(val.toFixed(1));
                                    }}
                                    title={graphicManualMode ? tr("Кликните, чтобы ввести точное усиление в dB") : tr("Включите ручной режим для изменения")}
                                    className={`font-mono text-[12px] font-bold tabular-nums transition-colors ${
                                      graphicManualMode ? "cursor-pointer hover:underline hover:text-white" : "cursor-not-allowed"
                                    } ${isHovered ? "text-white font-bold" : val === 0 ? "text-slate-400" : "text-cyan-300"}`}
                                  >
                                    {val > 0 ? `+${val.toFixed(1)}` : val === 0 ? "0" : val.toFixed(1)}
                                  </button>
                                )}

                                {/* Vertical Slider (-18..+18 dB, Wheel & Double/Right-click 0 dB reset) */}
                                <input
                                  type="range"
                                  min={-18}
                                  max={18}
                                  step={0.5}
                                  value={Math.max(-18, Math.min(18, val))}
                                  disabled={!graphicManualMode}
                                  title={!graphicManualMode ? tr("Включите ручной режим для изменения ползунков") : tr("Колёсико — шаг 0.5 dB • Двойной клик / ПКМ — сброс полосы в 0 dB")}
                                  onDoubleClick={() => {
                                    if (!graphicManualMode) return;
                                    const newBands = [...geqBands];
                                    newBands[bandIdx] = 0;
                                    const nextNorm = geqAutoNorm ? analyzeGraphicCurveStats(freqs, newBands, geqPreamp) : null;
                                    handleUpdateConfiguringParams({
                                      bands: newBands,
                                      ...(nextNorm ? { preamp: nextNorm.recommendedPreampDb } : {}),
                                    });
                                  }}
                                  onContextMenu={(e) => {
                                    e.preventDefault();
                                    if (!graphicManualMode) return;
                                    const newBands = [...geqBands];
                                    newBands[bandIdx] = 0;
                                    const nextNorm = geqAutoNorm ? analyzeGraphicCurveStats(freqs, newBands, geqPreamp) : null;
                                    handleUpdateConfiguringParams({
                                      bands: newBands,
                                      ...(nextNorm ? { preamp: nextNorm.recommendedPreampDb } : {}),
                                    });
                                  }}
                                  onWheel={(e) => {
                                    if (!graphicManualMode) return;
                                    e.preventDefault();
                                    const delta = e.deltaY < 0 ? 0.5 : -0.5;
                                    const nextVal = Math.max(-18, Math.min(18, Math.round((val + delta) * 10) / 10));
                                    const newBands = [...geqBands];
                                    newBands[bandIdx] = nextVal;
                                    const nextNorm = geqAutoNorm ? analyzeGraphicCurveStats(freqs, newBands, geqPreamp) : null;
                                    handleUpdateConfiguringParams({
                                      bands: newBands,
                                      ...(nextNorm ? { preamp: nextNorm.recommendedPreampDb } : {}),
                                    });
                                  }}
                                  onChange={(e) => {
                                    if (!graphicManualMode) return;
                                    const newBands = [
                                      ...(configuringDsp.params.bands ?? Array(bandCount).fill(0)),
                                    ];
                                    newBands[bandIdx] = parseFloat(e.target.value);
                                    const nextNorm = geqAutoNorm ? analyzeGraphicCurveStats(freqs, newBands, geqPreamp) : null;
                                    handleUpdateConfiguringParams({
                                      bands: newBands,
                                      ...(nextNorm ? { preamp: nextNorm.recommendedPreampDb } : {}),
                                    });
                                  }}
                                  className={`h-32 w-3.5 appearance-none rounded-full [writing-mode:vertical-lr] [direction:rtl] transition-all ${
                                    graphicManualMode
                                      ? "cursor-pointer bg-white/10 accent-[var(--cyan)]"
                                      : "cursor-not-allowed bg-white/5 accent-gray-500 opacity-60"
                                  }`}
                                />

                                {/* Frequency label or inline input */}
                                {isEditingFreq ? (
                                  <input
                                    autoFocus
                                    type="number"
                                    min={10}
                                    max={24000}
                                    value={editingGraphicFreqValue}
                                    onChange={(e) => setEditingGraphicFreqValue(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter") handleCommitGraphicFreqEdit(bandIdx, editingGraphicFreqValue);
                                      if (e.key === "Escape") setEditingGraphicFreqIdx(null);
                                    }}
                                    onBlur={() => handleCommitGraphicFreqEdit(bandIdx, editingGraphicFreqValue)}
                                    className="w-13 rounded border border-white/20 bg-[#07080f] px-0.5 py-0 text-center font-mono text-[12px] text-white outline-none focus:ring-1 focus:ring-[var(--cyan)] shadow-md z-30 font-semibold"
                                  />
                                ) : (
                                  <button
                                    type="button"
                                    disabled={!graphicManualMode}
                                    onClick={() => {
                                      if (!graphicManualMode) return;
                                      setEditingGraphicFreqIdx(bandIdx);
                                      setEditingGraphicFreqValue(String(freq));
                                    }}
                                    title={graphicManualMode ? tr("Кликните, чтобы задать частоту в Гц") : tr("Включите ручной режим для изменения частоты")}
                                    className={`font-mono text-[12px] font-semibold tabular-nums whitespace-nowrap transition-colors ${
                                      graphicManualMode ? "cursor-pointer hover:underline hover:text-cyan-200" : "cursor-not-allowed"
                                    } ${isHovered ? "text-cyan-300 font-bold" : "text-slate-300"}`}
                                  >
                                    {formatFreqLabel(freq)}
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Peak Stabilization toggle for GraphicEQ */}
                  {configuringDsp.dspType === "equalizer_apo_graphic" && (
                    <div className="mt-3 rounded-xl border border-cyan-500/20 bg-cyan-500/10 p-3 shadow-sm">
                      <div
                        className="flex items-center justify-between cursor-pointer select-none"
                        onClick={() =>
                          handleUpdateConfiguringParams({
                            normalizePeaks: !(configuringDsp.params.normalizePeaks ?? true),
                          })
                        }
                      >
                        <div className="space-y-1 pr-3">
                          <div className="text-[13px] font-semibold text-white flex items-center gap-2">
                            <span>{tr("Стабилизация по пикам (Auto-Gain)")}</span>
                            <span className="rounded-md bg-cyan-500/20 px-2 py-0.5 text-[12px] text-cyan-300 font-mono font-bold">
                              FIR Headroom
                            </span>
                          </div>
                          <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
                            {tr("Автоматически компенсирует подъемы АЧХ FIR-фильтра, предотвращая цифровой клиппинг при выходе за 0 dBFS.")}
                          </p>
                        </div>
                        <label className="ui-switch pointer-events-none flex-none">
                          <input
                            type="checkbox"
                            checked={configuringDsp.params.normalizePeaks ?? true}
                            readOnly
                          />
                          <span className="ui-slider-toggle" />
                        </label>
                      </div>
                    </div>
                  )}
                </div>
                );
              })()}

              {/* 3. Equalizer APO Convolution EQ & Convolver */}
              {(configuringDsp.dspType === "equalizer_apo_convolution" || configuringDsp.dspType === "convolver") && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-3.5 shadow-sm space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-emerald-300 text-[12.5px]">
                      <ActivityIcon className="h-3.5 w-3.5 flex-none" />
                      <span>{tr("Сверточный процессор импульсных откликов (IR)")}</span>
                    </div>
                    <p className="text-[12px] leading-relaxed text-emerald-100/80">
                      {tr("Поддерживает импульсные файлы помещений, ревербераторов и спикер-симуляций (.wav, .flac). Полная совместимость с синтаксисом")} <code className="rounded bg-emerald-950/60 border border-emerald-500/25 px-1.5 py-0.5 font-mono text-[12px] text-emerald-200">Convolution: "path.wav"</code> Equalizer APO.
                    </p>
                  </div>

                  <div>
                    <label className="block text-[12px] font-semibold text-[var(--text-secondary)] uppercase tracking-wider mb-1.5">
                      {tr("Путь к файлу импульса (WAV / IR)")}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={configuringDsp.params.impulsePath ?? ""}
                        onChange={(e) =>
                          handleUpdateConfiguringParams({ impulsePath: e.target.value })
                        }
                        placeholder="C:\EqualizerAPO\config\impulse.wav"
                        className="flex-1 h-10 rounded-xl border border-white/10 bg-[var(--bg-well)] px-3.5 font-mono text-[12.5px] text-white placeholder-[var(--text-faint)] outline-none focus:border-[var(--cyan)] focus:ring-1 focus:ring-[var(--cyan)] shadow-inner transition-colors"
                      />
                      <button
                        onClick={async () => {
                          try {
                            const selected = await openFileDialog({
                              title: tr("Выберите файл импульса (WAV / FLAC)"),
                              filters: [{ name: "Impulse Response", extensions: ["wav", "flac", "aif", "aiff"] }],
                              multiple: false,
                            });
                            if (selected && typeof selected === "string") {
                              handleUpdateConfiguringParams({ impulsePath: selected });
                            }
                          } catch {
                            const p = await appDialog.prompt({
                              title: tr("Файл импульса (WAV / IR)"),
                              message: tr("Введите путь к WAV-файлу импульса:"),
                              defaultValue: configuringDsp.params.impulsePath ?? "",
                              placeholder: "C:\\EqualizerAPO\\config\\impulse.wav",
                              monospace: true,
                              confirmLabel: tr("Применить"),
                            });
                            if (p !== null) {
                              handleUpdateConfiguringParams({ impulsePath: p.trim() });
                            }
                          }
                        }}
                        className="h-10 px-4 rounded-xl border border-white/10 bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)] hover:border-white/20 text-[12.5px] font-semibold text-white hover:text-[var(--cyan)] flex items-center gap-1.5 transition-all shadow-sm active:scale-95 cursor-pointer flex-none"
                      >
                        <FolderIcon className="h-4 w-4" />
                        <span>{tr("Обзор…")}</span>
                      </button>
                    </div>
                  </div>

                  {/* Peak Stabilization / Auto-Gain Mode (MConvolutionEZ) */}
                  <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/10 p-3.5 shadow-sm transition-all hover:bg-cyan-500/15">
                    <div
                      className="flex items-center justify-between cursor-pointer select-none"
                      onClick={() =>
                        handleUpdateConfiguringParams({
                          normalizePeaks: !(configuringDsp.params.normalizePeaks ?? true),
                        })
                      }
                    >
                      <div className="space-y-1 pr-3">
                        <div className="text-[13px] font-semibold text-white flex items-center gap-2">
                          <span>{tr("Стабилизация по пикам (Auto-Gain Headroom)")}</span>
                          <span className="rounded-md bg-cyan-500/20 border border-cyan-500/30 px-2 py-0.5 text-[12px] font-bold text-cyan-300 font-mono tracking-tight">
                            MConvolutionEZ
                          </span>
                        </div>
                        <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
                          {tr("Анализирует подъёмы АЧХ в импульсе и снижает общий уровень, чтобы сигнал не клиповал выше 0 dBFS.")}
                        </p>
                      </div>
                      <label className="ui-switch pointer-events-none flex-none">
                        <input
                          type="checkbox"
                          checked={configuringDsp.params.normalizePeaks ?? true}
                          readOnly
                        />
                        <span className="ui-slider-toggle" />
                      </label>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3.5">
                    <div className="rounded-xl bg-[var(--bg-surface)] p-3.5 border border-white/5 shadow-sm space-y-2">
                      <div className="flex justify-between items-center text-[12.5px]">
                        <span className="text-[var(--text-secondary)] font-medium">{tr("Баланс Dry / Wet")}</span>
                        <span className="font-mono text-[var(--cyan)] font-bold text-[13px]">
                          {configuringDsp.params.dryWet ?? 100}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        value={configuringDsp.params.dryWet ?? 100}
                        onChange={(e) =>
                          handleUpdateConfiguringParams({
                            dryWet: parseInt(e.target.value),
                          })
                        }
                        className="w-full ui-range-slider cursor-pointer"
                      />
                      <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none">
                        <button
                          onClick={() => handleUpdateConfiguringParams({ dryWet: 0 })}
                          className="hover:text-white transition-colors cursor-pointer"
                        >
                          <span className="font-mono">0%</span> {tr("(Чистый звук)")}
                        </button>
                        <button
                          onClick={() => handleUpdateConfiguringParams({ dryWet: 100 })}
                          className={`transition-colors cursor-pointer ${
                            (configuringDsp.params.dryWet ?? 100) === 100 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                          }`}
                        >
                          <span className="font-mono">100%</span> {tr("(Импульс)")}
                        </button>
                      </div>
                    </div>

                    <div className="rounded-xl bg-[var(--bg-surface)] p-3.5 border border-white/5 shadow-sm space-y-2">
                      <div className="flex justify-between items-center text-[12.5px]">
                        <span className="text-[var(--text-secondary)] font-medium">{tr("Усиление (Gain)")}</span>
                        <span className="font-mono text-[var(--cyan)] font-bold text-[13px]">
                          {(configuringDsp.params.gainDb ?? 0) >= 0 ? "+" : ""}
                          {(configuringDsp.params.gainDb ?? 0).toFixed(1)} dB
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-18}
                        max={12}
                        step={0.5}
                        value={configuringDsp.params.gainDb ?? 0}
                        onChange={(e) =>
                          handleUpdateConfiguringParams({
                            gainDb: parseFloat(e.target.value),
                          })
                        }
                        className="w-full ui-range-slider cursor-pointer"
                      />
                      <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none font-mono">
                        <button
                          onClick={() => handleUpdateConfiguringParams({ gainDb: -18 })}
                          className="hover:text-white transition-colors cursor-pointer"
                        >
                          -18 dB
                        </button>
                        <button
                          onClick={() => handleUpdateConfiguringParams({ gainDb: 0 })}
                          className={`transition-colors cursor-pointer ${
                            (configuringDsp.params.gainDb ?? 0) === 0 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                          }`}
                        >
                          0 dB (Reset)
                        </button>
                        <button
                          onClick={() => handleUpdateConfiguringParams({ gainDb: 12 })}
                          className="hover:text-white transition-colors cursor-pointer"
                        >
                          +12 dB
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center justify-between pt-1">
                    <button
                      onClick={() => {
                        const path = configuringDsp.params.impulsePath || "impulse.wav";
                        const cmd = `Convolution: "${path}"`;
                        navigator.clipboard.writeText(cmd);
                        showNotification(tr("Директива Convolution скопирована в буфер!"));
                      }}
                      className="flex items-center gap-2 rounded-xl border border-white/10 bg-white/5 hover:bg-white/10 px-3.5 py-2 text-[12px] font-semibold text-slate-200 hover:text-white transition-all shadow-sm active:scale-95 cursor-pointer"
                    >
                      <CopyIcon className="h-3.5 w-3.5 text-[var(--cyan)]" />
                      <span>{tr("Скопировать директиву APO")}</span>
                    </button>
                    {configuringDsp.params.impulsePath && (
                      <span className="text-[12px] text-[var(--text-faint)] font-mono truncate max-w-[280px]">
                        {configuringDsp.params.impulsePath.split(/[/\\]/).pop()}
                      </span>
                    )}
                  </div>
                </div>
              )}

              {/* 4. Legacy 18-Band EQ */}
              {configuringDsp.dspType === "equalizer_18" && (
                <div className="space-y-3.5">
                  <div className="flex items-center justify-between border-b border-white/5 pb-2.5">
                    <div className="flex items-center gap-2.5 bg-[var(--bg-surface)] px-3 py-1.5 rounded-xl border border-white/5 shadow-sm">
                      <span className="text-[12.5px] text-[var(--text-secondary)] font-medium">Preamp:</span>
                      <span className="font-mono text-[12.5px] text-[var(--cyan)] font-bold">
                        {(configuringDsp.params.preamp ?? 0) >= 0 ? "+" : ""}
                        {(configuringDsp.params.preamp ?? 0).toFixed(1)} dB
                      </span>
                      <input
                        type="range"
                        min={-12}
                        max={12}
                        step={0.5}
                        value={configuringDsp.params.preamp ?? 0}
                        onChange={(e) =>
                          handleUpdateConfiguringParams({
                            preamp: parseFloat(e.target.value),
                          })
                        }
                        className="w-28 ui-range-slider cursor-pointer"
                      />
                    </div>
                    <button
                      onClick={() =>
                        handleUpdateConfiguringParams({
                          bands: Array(18).fill(0),
                          preamp: 0,
                        })
                      }
                      className="rounded-xl border-0 bg-amber-500/15 px-3 py-1.5 text-[12.5px] font-semibold text-amber-300 hover:bg-amber-500/25 transition-all shadow-sm cursor-pointer"
                    >
                      {tr("Сброс в 0")}
                    </button>
                  </div>

                  {/* Dynamic Frequency Response (АЧХ) Visualizer for Legacy 18-Band EQ */}
                  <EqCurveVisualizer
                    frequencies={EQ18_FREQUENCIES_HZ}
                    bands={configuringDsp.params.bands ?? Array(18).fill(0)}
                    preamp={configuringDsp.params.preamp ?? 0}
                    mode="legacy18"
                    hoveredBandIdx={hovered18BandIdx}
                    onHoverBand={setHovered18BandIdx}
                    maxDb={14}
                    idPrefix="legacy18"
                  />

                  <div className="grid grid-cols-9 gap-2 pt-2 bg-[var(--bg-surface)] p-3 rounded-2xl border border-white/5 shadow-inner">
                    {EQ_FREQUENCIES.map((freq, bandIdx) => {
                      const val = configuringDsp.params.bands?.[bandIdx] ?? 0;
                      return (
                        <div
                          key={freq}
                          className={`flex flex-col items-center gap-1.5 p-1 rounded-xl transition-all cursor-pointer ${
                            hovered18BandIdx === bandIdx ? "bg-white/10 ring-1 ring-white/15" : ""
                          }`}
                          onMouseEnter={() => setHovered18BandIdx(bandIdx)}
                          onMouseLeave={() => setHovered18BandIdx(null)}
                        >
                          <span className="font-mono text-[12px] text-[var(--cyan)] font-bold">
                            {val > 0 ? `+${val.toFixed(1)}` : val === 0 ? "0" : val.toFixed(1)}
                          </span>
                          <input
                            type="range"
                            min={-12}
                            max={12}
                            step={0.5}
                            value={val}
                            onChange={(e) => {
                              const newBands = [
                                ...(configuringDsp.params.bands ?? Array(18).fill(0)),
                              ];
                              newBands[bandIdx] = parseFloat(e.target.value);
                              handleUpdateConfiguringParams({ bands: newBands });
                            }}
                            className="h-24 w-3.5 appearance-none bg-white/10 rounded-full accent-[var(--cyan)] cursor-pointer [writing-mode:vertical-lr] [direction:rtl]"
                          />
                          <span className="font-mono text-[12px] text-[var(--text-secondary)] font-medium">
                            {freq}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* 5. Resamplers */}
              {configuringDsp.dspType.startsWith("resampler") && (
                <div className="space-y-4">
                  <div>
                    <div className="flex items-center justify-between text-[14px] font-bold text-white mb-2.5">
                      <span>{tr("Целевая частота дискретизации")}</span>
                      <span className="font-mono text-[13.5px] font-bold text-[var(--cyan)]">
                        {configuringDsp.params.targetRate ? trf("{0} кГц", configuringDsp.params.targetRate / 1000) : tr("48 кГц")}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-2.5">
                      {[44100, 48000, 88200, 96000, 176400, 192000, 352800, 384000].map(
                        (rate) => {
                          const isSel = (configuringDsp.params.targetRate ?? 48000) === rate;
                          return (
                            <button
                              key={rate}
                              onClick={() =>
                                handleUpdateConfiguringParams({ targetRate: rate })
                              }
                              className={`rounded-xl border-0 py-2.5 px-2 font-mono text-[13px] font-bold transition-all shadow-sm cursor-pointer ${
                                isSel
                                  ? "bg-[var(--cyan)] text-black font-bold shadow-md ring-2 ring-[var(--cyan)]/40 scale-[1.02]"
                                  : "bg-[var(--bg-surface)] text-slate-200 hover:bg-[var(--bg-surface-elevated)] hover:text-white"
                              }`}
                            >
                              {rate / 1000} {tr("кГц")}
                            </button>
                          );
                        }
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-[14px] font-bold text-white mb-2.5">
                      <span>{tr("Качество интерполяции")}</span>
                      <span className="font-mono text-[13.5px] font-bold text-[var(--cyan)]">
                        {configuringDsp.params.quality === "very_high" ? tr("Ультра (SoXR)") : configuringDsp.params.quality === "high" ? tr("Высокое") : tr("Стандартное")}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2.5">
                      {[
                        { key: "standard", label: tr("Стандартное") },
                        { key: "high", label: tr("Высокое") },
                        { key: "very_high", label: tr("Ультра (SoXR)") },
                      ].map((q) => {
                        const isSel = (configuringDsp.params.quality ?? "very_high") === q.key;
                        return (
                          <button
                            key={q.key}
                            onClick={() =>
                              handleUpdateConfiguringParams({ quality: q.key })
                            }
                            className={`rounded-xl border-0 py-2.5 px-3 text-[13.5px] font-bold transition-all shadow-sm cursor-pointer ${
                              isSel
                                ? "bg-[var(--cyan)] text-black font-bold shadow-md ring-2 ring-[var(--cyan)]/40 scale-[1.02]"
                                : "bg-[var(--bg-surface)] text-slate-200 hover:bg-[var(--bg-surface-elevated)] hover:text-white"
                            }`}
                          >
                            {q.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="rounded-xl bg-[var(--bg-surface)] p-3.5 border border-white/5 shadow-sm space-y-2">
                    <div className="flex justify-between items-center text-[12.5px]">
                      <span className="text-[var(--text-secondary)] font-medium">
                        {tr("Полоса пропускания (Passband):")}
                      </span>
                      <span className="font-mono text-[var(--cyan)] font-bold text-[13px]">
                        {(configuringDsp.params.passband ?? 99.0).toFixed(1)}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={95.0}
                      max={99.7}
                      step={0.1}
                      value={configuringDsp.params.passband ?? 99.0}
                      onChange={(e) =>
                        handleUpdateConfiguringParams({
                          passband: parseFloat(e.target.value),
                        })
                      }
                      className="w-full ui-range-slider cursor-pointer"
                    />
                    <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none">
                      <button
                        onClick={() => handleUpdateConfiguringParams({ passband: 95.0 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        <span className="font-mono">95.0%</span> {tr("(быстрый спад)")}
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ passband: 99.7 })}
                        className={`transition-colors cursor-pointer font-medium ${
                          (configuringDsp.params.passband ?? 99.0) === 99.7 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                        }`}
                      >
                        <span className="font-mono">99.7%</span> {tr("(студийный линейный)")}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* 6. VST Plugins */}
              {configuringDsp.dspType.startsWith("vst_") && (
                <div className="space-y-4">
                  <div className="space-y-1.5">
                    <label className="text-[12.5px] text-slate-300 uppercase tracking-wider font-semibold">
                      {tr("Путь к файлу плагина")}
                    </label>
                    <input
                      type="text"
                      value={configuringDsp.params.dllPath || configuringDsp.params.path || ""}
                      onChange={(e) => handleUpdateConfiguringParams({ dllPath: e.target.value })}
                      placeholder="C:\Program Files\Common Files\VST3\..."
                      className="w-full rounded-xl border-0 bg-[var(--bg-well)] px-3.5 h-10 text-[13px] text-white placeholder-[var(--text-faint)] outline-none focus:ring-1 focus:ring-[var(--cyan)] font-mono shadow-inner"
                    />
                  </div>

                  <div className="flex items-center gap-2">
                    <span className="flex items-center gap-1 rounded bg-emerald-500/20 border-0 px-2 py-0.5 text-xs font-semibold text-emerald-300 shadow-sm">
                      <CheckIcon className="h-3 w-3" />
                      <span>{tr("AMD64 Нативный 64-bit VST")}</span>
                    </span>
                    <span className="text-xs text-[var(--text-faint)]">
                      {tr("Прямая загрузка нативного 64-битного модуля")}
                    </span>
                  </div>

                  <div>
                    <span className="text-xs text-[var(--text-faint)] font-semibold">{tr("Размер внутреннего буфера задержки:")}</span>
                    <div className="grid grid-cols-4 gap-2 mt-1.5">
                      {[64, 128, 256, 512].map((s) => (
                        <button
                          key={s}
                          onClick={() =>
                            handleUpdateConfiguringParams({ latency: s })
                          }
                          className={`rounded-xl border-0 py-1.5 font-mono text-[12px] shadow-sm ${
                            configuringDsp.params.latency === s
                              ? "bg-[var(--cyan)] text-black font-bold shadow-sm"
                              : "bg-[var(--bg-surface)] text-[var(--text-dim)] hover:bg-white/10 hover:text-white"
                          }`}
                        >
                          {s} {tr("сэмплов")}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* 7. Crossfeed Bauer */}
              {configuringDsp.dspType === "crossfeed_bauer" && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/10 p-4 shadow-sm space-y-1.5">
                    <div className="flex items-center gap-2 font-semibold text-cyan-300 text-[13px]">
                      <HeadphonesIcon className="h-4 w-4 flex-none" />
                      <span>{tr("Бинауральный фильтр Бенджамина Бауэра (Bauer Crossfeed)")}</span>
                    </div>
                    <p className="text-[12.5px] leading-relaxed text-cyan-100/80">
                      {tr("Воссоздает естественное восприятие акустических колонок в комнате: подмешивает ослабленный и задержанный низкочастотный сигнал противоположного канала, снимая локализацию звука «внутри головы».")}
                    </p>
                  </div>

                  {/* Preset Pills */}
                  <div className="grid grid-cols-4 gap-2">
                    {[
                      { name: tr("Bauer Эталон"), cutoff: 700, feed: -4.5, desc: tr("700 Гц / -4.5 dB") },
                      { name: "Chu Moy", cutoff: 700, feed: -6.0, desc: tr("700 Гц / -6.0 dB") },
                      { name: tr("Деликатный"), cutoff: 800, feed: -9.0, desc: tr("800 Гц / -9.0 dB") },
                      { name: tr("Широкий бас"), cutoff: 550, feed: -6.0, desc: tr("550 Гц / -6.0 dB") },
                    ].map((p) => {
                      const active =
                        (configuringDsp.params.cutoffHz ?? 700) === p.cutoff &&
                        Math.abs((configuringDsp.params.feedLevelDb ?? -4.5) - p.feed) < 0.1;
                      return (
                        <button
                          key={p.name}
                          onClick={() =>
                            handleUpdateConfiguringParams({
                              cutoffHz: p.cutoff,
                              feedLevelDb: p.feed,
                            })
                          }
                          className={`p-2.5 rounded-xl border text-center transition-all cursor-pointer flex flex-col items-center justify-center gap-0.5 ${
                            active
                              ? "bg-[var(--cyan)] text-black border-[var(--cyan)] font-bold shadow-md scale-[1.02]"
                              : "bg-[var(--bg-surface)] hover:bg-white/10 text-white border-white/5 hover:border-white/15"
                          }`}
                        >
                          <span className="text-[12.5px] font-semibold">{p.name}</span>
                          <span className={`text-[12px] font-mono ${active ? "text-black/80 font-bold" : "text-[var(--text-faint)]"}`}>
                            {p.desc}
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  <div className="rounded-xl border border-white/5 bg-[var(--bg-surface)] p-4 shadow-sm space-y-2.5">
                    <div className="flex justify-between items-center text-[13px]">
                      <span className="text-white font-semibold">{tr("Частота среза (Cutoff)")}</span>
                      <span className="font-mono text-[14px] font-bold text-[var(--cyan)]">
                        {configuringDsp.params.cutoffHz ?? 700} {tr("Гц")}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={500}
                      max={1000}
                      step={25}
                      value={configuringDsp.params.cutoffHz ?? 700}
                      onChange={(e) =>
                        handleUpdateConfiguringParams({
                          cutoffHz: parseInt(e.target.value),
                        })
                      }
                      className="w-full ui-range-slider cursor-pointer"
                    />
                    <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none">
                      <button
                        onClick={() => handleUpdateConfiguringParams({ cutoffHz: 500 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        <span className="font-mono">500</span> {tr("Гц (низкий срез)")}
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ cutoffHz: 700 })}
                        className={`transition-colors cursor-pointer font-medium ${
                          (configuringDsp.params.cutoffHz ?? 700) === 700 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                        }`}
                      >
                        <span className="font-mono">700</span> {tr("Гц (Bauer эталон)")}
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ cutoffHz: 1000 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        <span className="font-mono">1000</span> {tr("Гц (высокий срез)")}
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-white/5 bg-[var(--bg-surface)] p-4 shadow-sm space-y-2.5">
                    <div className="flex justify-between items-center text-[13px]">
                      <span className="text-white font-semibold">{tr("Уровень подмешивания")}</span>
                      <span className="font-mono text-[14px] font-bold text-[var(--cyan)]">
                        {(configuringDsp.params.feedLevelDb ?? -4.5).toFixed(1)} dB
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-9.5}
                      max={-4.5}
                      step={0.5}
                      value={configuringDsp.params.feedLevelDb ?? -4.5}
                      onChange={(e) =>
                        handleUpdateConfiguringParams({
                          feedLevelDb: parseFloat(e.target.value),
                        })
                      }
                      className="w-full ui-range-slider cursor-pointer"
                    />
                    <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none">
                      <button
                        onClick={() => handleUpdateConfiguringParams({ feedLevelDb: -9.5 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        <span className="font-mono">-9.5</span> {tr("dB (деликатное)")}
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ feedLevelDb: -6.0 })}
                        className={`transition-colors cursor-pointer font-medium ${
                          Math.abs((configuringDsp.params.feedLevelDb ?? -4.5) - -6.0) < 0.1 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                        }`}
                      >
                        <span className="font-mono">-6.0</span> dB (Chu Moy)
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ feedLevelDb: -4.5 })}
                        className={`transition-colors cursor-pointer font-medium ${
                          Math.abs((configuringDsp.params.feedLevelDb ?? -4.5) - -4.5) < 0.1 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                        }`}
                      >
                        <span className="font-mono">-4.5</span> dB (Bauer)
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* 7b. Crossfeed Meier (Jan Meier / CORDA) */}
              {configuringDsp.dspType === "crossfeed_meier" && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/10 p-4 shadow-sm space-y-1.5">
                    <div className="flex items-center gap-2 font-semibold text-cyan-300 text-[13px]">
                      <HeadphonesIcon className="h-4 w-4 flex-none" />
                      <span>{tr("Бинауральный кроссфид Jan Meier (CORDA)")}</span>
                    </div>
                    <p className="text-[12.5px] leading-relaxed text-cyan-100/80">
                      {tr("Алгоритм доктора Яна Мейера с фиксированной частотой среза 650 Гц. Смешивает каналы для воссоздания естественной стереопанорамы колонок в наушниках без фазовых искажений и утомления слуха.")}
                    </p>
                  </div>

                  {/* Level Slider & Presets */}
                  <div className="rounded-xl border border-white/5 bg-[var(--bg-surface)] p-4 shadow-sm space-y-3.5">
                    <div className="flex justify-between items-center text-[13px]">
                      <span className="text-white font-semibold">{tr("Степень подмешивания (Уровень)")}</span>
                      <div className="flex items-center gap-2 font-mono">
                        <span className="text-[var(--cyan)] font-bold text-[14px]">
                          {tr("Уровень")} {configuringDsp.params.level ?? 3}
                        </span>
                        <span className="text-[12px] text-[var(--text-faint)]">
                          ({(-10.5 + Math.max(1, Math.min(5, configuringDsp.params.level ?? 3)) * 1.5).toFixed(1)} dB)
                        </span>
                      </div>
                    </div>

                    <input
                      type="range"
                      min={1}
                      max={5}
                      step={1}
                      value={configuringDsp.params.level ?? 3}
                      onChange={(e) =>
                        handleUpdateConfiguringParams({
                          level: parseInt(e.target.value),
                        })
                      }
                      className="w-full ui-range-slider cursor-pointer"
                    />

                    {/* Discrete preset buttons */}
                    <div className="grid grid-cols-5 gap-2 pt-1">
                      {[
                        { level: 1, label: tr("1 • Мин"), db: "-9.0 dB", desc: tr("Едва заметное") },
                        { level: 2, label: tr("2 • Мягко"), db: "-7.5 dB", desc: tr("Легкий комфорт") },
                        { level: 3, label: "3 • Corda", db: "-6.0 dB", desc: tr("Стандарт Meier") },
                        { level: 4, label: tr("4 • Глубоко"), db: "-4.5 dB", desc: tr("Широкая сцена") },
                        { level: 5, label: tr("5 • Макс"), db: "-3.0 dB", desc: tr("Для записей 60-х") },
                      ].map((item) => {
                        const active = (configuringDsp.params.level ?? 3) === item.level;
                        return (
                          <button
                            key={item.level}
                            onClick={() => handleUpdateConfiguringParams({ level: item.level })}
                            className={`flex flex-col items-center justify-center p-2 rounded-xl border transition-all text-center cursor-pointer ${
                              active
                                ? "bg-[var(--cyan)] text-black border-[var(--cyan)] font-bold shadow-md scale-[1.02]"
                                : "bg-[var(--bg-well)] hover:bg-white/10 text-white/80 border-white/5 hover:border-white/15"
                            }`}
                          >
                            <span className="text-[12.5px] font-semibold">{item.label}</span>
                            <span className={`text-[12px] font-mono ${active ? "text-black/80 font-bold" : "text-[var(--cyan)]"}`}>
                              {item.db}
                            </span>
                            <span className={`text-[12px] mt-0.5 leading-tight ${active ? "text-black/70" : "text-[var(--text-faint)]"}`}>
                              {item.desc}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}

              {/* 8. ReplayGain */}
              {configuringDsp.dspType === "replaygain" && (
                <div className="space-y-4">
                  {/* Master Activation Switch */}
                  <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[var(--bg-surface)] p-3.5 shadow-sm hover:border-white/15 transition-colors">
                    <div className="flex items-center gap-2.5">
                      <div className={`h-8 w-8 rounded-lg flex items-center justify-center flex-none transition-colors ${
                        configuringDsp.enabled
                          ? "bg-cyan-500/15 border border-cyan-500/30 text-cyan-400"
                          : "bg-white/5 border border-white/10 text-white/40"
                      }`}>
                        <SlidersIcon className="h-4 w-4" />
                      </div>
                      <div className="space-y-0.5">
                        <div className="text-[12.5px] font-semibold text-white flex items-center gap-2">
                          <span>{tr("Активность в цепочке DSP")}</span>
                          <span className={`text-[12px] px-2 py-0.5 rounded-full font-semibold ${
                            configuringDsp.enabled
                              ? "bg-cyan-500/20 text-cyan-300"
                              : "bg-white/5 text-[var(--text-muted)]"
                          }`}>
                            {configuringDsp.enabled ? tr("Включен") : tr("Выключен (Bypass)")}
                          </span>
                        </div>
                        <div className="text-[12px] text-[var(--text-secondary)]">
                          {configuringDsp.enabled
                            ? tr("Выравнивание громкости треков применяется во время воспроизведения.")
                            : tr("ReplayGain отключен — треки звучат с исходной громкостью.")}
                        </div>
                      </div>
                    </div>
                    <label className="ui-switch flex-none">
                      <input
                        type="checkbox"
                        checked={configuringDsp.enabled}
                        onChange={(e) => {
                          const val = e.target.checked;
                          setConfiguringDsp({ ...configuringDsp, enabled: val });
                          updateSettings({
                            dspChain: activeChain.map((x) =>
                              x.id === configuringDsp.id ? { ...x, enabled: val } : x
                            ),
                            ...(val ? {} : { autoScanReplayGain: false }),
                          });
                          if (!val) {
                            system.setAutoScanReplayGain(false).catch(() => {});
                          }
                        }}
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>

                  {/* Informational banner */}
                  <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/10 p-3.5 shadow-sm space-y-1">
                    <div className="flex items-center gap-1.5 font-semibold text-cyan-300 text-[12.5px]">
                      <ZapIcon className="h-3.5 w-3.5 flex-none" />
                      <span>{tr("Стандарт EBU R128 / ITU-R BS.1770")}</span>
                    </div>
                    <p className="text-[12px] leading-relaxed text-cyan-100/80">
                      {tr("Нормализация громкости треков на лету без изменения исходных файлов. Фоновое сканирование библиотеки опционально и может быть выключено для экономии ресурсов процессора и диска.")}
                    </p>
                  </div>

                  {/* Master Bypass warning if Master DSP is switched off */}
                  {!settings.dspMasterEnabled && (
                    <div className="flex items-center justify-between gap-3 rounded-xl bg-amber-500/15 px-3.5 py-2.5 text-[12.5px] text-amber-200 shadow-sm">
                      <span>
                        {tr("Мастер DSP сейчас выключен (Bypass) — ReplayGain и все эффекты не применяются.")}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateSettings({ dspMasterEnabled: true })}
                        className="shrink-0 rounded-lg bg-amber-400 px-3 py-1.5 text-[12px] font-semibold text-black hover:bg-amber-300 transition-colors cursor-pointer"
                      >
                        {tr("Включить Мастер")}
                      </button>
                    </div>
                  )}

                  {/* Active Track Live Loudness Telemetry */}
                  {rgTrackInfo && (() => {
                    const mode = configuringDsp.params.mode ?? "album";
                    const targetLufs = Number(configuringDsp.params.targetLufs ?? -18);
                    const preampDb = Number(configuringDsp.params.preampDb ?? 0);
                    const preventClipping = configuringDsp.params.preventClipping ?? true;
                    const refLufs =
                      mode === "album"
                        ? (rgTrackInfo.album_lufs ?? rgTrackInfo.track_lufs)
                        : rgTrackInfo.track_lufs;
                    const computedGainDb =
                      rgTrackInfo.analyzed && refLufs !== null && Number.isFinite(refLufs)
                        ? Math.max(-30, Math.min(15, targetLufs - refLufs + preampDb))
                        : null;
                    const peakDbfs =
                      rgTrackInfo.sample_peak !== null && rgTrackInfo.sample_peak > 0
                        ? 20 * Math.log10(rgTrackInfo.sample_peak)
                        : null;
                    const isActivelyApplied =
                      Boolean(settings.dspMasterEnabled) && configuringDsp.enabled && rgTrackInfo.analyzed;

                    return (
                      <div className="rounded-xl bg-[var(--bg-surface)] p-3.5 shadow-sm space-y-2">
                        <div className="flex items-center justify-between gap-2 min-w-0">
                          <span className="text-[12.5px] font-semibold text-white truncate min-w-0" title={rgTrackInfo.title}>
                            {rgTrackInfo.title}
                          </span>
                          {rgTrackInfo.analyzed && computedGainDb !== null ? (
                            <span
                              className={`shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-mono font-bold tabular-nums ${
                                isActivelyApplied
                                  ? "bg-cyan-500/20 text-cyan-300"
                                  : "bg-white/10 text-[var(--text-muted)]"
                              }`}
                            >
                              {isActivelyApplied
                                ? `${tr("Применяется:")} ${computedGainDb >= 0 ? "+" : ""}${computedGainDb.toFixed(1)} dB`
                                : tr("В байпасе")}
                            </span>
                          ) : (
                            <span className="shrink-0 rounded-full bg-amber-500/15 px-2.5 py-0.5 text-[12px] font-semibold text-amber-300">
                              {tr("Не проанализирован")}
                            </span>
                          )}
                        </div>

                        {rgTrackInfo.analyzed ? (
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[var(--text-secondary)] font-mono tabular-nums">
                            {rgTrackInfo.track_lufs !== null && (
                              <span>
                                {tr("Трек")}: {rgTrackInfo.track_lufs.toFixed(1)} LUFS
                              </span>
                            )}
                            <span>
                              {tr("Альбом")}:{" "}
                              {rgTrackInfo.album_lufs !== null
                                ? `${rgTrackInfo.album_lufs.toFixed(1)} LUFS`
                                : tr("нет (используется Трек)")}
                            </span>
                            {peakDbfs !== null && (
                              <span>
                                {tr("Пик")}: {peakDbfs.toFixed(1)} dBFS
                              </span>
                            )}
                            {preventClipping && computedGainDb !== null && peakDbfs !== null && peakDbfs + computedGainDb > -0.2 && (
                              <span className="text-emerald-300 font-sans">
                                {tr("True Peak Limiter активен (−0.2 dBFS)")}
                              </span>
                            )}
                          </div>
                        ) : (
                          <div className="flex items-center justify-between gap-3 pt-0.5">
                            <span className="text-[12px] text-[var(--text-secondary)]">
                              {rgTrackError ?? tr("Для этого трека ещё нет замера LUFS (авто-скан выключен).")}
                            </span>
                            <button
                              type="button"
                              disabled={rgAnalyzingTrack}
                              onClick={() => {
                                setRgAnalyzingTrack(true);
                                setRgTrackError(null);
                                replaygainApi
                                  .analyzeTrack(rgTrackInfo.track_id)
                                  .then((updated) => {
                                    if (updated) setRgTrackInfo(updated);
                                    replaygainApi.getStatus().then(setRgStatus).catch(() => {});
                                  })
                                  .catch((e) => setRgTrackError(String(e)))
                                  .finally(() => setRgAnalyzingTrack(false));
                              }}
                              className="shrink-0 rounded-lg bg-cyan-500/20 px-3 py-1.5 text-[12px] font-semibold text-cyan-200 hover:bg-cyan-500/30 disabled:opacity-50 transition-colors cursor-pointer"
                            >
                              {rgAnalyzingTrack ? tr("Расчёт…") : tr("Рассчитать этот трек")}
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Mode selection */}
                  <div>
                    <label className="block text-[12px] font-semibold text-[var(--text-secondary)] uppercase tracking-wider mb-2">
                      {tr("Режим выравнивания")}
                    </label>
                    <div className="grid grid-cols-2 gap-2.5">
                      {[
                        {
                          key: "album",
                          title: tr("По альбому (Album Gain)"),
                          desc: tr("Сохраняет исходный динамический баланс и тихие вступления"),
                          tag: tr("Рекомендуется"),
                        },
                        {
                          key: "track",
                          title: tr("По треку (Track Gain)"),
                          desc: tr("Выравнивает каждый трек индивидуально для плейлистов и шаффла"),
                          tag: tr("Для сборников"),
                        },
                      ].map((m) => {
                        const active = (configuringDsp.params.mode ?? "album") === m.key;
                        return (
                          <button
                            key={m.key}
                            onClick={() => handleUpdateConfiguringParams({ mode: m.key })}
                            className={`p-3 rounded-xl border text-left transition-all cursor-pointer flex flex-col justify-between gap-1 ${
                              active
                                ? "bg-[var(--cyan)] text-black border-[var(--cyan)] shadow-md font-semibold"
                                : "bg-[var(--bg-surface)] hover:bg-white/10 text-white border-white/5 hover:border-white/15"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1">
                              <span className="font-semibold text-[13px]">{m.title}</span>
                              <span
                                className={`text-[12px] px-2 py-0.5 rounded-full font-semibold whitespace-nowrap ${
                                  active ? "bg-black/20 text-black" : "bg-white/5 text-[var(--text-faint)]"
                                }`}
                              >
                                {m.tag}
                              </span>
                            </div>
                            <p className={`text-[12px] leading-snug ${active ? "text-black/80" : "text-[var(--text-muted)]"}`}>
                              {m.desc}
                            </p>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Target LUFS */}
                  <div className="rounded-xl bg-[var(--bg-surface)] p-4 border border-white/5 shadow-sm space-y-2.5">
                    <div className="flex justify-between items-center text-[12.5px]">
                      <span className="text-[var(--text-secondary)] font-medium">{tr("Целевая громкость:")}</span>
                      <span className="font-mono text-[var(--cyan)] font-bold text-[13px]">
                        {configuringDsp.params.targetLufs ?? -18} LUFS
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-23}
                      max={-14}
                      step={1}
                      value={configuringDsp.params.targetLufs ?? -18}
                      onChange={(e) =>
                        handleUpdateConfiguringParams({
                          targetLufs: parseInt(e.target.value),
                        })
                      }
                      className="w-full ui-range-slider cursor-pointer"
                    />
                    <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none">
                      <button
                        onClick={() => handleUpdateConfiguringParams({ targetLufs: -23 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        <span className="font-mono">-23</span> LUFS (EBU R128)
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ targetLufs: -18 })}
                        className={`transition-colors cursor-pointer font-medium ${
                          (configuringDsp.params.targetLufs ?? -18) === -18 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                        }`}
                      >
                        <span className="font-mono">-18</span> {tr("LUFS (Сбалансировано)")}
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ targetLufs: -14 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        <span className="font-mono">-14</span> {tr("LUFS (Стриминги)")}
                      </button>
                    </div>
                  </div>

                  {/* Preamp */}
                  <div className="rounded-xl bg-[var(--bg-surface)] p-4 border border-white/5 shadow-sm space-y-2.5">
                    <div className="flex justify-between items-center text-[12.5px]">
                      <span className="text-[var(--text-secondary)] font-medium">{tr("Предусиление (Preamp):")}</span>
                      <span className="font-mono text-[var(--cyan)] font-bold text-[13px]">
                        {(configuringDsp.params.preampDb ?? 0) > 0
                          ? `+${configuringDsp.params.preampDb ?? 0}`
                          : `${configuringDsp.params.preampDb ?? 0}`}{" "}
                        dB
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-12}
                      max={12}
                      step={0.5}
                      value={configuringDsp.params.preampDb ?? 0}
                      onChange={(e) =>
                        handleUpdateConfiguringParams({
                          preampDb: parseFloat(e.target.value),
                        })
                      }
                      className="w-full ui-range-slider cursor-pointer"
                    />
                    <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none font-mono">
                      <button
                        onClick={() => handleUpdateConfiguringParams({ preampDb: -12 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        -12 dB
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ preampDb: 0 })}
                        className={`transition-colors cursor-pointer ${
                          (configuringDsp.params.preampDb ?? 0) === 0 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                        }`}
                      >
                        0 dB (Reset)
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ preampDb: 12 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        +12 dB
                      </button>
                    </div>
                  </div>

                  {/* Anti-clipping toggle */}
                  <div className="flex items-center justify-between rounded-xl border border-white/5 bg-[var(--bg-surface)] p-3.5 shadow-sm hover:border-white/10 transition-colors">
                    <div className="flex items-center gap-2.5">
                      <div className="h-8 w-8 rounded-lg bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-400 flex-none">
                        <ShieldIcon className="h-4 w-4" />
                      </div>
                      <div className="space-y-0.5">
                        <div className="text-[12.5px] font-semibold text-white">
                          {tr("Защита от клиппинга (True Peak Guard)")}
                        </div>
                        <div className="text-[12px] text-[var(--text-secondary)]">
                          {tr("Автоматически снижает усиление, если громкость превышает пик 0 dBFS")}
                        </div>
                      </div>
                    </div>
                    <label className="ui-switch flex-none">
                      <input
                        type="checkbox"
                        checked={configuringDsp.params.preventClipping ?? true}
                        onChange={() =>
                          handleUpdateConfiguringParams({
                            preventClipping: !(configuringDsp.params.preventClipping ?? true),
                          })
                        }
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>

                  {/* Auto-scan library toggle */}
                  <div className="flex items-center justify-between rounded-xl border border-white/5 bg-[var(--bg-surface)] p-3.5 shadow-sm hover:border-white/10 transition-colors">
                    <div className="flex items-center gap-2.5">
                      <div className="h-8 w-8 rounded-lg bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400 flex-none">
                        <ZapIcon className="h-4 w-4" />
                      </div>
                      <div className="space-y-0.5">
                        <div className="text-[12.5px] font-semibold text-white">
                          {tr("Автоматическое сканирование медиатеки")}
                        </div>
                        <div className="text-[12px] text-[var(--text-secondary)]">
                          {tr("Фоновый расчет громкости для новых треков при запуске и добавлении файлов. Отключите для 0% нагрузки на диск и процессор.")}
                        </div>
                      </div>
                    </div>
                    <label className="ui-switch flex-none">
                      <input
                        type="checkbox"
                        checked={settings.autoScanReplayGain ?? false}
                        onChange={(e) => {
                          const val = e.target.checked;
                          updateSettings({ autoScanReplayGain: val });
                          system.setAutoScanReplayGain(val).catch(() => {});
                        }}
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                  </div>

                  {/* Library Scanner Status & Actions */}
                  <div className="rounded-xl border border-white/10 bg-[var(--bg-surface)] p-4 space-y-3 shadow-md">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <span className="text-[13px] font-semibold text-white">
                          {tr("Статус сканирования медиатеки")}
                        </span>
                        {rgStatus?.is_scanning ? (
                          <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-cyan-500/15 border border-cyan-500/30 text-[12px] font-semibold text-cyan-300">
                            <span className="h-1.5 w-1.5 rounded-full bg-cyan-400 animate-pulse" />
                            <span>{tr("Сканирование…")}</span>
                          </span>
                        ) : !(settings.autoScanReplayGain ?? false) ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/5 border border-white/10 text-[12px] font-medium text-[var(--text-muted)]">
                            {tr("Авто-скан выключен")}
                          </span>
                        ) : null}
                      </div>
                      <span className="font-mono text-[12.5px] text-[var(--cyan)] font-bold">
                        {rgStatus?.scanned ?? 0} / {rgStatus?.total ?? 0} {tr("треков")}
                      </span>
                    </div>

                    {rgStatus?.is_scanning && (
                      <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs font-mono">
                          <span className="truncate max-w-[280px] text-cyan-300 font-sans font-medium">
                            {rgProgress?.track_title || tr("Анализ аудиофайла...")}
                          </span>
                          <span className="text-[var(--text-muted)] font-mono">
                            {rgProgress
                              ? `${rgProgress.current} / ${rgProgress.total}`
                              : `${rgStatus.scanned} / ${rgStatus.total}`}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-black/40 border border-white/10">
                          <div
                            className="h-full bg-gradient-to-r from-[var(--cyan)] to-emerald-400 rounded-full transition-all duration-200"
                            style={{
                              width: `${Math.min(
                                100,
                                Math.round(
                                  (((rgProgress?.current ?? rgStatus.scanned) /
                                    Math.max(1, rgProgress?.total ?? rgStatus.total))) *
                                    100
                                )
                              )}%`,
                            }}
                          />
                        </div>
                      </div>
                    )}

                    <div className="space-y-2 pt-1">
                      <div className="flex gap-2.5">
                        <button
                          onClick={() => replaygainApi.scanLibrary(false)}
                          disabled={rgStatus?.is_scanning}
                          className="flex-1 flex items-center justify-center gap-2 rounded-xl border border-white/10 bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] py-2.5 text-[12.5px] font-medium text-white hover:text-[var(--cyan)] transition-all shadow-sm cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed select-none"
                          title={tr("Проверить и рассчитать громкость для всех треков, у которых ещё нет маркеров")}
                        >
                          <ZapIcon className="h-4 w-4 text-cyan-400" />
                          <span>{tr("Сканировать новые")}</span>
                        </button>
                        <button
                          onClick={() => replaygainApi.scanLibrary(true)}
                          disabled={rgStatus?.is_scanning}
                          className="flex-1 flex items-center justify-center gap-2 rounded-xl border border-cyan-500/30 bg-cyan-500/15 hover:bg-cyan-500/25 py-2.5 text-[12.5px] font-semibold text-cyan-300 hover:text-white transition-all shadow-sm cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed select-none"
                          title={tr("Принудительно пересчитать LUFS и True Peak для всех файлов библиотеки заново")}
                        >
                          <RefreshIcon className="h-4 w-4" />
                          <span>{tr("Обновить всё")}</span>
                        </button>
                      </div>

                      {rgStatus?.is_scanning && (
                        <button
                          onClick={() => replaygainApi.cancelScan()}
                          className="w-full flex items-center justify-center gap-2 rounded-xl border border-red-500/30 bg-red-500/15 hover:bg-red-500/25 py-2 text-[12px] font-semibold text-red-300 hover:text-white transition-all shadow-sm cursor-pointer"
                        >
                          <StopIcon className="h-3.5 w-3.5" />
                          <span>{tr("Остановить сканирование")}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* 9. Limiters */}
              {configuringDsp.dspType.startsWith("limiter") && (
                <div className="space-y-4">
                  <div className="rounded-xl bg-[var(--bg-surface)] p-3.5 border border-white/5 shadow-sm space-y-2">
                    <div className="flex justify-between items-center text-[12.5px]">
                      <span className="text-[var(--text-secondary)] font-medium">{tr("Порог срабатывания (Threshold):")}</span>
                      <span className="font-mono text-[var(--cyan)] font-bold text-[13px]">
                        {configuringDsp.params.thresholdDb ?? -0.2} dB
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-12.0}
                      max={0.0}
                      step={0.1}
                      value={configuringDsp.params.thresholdDb ?? -0.2}
                      onChange={(e) =>
                        handleUpdateConfiguringParams({
                          thresholdDb: parseFloat(e.target.value),
                        })
                      }
                      className="w-full ui-range-slider cursor-pointer"
                    />
                    <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none">
                      <button
                        onClick={() => handleUpdateConfiguringParams({ thresholdDb: -12.0 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        <span className="font-mono">-12.0</span> {tr("dB (Сжатие)")}
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ thresholdDb: -0.2 })}
                        className={`transition-colors cursor-pointer font-medium ${
                          (configuringDsp.params.thresholdDb ?? -0.2) === -0.2 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                        }`}
                      >
                        <span className="font-mono">-0.2</span> dB (True Peak)
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ thresholdDb: 0.0 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        <span className="font-mono">0.0</span> {tr("dB (Максимум)")}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* 10. Convert mono to stereo */}
              {configuringDsp.dspType === "mono_to_stereo" && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/10 p-3.5 shadow-sm space-y-1">
                    <div className="font-semibold text-cyan-300 text-[12.5px] mb-1">
                      {tr("Моно → Стерео 2.0")}
                    </div>
                    <p className="text-[12px] leading-relaxed text-cyan-100/80">
                      {tr("Дублирует монофонический сигнал в стереопару (L/R) с точным контролем баланса панорамы и возможностью расширения в псевдо-стерео.")}
                    </p>
                  </div>

                  {/* Mode Selector */}
                  <div>
                    <label className="block text-[12px] font-semibold text-[var(--text-secondary)] uppercase tracking-wider mb-1.5">
                      {tr("Режим преобразования")}
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        onClick={() =>
                          handleUpdateConfiguringParams({ mode: "duplicate", width: 0 })
                        }
                        className={`rounded-xl border border-white/5 py-2 text-[12.5px] font-semibold transition-all shadow-sm cursor-pointer ${
                          (configuringDsp.params.width ?? 0) === 0
                            ? "bg-[var(--cyan)] text-black font-bold shadow-sm"
                            : "bg-[var(--bg-surface)] text-[var(--text-dim)] hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        {tr("Дуо-моно (L = R)")}
                      </button>
                      <button
                        onClick={() =>
                          handleUpdateConfiguringParams({
                            mode: "pseudo_stereo",
                            width: (configuringDsp.params.width ?? 0) > 0 ? configuringDsp.params.width : 0.5,
                          })
                        }
                        className={`rounded-xl border border-white/5 py-2 text-[12.5px] font-semibold transition-all shadow-sm cursor-pointer ${
                          (configuringDsp.params.width ?? 0) > 0
                            ? "bg-[var(--cyan)] text-black font-bold shadow-sm"
                            : "bg-[var(--bg-surface)] text-[var(--text-dim)] hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        {tr("Псевдо-стерео (Haas)")}
                      </button>
                    </div>
                  </div>

                  {/* Pan Slider */}
                  <div className="rounded-xl bg-[var(--bg-surface)] p-3.5 border border-white/5 shadow-sm space-y-2">
                    <div className="flex justify-between items-center text-[12.5px]">
                      <span className="text-[var(--text-secondary)] font-medium">{tr("Панорама (Pan):")}</span>
                      <span className="font-mono text-[var(--cyan)] font-bold text-[13px]">
                        {(configuringDsp.params.pan ?? 0) === 0
                          ? tr("По центру")
                          : (configuringDsp.params.pan ?? 0) < 0
                          ? trf("{0}% Влево (L)", Math.round(-(configuringDsp.params.pan ?? 0) * 100))
                          : trf("{0}% Вправо (R)", Math.round((configuringDsp.params.pan ?? 0) * 100))}
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-1.0}
                      max={1.0}
                      step={0.05}
                      value={configuringDsp.params.pan ?? 0}
                      onChange={(e) =>
                        handleUpdateConfiguringParams({
                          pan: parseFloat(e.target.value),
                        })
                      }
                      className="w-full ui-range-slider cursor-pointer"
                    />
                    <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none">
                      <button
                        onClick={() => handleUpdateConfiguringParams({ pan: -1.0 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        <span className="font-mono">100% L</span> {tr("(Левый)")}
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ pan: 0 })}
                        className={`transition-colors cursor-pointer font-medium ${
                          (configuringDsp.params.pan ?? 0) === 0 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                        }`}
                      >
                        {tr("По центру")}
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ pan: 1.0 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        <span className="font-mono">100% R</span> {tr("(Правый)")}
                      </button>
                    </div>
                  </div>

                  {/* Stereo Width (if Haas enabled) */}
                  {(configuringDsp.params.width ?? 0) > 0 && (
                    <div className="rounded-xl bg-[var(--bg-surface)] p-3.5 border border-white/5 shadow-sm space-y-2">
                      <div className="flex justify-between items-center text-[12.5px]">
                        <span className="text-[var(--text-secondary)] font-medium">{tr("Ширина стерео-базы (Width):")}</span>
                        <span className="font-mono text-[var(--cyan)] font-bold text-[13px]">
                          {Math.round((configuringDsp.params.width ?? 0.5) * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.1}
                        max={1.5}
                        step={0.05}
                        value={configuringDsp.params.width ?? 0.5}
                        onChange={(e) =>
                          handleUpdateConfiguringParams({
                            width: parseFloat(e.target.value),
                          })
                        }
                        className="w-full ui-range-slider cursor-pointer"
                      />
                      <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none">
                        <button
                          onClick={() => handleUpdateConfiguringParams({ width: 0.1 })}
                          className="hover:text-white transition-colors cursor-pointer"
                        >
                          <span className="font-mono">10%</span> {tr("(Узкая)")}
                        </button>
                        <button
                          onClick={() => handleUpdateConfiguringParams({ width: 1.0 })}
                          className={`transition-colors cursor-pointer ${
                            (configuringDsp.params.width ?? 0.5) === 1.0 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                          }`}
                        >
                          <span className="font-mono">100%</span> {tr("(Нормальная)")}
                        </button>
                        <button
                          onClick={() => handleUpdateConfiguringParams({ width: 1.5 })}
                          className="hover:text-white transition-colors cursor-pointer"
                        >
                          <span className="font-mono">150%</span> {tr("(Широкая)")}
                        </button>
                      </div>
                    </div>
                  )}

                  {/* Gain Trim Slider */}
                  <div className="rounded-xl bg-[var(--bg-surface)] p-3.5 border border-white/5 shadow-sm space-y-2">
                    <div className="flex justify-between items-center text-[12.5px]">
                      <span className="text-[var(--text-secondary)] font-medium">{tr("Выходной уровень (Gain):")}</span>
                      <span className="font-mono text-[var(--cyan)] font-bold text-[13px]">
                        {(configuringDsp.params.gainDb ?? 0) >= 0 ? "+" : ""}
                        {(configuringDsp.params.gainDb ?? 0).toFixed(1)} dB
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-12.0}
                      max={6.0}
                      step={0.5}
                      value={configuringDsp.params.gainDb ?? 0}
                      onChange={(e) =>
                        handleUpdateConfiguringParams({
                          gainDb: parseFloat(e.target.value),
                        })
                      }
                      className="w-full ui-range-slider cursor-pointer"
                    />
                    <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none font-mono">
                      <button
                        onClick={() => handleUpdateConfiguringParams({ gainDb: -12.0 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        -12.0 dB
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ gainDb: 0.0 })}
                        className={`transition-colors cursor-pointer ${
                          (configuringDsp.params.gainDb ?? 0) === 0 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                        }`}
                      >
                        0.0 dB (Reset)
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ gainDb: 6.0 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        +6.0 dB
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* 11. Downmix channels to mono */}
              {configuringDsp.dspType === "downmix_mono" && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-purple-500/20 bg-purple-500/10 p-3.5 shadow-sm space-y-1">
                    <div className="font-semibold text-purple-300 text-[12.5px] mb-1">
                      {tr("Сведение звуковых каналов в моно")}
                    </div>
                    <p className="text-[12px] leading-relaxed text-purple-100/80">
                      {tr("Объединяет стерео или многоканальный поток в единый моносигнал, подаваемый одновременно на оба динамика.")}
                    </p>
                  </div>

                  {/* Mode Selector */}
                  <div>
                    <label className="block text-[12px] font-semibold text-[var(--text-secondary)] uppercase tracking-wider mb-1.5">
                      {tr("Режим сведения")}
                    </label>
                    <div className="grid grid-cols-2 gap-2">
                      {[
                        { key: "sum", label: tr("L + R (Сумма каналов)") },
                        { key: "left", label: tr("Только левый (L)") },
                        { key: "right", label: tr("Только правый (R)") },
                        { key: "diff", label: tr("L - R (Караоке / Разность)") },
                      ].map((m) => (
                        <button
                          key={m.key}
                          onClick={() =>
                            handleUpdateConfiguringParams({ mode: m.key })
                          }
                          className={`rounded-xl border border-white/5 py-2 text-[12.5px] font-semibold transition-all shadow-sm cursor-pointer ${
                            (configuringDsp.params.mode ?? "sum") === m.key
                              ? "bg-[var(--cyan)] text-black font-bold shadow-sm"
                              : "bg-[var(--bg-surface)] text-[var(--text-dim)] hover:bg-white/10 hover:text-white"
                          }`}
                        >
                          {m.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Sum Gain Slider */}
                  <div className="rounded-xl bg-[var(--bg-surface)] p-3.5 border border-white/5 shadow-sm space-y-2">
                    <div className="flex justify-between items-center text-[12.5px]">
                      <span className="text-[var(--text-secondary)] font-medium">{tr("Ослабление при сложении:")}</span>
                      <span className="font-mono text-[var(--cyan)] font-bold text-[13px]">
                        {(configuringDsp.params.sumGainDb ?? -3.0).toFixed(1)} dB
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-9.0}
                      max={0.0}
                      step={0.5}
                      value={configuringDsp.params.sumGainDb ?? -3.0}
                      onChange={(e) =>
                        handleUpdateConfiguringParams({
                          sumGainDb: parseFloat(e.target.value),
                        })
                      }
                      className="w-full ui-range-slider cursor-pointer"
                    />
                    <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none">
                      <button
                        onClick={() => handleUpdateConfiguringParams({ sumGainDb: -9.0 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        <span className="font-mono">-9.0</span> dB
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ sumGainDb: -3.0 })}
                        className={`transition-colors cursor-pointer font-medium ${
                          (configuringDsp.params.sumGainDb ?? -3.0) === -3.0 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                        }`}
                      >
                        <span className="font-mono">-3.0</span> {tr("dB (Стандарт ITU)")}
                      </button>
                      <button
                        onClick={() => handleUpdateConfiguringParams({ sumGainDb: 0.0 })}
                        className="hover:text-white transition-colors cursor-pointer"
                      >
                        <span className="font-mono">0.0</span> dB
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* VST / VST3 Plugin Configuration */}
              {configuringDsp.dspType.startsWith("vst_") && (
                <div className="space-y-4">
                  <div className="rounded-xl border-0 bg-cyan-950/30 p-5 space-y-3.5 shadow-md">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2.5">
                        <SlidersIcon className="h-5.5 w-5.5 text-cyan-400" />
                        <div>
                          <div className="font-semibold text-white text-[14px]">
                            {configuringDsp.name}
                          </div>
                          <div className="text-[12.5px] text-slate-300 font-mono truncate max-w-md">
                            {configuringDsp.params.dllPath || configuringDsp.params.path || tr("Плагин VST")}
                          </div>
                        </div>
                      </div>
                      <span className="rounded-lg bg-cyan-500/20 text-cyan-300 font-mono text-[12px] px-2.5 py-1 border-0 shadow-sm font-semibold">
                        {inferVstFormat(configuringDsp)} {configuringDsp.params.is64bit === false ? "32-bit" : "64-bit"}
                      </span>
                    </div>

                    {/* Launch Native GUI Button */}
                    <div className="pt-1">
                      <button
                        onClick={() => handleOpenVstGui(configuringDsp)}
                        disabled={vstOpening}
                        className="w-full group flex items-center justify-center gap-2.5 rounded-xl bg-[var(--accent)] hover:brightness-110 h-11 px-5 font-bold text-[#090a14] shadow-lg shadow-black/40 transition-[background-color,box-shadow,opacity] duration-150 active:opacity-90 disabled:opacity-50 cursor-pointer"
                      >
                        <SlidersIcon className="h-4.5 w-4.5 transition-opacity duration-150 group-hover:opacity-80" />
                        <span className="text-[14px]">
                          {vstOpening ? tr("Запуск окна плагина...") : tr("Открыть интерфейс VST (GUI)")}
                        </span>
                      </button>
                      <p className="text-[12.5px] text-slate-300 text-center mt-2 leading-relaxed">
                        {tr("Открывает нативное Win32-окно редактора плагина с живым спектральным анализом и анимацией в реальном времени (60 FPS).")}
                      </p>
                    </div>
                  </div>

                  {/* Settings & State Chunk Persistence */}
                  <div className="rounded-xl border-0 bg-[var(--bg-surface)] p-4.5 space-y-3 shadow-md">
                    <div className="flex items-center justify-between">
                      <label className="text-[12.5px] text-slate-300 uppercase tracking-wider font-semibold">
                        {tr("Состояние и пресет плагина (State Chunk)")}
                      </label>
                      {configuringDsp.params.stateBase64 ? (
                        <span className="flex items-center gap-1.5 text-[12px] text-emerald-400 font-mono bg-emerald-500/10 px-2.5 py-1 rounded border-0 shadow-sm font-semibold">
                          <CheckIcon className="h-3 w-3" />
                          <span>{tr("Сохранено (")}{(configuringDsp.params.stateBase64.length * 0.75 / 1024).toFixed(1)} {tr("КБ)")}</span>
                        </span>
                      ) : (
                        <span className="text-[12px] text-slate-400 font-mono bg-white/5 px-2.5 py-1 rounded">
                          {tr("По умолчанию")}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2.5">
                      <button
                        onClick={() => handleSyncVstState(configuringDsp)}
                        className="flex-1 flex items-center justify-center gap-2 rounded-xl border-0 bg-[var(--bg-well)] hover:bg-[var(--bg-surface-elevated)] hover:text-cyan-300 h-10 px-4 text-[13px] text-white transition-all font-semibold shadow-sm cursor-pointer"
                      >
                        <SaveIcon className="h-4 w-4" />
                        <span>{tr("Синхронизировать / Зафиксировать настройки")}</span>
                      </button>
                      {configuringDsp.params.stateBase64 && (
                        <button
                          onClick={() => handleUpdateConfiguringParams({ stateBase64: undefined })}
                          title={tr("Сбросить сохранённый стейт до настроек по умолчанию плагина")}
                          className="rounded-xl border-0 bg-red-500/15 hover:bg-red-500/25 text-red-300 h-10 px-4 text-[13px] font-semibold transition-colors shadow-sm cursor-pointer"
                        >
                          {tr("Сброс")}
                        </button>
                      )}
                    </div>

                    {vstSaveStatus && (
                      <div className="text-[13px] text-cyan-300 bg-cyan-500/15 border-0 shadow-sm rounded-lg p-2.5 text-center animate-in fade-in">
                        {vstSaveStatus}
                      </div>
                    )}

                    <p className="text-[12px] text-slate-400 leading-relaxed">
                      {tr("При закрытии окна VST точные параметры (кривые, полосы, компрессия) автоматически считываются и сохраняются в цепочке эффектов. При переключении треков или перезапуске приложения они восстанавливаются без сброса.")}
                    </p>
                  </div>

                </div>
              )}

              {/* Pulse processor */}
              {configuringDsp.dspType === "pulse" && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-cyan-500/20 bg-cyan-500/10 p-4 shadow-sm space-y-1.5">
                    <div className="flex items-center gap-2 font-semibold text-cyan-300 text-[13px]">
                      <ActivityIcon className="h-4 w-4 flex-none" />
                      <span>{tr("Динамический саб-бас процессор (Pulse)")}</span>
                    </div>
                    <p className="text-[12.5px] leading-relaxed text-cyan-100/80">
                      {tr("Выделяет и усиливает фронт низкочастотного удара (kick drum / bass drop) на выбранной частоте, добавляя плотности и панча без замутнения нижней середины.")}
                    </p>
                  </div>

                  <div className="grid grid-cols-2 gap-3.5">
                    <div className="rounded-xl bg-[var(--bg-surface)] p-4 border border-white/5 shadow-sm space-y-2">
                      <div className="flex justify-between items-center text-[12.5px]">
                        <span className="text-[var(--text-secondary)] font-medium">{tr("Центральная частота")}</span>
                        <span className="font-mono text-[var(--cyan)] font-bold text-[13px]">
                          {configuringDsp.params.freqHz ?? 60} {tr("Гц")}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={30}
                        max={120}
                        step={5}
                        value={configuringDsp.params.freqHz ?? 60}
                        onChange={(e) =>
                          handleUpdateConfiguringParams({
                            freqHz: parseInt(e.target.value),
                          })
                        }
                        className="w-full ui-range-slider cursor-pointer"
                      />
                      <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none">
                        <button
                          onClick={() => handleUpdateConfiguringParams({ freqHz: 30 })}
                          className="hover:text-white transition-colors cursor-pointer"
                        >
                          <span className="font-mono">30</span> {tr("Гц (Суббас)")}
                        </button>
                        <button
                          onClick={() => handleUpdateConfiguringParams({ freqHz: 60 })}
                          className={`transition-colors cursor-pointer font-medium ${
                            (configuringDsp.params.freqHz ?? 60) === 60 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                          }`}
                        >
                          <span className="font-mono">60</span> {tr("Гц (Панч)")}
                        </button>
                        <button
                          onClick={() => handleUpdateConfiguringParams({ freqHz: 120 })}
                          className="hover:text-white transition-colors cursor-pointer"
                        >
                          <span className="font-mono">120</span> {tr("Гц (Мидбас)")}
                        </button>
                      </div>
                    </div>

                    <div className="rounded-xl bg-[var(--bg-surface)] p-4 border border-white/5 shadow-sm space-y-2">
                      <div className="flex justify-between items-center text-[12.5px]">
                        <span className="text-[var(--text-secondary)] font-medium">{tr("Усиление удара")}</span>
                        <span className="font-mono text-[var(--cyan)] font-bold text-[13px]">
                          +{(configuringDsp.params.boostDb ?? 3.5).toFixed(1)} dB
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.0}
                        max={10.0}
                        step={0.5}
                        value={configuringDsp.params.boostDb ?? 3.5}
                        onChange={(e) =>
                          handleUpdateConfiguringParams({
                            boostDb: parseFloat(e.target.value),
                          })
                        }
                        className="w-full ui-range-slider cursor-pointer"
                      />
                      <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none">
                        <button
                          onClick={() => handleUpdateConfiguringParams({ boostDb: 0.0 })}
                          className="hover:text-white transition-colors cursor-pointer"
                        >
                          <span className="font-mono">0</span> dB
                        </button>
                        <button
                          onClick={() => handleUpdateConfiguringParams({ boostDb: 3.5 })}
                          className={`transition-colors cursor-pointer font-medium ${
                            Math.abs((configuringDsp.params.boostDb ?? 3.5) - 3.5) < 0.1 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                          }`}
                        >
                          <span className="font-mono">+3.5</span> {tr("dB (Оптимум)")}
                        </button>
                        <button
                          onClick={() => handleUpdateConfiguringParams({ boostDb: 10.0 })}
                          className="hover:text-white transition-colors cursor-pointer"
                        >
                          <span className="font-mono">+10</span> dB
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* Generic fallback */}
              {!configuringDsp.dspType.startsWith("resampler") &&
                configuringDsp.dspType !== "equalizer_31" &&
                configuringDsp.dspType !== "equalizer_apo_graphic" &&
                configuringDsp.dspType !== "equalizer_apo_param" &&
                configuringDsp.dspType !== "equalizer_apo_convolution" &&
                configuringDsp.dspType !== "convolver" &&
                configuringDsp.dspType !== "equalizer_18" &&
                configuringDsp.dspType !== "crossfeed_bauer" &&
                configuringDsp.dspType !== "crossfeed_meier" &&
                configuringDsp.dspType !== "pulse" &&
                configuringDsp.dspType !== "replaygain" &&
                configuringDsp.dspType !== "mono_to_stereo" &&
                configuringDsp.dspType !== "downmix_mono" &&
                !configuringDsp.dspType.startsWith("limiter") &&
                !configuringDsp.dspType.startsWith("vst_") && (
                  <div className="py-12 px-6 flex flex-col items-center justify-center text-center space-y-3.5 rounded-2xl bg-[var(--bg-surface)] border border-white/5 my-2">
                    <div className="h-12 w-12 rounded-2xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-[var(--cyan)]">
                      <SlidersIcon className="h-6 w-6" />
                    </div>
                    <div className="space-y-1.5 max-w-md">
                      <h5 className="font-semibold text-white text-[15px]">{tr("Оптимальные параметры по умолчанию")}</h5>
                      <p className="text-[13px] text-[var(--text-secondary)] leading-relaxed">
                        {tr("Данный модуль откалиброван под эталонные студийные стандарты и работает в автоматическом режиме без необходимости ручной подстройки.")}
                      </p>
                    </div>
                  </div>
                )}
        </ModalShell>
      )}

      {/* Save / Edit DSP Profile Dialog */}
      {savePresetModalOpen && (
        <ModalShell
          isOpen={savePresetModalOpen}
          onClose={() => {
            setSavePresetModalOpen(false);
            setEditingProfileId(null);
          }}
          title={editingProfileId ? tr("Параметры профиля DSP") : tr("Новый профиль DSP")}
          subtitle={tr("Профили быстро переключают всю цепочку эффектов или привязывают её к выходу")}
          icon={<SlidersIcon className="h-5 w-5 text-[var(--accent)]" />}
          size="compact"
          footer={
            <div className="flex w-full items-center justify-between gap-2">
              <div>
                {editingProfileId && customPresets.length > 1 && (
                  <button
                    type="button"
                    onClick={() => handleDeleteProfile(editingProfileId)}
                    className="rounded-xl border-0 bg-rose-500/15 px-4 py-2 text-[12.5px] font-bold text-rose-300 hover:bg-rose-500/25 transition-colors cursor-pointer"
                  >
                    {tr("Удалить профиль")}
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2.5">
                <button
                  type="button"
                  onClick={() => {
                    setSavePresetModalOpen(false);
                    setEditingProfileId(null);
                  }}
                  className="rounded-xl border-0 bg-white/5 px-4 py-2 text-[12.5px] font-semibold text-[var(--text-secondary)] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
                >
                  {tr("Отмена")}
                </button>
                <button
                  type="button"
                  onClick={handleSavePreset}
                  disabled={!newPresetName.trim()}
                  className="rounded-xl bg-[var(--accent)] px-5 py-2 text-[13px] font-bold text-[#0b0f19] hover:brightness-110 active:scale-95 disabled:opacity-40 shadow-sm transition-all cursor-pointer"
                >
                  {tr("Сохранить")}
                </button>
              </div>
            </div>
          }
        >
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-[12.5px] font-semibold text-white/85 block">
                {tr("Название профиля")}
              </label>
              <input
                type="text"
                autoFocus
                value={newPresetName}
                onChange={(e) => setNewPresetName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleSavePreset();
                }}
                placeholder={tr("Например: Наушники (AutoEq) или Колонки")}
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg-well)] px-4 py-2.5 text-[13px] text-white placeholder-[var(--text-muted)] outline-none focus:ring-2 focus:ring-[var(--accent)] shadow-inner font-sans"
              />
            </div>

            <div className="space-y-1.5">
              <label className="text-[12.5px] font-semibold text-white/85 block">
                {tr("Авто-переключение при выборе устройства вывода")}
              </label>
              <select
                value={profileTargetDeviceDraft}
                onChange={(e) => setProfileTargetDeviceDraft(e.target.value)}
                className="ui-select w-full h-[38px]"
              >
                <option value="">{tr("ALL (Без привязки — переключение вручную / запасной)")}</option>
                {resolvedOutputDevices.map((dev) => (
                  <option key={dev.id} value={dev.name}>
                    {dev.name} {dev.is_default ? tr("(По умолчанию)") : ""}
                  </option>
                ))}
                {profileTargetDeviceDraft &&
                  !resolvedOutputDevices.some((d) => doesDeviceMatch(d.name, profileTargetDeviceDraft)) && (
                    <option value={profileTargetDeviceDraft}>
                      {profileTargetDeviceDraft} {tr("(Отключено)")}
                    </option>
                  )}
              </select>
              <p className="text-[12px] text-[var(--text-muted)] leading-relaxed">
                {tr("Если выбрать наушники или ЦАП, Wavedrift автоматически переключится на этот профиль при их подключении, а при возврате на другое устройство восстановит общий профиль.")}
              </p>
            </div>
          </div>
        </ModalShell>
      )}

      {/* Portal Popup: Per-Module Output Target (ALL / Specific Output Devices) */}
      {deviceMenuState &&
        (() => {
          const targetItem = activeChain.find((x) => x.id === deviceMenuState.itemId);
          if (!targetItem) return null;
          const selectedTargets = (targetItem.targetDevices ?? []).filter(
            (t) => normalizeDeviceKey(t) !== "all" && normalizeDeviceKey(t).length > 0,
          );
          const isAllSelected = selectedTargets.length === 0;
          const allKnownDevices = [
            ...resolvedOutputDevices.map((d) => ({ name: d.name, isDefault: d.is_default, offline: false })),
            ...selectedTargets
              .filter((t) => !resolvedOutputDevices.some((d) => doesDeviceMatch(d.name, t)))
              .map((t) => ({ name: t, isDefault: false, offline: true })),
          ];

          return createPortal(
            <div
              ref={deviceMenuRef}
              style={{
                position: "fixed",
                left: Math.max(12, deviceMenuState.left),
                ...(deviceMenuState.openUpward
                  ? { bottom: Math.max(12, window.innerHeight - deviceMenuState.top) }
                  : { top: Math.min(deviceMenuState.top, window.innerHeight - 240) }),
                zIndex: 9999,
              }}
              className="w-[290px] max-w-[92vw] rounded-2xl border-0 bg-[var(--bg-surface-elevated)] p-2 shadow-2xl backdrop-blur-xl ring-1 ring-white/10 space-y-1 animate-in fade-in duration-100"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="px-2.5 py-1.5 text-[12px] font-bold uppercase tracking-wider text-white/60">
                {tr("Источник звука для модуля")}
              </div>

              <button
                type="button"
                onClick={() => {
                  handleSetItemTargetDevices(targetItem.id, undefined);
                  setDeviceMenuState(null);
                }}
                className={`w-full flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] border-0 cursor-pointer transition-colors ${
                  isAllSelected
                    ? "bg-[var(--accent)]/20 text-white font-bold"
                    : "bg-transparent text-white/80 hover:bg-white/10"
                }`}
              >
                <span className="flex items-center gap-2 min-w-0">
                  <SpeakerIcon className="h-3.5 w-3.5 text-cyan-300 flex-none" />
                  <span className="truncate">{tr("ALL (Все устройства звука)")}</span>
                </span>
                {isAllSelected && <CheckIcon className="h-3.5 w-3.5 text-[var(--accent)]" />}
              </button>

              <div className="my-1 border-t border-white/8" />

              <div className="max-h-[190px] overflow-y-auto space-y-0.5 pr-0.5">
                {allKnownDevices.map((dev) => {
                  const checked = selectedTargets.some((t) => doesDeviceMatch(t, dev.name));
                  const isCurrent = Boolean(
                    effectiveOutputDevice && doesDeviceMatch(dev.name, effectiveOutputDevice),
                  );
                  return (
                    <button
                      key={dev.name}
                      type="button"
                      onClick={() => {
                        const nextList = checked
                          ? selectedTargets.filter((t) => !doesDeviceMatch(t, dev.name))
                          : [...selectedTargets, dev.name];
                        handleSetItemTargetDevices(
                          targetItem.id,
                          nextList.length > 0 ? nextList : undefined,
                        );
                      }}
                      className={`w-full flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 text-left text-[12.5px] border-0 cursor-pointer transition-colors ${
                        checked
                          ? "bg-emerald-500/18 text-white font-semibold"
                          : "bg-transparent text-white/75 hover:bg-white/10 hover:text-white"
                      }`}
                      title={dev.name}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate">{dev.name}</div>
                        {(isCurrent || dev.offline) && (
                          <div className="text-[12px] text-white/50">
                            {dev.offline ? tr("Отключено сейчас") : tr("Активный выход")}
                          </div>
                        )}
                      </div>
                      <span
                        className={`flex h-4 w-4 flex-none items-center justify-center rounded border transition-colors ${
                          checked
                            ? "border-emerald-400 bg-emerald-400 text-[#0b0f19]"
                            : "border-white/25 bg-transparent"
                        }`}
                      >
                        {checked && <CheckIcon className="h-3 w-3" />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>,
            (typeof document !== "undefined" && (document.fullscreenElement as HTMLElement)) ||
              document.body,
          );
        })()}

      {/* Reaper-style Right-Click Context Menu for Available FX Browser & Active FX Rack */}
      {fxContextMenu &&
        createPortal(
          <div
            ref={fxContextMenuRef}
            style={{
              position: "fixed",
              left: Math.min(Math.max(12, fxContextMenu.x), window.innerWidth - 265),
              top: Math.min(Math.max(12, fxContextMenu.y), window.innerHeight - 250),
              zIndex: 11000,
            }}
            className="w-[255px] rounded-2xl border-0 bg-[var(--bg-surface-elevated)] p-1.5 shadow-2xl backdrop-blur-xl ring-1 ring-white/12 space-y-0.5 text-[12.5px]"
            onClick={(e) => e.stopPropagation()}
          >
            {fxContextMenu.kind === "available" ? (
              <>
                <div className="px-2.5 py-1 text-[12px] font-bold text-white/90 truncate">
                  {tr(fxContextMenu.entry.def.name)}
                </div>
                <div className="my-1 border-t border-white/8" />
                <button
                  type="button"
                  onClick={() => {
                    handleAddDsp(fxContextMenu.entry.def);
                    setFxContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-white hover:bg-cyan-500/20 hover:text-cyan-200 cursor-pointer"
                >
                  <span className="font-bold text-cyan-300 w-4 text-center">+</span>
                  <span>{tr("Добавить в активную цепочку")}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    togglePinCatalogKey(fxContextMenu.entry.key);
                    setFxContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-white hover:bg-white/10 cursor-pointer"
                >
                  <StarIcon className="h-3.5 w-3.5 text-amber-300 flex-none" filled={fxContextMenu.entry.isPinned} />
                  <span>
                    {fxContextMenu.entry.isPinned ? tr("Убрать из избранного") : tr("Закрепить в избранном")}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    toggleHideCatalogKey(fxContextMenu.entry.key);
                    setFxContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-white hover:bg-white/10 cursor-pointer"
                >
                  {fxContextMenu.entry.isHidden ? (
                    <EyeIcon className="h-3.5 w-3.5 text-emerald-300 flex-none" />
                  ) : (
                    <EyeOffIcon className="h-3.5 w-3.5 text-rose-300 flex-none" />
                  )}
                  <span>
                    {fxContextMenu.entry.isHidden ? tr("Показать в списке") : tr("Скрыть из списка")}
                  </span>
                </button>
                {fxContextMenu.entry.def.category === "vst" && (
                  <>
                    <div className="my-1 border-t border-white/8" />
                    <button
                      type="button"
                      onClick={() => {
                        updateCatalogPrefs((prev) => ({
                          ...prev,
                          hideDuplicates: !prev.hideDuplicates,
                        }));
                        setFxContextMenu(null);
                      }}
                      className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-white/85 hover:bg-white/10 cursor-pointer"
                    >
                      <RefreshIcon className="h-3.5 w-3.5 text-cyan-300 flex-none" />
                      <span>
                        {catalogPrefs.hideDuplicates
                          ? tr("Показать все копии VST2/VST3")
                          : tr("Скрыть дубликаты VST2/VST3")}
                      </span>
                    </button>
                    {catalogPrefs.hideDuplicates && (
                      <button
                        type="button"
                        onClick={() => {
                          updateCatalogPrefs((prev) => ({
                            ...prev,
                            preferredFormat: prev.preferredFormat === "VST3" ? "VST2" : "VST3",
                          }));
                          setFxContextMenu(null);
                        }}
                        className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-white/85 hover:bg-white/10 cursor-pointer"
                      >
                        <SlidersIcon className="h-3.5 w-3.5 text-cyan-300 flex-none" />
                        <span>
                          {catalogPrefs.preferredFormat === "VST3"
                            ? tr("Предпочитать VST2 вместо VST3")
                            : tr("Предпочитать VST3 вместо VST2")}
                        </span>
                      </button>
                    )}
                    {typeof fxContextMenu.entry.def.defaultParams?.dllPath === "string" && (
                      <div
                        className="px-2.5 pt-1 pb-0.5 text-[12px] font-mono text-white/50 truncate border-t border-white/8 mt-1"
                        title={fxContextMenu.entry.def.defaultParams.dllPath}
                      >
                        {fxContextMenu.entry.def.defaultParams.dllPath}
                      </div>
                    )}
                  </>
                )}
              </>
            ) : (
              <>
                <div className="px-2.5 py-1 text-[12px] font-bold text-white/90 truncate">
                  #{fxContextMenu.idx + 1} • {tr(fxContextMenu.item.name)}
                </div>
                <div className="my-1 border-t border-white/8" />
                <button
                  type="button"
                  onClick={() => {
                    setConfiguringDsp(fxContextMenu.item);
                    setFxContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-white hover:bg-white/10 cursor-pointer"
                >
                  <SlidersIcon className="h-3.5 w-3.5 text-cyan-300 flex-none" />
                  <span>{tr("Настроить параметры")}</span>
                </button>
                {fxContextMenu.item.dspType.startsWith("vst_") && (
                  <button
                    type="button"
                    onClick={() => {
                      handleOpenVstGui(fxContextMenu.item);
                      setFxContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-cyan-300 hover:bg-cyan-500/15 cursor-pointer"
                  >
                    <SlidersIcon className="h-3.5 w-3.5 flex-none" />
                    <span>{tr("Открыть интерфейс (GUI)")}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    handleToggleDsp(fxContextMenu.item.id);
                    setFxContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-white hover:bg-white/10 cursor-pointer"
                >
                  <CheckIcon className="h-3.5 w-3.5 text-emerald-300 flex-none" />
                  <span>
                    {fxContextMenu.item.enabled ? tr("Выключить (Bypass)") : tr("Включить модуль")}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleDuplicateDsp(fxContextMenu.item, fxContextMenu.idx);
                    setFxContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-white hover:bg-white/10 cursor-pointer"
                >
                  <CopyIcon className="h-3.5 w-3.5 text-white/75 flex-none" />
                  <span>{tr("Дублировать модуль")}</span>
                </button>
                {fxContextMenu.idx > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      handleMoveActiveToBoundary(fxContextMenu.idx, "top");
                      setFxContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-white/85 hover:bg-white/10 cursor-pointer"
                  >
                    <span className="w-3.5 text-center font-mono">↑</span>
                    <span>{tr("В начало цепочки")}</span>
                  </button>
                )}
                {fxContextMenu.idx < activeChain.length - 1 && (
                  <button
                    type="button"
                    onClick={() => {
                      handleMoveActiveToBoundary(fxContextMenu.idx, "bottom");
                      setFxContextMenu(null);
                    }}
                    className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-white/85 hover:bg-white/10 cursor-pointer"
                  >
                    <span className="w-3.5 text-center font-mono">↓</span>
                    <span>{tr("В конец цепочки")}</span>
                  </button>
                )}
                <div className="my-1 border-t border-white/8" />
                <button
                  type="button"
                  onClick={() => {
                    handleRemoveDsp(fxContextMenu.item.id);
                    setFxContextMenu(null);
                  }}
                  className="w-full flex items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-rose-300 hover:bg-rose-500/15 cursor-pointer"
                >
                  <CloseIcon className="h-3.5 w-3.5 flex-none" />
                  <span>{tr("Удалить из цепочки")}</span>
                </button>
              </>
            )}
          </div>,
          (typeof document !== "undefined" && (document.fullscreenElement as HTMLElement)) ||
            document.body,
        )}

      {/* Portal Info Tooltip for Available DSP Items */}
      {descTooltipState &&
        createPortal(
          <div
            role="tooltip"
            style={{
              position: "fixed",
              left: `${descTooltipState.left}px`,
              top: `${descTooltipState.top}px`,
              transform: descTooltipState.openUpward ? "translateY(-100%)" : "none",
              zIndex: 12000,
              maxWidth: "320px",
              pointerEvents: "none",
            }}
            className="rounded-xl bg-[#111524] px-3 py-2.5 shadow-2xl ring-1 ring-white/15"
          >
            <div className="flex items-center justify-between gap-2 mb-1">
              <span className="text-[12.5px] font-bold text-white leading-snug">
                {descTooltipState.title}
              </span>
              <span className="rounded bg-cyan-500/18 px-1.5 py-0.5 text-[12px] font-semibold text-cyan-300 flex-none leading-none">
                {descTooltipState.categoryLabel}
              </span>
            </div>
            <p className="text-[12px] leading-relaxed text-white/80">
              {descTooltipState.desc}
            </p>
          </div>,
          (typeof document !== "undefined" && (document.fullscreenElement as HTMLElement)) ||
            document.body,
        )}

      {/* AutoEq 6000+ Database Modal */}
      <AutoEqModal
        isOpen={autoEqModalOpen}
        onClose={() => setAutoEqModalOpen(false)}
        onApplyParametric={handleApplyAutoEqParametric}
        onApplyGraphic={handleApplyAutoEqGraphic}
        zIndexClass="z-[650]"
      />

      {/* Saved EQ Profiles Manager Modal */}
      <SavedProfilesModal
        isOpen={savedProfilesModalOpen}
        onClose={() => setSavedProfilesModalOpen(false)}
        onApplyProfile={handleApplyCustomProfile}
        currentEqType={
          configuringDsp?.dspType === "equalizer_apo_param"
            ? "parametric"
            : configuringDsp?.dspType === "equalizer_31" || configuringDsp?.dspType === "equalizer_apo_graphic"
            ? "graphic"
            : undefined
        }
        zIndexClass="z-[650]"
      />

      {/* Global Frequency Response (АЧХ) Modal */}
      <GlobalFreqResponseModal
        isOpen={freqResponseModalOpen}
        onClose={() => setFreqResponseModalOpen(false)}
        chain={activeChain}
        activeOutputDevice={effectiveOutputDevice}
      />
    </div>
  );
});

