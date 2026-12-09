import { memo, useMemo, useState, useRef, useEffect, useCallback } from "react";
import type { DspItemConfig } from "../lib/dsp";
import {
  calculateTotalChainResponse,
  generateLogFrequencies,
  isDspItemRoutedToDevice,
  type TotalChainResponse,
} from "../lib/dsp";
import { vstApi } from "../api";
import { tr, trf, useLanguage } from "../lib/i18n";
import { CheckIcon } from "./icons";
import { ModalShell } from "./ModalShell";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  chain: DspItemConfig[];
  sampleRate?: number;
  activeOutputDevice?: string | null;
}

const FREQ_TICKS = [20, 30, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];

function formatFreqLabel(f: number): string {
  if (f >= 1000) {
    const k = f / 1000;
    return Number.isInteger(k) ? `${k}k` : `${k.toFixed(1)}k`;
  }
  return `${Math.round(f)}`;
}

function ChartIcon({ className = "h-5 w-5" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
    </svg>
  );
}

function RefreshIcon({ className = "h-3 w-3" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21.5 2v6h-6M21.34 15.57a10 10 0 1 1-.57-8.38l5.67-5.67" />
    </svg>
  );
}

function InfoIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="16" x2="12" y2="12" />
      <line x1="12" y1="8" x2="12.01" y2="8" />
    </svg>
  );
}

