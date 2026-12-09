import { memo, useMemo, useRef, useState, useEffect, useCallback } from "react";
import type { ParametricBand, ParametricFilterType } from "../lib/dsp";
import {
  analyzeParametricCurveStats,
  calculateCombinedResponse,
  exportEqualizerApoConfig,
} from "../lib/dsp";
import {
  getSavedEqProfiles,
  saveEqProfile,
  readApoFileToProfile,
  getLastSelectedProfileId,
  setLastSelectedProfileId,
  saveApoTextFile,
  type CustomEqProfile,
} from "../lib/eqProfiles";
import { formatError } from "../lib/errors";
import { tr, trf, getIntlLocale, useLanguage } from "../lib/i18n";
import { appDialog } from "../lib/appDialog";
import { CloseIcon, FolderIcon } from "./icons";

interface Props {
  bands: ParametricBand[];
  preamp: number;
  enabled?: boolean;
  onToggleEnabled?: (enabled: boolean) => void;
  autoNormalize?: boolean;
  onAutoNormalizeChange?: (enabled: boolean) => void;
  onBandsChange: (bands: ParametricBand[]) => void;
  onPreampChange: (preamp: number) => void;
  onImportApo?: (text: string) => void;
  onExportApo?: () => void;
  onOpenAutoEq?: () => void;
  onOpenSavedProfiles?: () => void;
}

const BAND_COLORS = [
  "#22d3ee", // cyan
  "#38bdf8", // light blue
  "#818cf8", // indigo
  "#c084fc", // purple
  "#f472b6", // pink
  "#fb7185", // rose
  "#f97316", // orange
  "#facc15", // yellow
  "#4ade80", // green
  "#34d399", // emerald
];

const FILTER_TYPES: { key: ParametricFilterType; label: string }[] = [
  { key: "PK", label: "Peaking (Bell)" },
  { key: "LS", label: "Low Shelf" },
  { key: "HS", label: "High Shelf" },
  { key: "LP", label: "Low Pass" },
  { key: "HP", label: "High Pass" },
  { key: "NO", label: "Notch" },
];

function FilterCurveIcon({ type, className = "h-3 w-3" }: { type: ParametricFilterType; className?: string }) {
  useLanguage();
  switch (type) {
    case "PK":
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M2 13 C 6 13, 6 3, 8 3 C 10 3, 10 13, 14 13" />
        </svg>
      );
    case "LS":
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M2 5 L 6 5 C 9 5, 9 13, 14 13" />
        </svg>
      );
    case "HS":
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M2 13 C 7 13, 7 5, 10 5 L 14 5" />
        </svg>
      );
    case "LP":
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M2 5 L 9 5 C 12 5, 14 13, 14 13" />
        </svg>
      );
    case "HP":
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M2 13 C 2 13, 4 5, 7 5 L 14 5" />
        </svg>
      );
    case "NO":
      return (
        <svg className={className} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
          <path d="M2 4 L 7 4 L 8 13 L 9 4 L 14 4" />
        </svg>
      );
  }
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

function HeadphonesIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3" />
    </svg>
  );
}

const FREQ_GRID = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
const GAIN_GRID = [18, 12, 6, 0, -6, -12, -18];

// Helper: sort bands by frequency ascending
function sortBandsByFreq(bands: ParametricBand[]): ParametricBand[] {
  return [...bands].sort((a, b) => a.freq - b.freq);
}

// Helper: find smart frequency in largest gap
function findSmartNewBandFrequency(bands: ParametricBand[]): number {
  if (bands.length === 0) return 1000;
  if (bands.length === 1) {
    return bands[0].freq > 1000 ? 250 : 4000;
  }
  const sortedFreqs = [...bands.map((b) => b.freq)].sort((a, b) => a - b);
  let maxGap = -1;
  let bestFreq = 1000;

  // Check left edge (20 to first band)
  const leftGap = Math.log10(sortedFreqs[0]) - Math.log10(20);
  if (leftGap > 0.45) {
    maxGap = leftGap;
    bestFreq = Math.round(Math.pow(10, (Math.log10(20) + Math.log10(sortedFreqs[0])) / 2));
  }

  // Check gaps between bands
  for (let i = 0; i < sortedFreqs.length - 1; i++) {
    const gap = Math.log10(sortedFreqs[i + 1]) - Math.log10(sortedFreqs[i]);
    if (gap > maxGap) {
      maxGap = gap;
      bestFreq = Math.round(Math.pow(10, (Math.log10(sortedFreqs[i]) + Math.log10(sortedFreqs[i + 1])) / 2));
    }
  }

  // Check right edge (last band to 20000)
  const rightGap = Math.log10(20000) - Math.log10(sortedFreqs[sortedFreqs.length - 1]);
  if (rightGap > maxGap && rightGap > 0.45) {
    bestFreq = Math.round(Math.pow(10, (Math.log10(sortedFreqs[sortedFreqs.length - 1]) + Math.log10(20000)) / 2));
  }

  return Math.max(20, Math.min(20000, bestFreq));
}

interface MouseScrubPillProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  decimals: number;
  unit?: string;
  logScale?: boolean;
  disabled?: boolean;
  disabledTitle?: string;
  hintTitle?: string;
  onChange: (next: number) => void;
  onCommit?: () => void;
}

/**
 * Pure-mouse interactive numeric capsule: horizontal drag adjusts smoothly,
 * mouse wheel nudges step-by-step, -/+ buttons fine-tune, single click edits text.
 */
