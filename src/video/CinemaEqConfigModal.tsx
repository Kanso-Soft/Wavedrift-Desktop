import { useState } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import {
  EQ31_FREQUENCIES_HZ,
  exportEqualizerApoConfig,
  parseEqualizerApoConfig,
  type DspItemConfig,
  type ParametricBand,
} from "../lib/dsp";
import { ParametricEqCanvas } from "../components/ParametricEqCanvas";
import { AutoEqModal } from "../components/AutoEqModal";
import { SavedProfilesModal } from "../components/SavedProfilesModal";
import type { CustomEqProfile } from "../lib/eqProfiles";
import { CinemaGraphicEqEditor } from "./CinemaGraphicEqEditor";
import { tr, useLanguage } from "../lib/i18n";
import { appDialog } from "../lib/appDialog";
import { CheckIcon, FolderIcon, SlidersIcon } from "../components/icons";
import { ModalShell } from "../components/ModalShell";

/** Patch merged shallowly into the chain item being configured — `params`
 * merges key-by-key into the item's existing params (arrays like `bands`
 * are replaced wholesale, not merged element-wise). */
export type CinemaEqItemPatch = Partial<Pick<DspItemConfig, "dspType" | "name" | "category" | "enabled">> & {
  params?: Record<string, unknown>;
};

interface Props {
  item: DspItemConfig | null;
  onClose: () => void;
  onUpdateItem: (itemId: string, patch: CinemaEqItemPatch) => void;
}

/**
 * Cinema's DSP module configuration modal — a from-scratch port of Studio's
 * `DspManagerView` configure-modal UX (curve + toolbar + slider grid +
 * manual mode for graphic EQ; the shared, already-generic
 * `ParametricEqCanvas` for parametric EQ), wired through Cinema's own
 * `settings.cinemaDsp.chain` instead of Studio's global `settings.dspChain`.
 */
