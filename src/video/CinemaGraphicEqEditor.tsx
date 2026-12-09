import { useMemo, useRef, useState } from "react";
import {
  EQ31_FREQUENCIES_HZ,
  analyzeGraphicCurveStats,
  exportGraphicEqApo,
  parseGraphicEqApo,
} from "../lib/dsp";
import { EqCurveVisualizer } from "../components/DspManagerView";
import { readApoFileToProfile, saveApoTextFile, saveEqProfile } from "../lib/eqProfiles";
import { formatError } from "../lib/errors";
import { tr, trf, getIntlLocale, useLanguage } from "../lib/i18n";
import { appDialog } from "../lib/appDialog";
import { CloseIcon, FolderIcon } from "../components/icons";

interface CinemaGraphicEqEditorProps {
  bands: number[];
  frequencies: number[];
  preamp: number;
  enabled?: boolean;
  onToggleEnabled?: (enabled: boolean) => void;
  autoNormalize?: boolean;
  onAutoNormalizeChange?: (enabled: boolean) => void;
  normalizePeaks?: boolean;
  onNormalizePeaksChange?: (enabled: boolean) => void;
  /** Structural or per-band edits — always pass both arrays back in sync. */
  onBandsChange: (bands: number[], frequencies: number[]) => void;
  onPreampChange: (preamp: number) => void;
  onOpenAutoEq?: () => void;
  onOpenSavedProfiles?: () => void;
}

type EditingField = { idx: number; kind: "freq" | "gain"; value: string } | null;

function formatFreqLabel(f: number): string {
  return f >= 1000
    ? f % 1000 === 0
      ? `${f / 1000}k`
      : `${(f / 1000).toFixed(f >= 10000 ? 0 : f % 100 === 0 ? 1 : 2)}k`
    : String(f);
}

function ClipboardIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
      <rect x="8" y="2" width="8" height="4" rx="1" ry="1" />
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

function LockIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 10 0v4" />
    </svg>
  );
}

function UnlockIcon({ className = "h-3.5 w-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="11" width="18" height="11" rx="2" ry="2" />
      <path d="M7 11V7a5 5 0 0 1 9.9-1" />
    </svg>
  );
}