function MouseScrubPill({
  label,
  value,
  min,
  max,
  step,
  decimals,
  unit,
  logScale = false,
  disabled = false,
  disabledTitle,
  hintTitle,
  onChange,
  onCommit,
}: MouseScrubPillProps) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const dragStateRef = useRef<{ startX: number; startVal: number; moved: boolean } | null>(null);

  const clampAndRound = useCallback(
    (v: number) => {
      const clamped = Math.max(min, Math.min(max, v));
      const factor = Math.pow(10, decimals);
      return Math.round(clamped * factor) / factor;
    },
    [decimals, max, min],
  );

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || editing || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button")) return;
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    dragStateRef.current = { startX: e.clientX, startVal: value, moved: false };
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const st = dragStateRef.current;
    if (!st || disabled) return;
    const dx = e.clientX - st.startX;
    if (Math.abs(dx) > 3) st.moved = true;
    if (!st.moved) return;
    let next: number;
    if (logScale) {
      next = st.startVal * Math.exp(dx * 0.012);
    } else {
      const sensitivity = step >= 0.5 ? 0.15 : 0.05;
      next = st.startVal + dx * sensitivity;
    }
    onChange(clampAndRound(next));
  };

  const handlePointerUp = () => {
    const st = dragStateRef.current;
    dragStateRef.current = null;
    if (!st || disabled) return;
    if (st.moved) {
      onCommit?.();
    } else {
      setDraft(value.toFixed(decimals));
      setEditing(true);
    }
  };

  const handleWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    if (disabled || editing) return;
    e.preventDefault();
    e.stopPropagation();
    const dir = e.deltaY < 0 ? 1 : -1;
    const next = logScale
      ? value * (dir > 0 ? 1.07 : 0.93)
      : value + dir * step;
    onChange(clampAndRound(next));
    onCommit?.();
  };

  const commitDraft = () => {
    setEditing(false);
    const parsed = parseFloat(draft.replace(",", ".").trim());
    if (Number.isFinite(parsed)) {
      onChange(clampAndRound(parsed));
      onCommit?.();
    }
  };

  return (
    <div
      className={`flex items-center gap-1 rounded-lg border-0 bg-[var(--panel)] px-2 py-1 shadow-inner ${
        disabled ? "opacity-60" : ""
      }`}
      title={disabled ? disabledTitle : hintTitle}
    >
      <span className="text-[12.5px] font-semibold text-slate-300 select-none mr-0.5">{label}</span>
      {!disabled && (
        <button
          type="button"
          onClick={() => {
            const next = logScale ? value * 0.92 : value - step;
            onChange(clampAndRound(next));
            onCommit?.();
          }}
          className="h-5 w-5 rounded bg-white/5 hover:bg-white/15 text-[12px] font-bold text-slate-300 hover:text-white flex items-center justify-center cursor-pointer select-none"
        >
          −
        </button>
      )}
      {editing ? (
        <input
          autoFocus
          type="number"
          min={min}
          max={max}
          step={step}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commitDraft}
          onKeyDown={(e) => {
            if (e.key === "Enter") commitDraft();
            if (e.key === "Escape") setEditing(false);
          }}
          className="w-16 rounded border border-cyan-400 bg-[#07080f] px-1 py-0.5 text-center font-mono text-[12.5px] font-bold text-white outline-none [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
        />
      ) : (
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => { dragStateRef.current = null; }}
          onWheel={handleWheel}
          className={`min-w-[54px] px-1.5 py-0.5 text-center font-mono text-[13px] font-bold text-white tabular-nums rounded hover:bg-white/5 select-none ${
            disabled ? "cursor-not-allowed" : "cursor-ew-resize"
          }`}
        >
          {decimals === 0 ? Math.round(value) : value.toFixed(decimals)}
        </div>
      )}
      {!disabled && (
        <button
          type="button"
          onClick={() => {
            const next = logScale ? value * 1.08 : value + step;
            onChange(clampAndRound(next));
            onCommit?.();
          }}
          className="h-5 w-5 rounded bg-white/5 hover:bg-white/15 text-[12px] font-bold text-slate-300 hover:text-white flex items-center justify-center cursor-pointer select-none"
        >
          +
        </button>
      )}
      {unit && <span className="text-[12px] font-medium text-slate-400 ml-0.5 select-none">{unit}</span>}
    </div>
  );
}