export const GlobalFreqResponseModal = memo(function GlobalFreqResponseModal({
  isOpen,
  onClose,
  chain,
  sampleRate = 48000,
  activeOutputDevice = null,
}: Props) {
  useLanguage();
  const [showIndividualCurves, setShowIndividualCurves] = useState(true);
  const [hiddenStageIds, setHiddenStageIds] = useState<Set<string>>(new Set());
  const [gainRangeDb, setGainRangeDb] = useState<18 | 24 | 36>(24);
  const [hoverXPercent, setHoverXPercent] = useState<number | null>(null);
  const [vstCurves, setVstCurves] = useState<Record<string, number[]>>({});
  const [measuringVstIds, setMeasuringVstIds] = useState<Set<string>>(new Set());
  const [vstError, setVstError] = useState<string | null>(null);

  const svgRef = useRef<SVGSVGElement | null>(null);

  // 240 frequency points for smooth, high-fidelity curve rendering
  const frequencies = useMemo(() => generateLogFrequencies(240, 20, 20000), []);

  const minLogF = Math.log10(20);
  const maxLogF = Math.log10(20000);

  // SVG viewBox coordinates: X is 0 .. 1000
  const freqToX = useCallback(
    (f: number): number => {
      const safeF = Number.isFinite(f) && f > 0 ? f : 20;
      const cur = Math.log10(Math.max(20, Math.min(20000, safeF)));
      return ((cur - minLogF) / (maxLogF - minLogF)) * 1000;
    },
    [minLogF, maxLogF]
  );

  // Percentage (0 .. 100) for HTML label positioning
  const freqToXPercent = useCallback(
    (f: number): number => {
      const safeF = Number.isFinite(f) && f > 0 ? f : 20;
      const cur = Math.log10(Math.max(20, Math.min(20000, safeF)));
      return ((cur - minLogF) / (maxLogF - minLogF)) * 100;
    },
    [minLogF, maxLogF]
  );

  const xPercentToFreq = useCallback(
    (xPercent: number): number => {
      const norm = Math.max(0, Math.min(1, xPercent / 100));
      return Math.pow(10, minLogF + norm * (maxLogF - minLogF));
    },
    [minLogF, maxLogF]
  );

  // SVG viewBox coordinates: Y is 0 .. 500 (0 dB is at 250)
  const gainToY = useCallback(
    (g: number): number => {
      const safeG = Number.isFinite(g) ? g : 0;
      const clamped = Math.max(-gainRangeDb, Math.min(gainRangeDb, safeG));
      return 250 - (clamped / gainRangeDb) * 250;
    },
    [gainRangeDb]
  );

  // Percentage (0 .. 100) for HTML dB labels
  const gainToYPercent = useCallback(
    (g: number): number => {
      const safeG = Number.isFinite(g) ? g : 0;
      const clamped = Math.max(-gainRangeDb, Math.min(gainRangeDb, safeG));
      return 50 - (clamped / gainRangeDb) * 50;
    },
    [gainRangeDb]
  );

  const routedChain = useMemo(
    () => chain.filter((item) => isDspItemRoutedToDevice(item, activeOutputDevice)),
    [chain, activeOutputDevice]
  );

  const excludedByDeviceCount = useMemo(
    () => chain.filter((item) => item.enabled && !isDspItemRoutedToDevice(item, activeOutputDevice)).length,
    [chain, activeOutputDevice]
  );

  // Calculate master response and per-stage curves for the currently routed output device
  const responseData: TotalChainResponse = useMemo(() => {
    return calculateTotalChainResponse(routedChain, frequencies, sampleRate, vstCurves);
  }, [routedChain, frequencies, sampleRate, vstCurves]);

  const autoMeasuredRef = useRef<Set<string>>(new Set());

  // Measure VST via impulse response test
  const handleMeasureVst = useCallback(
    async (stageId: string) => {
      setMeasuringVstIds((prev) => new Set(prev).add(stageId));
      setVstError(null);
      try {
        const gains = await vstApi.measureFrequencyResponse(stageId, frequencies, sampleRate);
        if (Array.isArray(gains) && gains.length > 0) {
          setVstCurves((prev) => ({ ...prev, [stageId]: gains }));
        } else {
          setVstError(tr("VST плагин не вернул амплитудно-частотную характеристику"));
        }
      } catch (err) {
        setVstError(trf("Ошибка замера VST: {0}", String(err)));
      } finally {
        setMeasuringVstIds((prev) => {
          const next = new Set(prev);
          next.delete(stageId);
          return next;
        });
      }
    },
    [frequencies, sampleRate]
  );

  // Auto-measure active VSTs once per modal session when not already measured
  useEffect(() => {
    if (!isOpen) {
      autoMeasuredRef.current.clear();
      return;
    }
    for (const item of routedChain) {
      if (
        item.enabled &&
        item.dspType.startsWith("vst_") &&
        !vstCurves[item.id] &&
        !autoMeasuredRef.current.has(item.id)
      ) {
        autoMeasuredRef.current.add(item.id);
        handleMeasureVst(item.id);
      }
    }
  }, [isOpen, routedChain, vstCurves, handleMeasureVst]);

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

  // Toggle stage visibility
  const toggleStageVisibility = (id: string) => {
    setHiddenStageIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  // Build SVG path for master curve (0..1000 x 0..500)
  const masterPathD = useMemo(() => {
    if (responseData.frequencies.length === 0) return "";
    let d = "";
    for (let i = 0; i < responseData.frequencies.length; i++) {
      const f = responseData.frequencies[i];
      const g = responseData.totalCurve[i];
      const x = freqToX(f);
      const y = gainToY(g);
      if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
      d += d === "" ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
    }
    return d;
  }, [responseData, freqToX, gainToY]);

  // Master curve area fill path (down to 0 dB baseline: y = 250)
  const masterAreaD = useMemo(() => {
    if (!masterPathD) return "";
    return `${masterPathD} L 1000 250 L 0 250 Z`;
  }, [masterPathD]);

  // Build individual paths
  const stagePaths = useMemo(() => {
    return responseData.stages.map((st) => {
      let d = "";
      for (let i = 0; i < responseData.frequencies.length; i++) {
        const f = responseData.frequencies[i];
        const g = st.curve[i];
        const x = freqToX(f);
        const y = gainToY(g);
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        d += d === "" ? `M ${x.toFixed(1)} ${y.toFixed(1)}` : ` L ${x.toFixed(1)} ${y.toFixed(1)}`;
      }
      return {
        id: st.id,
        name: st.name,
        color: st.color,
        d,
      };
    });
  }, [responseData, freqToX, gainToY]);

  // Hover calculations
  const hoverDetails = useMemo(() => {
    if (hoverXPercent === null) return null;
    const freq = xPercentToFreq(hoverXPercent);

    // Find nearest frequency index
    let bestIdx = 0;
    let minDiff = Infinity;
    for (let i = 0; i < frequencies.length; i++) {
      const diff = Math.abs(frequencies[i] - freq);
      if (diff < minDiff) {
        minDiff = diff;
        bestIdx = i;
      }
    }

    const totalGain = responseData.totalCurve[bestIdx] ?? 0;
    const stageGains = responseData.stages.map((st) => ({
      name: st.name,
      color: st.color,
      gain: st.curve[bestIdx] ?? 0,
    }));

    return {
      freq: Math.round(freq),
      xPercent: hoverXPercent,
      x: (hoverXPercent / 100) * 1000,
      y: gainToY(totalGain),
      totalGain,
      stageGains,
    };
  }, [hoverXPercent, xPercentToFreq, frequencies, responseData, gainToY]);

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current) return;
    const rect = svgRef.current.getBoundingClientRect();
    const xRel = ((e.clientX - rect.left) / rect.width) * 100;
    setHoverXPercent(Math.max(0, Math.min(100, xRel)));
  };

  const handleMouseLeave = () => {
    setHoverXPercent(null);
  };

  if (!isOpen) return null;

  const gainTicks =
    gainRangeDb === 18
      ? [18, 12, 6, 0, -6, -12, -18]
      : gainRangeDb === 24
      ? [24, 18, 12, 6, 0, -6, -12, -18, -24]
      : [36, 24, 12, 0, -12, -24, -36];

  const activeStageCount = responseData.stages.length;

  return (
    <ModalShell
      isOpen={isOpen}
      onClose={onClose}
      size="wide"
      heightMode="fixed"
      zIndexClass="z-[550]"
      bodyClassName="p-6 flex flex-col gap-4 overflow-y-auto min-h-0"
      icon={
        <span className="flex h-8 w-8 flex-none items-center justify-center rounded-lg bg-cyan-500/20 text-cyan-400">
          <ChartIcon className="h-4.5 w-4.5" />
        </span>
      }
      title={
        <span className="inline-flex items-center gap-2.5 min-w-0">
          <span>{tr("Суммарная АЧХ")}</span>
          <span className="studio-badge-accent whitespace-nowrap font-normal">
            Equalizer APO • GraphicEQ • VST
          </span>
        </span>
      }
      subtitle={tr("Итоговая частотная кривая всех включённых модулей")}
      headerActions={
        <div className="flex items-center gap-3 text-[12.5px] bg-[#090b14] border-0 rounded-xl px-4 py-1.5 shadow-inner tabular-nums">
          <div>
            <span className="text-[var(--text-muted)]">{tr("Модулей:")} </span>
            <span className="font-semibold text-white">{activeStageCount}</span>
            {excludedByDeviceCount > 0 && (
              <span
                className="ml-1.5 text-[12px] text-amber-300/90"
                title={
                  activeOutputDevice
                    ? trf("Исключено {0} мод. (назначены на другой выход, не «{1}»)", excludedByDeviceCount, activeOutputDevice)
                    : trf("Исключено {0} мод. по привязке к выходу", excludedByDeviceCount)
                }
              >
                (+{excludedByDeviceCount} {tr("для др. вых.)")}
              </span>
            )}
          </div>
          <div className="h-3 w-px bg-white/10" />
          <div>
            <span className="text-[var(--text-muted)]">{tr("Преамп:")} </span>
            <span
              className={`font-semibold ${
                responseData.totalPreamp < 0
                  ? "text-emerald-400"
                  : responseData.totalPreamp > 0
                  ? "text-amber-400"
                  : "text-white"
              }`}
            >
              {responseData.totalPreamp >= 0 ? "+" : ""}
              {responseData.totalPreamp.toFixed(1)} dB
            </span>
          </div>
          <div className="h-3 w-px bg-white/10" />
          <div>
            <span className="text-[var(--text-muted)]">{tr("Пик:")} </span>
            <span
              className={`font-semibold ${
                responseData.maxGain > 3
                  ? "text-red-400"
                  : responseData.maxGain > 0
                  ? "text-amber-300"
                  : "text-cyan-300"
              }`}
            >
              {responseData.maxGain >= 0 ? "+" : ""}
              {responseData.maxGain.toFixed(1)} dB
            </span>
          </div>
        </div>
      }
      footer={
        <div className="flex w-full items-center justify-between gap-3 text-[12px] text-[var(--text-muted)]">
          <div className="flex items-center gap-1.5 min-w-0">
            <InfoIcon className="h-3.5 w-3.5 text-cyan-400 flex-none" />
            <span className="truncate">
              {tr("Суммарная АЧХ рассчитывается аналитически по передаточным функциям Biquad фильтров и импульсным откликам VST плагинов.")}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex-none whitespace-nowrap rounded-xl bg-[var(--accent)] px-5 py-2 text-[13px] font-bold text-[#0b0f19] hover:brightness-110 active:scale-95 transition-all shadow-md cursor-pointer border-0"
          >
            {tr("Готово")}
          </button>
        </div>
      }
    >
        {/* Graph Display Area */}
        <div className="flex-1 min-h-[280px] max-h-[460px] flex flex-col space-y-2">
          {/* Controls bar above graph */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] flex-none px-1">
            <div className="flex items-center gap-4">
              <div
                onClick={() => setShowIndividualCurves(!showIndividualCurves)}
                className="flex items-center gap-2.5 cursor-pointer select-none text-[var(--text-dim)] hover:text-white transition-colors"
              >
                <label className="ui-switch pointer-events-none flex-none">
                  <input
                    type="checkbox"
                    checked={showIndividualCurves}
                    readOnly
                  />
                  <span className="ui-slider-toggle" />
                </label>
                <span className="text-[12.5px] font-medium">{tr("Показывать отдельные кривые модулей")}</span>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="text-[12px] text-[var(--text-dim)]">{tr("Масштаб:")}</span>
              <div className="studio-segmented-track w-auto">
                {([18, 24, 36] as const).map((r) => (
                  <button
                    key={r}
                    type="button"
                    onClick={() => setGainRangeDb(r)}
                    className={`studio-segmented-item px-2.5 py-0.5 text-[12px] tabular-nums ${
                      gainRangeDb === r ? "active" : ""
                    }`}
                  >
                    ±{r} dB
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* SVG Canvas Container */}
          <div className="relative flex-1 w-full rounded-xl border-0 bg-[#0a0c14] overflow-hidden select-none min-h-[220px] shadow-inner">
            <svg
              ref={svgRef}
              viewBox="0 0 1000 500"
              preserveAspectRatio="none"
              className="absolute inset-0 w-full h-full cursor-crosshair"
              onMouseMove={handleMouseMove}
              onMouseLeave={handleMouseLeave}
            >
              <defs>
                {/* Area Gradient under Master Curve */}
                <linearGradient id="masterAreaGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#22d3ee" stopOpacity="0.32" />
                  <stop offset="50%" stopColor="#22d3ee" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="#22d3ee" stopOpacity="0.02" />
                </linearGradient>
              </defs>

              {/* Frequency Grid Lines (Vertical) */}
              {FREQ_TICKS.map((freq) => {
                const x = freqToX(freq);
                return (
                  <line
                    key={freq}
                    x1={x}
                    y1="0"
                    x2={x}
                    y2="500"
                    stroke="rgba(255, 255, 255, 0.07)"
                    strokeWidth="1"
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}

              {/* Gain Grid Lines (Horizontal) */}
              {gainTicks.map((g) => {
                const y = gainToY(g);
                const isZero = g === 0;
                return (
                  <line
                    key={g}
                    x1="0"
                    y1={y}
                    x2="1000"
                    y2={y}
                    stroke={isZero ? "rgba(255, 255, 255, 0.40)" : "rgba(255, 255, 255, 0.07)"}
                    strokeWidth={isZero ? "1.5" : "1"}
                    strokeDasharray={isZero ? "4, 4" : undefined}
                    vectorEffect="non-scaling-stroke"
                  />
                );
              })}

              {/* Master Curve Area Fill */}
              {masterAreaD && (
                <path d={masterAreaD} fill="url(#masterAreaGrad)" />
              )}

              {/* Individual Stage Curves (dashed lines for each active module) */}
              {showIndividualCurves &&
                stagePaths.map((st) => {
                  if (hiddenStageIds.has(st.id)) return null;
                  return (
                    <path
                      key={st.id}
                      d={st.d}
                      fill="none"
                      stroke={st.color}
                      strokeWidth="2"
                      strokeOpacity="0.80"
                      strokeDasharray="6, 4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      vectorEffect="non-scaling-stroke"
                    />
                  );
                })}

              {/* Master Total Curve - Soft Outer Neon Glow */}
              {masterPathD && (
                <path
                  d={masterPathD}
                  fill="none"
                  stroke="#22d3ee"
                  strokeWidth="8"
                  strokeOpacity="0.35"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}

              {/* Master Total Curve - Sharp Bright Main Curve */}
              {masterPathD && (
                <path
                  d={masterPathD}
                  fill="none"
                  stroke="#38bdf8"
                  strokeWidth="2.5"
                  strokeOpacity="1"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              )}

              {/* Hover Crosshair */}
              {hoverDetails && (
                <g>
                  {/* Vertical Guideline */}
                  <line
                    x1={hoverDetails.x}
                    y1="0"
                    x2={hoverDetails.x}
                    y2="500"
                    stroke="rgba(34, 211, 238, 0.75)"
                    strokeWidth="1.2"
                    strokeDasharray="4, 4"
                    vectorEffect="non-scaling-stroke"
                  />
                  {/* Master Curve Intersection Dot */}
                  <circle
                    cx={hoverDetails.x}
                    cy={hoverDetails.y}
                    r="5"
                    fill="#38bdf8"
                    stroke="#ffffff"
                    strokeWidth="2"
                  />
                </g>
              )}
            </svg>

            {/* Gain Axis Labels along right edge */}
            <div className="absolute inset-0 pointer-events-none select-none">
              {gainTicks.map((g) => {
                const topPct = gainToYPercent(g);
                const isZero = g === 0;
                const isTop = g === gainRangeDb;
                const isBottom = g === -gainRangeDb;

                return (
                  <div
                    key={g}
                    style={{
                      position: "absolute",
                      top: isTop ? "6px" : isBottom ? "auto" : `${topPct}%`,
                      bottom: isBottom ? "6px" : "auto",
                      right: "10px",
                      transform: isTop || isBottom ? "none" : "translateY(-50%)",
                    }}
                    className={`font-mono text-xs tabular-nums leading-none select-none px-1.5 py-0.5 rounded backdrop-blur-[2px] transition-colors ${
                      isZero
                        ? "text-white font-bold bg-[#0a0c14]/85 border-0 shadow-sm"
                        : "text-[var(--text-faint)] bg-[#0a0c14]/50"
                    }`}
                  >
                    {g > 0 ? `+${g}` : g} dB
                  </div>
                );
              })}
            </div>

            {/* Hover Tooltip Overlay */}
            {hoverDetails && (
              <div
                className="absolute top-3 pointer-events-none rounded-xl border-0 bg-[#121524]/95 backdrop-blur-md p-2.5 shadow-xl text-xs space-y-1.5 transition-all z-20 min-w-[180px]"
                style={{
                  left: hoverDetails.xPercent > 70 ? undefined : `calc(${hoverDetails.xPercent}% + 14px)`,
                  right: hoverDetails.xPercent > 70 ? `calc(${100 - hoverDetails.xPercent}% + 14px)` : undefined,
                }}
              >
                <div className="flex items-center justify-between border-0 pb-1.5 font-mono">
                  <span className="font-semibold text-white">
                    {hoverDetails.freq.toLocaleString()} {tr("Гц")}
                  </span>
                  <span
                    className={`font-bold ${
                      hoverDetails.totalGain > 0
                        ? "text-cyan-300"
                        : hoverDetails.totalGain < 0
                        ? "text-rose-400"
                        : "text-white"
                    }`}
                  >
                    {hoverDetails.totalGain >= 0 ? "+" : ""}
                    {hoverDetails.totalGain.toFixed(2)} dB
                  </span>
                </div>

                {showIndividualCurves && hoverDetails.stageGains.length > 0 && (
                  <div className="space-y-1 pt-0.5 text-[12px] tabular-nums">
                    {hoverDetails.stageGains.map((st, idx) => (
                      <div key={idx} className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-1.5 truncate max-w-[140px]">
                          <span
                            className="h-2 w-2 rounded-full flex-none"
                            style={{ backgroundColor: st.color }}
                          />
                          <span className="truncate text-[var(--text-dim)]">{st.name}</span>
                        </div>
                        <span className="font-mono text-[var(--text-dim)]">
                          {st.gain >= 0 ? "+" : ""}
                          {st.gain.toFixed(1)} dB
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Dedicated Frequency Axis Bar directly below the canvas */}
          <div className="relative h-5 w-full text-[12px] text-[var(--text-dim)] font-mono tabular-nums select-none flex-none">
            {FREQ_TICKS.map((f, idx) => (
              <span
                key={f}
                style={{
                  position: "absolute",
                  left: `${freqToXPercent(f)}%`,
                  transform:
                    idx === 0
                      ? "translateX(0)"
                      : idx === FREQ_TICKS.length - 1
                      ? "translateX(-100%)"
                      : "translateX(-50%)",
                }}
                className="hover:text-white transition-colors"
              >
                {formatFreqLabel(f)}
              </span>
            ))}
          </div>
        </div>

        {/* Legend & Contributing DSPs Panel */}
        <div className="space-y-2 flex-none border-0 bg-white/[0.02] p-3 rounded-2xl shadow-sm pt-3">
          <div className="flex items-center justify-between">
            <span className="text-[13.5px] font-bold text-white tracking-wide uppercase">
              {tr("Включённые модули (")}{responseData.stages.length})
            </span>
            {vstError && (
              <span className="text-[12px] text-rose-400 bg-rose-500/10 border-0 px-2 py-0.5 rounded shadow-sm">
                {vstError}
              </span>
            )}
          </div>

          {responseData.stages.length === 0 ? (
            <div className="rounded-xl border-0 bg-[var(--bg-well)] p-4 text-center text-[12.5px] text-[var(--text-dim)]">
              {tr("В цепочке нет включённых эффектов — АЧХ ровная (0 dB).")}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2 max-h-[140px] overflow-y-auto pr-1">
              {responseData.stages.map((st) => {
                const isHidden = hiddenStageIds.has(st.id);
                const isMeasuring = measuringVstIds.has(st.id);

                return (
                  <div
                    key={st.id}
                    className={`flex items-center justify-between gap-2 rounded-xl border-0 p-2 text-[12.5px] transition-all ${
                      isHidden
                        ? "bg-[var(--panel)]/40 opacity-50"
                        : "bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)] shadow-sm"
                    }`}
                  >
                    <div className="flex items-center gap-2 truncate min-w-0">
                      <button
                        onClick={() => toggleStageVisibility(st.id)}
                        className="h-3 w-3 rounded-full flex-none cursor-pointer hover:scale-125 transition-transform"
                        style={{ backgroundColor: isHidden ? "#555" : st.color }}
                        title={isHidden ? tr("Показать кривую модуля") : tr("Скрыть кривую модуля")}
                      />
                      <div className="truncate">
                        <div className="truncate font-medium text-white text-[13px]">
                          {st.name}
                        </div>
                        <div className="text-[12px] text-[var(--text-muted)] flex items-center gap-1 tabular-nums">
                          {st.isVst
                            ? st.isMeasured
                              ? (
                                  <>
                                    <CheckIcon className="h-2.5 w-2.5 text-emerald-400" />
                                    <span>{tr("VST замер активен")}</span>
                                  </>
                                )
                              : tr("VST (требуется замер)")
                            : st.preamp !== 0
                            ? trf("Преамп: {0}{1} dB • Пик: {2}{3} dB", st.preamp >= 0 ? "+" : "", st.preamp.toFixed(1), st.maxGain >= 0 ? "+" : "", st.maxGain.toFixed(1))
                            : trf("Пик: {0}{1} dB", st.maxGain >= 0 ? "+" : "", st.maxGain.toFixed(1))}
                        </div>
                      </div>
                    </div>

                    {st.isVst && (
                      <button
                        onClick={() => handleMeasureVst(st.id)}
                        disabled={isMeasuring}
                        className="flex-none rounded-lg border-0 bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-300 px-2.5 py-1 text-[12.5px] font-semibold transition-all disabled:opacity-50 inline-flex items-center gap-1 shadow-sm"
                        title={tr("Прогнать импульс через VST и снять точную АЧХ плагина")}
                      >
                        <RefreshIcon className={`h-2.5 w-2.5 ${isMeasuring ? "animate-spin" : ""}`} />
                        <span>{isMeasuring ? tr("Замер...") : tr("Замерить")}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
    </ModalShell>
  );
});