export function CinemaGraphicEqEditor({
  bands,
  frequencies,
  preamp,
  enabled = true,
  onToggleEnabled,
  autoNormalize,
  onAutoNormalizeChange,
  normalizePeaks = true,
  onNormalizePeaksChange,
  onBandsChange,
  onPreampChange,
  onOpenAutoEq,
  onOpenSavedProfiles,
}: CinemaGraphicEqEditorProps) {
  useLanguage();
  const [manualMode, setManualMode] = useState(false);
  const [localAutoNorm, setLocalAutoNorm] = useState(false);
  const [loudnessMatchBefore, setLoudnessMatchBefore] = useState<{
    preamp: number;
    normalizePeaks: boolean;
  } | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [editing, setEditing] = useState<EditingField>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const effFreqs = frequencies.length > 0 ? frequencies : EQ31_FREQUENCIES_HZ;
  const effBands = bands.length > 0 ? bands : Array(effFreqs.length).fill(0);
  const effAutoNorm = autoNormalize ?? localAutoNorm;
  const setEffAutoNorm = (next: boolean) => {
    if (onAutoNormalizeChange) onAutoNormalizeChange(next);
    else setLocalAutoNorm(next);
  };
  const stats = useMemo(
    () => analyzeGraphicCurveStats(effFreqs, effBands, preamp),
    [effFreqs, effBands, preamp],
  );
  const loudnessMatchActive = loudnessMatchBefore !== null;

  const showNotice = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 3500);
  };

  const handleAddBand = () => {
    if (!manualMode) return;
    const pairs = effFreqs
      .map((f, i) => ({ freq: f, gain: effBands[i] ?? 0 }))
      .sort((a, b) => a.freq - b.freq);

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
      insertFreq = Math.round(Math.pow(10, (Math.log10(pairs[pairs.length - 1].freq) + Math.log10(20000)) / 2));
    }

    insertFreq = Math.max(20, Math.min(20000, insertFreq));
    pairs.push({ freq: insertFreq, gain: 0 });
    pairs.sort((a, b) => a.freq - b.freq);

    onBandsChange(pairs.map((p) => p.gain), pairs.map((p) => p.freq));
    showNotice(trf("Добавлена новая полоса: {0} Гц (0 dB)", insertFreq));
  };

  const handleDeleteBand = (idx: number) => {
    if (effFreqs.length <= 2) {
      showNotice(tr("Нельзя удалить: требуется минимум 2 частотные полосы"));
      return;
    }
    const nextFreqs = [...effFreqs];
    const nextBands = [...effBands];
    const removed = nextFreqs[idx];
    nextFreqs.splice(idx, 1);
    nextBands.splice(idx, 1);
    onBandsChange(nextBands, nextFreqs);
    showNotice(trf("Полоса {0} Гц удалена", removed));
  };

  const handleCommitFreqEdit = (idx: number, valStr: string) => {
    setEditing(null);
    const parsed = parseFloat(valStr.replace(",", ".").trim());
    if (isNaN(parsed) || parsed < 10 || parsed > 24000) {
      showNotice(tr("Частота должна быть числом от 10 до 24000 Гц"));
      return;
    }
    const nextFreqs = [...effFreqs];
    nextFreqs[idx] = Math.round(parsed * 10) / 10;
    const pairs = nextFreqs
      .map((f, i) => ({ freq: f, gain: effBands[i] ?? 0 }))
      .sort((a, b) => a.freq - b.freq);
    onBandsChange(pairs.map((p) => p.gain), pairs.map((p) => p.freq));
  };

  const handleCommitGainEdit = (idx: number, valStr: string) => {
    setEditing(null);
    const parsed = parseFloat(valStr.replace(",", ".").trim());
    if (isNaN(parsed)) return;
    const clamped = Math.max(-18, Math.min(18, Math.round(parsed * 10) / 10));
    const nextBands = [...effBands];
    nextBands[idx] = clamped;
    onBandsChange(nextBands, effFreqs);
  };

  const handleReset = () => {
    setLoudnessMatchBefore(null);
    onBandsChange(Array(effFreqs.length).fill(0), effFreqs);
    onPreampChange(0);
    showNotice(tr("Полосы GraphicEQ сброшены в 0 dB"));
  };

  const handleFileInputChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) {
      try {
        const prof = await readApoFileToProfile(file);
        if (prof.graphicBands && prof.graphicBands.length > 0) {
          onBandsChange(prof.graphicBands, prof.graphicFrequencies ?? EQ31_FREQUENCIES_HZ);
          onPreampChange(prof.preamp ?? 0);
          showNotice(trf("GraphicEQ профиль \"{0}\" загружен ({1} полос)", prof.name, prof.graphicBands.length));
        } else {
          showNotice(tr("В выбранном файле не найдена конфигурация GraphicEQ."));
        }
      } catch (err) {
        showNotice(tr("Ошибка чтения файла: ") + formatError(err));
      }
    }
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const handleSaveProfile = async () => {
    const defaultName = trf("Пресет GraphicEQ {0}", new Date().toLocaleDateString(getIntlLocale()));
    const name = await appDialog.prompt({
      title: tr("Сохранение пресета"),
      message: tr("Введите название пресета для сохранения:"),
      defaultValue: defaultName,
      confirmLabel: tr("Сохранить"),
    });
    if (!name || !name.trim()) return;
    saveEqProfile({
      name: name.trim(),
      eqType: "graphic",
      source: "manual",
      preamp,
      graphicBands: effBands,
      graphicFrequencies: effFreqs,
      notes: trf("{0}-полосный графический эквалайзер", effFreqs.length),
    });
    showNotice(trf("Пресет \"{0}\" сохранён в список!", name.trim()));
  };

  const handleExportApo = () => {
    const apo = exportGraphicEqApo(effBands, preamp, effFreqs);
    navigator.clipboard.writeText(apo);
    showNotice(tr("GraphicEQ скопирован в буфер для Equalizer APO!"));
  };

  const handleSaveApoFile = async () => {
    try {
      const apo = exportGraphicEqApo(effBands, preamp, effFreqs);
      const savedPath = await saveApoTextFile(apo, "EqualizerAPO_GraphicEQ.txt");
      if (savedPath) {
        showNotice(tr("Конфигурация Equalizer APO сохранена в .txt!"));
      }
    } catch (err) {
      showNotice(tr("Ошибка сохранения файла: ") + formatError(err));
    }
  };

  const handleImportApo = async () => {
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
      onBandsChange(parsed.bands, parsed.frequencies);
      if (parsed.preamp !== undefined) {
        onPreampChange(parsed.preamp);
      }
      showNotice(trf("GraphicEQ ({0} полос) импортирован!", parsed.bands.length));
    }
  };

  return (
    <div className="space-y-4">
      {notice && (
        <div className="pointer-events-none fixed top-16 left-1/2 -translate-x-1/2 z-[60] rounded-full bg-[var(--accent)] text-[#090a14] px-4 py-1 text-[12.5px] font-bold shadow-lg">
          {notice}
        </div>
      )}

      {/* Preamp + Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-0 pb-2.5">
        <div
          className="flex items-center gap-2 bg-white/5 rounded-xl px-2.5 py-1"
          onWheel={(e) => {
            e.preventDefault();
            setLoudnessMatchBefore(null);
            if (effAutoNorm) setEffAutoNorm(false);
            const next = Math.max(-24, Math.min(18, Math.round((preamp + (e.deltaY < 0 ? 0.5 : -0.5)) * 10) / 10));
            onPreampChange(next);
          }}
          title={tr("Двойной клик по значению — сбросить Preamp в 0 dB")}
        >
          <span className="text-[12.5px] text-[var(--text-dim)] font-semibold">Preamp:</span>
          <button
            type="button"
            onDoubleClick={() => {
              setLoudnessMatchBefore(null);
              if (effAutoNorm) setEffAutoNorm(false);
              onPreampChange(0);
            }}
            className="font-mono text-[12.5px] text-[var(--accent)] font-bold tabular-nums cursor-pointer"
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
              setLoudnessMatchBefore(null);
              if (effAutoNorm) setEffAutoNorm(false);
              onPreampChange(parseFloat(e.target.value));
            }}
            className="w-24 accent-[var(--accent)] cursor-pointer"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => {
              const next = !effAutoNorm;
              setLoudnessMatchBefore(null);
              setEffAutoNorm(next);
              if (next) {
                onPreampChange(stats.recommendedPreampDb);
              }
            }}
            title={tr("Автоматически снижать Preamp до -0.1 dBFS, если АЧХ пикует выше нуля")}
            className={`rounded-xl border-0 px-2.5 py-1.5 text-[12px] font-semibold transition-colors cursor-pointer ${
              effAutoNorm
                ? "bg-emerald-500/20 text-emerald-300"
                : "bg-white/5 text-[var(--text-dim)] hover:bg-white/10 hover:text-white"
            }`}
          >
            {tr("Авто -0.1 dB")}
          </button>

          <button
            type="button"
            onClick={() => {
              if (!loudnessMatchActive) {
                setLoudnessMatchBefore({ preamp, normalizePeaks });
                if (effAutoNorm) setEffAutoNorm(false);
                onNormalizePeaksChange?.(false);
                onPreampChange(stats.matchedPreampDb);
              } else if (loudnessMatchBefore) {
                onNormalizePeaksChange?.(loudnessMatchBefore.normalizePeaks);
                onPreampChange(loudnessMatchBefore.preamp);
                setLoudnessMatchBefore(null);
              }
            }}
            title={tr("Подогнать громкость к 0 dB (200 Гц–4 кГц) для честного A/B-сравнения (допускает пики >0 dBFS под защитой лимитера)")}
            className={`rounded-xl border-0 px-2.5 py-1.5 text-[12px] font-semibold transition-colors cursor-pointer ${
              loudnessMatchActive
                ? "bg-violet-500/25 text-violet-200"
                : "bg-white/5 text-[var(--text-dim)] hover:bg-white/10 hover:text-white"
            }`}
          >
            {tr("Уровнять A/B")}
          </button>

          {onToggleEnabled && (
            <button
              type="button"
              onClick={() => onToggleEnabled(!enabled)}
              title={tr("Быстрое переключение A (с эквалайзером) / B (чистый байпас)")}
              className={`rounded-xl border-0 px-2.5 py-1.5 text-[12px] font-bold transition-colors cursor-pointer ${
                enabled
                  ? "bg-cyan-500/20 text-cyan-200 hover:bg-cyan-500/30"
                  : "bg-rose-500/20 text-rose-200 hover:bg-rose-500/30"
              }`}
            >
              {enabled ? tr("A: EQ ВКЛ") : tr("B: Байпас")}
            </button>
          )}
          <input
            type="file"
            ref={fileInputRef}
            accept=".txt,.csv"
            className="hidden"
            onChange={handleFileInputChange}
          />

          <button
            onClick={() => fileInputRef.current?.click()}
            title={tr("Выбрать и загрузить локальный файл GraphicEQ (.txt, .csv)")}
            className="rounded-xl border-0 bg-[var(--accent)]/15 px-3 py-1.5 text-[12.5px] font-semibold text-[var(--accent)] hover:bg-[var(--accent)]/25 transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
          >
            <FolderIcon className="h-3.5 w-3.5" />
            <span>{tr("Файл GraphicEQ")}</span>
          </button>

          {onOpenSavedProfiles && (
            <button
              onClick={onOpenSavedProfiles}
              title={tr("Открыть менеджер сохраненных профилей")}
              className="rounded-xl border-0 bg-white/5 px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-white/10 transition-colors flex items-center gap-1.5 cursor-pointer"
            >
              <ClipboardIcon className="h-3.5 w-3.5" />
              <span>{tr("Мои профили")}</span>
            </button>
          )}

          <button
            onClick={handleSaveProfile}
            title={tr("Сохранить текущие полосы в список ваших профилей")}
            className="rounded-xl border-0 bg-white/5 px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-white/10 transition-colors flex items-center gap-1.5 cursor-pointer"
          >
            <SaveIcon className="h-3.5 w-3.5" />
            <span>{tr("Сохранить")}</span>
          </button>

          {onOpenAutoEq && (
            <button
              onClick={onOpenAutoEq}
              title={tr("Открыть базу профилей AutoEq (6000+ моделей наушников)")}
              className="rounded-xl border-0 bg-[var(--accent)]/15 px-3 py-1.5 text-[12.5px] font-semibold text-[var(--accent)] hover:bg-[var(--accent)]/25 transition-colors flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              <HeadphonesIcon className="h-3.5 w-3.5" />
              <span>{tr("База AutoEq")}</span>
            </button>
          )}

          <button
            onClick={handleExportApo}
            title={tr("Скопировать директиву GraphicEQ для config.txt Equalizer APO")}
            className="rounded-xl border-0 bg-white/5 px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            {tr("Копировать")}
          </button>

          <button
            type="button"
            onClick={handleSaveApoFile}
            title={tr("Экспортировать полноценный конфигурационный .txt файл для Equalizer APO")}
            className="rounded-xl border-0 bg-white/5 px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            {tr("Экспорт .txt")}
          </button>

          <button
            onClick={handleImportApo}
            title={tr("Импортировать строку GraphicEQ из Equalizer APO")}
            className="rounded-xl border-0 bg-white/5 px-3 py-1.5 text-[12.5px] font-semibold text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            {tr("Импорт APO")}
          </button>

          <button
            onClick={handleReset}
            title={tr("Сбросить всю АЧХ и Preamp в 0 dB")}
            className="rounded-xl border-0 px-3 py-1.5 text-[12.5px] font-semibold transition-colors cursor-pointer bg-white/5 text-[var(--text-dim)] hover:bg-white/10 hover:text-[var(--text)]"
          >
            {tr("Сброс 0 dB")}
          </button>

          <button
            onClick={() => setManualMode((v) => !v)}
            title={
              manualMode
                ? tr("Выключить ручной режим (заблокировать ползунки от случайных изменений)")
                : tr("Включить ручной режим (разблокировать ползунки, добавление полос и редактирование частот)")
            }
            className={`rounded-xl border-0 px-3 py-1 text-[12.5px] font-semibold flex items-center gap-1.5 transition-all shadow-sm ${
              manualMode
                ? "bg-amber-500/20 text-amber-300"
                : "bg-white/5 text-[var(--text-dim)] hover:text-[var(--text)] hover:bg-white/10"
            }`}
          >
            {manualMode ? <UnlockIcon className="h-3.5 w-3.5" /> : <LockIcon className="h-3.5 w-3.5" />}
            <span>{manualMode ? tr("Ручной режим: ВКЛ") : tr("Ручной режим")}</span>
          </button>

          {manualMode && (
            <button
              onClick={handleAddBand}
              title={tr("Добавить новую частотную полосу в наибольший промежуток")}
              className="rounded-xl border-0 bg-[var(--accent)]/15 px-2.5 py-1 text-[12.5px] font-semibold text-[var(--accent)] hover:bg-[var(--accent)]/25 transition-colors flex items-center gap-1 shadow-sm animate-in fade-in duration-150"
            >
              <span>+</span>
              <span>{tr("Полоса")}</span>
            </button>
          )}
        </div>
      </div>

      {/* Frequency Response Curve */}
      <EqCurveVisualizer
        frequencies={effFreqs}
        bands={effBands}
        preamp={preamp}
        mode="graphic"
        hoveredBandIdx={hoveredIdx}
        onHoverBand={setHoveredIdx}
        idPrefix="cinema_geq"
        enabled={enabled}
      />

      {/* Vertical Band Sliders */}
      <div className="overflow-x-auto pb-2">
        <div
          className="grid gap-1 pt-2"
          style={{
            gridTemplateColumns: `repeat(${effFreqs.length}, minmax(28px, 1fr))`,
            minWidth: `${Math.max(effFreqs.length * 30, 400)}px`,
          }}
        >
          {effFreqs.map((freq, idx) => {
            const val = effBands[idx] ?? 0;
            const isHovered = hoveredIdx === idx;
            const isEditingFreq = editing?.idx === idx && editing.kind === "freq";
            const isEditingGain = editing?.idx === idx && editing.kind === "gain";

            return (
              <div
                key={`${freq}-${idx}`}
                className={`group relative flex flex-col items-center gap-1 transition-colors rounded-lg py-1 px-0.5 ${
                  isHovered ? "bg-[var(--panel-3)]" : ""
                } ${!manualMode ? "opacity-70" : ""}`}
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
              >
                {manualMode && effFreqs.length > 2 && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteBand(idx);
                    }}
                    title={trf("Удалить полосу {0}", formatFreqLabel(freq))}
                    className="opacity-0 group-hover:opacity-100 transition-opacity absolute -top-3 z-20 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent)]/20 text-[12.5px] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-black border-0 cursor-pointer shadow-sm"
                  >
                    <CloseIcon className="h-2.5 w-2.5" />
                  </button>
                )}

                {isEditingGain ? (
                  <input
                    autoFocus
                    type="number"
                    min={-18}
                    max={18}
                    step={0.1}
                    value={editing?.value ?? ""}
                    onChange={(e) => setEditing({ idx, kind: "gain", value: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleCommitGainEdit(idx, editing?.value ?? "");
                      if (e.key === "Escape") setEditing(null);
                    }}
                    onBlur={() => handleCommitGainEdit(idx, editing?.value ?? "")}
                    className="w-12 rounded-lg border-0 bg-[var(--bg-surface-elevated)] px-1 py-0.5 text-center font-mono text-[12.5px] text-white outline-none shadow-md z-30 tabular-nums focus:bg-[var(--bg-surface-elevated)]"
                  />
                ) : (
                  <button
                    type="button"
                    disabled={!manualMode}
                    onClick={() => {
                      if (!manualMode) return;
                      setEditing({ idx, kind: "gain", value: val.toFixed(1) });
                    }}
                    title={manualMode ? tr("Кликните, чтобы ввести точное усиление в dB") : tr("Включите ручной режим для изменения")}
                    className={`font-mono text-[12.5px] font-bold tabular-nums transition-colors ${
                      manualMode ? "cursor-pointer hover:underline hover:text-[var(--text)]" : "cursor-not-allowed"
                    } ${isHovered ? "text-[var(--text)] font-bold" : "text-[var(--accent)]"}`}
                  >
                    {val > 0 ? `+${val.toFixed(1)}` : val === 0 ? "0" : val.toFixed(1)}
                  </button>
                )}

                <input
                  type="range"
                  min={-18}
                  max={18}
                  step={0.5}
                  value={Math.max(-18, Math.min(18, val))}
                  disabled={!manualMode}
                  title={!manualMode ? tr("Включите ручной режим для изменения ползунков") : tr("Колёсико — шаг 0.5 dB • Двойной клик / ПКМ — сброс полосы в 0 dB")}
                  onDoubleClick={() => {
                    if (!manualMode) return;
                    const nextBands = [...effBands];
                    nextBands[idx] = 0;
                    onBandsChange(nextBands, effFreqs);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    if (!manualMode) return;
                    const nextBands = [...effBands];
                    nextBands[idx] = 0;
                    onBandsChange(nextBands, effFreqs);
                  }}
                  onWheel={(e) => {
                    if (!manualMode) return;
                    e.preventDefault();
                    const delta = e.deltaY < 0 ? 0.5 : -0.5;
                    const nextBands = [...effBands];
                    nextBands[idx] = Math.max(-18, Math.min(18, Math.round((val + delta) * 10) / 10));
                    onBandsChange(nextBands, effFreqs);
                  }}
                  onChange={(e) => {
                    if (!manualMode) return;
                    const nextBands = [...effBands];
                    nextBands[idx] = parseFloat(e.target.value);
                    onBandsChange(nextBands, effFreqs);
                  }}
                  className={`h-28 w-3 appearance-none rounded-full [writing-mode:vertical-lr] [direction:rtl] transition-all ${
                    manualMode
                      ? "cursor-pointer bg-white/10 accent-[var(--accent)]"
                      : "cursor-not-allowed bg-white/5 accent-gray-500 opacity-60"
                  }`}
                />

                {isEditingFreq ? (
                  <input
                    autoFocus
                    type="number"
                    min={10}
                    max={24000}
                    value={editing?.value ?? ""}
                    onChange={(e) => setEditing({ idx, kind: "freq", value: e.target.value })}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") handleCommitFreqEdit(idx, editing?.value ?? "");
                      if (e.key === "Escape") setEditing(null);
                    }}
                    onBlur={() => handleCommitFreqEdit(idx, editing?.value ?? "")}
                    className="w-14 rounded-lg border-0 bg-[var(--bg-surface-elevated)] px-1 py-0.5 text-center font-mono text-[12.5px] text-white outline-none shadow-md z-30 tabular-nums focus:bg-[var(--bg-surface-elevated)]"
                  />
                ) : (
                  <button
                    type="button"
                    disabled={!manualMode}
                    onClick={() => {
                      if (!manualMode) return;
                      setEditing({ idx, kind: "freq", value: String(freq) });
                    }}
                    title={manualMode ? tr("Кликните, чтобы задать частоту в Гц") : tr("Включите ручной режим для изменения частоты")}
                    className={`font-mono text-[12.5px] tabular-nums whitespace-nowrap transition-colors ${
                      manualMode ? "cursor-pointer hover:underline hover:text-[var(--accent)]" : "cursor-not-allowed"
                    } ${isHovered ? "text-[var(--accent)] font-semibold" : "text-zinc-300"}`}
                  >
                    {formatFreqLabel(freq)}
                  </button>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* Peak Stabilization toggle for Cinema GraphicEQ FIR */}
      {onNormalizePeaksChange && (
        <div className="rounded-xl border-0 bg-cyan-500/10 p-3 shadow-sm">
          <div
            className="flex items-center justify-between cursor-pointer select-none"
            onClick={() => onNormalizePeaksChange(!normalizePeaks)}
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
              <input type="checkbox" checked={normalizePeaks} readOnly />
              <span className="ui-slider-toggle" />
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