export const ParametricEqCanvas = memo(function ParametricEqCanvas({
  bands,
  preamp,
  enabled,
  onToggleEnabled,
  autoNormalize,
  onAutoNormalizeChange,
  onBandsChange,
  onPreampChange,
  onImportApo,
  onExportApo,
  onOpenAutoEq,
  onOpenSavedProfiles,
}: Props) {
  useLanguage();
  const [selectedBandId, setSelectedBandId] = useState<string | null>(
    bands[0]?.id ?? null,
  );
  const [manualMode, setManualMode] = useState(false);
  const [localAutoNorm, setLocalAutoNorm] = useState(false);
  const [loudnessMatchBefore, setLoudnessMatchBefore] = useState<number | null>(null);
  const [dragNodeId, setDragNodeId] = useState<string | null>(null);
  const rightDragRef = useRef<{
    bandId: string;
    startY: number;
    startQ: number;
    moved: boolean;
  } | null>(null);
  const [hoveredBandId, setHoveredBandId] = useState<string | null>(null);
  const [copiedFeedback, setCopiedFeedback] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [profiles, setProfiles] = useState<CustomEqProfile[]>(() => getSavedEqProfiles());
  const [selectedProfileId, setSelectedProfileId] = useState<string>(() => getLastSelectedProfileId() || "");
  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [canvasSize, setCanvasSize] = useState<{ width: number; height: number }>({
    width: 800,
    height: 192,
  });

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateSize = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 50 && rect.height > 30) {
        setCanvasSize({
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        });
      }
    };
    updateSize();
    const ro = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry && entry.contentRect.width > 50 && entry.contentRect.height > 30) {
        setCanvasSize({
          width: Math.round(entry.contentRect.width),
          height: Math.round(entry.contentRect.height),
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const handleFocus = () => {
      setProfiles(getSavedEqProfiles());
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, []);

  const showActionNotice = (msg: string) => {
    setActionNotice(msg);
    setTimeout(() => setActionNotice(null), 3500);
  };

  const handleProcessFile = async (file: File) => {
    try {
      const profile = await readApoFileToProfile(file);
      if (profile.bands && profile.bands.length > 0) {
        onBandsChange(profile.bands);
        if (profile.preamp !== undefined) {
          onPreampChange(profile.preamp);
        }
        setSelectedProfileId(profile.id);
        setLastSelectedProfileId(profile.id);
        setProfiles(getSavedEqProfiles());
        showActionNotice(trf("Загружен профиль \"{0}\" ({1} полос)", profile.name, profile.bands.length));
      } else if (profile.eqType === "graphic" && profile.graphicBands) {
        showActionNotice(tr("В файле обнаружен GraphicEQ. Используйте его в графическом эквалайзере."));
      } else {
        showActionNotice(tr("Параметры полос фильтров Equalizer APO не найдены в файле."));
      }
    } catch (err) {
      showActionNotice(tr("Ошибка при чтении файла APO: ") + formatError(err));
    }
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      await handleProcessFile(file);
    }
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleSaveCurrentAsProfile = async () => {
    const defaultName = trf("Пресет PEQ {0}", new Date().toLocaleDateString(getIntlLocale()));
    const name = await appDialog.prompt({
      title: tr("Сохранение пресета"),
      message: tr("Введите название пресета для сохранения:"),
      defaultValue: defaultName,
      confirmLabel: tr("Сохранить"),
    });
    if (!name || !name.trim()) return;
    const newProfile = saveEqProfile({
      name: name.trim(),
      eqType: "parametric",
      source: "manual",
      preamp,
      bands,
      notes: trf("Сохранено вручную ({0} полос)", bands.length),
    });
    setSelectedProfileId(newProfile.id);
    setLastSelectedProfileId(newProfile.id);
    setProfiles(getSavedEqProfiles());
    showActionNotice(trf("Профиль \"{0}\" сохранен в список!", newProfile.name));
  };

  const handleSelectProfile = (id: string) => {
    if (!id) return;
    if (id === "__manage__") {
      onOpenSavedProfiles?.();
      return;
    }
    const prof = profiles.find((p) => p.id === id);
    if (prof && prof.bands && prof.bands.length > 0) {
      onBandsChange(prof.bands);
      if (prof.preamp !== undefined) {
        onPreampChange(prof.preamp);
      }
      setSelectedProfileId(prof.id);
      setLastSelectedProfileId(prof.id);
      showActionNotice(trf("Применен профиль: {0}", prof.name));
    }
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (!isDraggingFile) setIsDraggingFile(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFile(false);
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await handleProcessFile(file);
    }
  };

  const selectedBand = useMemo(() => {
    return bands.find((b) => b.id === selectedBandId) ?? bands[0] ?? null;
  }, [bands, selectedBandId]);

  const padLeft = 76;
  const padRight = 24;
  const padTop = 18;
  const padBottom = 30;
  const graphW = Math.max(10, canvasSize.width - padLeft - padRight);
  const graphH = Math.max(10, canvasSize.height - padTop - padBottom);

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

  const xToFreq = useCallback(
    (x: number) => {
      const norm = Math.max(0, Math.min(1, (x - padLeft) / graphW));
      return Math.pow(10, minLog + norm * (maxLog - minLog));
    },
    [minLog, maxLog, padLeft, graphW]
  );

  // Visual Y range extends slightly beyond +/-18 dB so max-gain circles stay strictly inside the plot box
  const minG = -21;
  const maxG = 21;

  const gainToY = useCallback(
    (g: number) => {
      const clamped = Math.max(minG, Math.min(maxG, g));
      const norm = (maxG - clamped) / (maxG - minG);
      return padTop + norm * graphH;
    },
    [minG, maxG, padTop, graphH]
  );

  const yToGain = useCallback(
    (y: number) => {
      const norm = Math.max(0, Math.min(1, (y - padTop) / graphH));
      return maxG - norm * (maxG - minG);
    },
    [minG, maxG, padTop, graphH]
  );

  const zeroY = gainToY(0);

  // Compute curve points across log space (180 sample frequencies)
  const sampleFreqs = useMemo(() => {
    const sampleCount = 180;
    const freqs: number[] = [];
    for (let i = 0; i < sampleCount; i++) {
      const norm = i / (sampleCount - 1);
      freqs.push(Math.pow(10, minLog + norm * (maxLog - minLog)));
    }
    return freqs;
  }, [minLog, maxLog]);

  const curveData = useMemo(() => {
    // 1. Master combined response curve
    const responseDb = calculateCombinedResponse(bands, preamp, sampleFreqs);
    const pts = sampleFreqs.map((f, i) => {
      const x = freqToX(f);
      const y = gainToY(responseDb[i] ?? 0);
      return { x, y };
    });

    const dPath = pts.reduce((acc, pt, i) => {
      return i === 0 ? `M ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}` : `${acc} L ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`;
    }, "");

    const dArea = `${dPath} L ${(padLeft + graphW).toFixed(1)} ${zeroY.toFixed(1)} L ${padLeft.toFixed(1)} ${zeroY.toFixed(1)} Z`;

    // 2. Individual filter curves for each active band
    const individualCurves = bands
      .filter((b) => b.enabled)
      .map((band) => {
        const indivDb = calculateCombinedResponse([band], 0, sampleFreqs);
        const indivPts = sampleFreqs.map((f, i) => ({
          x: freqToX(f),
          y: gainToY(indivDb[i] ?? 0),
        }));
        const d = indivPts.reduce((acc, pt, i) => {
          return i === 0 ? `M ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}` : `${acc} L ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`;
        }, "");
        return { bandId: band.id, d };
      });

    return { dPath, dArea, individualCurves };
  }, [bands, preamp, sampleFreqs, freqToX, gainToY, padLeft, graphW, zeroY]);

  const rafRef = useRef<number | null>(null);
  const pendingBandsRef = useRef<ParametricBand[] | null>(null);

  const effAutoNorm = autoNormalize ?? localAutoNorm;
  const setEffAutoNorm = useCallback(
    (next: boolean) => {
      if (onAutoNormalizeChange) onAutoNormalizeChange(next);
      else setLocalAutoNorm(next);
    },
    [onAutoNormalizeChange],
  );

  const stats = useMemo(
    () => analyzeParametricCurveStats(bands, preamp),
    [bands, preamp],
  );

  const loudnessMatchActive = loudnessMatchBefore !== null;

  useEffect(() => {
    if (!effAutoNorm || loudnessMatchActive) return;
    if (Math.abs(preamp - stats.recommendedPreampDb) > 0.05) {
      onPreampChange(stats.recommendedPreampDb);
    }
  }, [effAutoNorm, loudnessMatchActive, onPreampChange, preamp, stats.recommendedPreampDb]);

  const handleToggleLoudnessMatch = useCallback(() => {
    if (loudnessMatchBefore === null) {
      setLoudnessMatchBefore(preamp);
      if (effAutoNorm) setEffAutoNorm(false);
      onPreampChange(stats.matchedPreampDb);
      showActionNotice(trf("Громкость A/B выровнена ({0}{1} dB)", stats.matchedPreampDb >= 0 ? "+" : "", stats.matchedPreampDb.toFixed(1)));
    } else {
      onPreampChange(loudnessMatchBefore);
      setLoudnessMatchBefore(null);
      showActionNotice(tr("Возвращён исходный Preamp"));
    }
  }, [effAutoNorm, loudnessMatchBefore, onPreampChange, preamp, setEffAutoNorm, stats.matchedPreampDb]);

  // Drag node handler (Left-drag: Fc/Gain, Right-drag: Q factor, Right-click: Toggle band ON/OFF)
  const handlePointerDown = (e: React.PointerEvent, bandId: string) => {
    e.stopPropagation();
    setSelectedBandId(bandId);
    if (!manualMode) return;
    if (e.button === 2) {
      e.preventDefault();
      const targetBand = bands.find((b) => b.id === bandId);
      if (!targetBand) return;
      (e.target as Element).setPointerCapture?.(e.pointerId);
      rightDragRef.current = {
        bandId,
        startY: e.clientY,
        startQ: targetBand.q,
        moved: false,
      };
      return;
    }
    if (e.button !== 0) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    setDragNodeId(bandId);
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    const rDrag = rightDragRef.current;
    if (rDrag) {
      const dy = rDrag.startY - e.clientY;
      if (Math.abs(dy) > 3) rDrag.moved = true;
      if (rDrag.moved) {
        const nextQ = Math.max(
          0.1,
          Math.min(15.0, Math.round(rDrag.startQ * Math.exp(dy * 0.014) * 100) / 100),
        );
        const nextBands = bands.map((b) =>
          b.id === rDrag.bandId ? { ...b, q: nextQ } : b,
        );
        pendingBandsRef.current = nextBands;
        if (rafRef.current === null) {
          rafRef.current = requestAnimationFrame(() => {
            rafRef.current = null;
            if (pendingBandsRef.current) {
              onBandsChange(pendingBandsRef.current);
            }
          });
        }
      }
      return;
    }

    if (!dragNodeId || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const pixelX = e.clientX - rect.left;
    const pixelY = e.clientY - rect.top;

    const newFreq = Math.round(xToFreq(pixelX));
    const newGain = Math.round(yToGain(pixelY) * 10) / 10;

    const nextBands = bands.map((b) => {
      if (b.id !== dragNodeId) return b;
      const isNoGainFilter = b.type === "LP" || b.type === "HP" || b.type === "NO";
      return {
        ...b,
        freq: Math.max(20, Math.min(20000, newFreq)),
        gain: isNoGainFilter ? 0 : Math.max(-18, Math.min(18, newGain)),
      };
    });

    pendingBandsRef.current = nextBands;
    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        if (pendingBandsRef.current) {
          onBandsChange(pendingBandsRef.current);
        }
      });
    }
  };

  const handlePointerUp = () => {
    const rDrag = rightDragRef.current;
    if (rDrag) {
      rightDragRef.current = null;
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (!rDrag.moved) {
        onBandsChange(
          bands.map((b) => (b.id === rDrag.bandId ? { ...b, enabled: !b.enabled } : b)),
        );
      } else if (pendingBandsRef.current) {
        onBandsChange(pendingBandsRef.current);
        pendingBandsRef.current = null;
      }
      return;
    }

    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (pendingBandsRef.current) {
      const sorted = sortBandsByFreq(pendingBandsRef.current);
      onBandsChange(sorted);
      pendingBandsRef.current = null;
    } else {
      onBandsChange(sortBandsByFreq(bands));
    }
    setDragNodeId(null);
  };

  // Wheel adjusts Q factor on node proportionally so low-Q and high-Q both feel smooth
  const handleWheelOnNode = (e: React.WheelEvent, bandId: string) => {
    e.stopPropagation();
    e.preventDefault();
    if (!manualMode) return;
    onBandsChange(
      bands.map((b) => {
        if (b.id !== bandId) return b;
        const factor = e.deltaY < 0 ? 1.1 : 0.9;
        let nextQ = Math.round(b.q * factor * 100) / 100;
        if (Math.abs(nextQ - b.q) < 0.02) {
          nextQ = Math.round((b.q + (e.deltaY < 0 ? 0.05 : -0.05)) * 100) / 100;
        }
        return { ...b, q: Math.max(0.1, Math.min(15.0, nextQ)) };
      }),
    );
  };

  // Double click canvas to add new band
  const handleDoubleClickCanvas = (e: React.MouseEvent) => {
    if (!manualMode || !svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const pixelX = e.clientX - rect.left;
    const pixelY = e.clientY - rect.top;

    const newFreq = Math.round(xToFreq(pixelX));
    const newGain = Math.round(yToGain(pixelY) * 10) / 10;

    const newBand: ParametricBand = {
      id: `band_${Date.now()}`,
      enabled: true,
      type: "PK",
      freq: Math.max(20, Math.min(20000, newFreq)),
      gain: Math.max(-18, Math.min(18, newGain)),
      q: 1.41,
    };
    const next = sortBandsByFreq([...bands, newBand]);
    onBandsChange(next);
    setSelectedBandId(newBand.id);
  };

  const handleAddBand = () => {
    if (!manualMode) {
      showActionNotice(tr("Включите «Ручной режим» для добавления полос"));
      return;
    }
    const smartFreq = findSmartNewBandFrequency(bands);
    const newBand: ParametricBand = {
      id: `band_${Date.now()}`,
      enabled: true,
      type: "PK",
      freq: smartFreq,
      gain: 0.0,
      q: 1.41,
    };
    const next = sortBandsByFreq([...bands, newBand]);
    onBandsChange(next);
    setSelectedBandId(newBand.id);
  };

  const handleDeleteSelectedBand = useCallback(() => {
    if (!selectedBand) return;
    if (!manualMode) {
      showActionNotice(tr("Включите «Ручной режим» для удаления полос"));
      return;
    }
    if (bands.length <= 1) return;
    const deletedIdx = bands.findIndex((b) => b.id === selectedBand.id);
    const next = bands.filter((b) => b.id !== selectedBand.id);
    onBandsChange(next);
    const nextIdx = deletedIdx >= 0 ? Math.min(deletedIdx, next.length - 1) : 0;
    setSelectedBandId(next[nextIdx]?.id ?? null);
  }, [bands, manualMode, onBandsChange, selectedBand]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Delete" || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }
      const activeEl = document.activeElement as HTMLElement | null;
      const targetEl = e.target as HTMLElement | null;
      const isEditingText = (el: HTMLElement | null) =>
        el !== null &&
        ((el instanceof HTMLInputElement &&
          !["range", "checkbox", "radio", "button", "submit", "reset"].includes(el.type)) ||
          el.tagName === "TEXTAREA" ||
          el.tagName === "SELECT" ||
          el.isContentEditable);
      if (isEditingText(activeEl) || isEditingText(targetEl)) {
        return;
      }
      const myDialog = containerRef.current?.closest('[role="dialog"]');
      if (myDialog) {
        const dialogs = document.querySelectorAll('[role="dialog"]');
        if (dialogs.length > 0 && dialogs[dialogs.length - 1] !== myDialog) {
          return;
        }
      }
      e.preventDefault();
      handleDeleteSelectedBand();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleDeleteSelectedBand]);

  const handleResetAllToZero = useCallback(() => {
    onPreampChange(0);
    if (bands.length === 0) {
      onBandsChange([
        {
          id: `band_${Date.now()}`,
          enabled: true,
          type: "PK",
          freq: 1000,
          gain: 0,
          q: 1.41,
        },
      ]);
    } else {
      onBandsChange(
        bands.map((b) => ({
          ...b,
          gain: 0,
          enabled: b.type === "LP" || b.type === "HP" || b.type === "NO" ? false : true,
        })),
      );
    }
    showActionNotice(tr("АЧХ сброшена в 0 dB"));
  }, [bands, onBandsChange, onPreampChange]);

  const handleExportClick = () => {
    onExportApo?.();
    setCopiedFeedback(true);
    setTimeout(() => setCopiedFeedback(false), 2500);
  };

  const handleSaveApoFile = async () => {
    try {
      const apoText = exportEqualizerApoConfig(bands, preamp);
      const savedPath = await saveApoTextFile(apoText, "EqualizerAPO_Parametric.txt");
      if (savedPath) {
        showActionNotice(tr("Конфигурация Equalizer APO сохранена в .txt!"));
      }
    } catch (err) {
      showActionNotice(tr("Ошибка сохранения файла: ") + formatError(err));
    }
  };

  return (
    <div className="flex flex-col space-y-3">
      {/* Top Controls Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/5 pb-2.5">
        <div className="flex items-center gap-2">
          <span className="text-[12px] text-[var(--text-secondary)] font-medium">
            {tr("ЛКМ — частота/гейн • Колёсико / ПКМ-тянуть — Q • Двойной клик — добавить • Del — удалить")}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {/* Preamp */}
          <div
            className="flex items-center gap-2 bg-white/5 border-0 rounded-lg px-2.5 py-1 shadow-sm"
            onWheel={(e) => {
              e.preventDefault();
              if (effAutoNorm) setEffAutoNorm(false);
              if (loudnessMatchActive) setLoudnessMatchBefore(null);
              const next = Math.max(-24, Math.min(18, Math.round((preamp + (e.deltaY < 0 ? 0.5 : -0.5)) * 10) / 10));
              onPreampChange(next);
            }}
            title={tr("Двойной клик по значению — сбросить Preamp в 0 dB")}
          >
            <span className="text-[12.5px] text-[var(--text-faint)]">Preamp:</span>
            <button
              type="button"
              onDoubleClick={() => {
                if (effAutoNorm) setEffAutoNorm(false);
                setLoudnessMatchBefore(null);
                onPreampChange(0);
              }}
              className="font-mono text-[13px] font-semibold text-[var(--cyan)] tabular-nums cursor-pointer"
            >
              {preamp >= 0 ? "+" : ""}
              {preamp.toFixed(1)} dB
            </button>
            <input
              type="range"
              min={-24}
              max={18}
              step={0.1}
              value={Math.max(-24, Math.min(18, preamp))}
              onChange={(e) => {
                if (effAutoNorm) setEffAutoNorm(false);
                if (loudnessMatchActive) setLoudnessMatchBefore(null);
                onPreampChange(parseFloat(e.target.value));
              }}
              className="w-20 accent-[var(--cyan)] cursor-pointer"
            />
          </div>

          {/* Auto-Normalize to -0.1 dBFS */}
          <button
            type="button"
            onClick={() => {
              const next = !effAutoNorm;
              if (next) {
                setLoudnessMatchBefore(null);
                onPreampChange(stats.recommendedPreampDb);
              }
              setEffAutoNorm(next);
            }}
            title={tr("Автоматически снижать Preamp до -0.1 dBFS, если АЧХ пикует выше нуля")}
            className={`rounded-lg border-0 px-2.5 py-1 text-[12px] font-semibold transition-all shadow-sm cursor-pointer ${
              effAutoNorm
                ? "bg-emerald-500/20 text-emerald-300"
                : "bg-white/5 text-[var(--text-muted)] hover:text-white hover:bg-white/10"
            }`}
          >
            {tr("Авто -0.1 dB")}
          </button>

          {/* Loudness Match A/B */}
          <button
            type="button"
            onClick={handleToggleLoudnessMatch}
            title={tr("Подогнать громкость к 0 dB (200 Гц–4 кГц) для честного A/B-сравнения (допускает пики >0 dBFS под защитой лимитера)")}
            className={`rounded-lg border-0 px-2.5 py-1 text-[12px] font-semibold transition-all shadow-sm cursor-pointer ${
              loudnessMatchActive
                ? "bg-violet-500/25 text-violet-200"
                : "bg-white/5 text-[var(--text-muted)] hover:text-white hover:bg-white/10"
            }`}
          >
            {tr("Уровнять A/B")}
          </button>

          {/* Direct A/B Bypass inside EQ */}
          {onToggleEnabled && enabled !== undefined && (
            <button
              type="button"
              onClick={() => onToggleEnabled(!enabled)}
              title={tr("Быстрое переключение A (с эквалайзером) / B (чистый байпас)")}
              className={`rounded-lg border-0 px-2.5 py-1 text-[12px] font-bold transition-all shadow-sm cursor-pointer ${
                enabled
                  ? "bg-cyan-500/20 text-cyan-200 hover:bg-cyan-500/30"
                  : "bg-rose-500/20 text-rose-200 hover:bg-rose-500/30"
              }`}
            >
              {enabled ? tr("A: EQ ВКЛ") : tr("B: Байпас")}
            </button>
          )}

          {/* Manual Mode Toggle */}
          <button
            onClick={() => setManualMode((prev) => !prev)}
            title={
              manualMode
                ? tr("Выключить ручной режим (заблокировать перемещение узлов и изменение параметров)")
                : tr("Включить ручной режим (разблокировать перетаскивание узлов, изменение Q, добавление полос)")
            }
            className={`rounded-lg border-0 px-3 py-1 text-[12.5px] font-semibold flex items-center gap-1.5 transition-all shadow-sm cursor-pointer ${
              manualMode
                ? "bg-amber-500/25 text-amber-300 shadow-md"
                : "bg-white/5 text-[var(--text-muted)] hover:text-white hover:bg-white/10"
            }`}
          >
            {manualMode ? <UnlockIcon className="h-3 w-3" /> : <LockIcon className="h-3 w-3" />}
            <span>{manualMode ? tr("Ручной режим: ВКЛ") : tr("Ручной режим")}</span>
          </button>

          {manualMode && (
            <button
              onClick={handleAddBand}
              title={tr("Добавить новую полосу в наибольший частотный разрыв")}
              className="rounded-lg border-0 bg-cyan-500/15 px-2.5 py-1 text-[12.5px] font-semibold text-cyan-300 hover:bg-cyan-500/25 transition-colors flex items-center gap-1 shadow-sm animate-in fade-in duration-150 cursor-pointer"
            >
              <span>+</span>
              <span>{tr("Полоса")}</span>
            </button>
          )}

          <button
            onClick={handleResetAllToZero}
            title={tr("Сбросить всю АЧХ и Preamp в 0 dB")}
            className="rounded-lg border-0 bg-white/5 px-2.5 py-1 text-[12.5px] font-semibold text-[var(--text-muted)] hover:text-white hover:bg-white/10 transition-colors shadow-sm cursor-pointer"
          >
            {tr("Сброс 0 dB")}
          </button>

          {/* Hidden File Picker */}
          <input
            type="file"
            ref={fileInputRef}
            accept=".txt,.csv"
            className="hidden"
            onChange={handleFileInputChange}
          />

          <button
            onClick={() => fileInputRef.current?.click()}
            title={tr("Выбрать и загрузить локальный файл Equalizer APO (.txt, .csv, ParametricEQ.txt)")}
            className="rounded-lg border-0 bg-cyan-500/15 px-2.5 py-1 text-[12.5px] font-medium text-cyan-300 hover:bg-cyan-500/25 transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
          >
            <FolderIcon className="h-3.5 w-3.5" />
            <span>{tr("Файл .txt")}</span>
          </button>

          {/* Quick Profile Dropdown */}
          <select
            value={selectedProfileId}
            onChange={(e) => handleSelectProfile(e.target.value)}
            className="max-w-[175px] truncate rounded-lg border-0 bg-[var(--panel-2)] px-2.5 py-1 text-[12.5px] text-white outline-none focus:ring-1 focus:ring-[var(--cyan)] shadow-sm cursor-pointer"
            title={tr("Быстрый выбор из сохраненных профилей")}
          >
            <option value="">{tr("-- Профиль (")}{profiles.filter((p) => p.eqType === "parametric").length}) --</option>
            {profiles
              .filter((p) => p.eqType === "parametric")
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.source === "preset" ? tr("[Пресет] ") : p.source === "autoeq" ? "[AutoEq] " : ""}
                  {p.name}
                </option>
              ))}
            <option value="__manage__">{tr("Все профили...")}</option>
          </select>

          {onOpenSavedProfiles && (
            <button
              onClick={onOpenSavedProfiles}
              title={tr("Открыть список и менеджер всех сохраненных профилей наушников")}
              className="rounded-lg border-0 bg-white/5 px-2.5 py-1 text-[12.5px] text-white hover:bg-white/10 transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              <CopyIcon className="h-3.5 w-3.5" />
              <span>{tr("Мои профили")}</span>
            </button>
          )}

          <button
            onClick={handleSaveCurrentAsProfile}
            title={tr("Сохранить текущую кривую и параметры в список ваших профилей")}
            className="rounded-lg border-0 bg-white/5 px-2.5 py-1 text-[12.5px] text-white hover:bg-white/10 transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
          >
            <SaveIcon className="h-3.5 w-3.5" />
            <span>{tr("Сохранить")}</span>
          </button>

          {onOpenAutoEq && (
            <button
              onClick={onOpenAutoEq}
              title={tr("Открыть базу профилей AutoEq (6000+ моделей наушников с замерами Oratory1990, Crinacle и др.)")}
              className="rounded-lg border-0 bg-cyan-500/15 px-2.5 py-1 text-[12.5px] font-semibold text-cyan-300 hover:bg-cyan-500/25 transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              <HeadphonesIcon className="h-3.5 w-3.5" />
              <span>AutoEq</span>
            </button>
          )}

          {onImportApo && (
            <button
              onClick={async () => {
                const text = await appDialog.prompt({
                  title: tr("Импорт Equalizer APO"),
                  message: tr("Вставьте текст конфигурации Equalizer APO (Preamp: ... / Filter: ...):"),
                  placeholder: "Preamp: -6 dB\nFilter 1: ON PK Fc 100 Hz Gain -3 dB Q 1.4",
                  multiline: true,
                  rows: 6,
                  monospace: true,
                  confirmLabel: tr("Импортировать"),
                });
                if (text && text.trim()) {
                  onImportApo(text);
                }
              }}
              title={tr("Импортировать параметры фильтрации из вставленного текста Equalizer APO")}
              className="rounded-lg border-0 bg-white/5 px-2.5 py-1 text-[12.5px] text-[var(--text-muted)] hover:bg-white/10 hover:text-white transition-colors shadow-sm cursor-pointer"
            >
              {tr("Текст")}
            </button>
          )}

          {onExportApo && (
            <button
              onClick={handleExportClick}
              title={tr("Скопировать конфигурацию в формате Equalizer APO (config.txt)")}
              className="rounded-lg border-0 bg-white/5 px-2.5 py-1 text-[12.5px] text-[var(--text-muted)] hover:bg-white/10 hover:text-white transition-colors shadow-sm cursor-pointer"
            >
              {copiedFeedback ? tr("Скопировано!") : tr("Копировать")}
            </button>
          )}

          <button
            type="button"
            onClick={handleSaveApoFile}
            title={tr("Экспортировать полноценный конфигурационный .txt файл для Equalizer APO")}
            className="rounded-lg border-0 bg-white/5 px-2.5 py-1 text-[12.5px] text-[var(--text-muted)] hover:bg-white/10 hover:text-white transition-colors shadow-sm cursor-pointer"
          >
            {tr("Экспорт .txt")}
          </button>
        </div>
      </div>

      {/* SVG Interactive Canvas with Drag & Drop */}
      <div
        ref={containerRef}
        className="relative h-48 w-full select-none overflow-hidden rounded-xl border-0 bg-[#07080f] shadow-inner"
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onPointerLeave={handlePointerUp}
        onDragOver={handleDragOver}
        onDragEnter={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {/* Action Notice Toast */}
        {actionNotice && (
          <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-40 rounded-full bg-cyan-500/90 text-black px-4 py-1 text-xs font-semibold shadow-lg backdrop-blur-md animate-in fade-in zoom-in-95 duration-150">
            {actionNotice}
          </div>
        )}

        {/* Drag & Drop Visual Overlay */}
        {isDraggingFile && (
          <div className="pointer-events-none absolute inset-0 z-30 flex flex-col items-center justify-center bg-[#051525]/90 border-2 border-dashed border-cyan-400 rounded-xl backdrop-blur-sm animate-in fade-in duration-100">
            <FolderIcon className="h-8 w-8 text-cyan-300 mb-1" />
            <span className="text-sm font-bold text-cyan-200">{tr("Отпустите файл Equalizer APO здесь")}</span>
            <span className="text-xs text-cyan-300/80 mt-0.5">{tr("Поддерживаются .txt, .csv (ParametricEQ.txt, config.txt)")}</span>
          </div>
        )}

        {/* Peak / Digital Clipping & Loudness HUD Badge */}
        <div
          className={`pointer-events-none absolute top-3 left-[82px] z-20 flex items-center gap-2 rounded-xl border px-3 py-1.5 text-[12px] backdrop-blur-md shadow-xl tabular-nums ${
            stats.clippingDb > 0.05
              ? "border-rose-400/40 bg-rose-950/85 text-rose-200"
              : "border-white/15 bg-[#070b16]/90 text-slate-200"
          }`}
        >
          {stats.clippingDb > 0.05 ? (
            <span className="font-mono font-bold text-rose-300">
              {tr("Клиппинг:")} +{stats.clippingDb.toFixed(1)} dB
            </span>
          ) : (
            <span className="font-mono font-semibold text-emerald-300">
              {tr("Пик:")} {stats.effectivePeakDb >= 0 ? "+" : ""}
              {stats.effectivePeakDb.toFixed(1)} dB
            </span>
          )}
          <span className="text-white/30">•</span>
          <span className="font-mono text-slate-300">
            {tr("Громк.:")} {stats.loudnessOffsetDb >= 0 ? "+" : ""}
            {stats.loudnessOffsetDb.toFixed(1)} dB
          </span>
          {enabled === false && (
            <span className="rounded bg-rose-500/30 px-1.5 py-0.5 text-[12px] font-bold text-rose-200">
              {tr("БАЙПАС")}
            </span>
          )}
        </div>

        {/* Active band info badge on hover or selection */}
        {(() => {
          const activeBand = bands.find((b) => b.id === (dragNodeId || hoveredBandId)) || selectedBand;
          if (!activeBand) return null;
          const activeIdx = bands.findIndex((b) => b.id === activeBand.id);
          const color = BAND_COLORS[activeIdx % BAND_COLORS.length];
          return (
            <div className="pointer-events-none absolute top-3 right-3.5 z-20 flex items-center gap-2.5 rounded-xl border border-white/20 bg-[#070b16]/95 px-3.5 py-1.5 text-[13px] backdrop-blur-md shadow-2xl">
              <span className="inline-block h-2.5 w-2.5 rounded-full shadow-sm" style={{ backgroundColor: color }} />
              <span className="font-bold text-white tracking-wide">{tr("Полоса")} {activeIdx + 1}</span>
              <span className="rounded bg-white/15 px-2 py-0.5 text-[12px] font-bold text-white uppercase tracking-wider">{activeBand.type}</span>
              <span className="text-slate-400 font-medium">Fc:</span>
              <span className="font-mono font-bold text-cyan-300 tabular-nums">{activeBand.freq >= 1000 ? `${(activeBand.freq / 1000).toFixed(1)}k` : activeBand.freq} {tr("Гц")}</span>
              <span className="text-slate-400 font-medium">Gain:</span>
              <span className="font-mono font-bold text-emerald-400 tabular-nums">{activeBand.gain >= 0 ? `+${activeBand.gain.toFixed(1)}` : activeBand.gain.toFixed(1)} {tr("дБ")}</span>
              <span className="text-slate-400 font-medium">Q:</span>
              <span className="font-mono font-bold text-amber-300 tabular-nums">{activeBand.q.toFixed(2)}</span>
            </div>
          );
        })()}

        <svg
          ref={svgRef}
          viewBox={`0 0 ${canvasSize.width} ${canvasSize.height}`}
          className={`h-full w-full block ${manualMode ? "cursor-crosshair" : "cursor-default"}`}
          onDoubleClick={handleDoubleClickCanvas}
        >
          <defs>
            <linearGradient id="eqCurveGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--cyan)" stopOpacity="0.35" />
              <stop offset="50%" stopColor="var(--cyan)" stopOpacity="0.08" />
              <stop offset="100%" stopColor="transparent" stopOpacity="0" />
            </linearGradient>
            <clipPath id="eqPlotClip">
              <rect x={padLeft} y={padTop} width={graphW} height={graphH} rx="4" />
            </clipPath>
          </defs>

          {/* Subtle plot frame */}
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

          {/* Background Grid Lines - Frequency (Vertical) */}
          {FREQ_GRID.map((f) => {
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
                  y={canvasSize.height - 8}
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

          {/* Background Grid Lines - Gain (Horizontal) */}
          {GAIN_GRID.map((g) => {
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
                  x={padLeft - 18}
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
          <g clipPath="url(#eqPlotClip)">
            <path d={curveData.dArea} fill="url(#eqCurveGradient)" />

            {/* Individual filter response curves */}
            {curveData.individualCurves.map((ic) => {
              const bIdx = bands.findIndex((b) => b.id === ic.bandId);
              const color = BAND_COLORS[bIdx % BAND_COLORS.length];
              const isSelected = selectedBand?.id === ic.bandId;
              const isHovered = hoveredBandId === ic.bandId;
              return (
                <path
                  key={`indiv_${ic.bandId}`}
                  d={ic.d}
                  fill="none"
                  stroke={color}
                  strokeWidth={isSelected ? "1.5" : "1"}
                  strokeOpacity={isSelected ? 0.75 : isHovered ? 0.55 : 0.25}
                  strokeDasharray={isSelected ? undefined : "3 3"}
                  pointerEvents="none"
                />
              );
            })}

            {/* Master Curve Path Line */}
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

          {/* Filter Band Draggable Nodes */}
          {bands.map((band, idx) => {
            const x = freqToX(band.freq);
            const nodeGain =
              band.type === "LP" || band.type === "HP" || band.type === "NO"
                ? 0
                : Math.max(-18, Math.min(18, band.gain));
            const y = gainToY(nodeGain);
            const isSelected = selectedBand?.id === band.id;
            const isHovered = hoveredBandId === band.id;
            const color = BAND_COLORS[idx % BAND_COLORS.length];

            return (
              <g
                key={band.id}
                onPointerDown={(e) => handlePointerDown(e, band.id)}
                onContextMenu={(e) => e.preventDefault()}
                onWheel={(e) => handleWheelOnNode(e, band.id)}
                onPointerEnter={() => setHoveredBandId(band.id)}
                onPointerLeave={() => {
                  setHoveredBandId((cur) => (cur === band.id ? null : cur));
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation();
                  setSelectedBandId(band.id);
                }}
                className="cursor-pointer"
              >
                {/* Transparent stationary hit-target to prevent any hover boundary oscillation */}
                <circle
                  cx={x}
                  cy={y}
                  r="18"
                  fill="transparent"
                  pointerEvents="all"
                  cursor={!manualMode ? "pointer" : dragNodeId === band.id ? "grabbing" : "grab"}
                />

                {/* Stationary outer focus ring if selected */}
                {isSelected && (
                  <circle
                    cx={x}
                    cy={y}
                    r="14"
                    fill="none"
                    stroke={color}
                    strokeWidth="1.5"
                    strokeDasharray="3 3"
                    opacity="0.9"
                    pointerEvents="none"
                  />
                )}

                {/* Soft halo glow on hover or selected */}
                {(isHovered || isSelected) && (
                  <circle
                    cx={x}
                    cy={y}
                    r={isSelected ? "18" : "15"}
                    fill={color}
                    opacity={isSelected ? "0.25" : "0.15"}
                    pointerEvents="none"
                  />
                )}

                {/* Node center point */}
                <circle
                  cx={x}
                  cy={y}
                  r={isSelected ? "9.5" : isHovered ? "8.5" : "7.5"}
                  fill={band.enabled ? color : "#4b5563"}
                  stroke="#07080f"
                  strokeWidth="1.2"
                  pointerEvents="none"
                />

                {/* Band index number (1-based, sorted from left to right) */}
                <text
                  x={x}
                  y={y + 3.5}
                  fill="#000"
                  fontSize="9.5"
                  fontWeight="bold"
                  textAnchor="middle"
                  fontFamily="monospace"
                  pointerEvents="none"
                >
                  {idx + 1}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {/* Selected Band Inspector Controls */}
      {selectedBand && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border-0 bg-[var(--panel-3)] p-3.5 shadow-md">
          {/* Band selector pills */}
          <div className="flex items-center gap-1.5">
            <span className="text-[13px] font-semibold text-white mr-1.5">{tr("Полоса:")}</span>
            {bands.map((b, idx) => {
              const isCur = b.id === selectedBand.id;
              const color = BAND_COLORS[idx % BAND_COLORS.length];
              return (
                <button
                  key={b.id}
                  onClick={() => setSelectedBandId(b.id)}
                  onMouseEnter={() => setHoveredBandId(b.id)}
                  onMouseLeave={() => setHoveredBandId((cur) => (cur === b.id ? null : cur))}
                  title={trf("Полоса {0}: {1} Гц, {2} dB (Q={3})", idx + 1, b.freq >= 1000 ? `${(b.freq / 1000).toFixed(1)}k` : b.freq, b.gain >= 0 ? `+${b.gain}` : b.gain, b.q)}
                  style={{ borderColor: isCur ? color : undefined }}
                  className={`flex h-7.5 w-7.5 items-center justify-center rounded-lg border-0 font-mono text-[12.5px] font-bold transition-all tabular-nums cursor-pointer ${
                    isCur
                      ? "bg-white text-black shadow-md scale-105"
                      : "bg-white/5 text-[var(--text-muted)] hover:text-white hover:bg-white/10"
                  }`}
                >
                  {idx + 1}
                </button>
              );
            })}
            {!manualMode && (
              <span className="ml-2 text-[12px] text-amber-400 font-semibold flex items-center gap-1 bg-amber-500/15 border-0 px-2 py-0.5 rounded-lg shadow-sm">
                <LockIcon className="h-2.5 w-2.5" />
                <span>{tr("Только просмотр")}</span>
              </span>
            )}
          </div>

          {/* Filter Type Pills */}
          <div className={`flex items-center gap-1 bg-[var(--panel)] p-0.5 rounded-lg border-0 shadow-sm ${!manualMode ? "opacity-60" : ""}`}>
            {FILTER_TYPES.map((t) => (
              <button
                key={t.key}
                disabled={!manualMode}
                onClick={() =>
                  manualMode &&
                  onBandsChange(
                    bands.map((b) =>
                      b.id === selectedBand.id ? { ...b, type: t.key } : b,
                    ),
                  )
                }
                title={!manualMode ? tr("Включите ручной режим для смены типа фильтра") : t.label}
                className={`flex items-center gap-1.5 rounded px-2 py-1 text-xs transition-colors ${
                  !manualMode ? "cursor-not-allowed" : ""
                } ${
                  selectedBand.type === t.key
                    ? "bg-[var(--cyan)] font-semibold text-black"
                    : "text-[var(--text-dim)] hover:text-white"
                }`}
              >
                <FilterCurveIcon type={t.key} />
                <span className="text-[12px] font-semibold">{t.key}</span>
              </button>
            ))}
          </div>

          {/* Mouse-draggable scrubber pills: Frequency, Gain, Q */}
          <div className="flex flex-wrap items-center gap-2">
            <MouseScrubPill
              label="Fc:"
              value={selectedBand.freq}
              min={20}
              max={20000}
              step={10}
              decimals={0}
              unit={tr("Гц")}
              logScale={true}
              disabled={!manualMode}
              disabledTitle={tr("Включите ручной режим для изменения частоты")}
              hintTitle={tr("Тяните мышкой влево/вправо или крутите колёсико (клик — ввод)")}
              onChange={(nextFreq) =>
                onBandsChange(
                  bands.map((b) =>
                    b.id === selectedBand.id ? { ...b, freq: nextFreq } : b,
                  ),
                )
              }
              onCommit={() => onBandsChange(sortBandsByFreq(bands))}
            />

            {selectedBand.type !== "LP" && selectedBand.type !== "HP" && selectedBand.type !== "NO" && (
              <MouseScrubPill
                label="Gain:"
                value={selectedBand.gain}
                min={-18}
                max={18}
                step={0.1}
                decimals={1}
                unit="dB"
                disabled={!manualMode}
                disabledTitle={tr("Включите ручной режим для изменения усиления")}
                hintTitle={tr("Тяните мышкой влево/вправо или крутите колёсико (клик — ввод)")}
                onChange={(nextGain) =>
                  onBandsChange(
                    bands.map((b) =>
                      b.id === selectedBand.id ? { ...b, gain: nextGain } : b,
                    ),
                  )
                }
              />
            )}

            <MouseScrubPill
              label="Q:"
              value={selectedBand.q}
              min={0.1}
              max={15}
              step={0.05}
              decimals={2}
              logScale={true}
              disabled={!manualMode}
              disabledTitle={tr("Включите ручной режим для изменения Q")}
              hintTitle={tr("Тяните мышкой влево/вправо или крутите колёсико (также ПКМ-тянуть на точке графика)")}
              onChange={(nextQ) =>
                onBandsChange(
                  bands.map((b) =>
                    b.id === selectedBand.id ? { ...b, q: nextQ } : b,
                  ),
                )
              }
            />

            {/* Power Toggle */}
            <button
              disabled={!manualMode}
              onClick={() =>
                manualMode &&
                onBandsChange(
                  bands.map((b) =>
                    b.id === selectedBand.id ? { ...b, enabled: !b.enabled } : b,
                  ),
                )
              }
              title={
                !manualMode
                  ? tr("Включите ручной режим для изменения")
                  : selectedBand.enabled
                  ? tr("Отключить полосу")
                  : tr("Включить полосу")
              }
              className={`rounded px-2.5 py-0.5 text-xs font-semibold ${
                !manualMode ? "cursor-not-allowed opacity-60" : ""
              } ${
                selectedBand.enabled
                  ? "bg-emerald-500/20 text-emerald-300 border-0 shadow-sm"
                  : "bg-white/5 text-[var(--text-faint)] border-0"
              }`}
            >
              {selectedBand.enabled ? tr("ВКЛ") : tr("ОФФ")}
            </button>

            {/* Delete Band */}
            {manualMode && bands.length > 1 && (
              <button
                onClick={handleDeleteSelectedBand}
                title={tr("Удалить эту полосу (Delete)")}
                className="rounded p-1 text-[var(--text-faint)] hover:bg-red-500/20 hover:text-red-400"
              >
                <CloseIcon className="h-3 w-3" />
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