export function CinemaEqConfigModal({ item, onClose, onUpdateItem }: Props) {
  useLanguage();
  const [autoEqOpen, setAutoEqOpen] = useState(false);
  const [savedProfilesOpen, setSavedProfilesOpen] = useState(false);
  const [apoCopied, setApoCopied] = useState(false);

  if (!item) return null;

  const isGraphic =
    item.dspType === "equalizer_apo_graphic" ||
    item.dspType === "equalizer_31" ||
    item.dspType === "equalizer_31band";
  const isParametric = item.dspType === "equalizer_apo_param";
  const isConvolver =
    item.dspType === "equalizer_apo_convolution" ||
    item.dspType === "convolver";

  const handleApplyAutoEqParametric = (bands: ParametricBand[], preamp: number, modelName: string, source: string) => {
    onUpdateItem(item.id, {
      dspType: "equalizer_apo_param",
      name: `Equalizer APO — ${modelName} (${source})`,
      category: "eq",
      params: { preamp, bands },
    });
  };

  const handleApplyAutoEqGraphic = (
    bands: number[],
    preamp: number,
    modelName: string,
    source: string,
    frequencies?: number[]
  ) => {
    onUpdateItem(item.id, {
      dspType: "equalizer_apo_graphic",
      name: `GraphicEQ — ${modelName} (${source})`,
      category: "eq",
      params: { preamp, bands, frequencies: frequencies ?? EQ31_FREQUENCIES_HZ },
    });
  };

  const handleApplyProfile = (profile: CustomEqProfile) => {
    if (profile.eqType === "parametric" && profile.bands) {
      handleApplyAutoEqParametric(profile.bands, profile.preamp, profile.name, profile.source.toUpperCase());
    } else if (profile.eqType === "graphic" && profile.graphicBands) {
      handleApplyAutoEqGraphic(
        profile.graphicBands,
        profile.preamp,
        profile.name,
        profile.source.toUpperCase(),
        profile.graphicFrequencies
      );
    }
  };

  return (
    <>
      <ModalShell
        isOpen={true}
        onClose={onClose}
        zIndexClass="z-[600]"
        size="wide"
        className={isParametric || isGraphic ? "!w-[min(1240px,95vw)]" : "!w-[min(1024px,94vw)]"}
        bodyClassName="p-6 space-y-4"
        icon={<SlidersIcon className="h-4.5 w-4.5 text-[var(--accent)] flex-none" />}
        title={`${tr("Настройка:")} ${tr(item.name)}`}
        subtitle={tr("Изменения сразу слышны в Cinema")}
        headerActions={
          <span className="studio-badge-success text-[12px] px-2.5 py-0.5 inline-flex items-center gap-1 font-semibold flex-none whitespace-nowrap">
            <CheckIcon className="h-3 w-3" />
            <span>{tr("Equalizer APO совместимый")}</span>
          </span>
        }
        footer={
          <div className="flex w-full justify-end">
            <button onClick={onClose} className="ui-btn-solid-accent">
              {tr("Готово")}
            </button>
          </div>
        }
      >
            {isParametric && (
              <ParametricEqCanvas
                bands={(item.params.bands as ParametricBand[]) ?? []}
                preamp={Number(item.params.preamp ?? 0)}
                enabled={item.enabled}
                onToggleEnabled={(nextEnabled) => onUpdateItem(item.id, { enabled: nextEnabled })}
                autoNormalize={Boolean(item.params.autoNormalize)}
                onAutoNormalizeChange={(v) => onUpdateItem(item.id, { params: { autoNormalize: v } })}
                onBandsChange={(b) => onUpdateItem(item.id, { params: { bands: b } })}
                onPreampChange={(p) => onUpdateItem(item.id, { params: { preamp: p } })}
                onImportApo={(text) => {
                  const parsed = parseEqualizerApoConfig(text);
                  if (parsed.bands.length > 0) {
                    onUpdateItem(item.id, { params: { bands: parsed.bands, preamp: parsed.preamp } });
                  }
                }}
                onExportApo={() => {
                  const apoText = exportEqualizerApoConfig(
                    (item.params.bands as ParametricBand[]) ?? [],
                    Number(item.params.preamp ?? 0)
                  );
                  navigator.clipboard.writeText(apoText);
                }}
                onOpenAutoEq={() => setAutoEqOpen(true)}
                onOpenSavedProfiles={() => setSavedProfilesOpen(true)}
              />
            )}

            {isGraphic && (
              <CinemaGraphicEqEditor
                bands={(item.params.bands as number[]) ?? Array(31).fill(0)}
                frequencies={(item.params.frequencies as number[]) ?? EQ31_FREQUENCIES_HZ}
                preamp={Number(item.params.preamp ?? 0)}
                enabled={item.enabled}
                onToggleEnabled={(nextEnabled) => onUpdateItem(item.id, { enabled: nextEnabled })}
                autoNormalize={Boolean(item.params.autoNormalize)}
                onAutoNormalizeChange={(v) => onUpdateItem(item.id, { params: { autoNormalize: v } })}
                normalizePeaks={Boolean(item.params.normalizePeaks ?? true)}
                onNormalizePeaksChange={(v) => onUpdateItem(item.id, { params: { normalizePeaks: v } })}
                onBandsChange={(bandsNext, freqsNext) =>
                  onUpdateItem(item.id, { params: { bands: bandsNext, frequencies: freqsNext } })
                }
                onPreampChange={(p) => onUpdateItem(item.id, { params: { preamp: p } })}
                onOpenAutoEq={() => setAutoEqOpen(true)}
                onOpenSavedProfiles={() => setSavedProfilesOpen(true)}
              />
            )}

            {isConvolver && (() => {
              const impulsePath = String(item.params.impulsePath ?? "");
              const dryWet = Number(item.params.dryWet ?? (item.dspType === "convolver" ? 25 : 100));
              const gainDb = Number(item.params.gainDb ?? 0);
              const normalizePeaks = Boolean(item.params.normalizePeaks ?? true);
              const roomPreset = String(item.params.impulse ?? "studio_hall");
              const stereoWidth = Number(item.params.stereoWidth ?? 1.0);
              const updateParams = (p: Record<string, unknown>) =>
                onUpdateItem(item.id, { params: p });

              return (
                <div className="space-y-4">
                  <div className="rounded-xl border-0 bg-emerald-500/10 p-3.5 space-y-1">
                    <div className="flex items-center gap-2 font-semibold text-emerald-300 text-[13px]">
                      <SlidersIcon className="h-3.5 w-3.5 flex-none" />
                      <span>{tr("Сверточный процессор импульсных откликов (IR)")}</span>
                    </div>
                    <p className="text-[12px] leading-relaxed text-emerald-100/80">
                      {tr("Поддерживает импульсные файлы помещений, ревербераторов и спикер-симуляций (.wav, .flac). Полная совместимость с синтаксисом")}{" "}
                      <code className="rounded bg-emerald-950/60 px-1.5 py-0.5 font-mono text-[12px] text-emerald-200">
                        Convolution: &quot;path.wav&quot;
                      </code>{" "}
                      Equalizer APO.
                    </p>
                  </div>

                  {item.dspType === "convolver" && !impulsePath && (
                    <div className="rounded-xl bg-[var(--bg-surface)] p-4 border-0 space-y-3">
                      <div className="text-[12.5px] font-semibold text-white">
                        {tr("Встроенный импульс помещения")}
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        {[
                          { id: "small_room", label: tr("Малая комната") },
                          { id: "studio_hall", label: tr("Студийный зал") },
                          { id: "cathedral", label: tr("Большой собор") },
                        ].map((opt) => (
                          <button
                            key={opt.id}
                            onClick={() => updateParams({ impulse: opt.id })}
                            className={`px-3 py-2 rounded-xl text-[12.5px] font-semibold transition-colors cursor-pointer ${
                              roomPreset === opt.id
                                ? "bg-[var(--accent)]/20 text-[var(--cyan)]"
                                : "bg-white/5 text-slate-300 hover:bg-white/10"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                      <div className="space-y-1.5 pt-1">
                        <div className="flex justify-between text-[12.5px]">
                          <span className="text-[var(--text-secondary)] font-medium">
                            {tr("Ширина стерео")}
                          </span>
                          <span className="font-mono text-[var(--cyan)] font-bold tabular-nums">
                            {Math.round(stereoWidth * 100)}%
                          </span>
                        </div>
                        <input
                          type="range"
                          min={0}
                          max={1.5}
                          step={0.05}
                          value={stereoWidth}
                          onChange={(e) => updateParams({ stereoWidth: parseFloat(e.target.value) })}
                          className="w-full ui-range-slider cursor-pointer"
                        />
                      </div>
                    </div>
                  )}

                  <div>
                    <label className="block text-[12px] font-semibold text-[var(--text-secondary)] uppercase tracking-wider mb-1.5">
                      {tr("Путь к файлу импульса (WAV / IR)")}
                    </label>
                    <div className="flex items-center gap-2">
                      <input
                        type="text"
                        value={impulsePath}
                        onChange={(e) => updateParams({ impulsePath: e.target.value })}
                        placeholder="C:\EqualizerAPO\config\impulse.wav"
                        className="flex-1 h-10 rounded-xl border border-white/10 bg-[var(--bg-well)] px-3.5 font-mono text-[12.5px] text-white placeholder-[var(--text-faint)] outline-none focus:border-[var(--cyan)] focus:ring-2 focus:ring-[var(--cyan)]/40 transition-colors"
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
                              updateParams({ impulsePath: selected });
                            }
                          } catch {
                            const p = await appDialog.prompt({
                              title: tr("Файл импульса (WAV / IR)"),
                              message: tr("Введите путь к WAV-файлу импульса:"),
                              defaultValue: impulsePath,
                              placeholder: "C:\\EqualizerAPO\\config\\impulse.wav",
                              monospace: true,
                              confirmLabel: tr("Применить"),
                            });
                            if (p !== null) {
                              updateParams({ impulsePath: p.trim() });
                            }
                          }
                        }}
                        className="h-10 px-4 rounded-xl border-0 bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-elevated)] text-[12.5px] font-semibold text-white hover:text-[var(--cyan)] flex items-center gap-1.5 transition-all active:scale-95 cursor-pointer flex-none"
                      >
                        <FolderIcon className="h-4 w-4" />
                        <span>{tr("Обзор…")}</span>
                      </button>
                      {impulsePath && (
                        <button
                          onClick={() => updateParams({ impulsePath: "" })}
                          className="h-10 px-3 rounded-xl border-0 bg-white/5 hover:bg-white/10 text-[12px] font-semibold text-slate-300 hover:text-white cursor-pointer flex-none"
                        >
                          {tr("Сброс")}
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Peak Stabilization / Auto-Gain Mode (MConvolutionEZ) */}
                  <div className="rounded-xl border-0 bg-cyan-500/10 p-3.5 transition-all hover:bg-cyan-500/15">
                    <div
                      className="flex items-center justify-between cursor-pointer select-none"
                      onClick={() => updateParams({ normalizePeaks: !normalizePeaks })}
                    >
                      <div className="space-y-1 pr-3">
                        <div className="text-[13px] font-semibold text-white flex items-center gap-2">
                          <span>{tr("Стабилизация по пикам (Auto-Gain Headroom)")}</span>
                          <span className="rounded-md bg-cyan-500/20 px-2 py-0.5 text-[12px] font-bold text-cyan-300 font-mono tracking-tight">
                            MConvolutionEZ
                          </span>
                        </div>
                        <p className="text-[12px] text-[var(--text-secondary)] leading-relaxed">
                          {tr("Анализирует подъёмы АЧХ в импульсе и снижает общий уровень, чтобы сигнал не клиповал выше 0 dBFS.")}
                        </p>
                      </div>
                      <label className="ui-switch pointer-events-none flex-none">
                        <input type="checkbox" checked={normalizePeaks} readOnly />
                        <span className="ui-slider-toggle" />
                      </label>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3.5">
                    <div className="rounded-xl bg-[var(--bg-surface)] p-3.5 border-0 space-y-2">
                      <div className="flex justify-between items-center text-[12.5px]">
                        <span className="text-[var(--text-secondary)] font-medium">{tr("Баланс Dry / Wet")}</span>
                        <span className="font-mono text-[var(--cyan)] font-bold text-[13px] tabular-nums">
                          {Math.round(dryWet)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={100}
                        step={1}
                        value={dryWet}
                        onChange={(e) => updateParams({ dryWet: parseInt(e.target.value, 10) })}
                        className="w-full ui-range-slider cursor-pointer"
                      />
                      <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none">
                        <button
                          onClick={() => updateParams({ dryWet: 0 })}
                          className="hover:text-white transition-colors cursor-pointer"
                        >
                          <span className="font-mono">0%</span> {tr("(Чистый звук)")}
                        </button>
                        <button
                          onClick={() => updateParams({ dryWet: 100 })}
                          className={`transition-colors cursor-pointer ${
                            Math.round(dryWet) === 100 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                          }`}
                        >
                          <span className="font-mono">100%</span> {tr("(Импульс)")}
                        </button>
                      </div>
                    </div>

                    <div className="rounded-xl bg-[var(--bg-surface)] p-3.5 border-0 space-y-2">
                      <div className="flex justify-between items-center text-[12.5px]">
                        <span className="text-[var(--text-secondary)] font-medium">{tr("Усиление (Gain)")}</span>
                        <span className="font-mono text-[var(--cyan)] font-bold text-[13px] tabular-nums">
                          {gainDb >= 0 ? "+" : ""}
                          {gainDb.toFixed(1)} dB
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-18}
                        max={12}
                        step={0.5}
                        value={gainDb}
                        onChange={(e) => updateParams({ gainDb: parseFloat(e.target.value) })}
                        className="w-full ui-range-slider cursor-pointer"
                      />
                      <div className="flex justify-between text-[12px] text-[var(--text-secondary)] select-none font-mono">
                        <button
                          onClick={() => updateParams({ gainDb: -18 })}
                          className="hover:text-white transition-colors cursor-pointer"
                        >
                          -18 dB
                        </button>
                        <button
                          onClick={() => updateParams({ gainDb: 0 })}
                          className={`transition-colors cursor-pointer ${
                            gainDb === 0 ? "text-[var(--cyan)] font-bold" : "hover:text-white"
                          }`}
                        >
                          0 dB
                        </button>
                        <button
                          onClick={() => updateParams({ gainDb: 12 })}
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
                        const cmd = `Convolution: "${impulsePath || "impulse.wav"}"`;
                        navigator.clipboard.writeText(cmd).catch(() => {});
                        setApoCopied(true);
                        setTimeout(() => setApoCopied(false), 1800);
                      }}
                      className="flex items-center gap-2 rounded-xl border-0 bg-white/5 hover:bg-white/10 px-3.5 py-2 text-[12px] font-semibold text-slate-200 hover:text-white transition-all active:scale-95 cursor-pointer"
                    >
                      <CheckIcon className="h-3.5 w-3.5 text-[var(--cyan)]" />
                      <span>
                        {apoCopied ? tr("Скопировано") : tr("Скопировать директиву APO")}
                      </span>
                    </button>
                    {impulsePath && (
                      <span className="text-[12px] text-[var(--text-faint)] font-mono truncate max-w-[320px]">
                        {impulsePath.split(/[/\\]/).pop()}
                      </span>
                    )}
                  </div>
                </div>
              );
            })()}
      </ModalShell>

      <AutoEqModal
        isOpen={autoEqOpen}
        onClose={() => setAutoEqOpen(false)}
        onApplyParametric={handleApplyAutoEqParametric}
        onApplyGraphic={handleApplyAutoEqGraphic}
        zIndexClass="z-[650]"
      />

      <SavedProfilesModal
        isOpen={savedProfilesOpen}
        onClose={() => setSavedProfilesOpen(false)}
        onApplyProfile={handleApplyProfile}
        currentEqType={isParametric ? "parametric" : "graphic"}
        zIndexClass="z-[650]"
      />
    </>
  );
}
