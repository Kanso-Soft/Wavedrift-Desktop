import React, { useEffect, useState } from "react";
import { AVAILABLE_DSPS, createDspInstance, formatDspSummary, type DspItemConfig } from "../lib/dsp";
import type { VideoSettings } from "./videoSettings";
import { CinemaEqConfigModal, type CinemaEqItemPatch } from "./CinemaEqConfigModal";
import { tr, trf, useLanguage } from "../lib/i18n";
import { CloseIcon, SlidersIcon } from "../components/icons";

interface VideoEqualizerProps {
  isOpen: boolean;
  onClose: () => void;
  settings: VideoSettings;
  onUpdateSettings: (patch: Partial<VideoSettings>) => void;
}

function PlusIcon({ className = "w-3.5 h-3.5 flex-none" }: { className?: string }) {
  useLanguage();
  return (
    <svg width="14" height="14" style={{ minWidth: 14, minHeight: 14 }} className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="5" x2="12" y2="19" />
      <line x1="5" y1="12" x2="19" y2="12" />
    </svg>
  );
}

export const VideoEqualizerDrawer: React.FC<VideoEqualizerProps> = ({
  isOpen,
  onClose,
  settings,
  onUpdateSettings,
}) => {
  useLanguage();
  const [addMenuOpen, setAddMenuOpen] = useState(false);
  const [configuringItemId, setConfiguringItemId] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen || configuringItemId !== null) return;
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
  }, [isOpen, configuringItemId, onClose]);

  if (!isOpen) return null;

  const dspChain: DspItemConfig[] = settings.cinemaDsp.chain;
  const configuringItem = dspChain.find((i) => i.id === configuringItemId) ?? null;

  const handleToggleMasterDsp = () => {
    onUpdateSettings({ cinemaDsp: { ...settings.cinemaDsp, enabled: !settings.cinemaDsp.enabled } });
  };

  const handleToggleChainItem = (itemId: string) => {
    const nextChain = dspChain.map((item) =>
      item.id === itemId ? { ...item, enabled: !item.enabled } : item
    );
    onUpdateSettings({ cinemaDsp: { ...settings.cinemaDsp, chain: nextChain } });
  };

  const handleRemoveChainItem = (itemId: string) => {
    const nextChain = dspChain.filter((i) => i.id !== itemId);
    onUpdateSettings({ cinemaDsp: { ...settings.cinemaDsp, chain: nextChain } });
    if (configuringItemId === itemId) setConfiguringItemId(null);
  };

  const handleAddModule = (
    dspType: "equalizer_apo_param" | "equalizer_apo_graphic" | "equalizer_apo_convolution" | "convolver"
  ) => {
    const def = AVAILABLE_DSPS.find((d) => d.type === dspType);
    if (!def) return;
    const newItem = createDspInstance(def);
    const nextChain = [...dspChain, newItem];
    onUpdateSettings({ cinemaDsp: { enabled: true, chain: nextChain } });
    setConfiguringItemId(newItem.id);
    setAddMenuOpen(false);
  };

  const handleUpdateChainItem = (itemId: string, patch: CinemaEqItemPatch) => {
    const nextChain = dspChain.map((item) => {
      if (item.id !== itemId) return item;
      return {
        ...item,
        ...(patch.dspType !== undefined ? { dspType: patch.dspType } : {}),
        ...(patch.name !== undefined ? { name: patch.name } : {}),
        ...(patch.category !== undefined ? { category: patch.category } : {}),
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        params: patch.params ? { ...item.params, ...patch.params } : item.params,
      };
    });
    onUpdateSettings({ cinemaDsp: { ...settings.cinemaDsp, chain: nextChain } });
  };

  const handlePreampChange = (db: number) => {
    const clamped = Math.max(-20, Math.min(db, 20));
    onUpdateSettings({ cinemaPreampDb: clamped });
  };

  const enabledDspCount = dspChain.filter((i) => i.enabled).length;
  const preampDb = settings.cinemaPreampDb ?? 0;

  return (
    <div className="absolute right-0 top-0 bottom-0 w-96 max-w-[92vw] bg-[var(--bg-surface)]/95 backdrop-blur-md border-0 z-40 p-5 flex flex-col shadow-2xl animate-in slide-in-from-right duration-200 text-white">
      <div className="flex flex-shrink-0 items-center justify-between pb-3.5 border-0">
        <h3 className="text-[15px] font-bold text-white tracking-wide">
          {tr("Эквалайзер и DSP Cinema")}
        </h3>
        <button
          onClick={onClose}
          className="text-[var(--text-dim)] hover:text-[var(--text)] p-1.5 rounded-lg hover:bg-[var(--panel-2)] transition-colors border-0"
          title={tr("Закрыть")}
        >
          <CloseIcon className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto space-y-4 py-4 text-[12.5px] pr-1">
        {/* Section 1: Master DSP Toggle */}
        <div className="settings-group-card flex items-center justify-between shadow-sm border-0">
          <div>
            <div className="text-[13.5px] font-bold text-white flex items-center gap-2">
              <span>{tr("DSP эквалайзер Cinema")}</span>
              <span
                className={`text-[12.5px] font-mono font-bold px-2.5 py-0.5 rounded-full border-0 tabular-nums ${
                  settings.cinemaDsp.enabled && enabledDspCount > 0
                    ? "studio-badge-accent"
                    : "bg-white/10 text-[var(--text-dim)]"
                }`}
              >
                {settings.cinemaDsp.enabled ? trf("{0} акт.", enabledDspCount) : tr("ВЫКЛ")}
              </span>
            </div>
            <div className="text-[12.5px] text-zinc-300 mt-0.5">
              {tr("Независимая цепочка фильтров — параметрика и 31-полосный графический EQ")}
            </div>
          </div>
          <label
            className="ui-switch flex-none cursor-pointer"
            title={settings.cinemaDsp.enabled ? tr("Отключить DSP эквалайзер") : tr("Включить DSP эквалайзер")}
          >
            <input
              type="checkbox"
              checked={settings.cinemaDsp.enabled}
              onChange={handleToggleMasterDsp}
            />
            <span className="ui-slider-toggle" />
          </label>
        </div>

        {/* Section 2: Active DSP Chain Modules */}
        <div className="space-y-2">
          <div className="flex items-center justify-between text-[13.5px] font-bold text-white uppercase tracking-wider px-1">
            <span>{tr("Активные модули")}</span>
            <span className="font-mono text-[12.5px] text-zinc-300 tabular-nums">{dspChain.length} {tr("шт.")}</span>
          </div>

          {dspChain.length === 0 ? (
            <div className="p-4 rounded-2xl bg-[var(--bg-surface-elevated)] border-0 text-center text-zinc-300 text-[12.5px] leading-relaxed space-y-1 shadow-sm">
              <div>{tr("Модули пока не добавлены.")}</div>
              <div className="text-[12.5px] text-zinc-300">
                {tr("Нажмите «Добавить модуль» ниже, чтобы создать параметрический или графический EQ")}
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              {dspChain.map((item) => {
                return (
                  <div
                    key={item.id}
                    className={`flex items-center gap-2.5 p-3 rounded-2xl border-0 transition-all ${
                      item.enabled && settings.cinemaDsp.enabled
                        ? "bg-[var(--bg-surface-elevated)] shadow-sm"
                        : "bg-[var(--bg-well)] opacity-60"
                    }`}
                  >
                    <label
                      onClick={(e) => {
                        e.stopPropagation();
                      }}
                      className="ui-switch flex-none cursor-pointer"
                      title={item.enabled ? tr("Отключить модуль") : tr("Включить модуль")}
                    >
                      <input
                        type="checkbox"
                        checked={item.enabled}
                        onChange={() => handleToggleChainItem(item.id)}
                      />
                      <span className="ui-slider-toggle" />
                    </label>
                    <SlidersIcon className="w-3.5 h-3.5 text-[var(--accent)] flex-none" />
                    <div className="min-w-0 flex-1">
                      <div className="font-bold text-[13px] text-white truncate">{tr(item.name)}</div>
                      <div className="text-[12.5px] text-zinc-300 truncate mt-0.5 font-mono tabular-nums">
                        {formatDspSummary(item)}
                      </div>
                    </div>
                    <button
                      onClick={() => setConfiguringItemId(item.id)}
                      title={tr("Настроить модуль")}
                      className="flex-none w-7 h-7 flex items-center justify-center rounded-lg text-[var(--text-dim)] hover:text-[var(--accent)] hover:bg-[var(--panel-3)] transition-colors cursor-pointer border-0"
                    >
                      <SlidersIcon className="w-3.5 h-3.5" />
                    </button>
                    <button
                      onClick={() => handleRemoveChainItem(item.id)}
                      title={tr("Удалить модуль")}
                      className="flex-none w-6 h-6 flex items-center justify-center rounded-lg text-[var(--text-dim)] hover:text-[var(--accent)] hover:bg-[var(--accent)]/15 transition-colors border-0 cursor-pointer"
                    >
                      <CloseIcon className="w-3.5 h-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {/* Add module entry point */}
          <div className="relative">
            <button
              onClick={() => setAddMenuOpen((v) => !v)}
              className="w-full flex items-center justify-center gap-1.5 p-2.5 rounded-xl border-0 bg-white/5 hover:bg-white/10 text-[var(--text-dim)] hover:text-[var(--accent)] transition-colors text-[12.5px] font-semibold cursor-pointer shadow-sm"
            >
              <PlusIcon className="w-3.5 h-3.5" />
              <span>{tr("Добавить модуль")}</span>
            </button>
            {addMenuOpen && (
              <div className="absolute left-0 right-0 top-full mt-1.5 z-20 rounded-2xl border-0 bg-[var(--bg-surface-elevated)] shadow-2xl overflow-hidden backdrop-blur-2xl">
                <button
                  onClick={() => handleAddModule("equalizer_apo_param")}
                  className="w-full text-left px-3.5 py-2.5 text-[12.5px] text-white hover:bg-white/5 transition-colors border-0"
                >
                  <div className="font-semibold">{tr("Параметрический EQ")}</div>
                  <div className="text-[12.5px] text-zinc-300 mt-0.5">{tr("Именованные полосы, живая кривая АЧХ")}</div>
                </button>
                <button
                  onClick={() => handleAddModule("equalizer_apo_graphic")}
                  className="w-full text-left px-3.5 py-2.5 text-[12.5px] text-white hover:bg-white/5 transition-colors border-0"
                >
                  <div className="font-semibold">{tr("Графический EQ (31 полоса)")}</div>
                  <div className="text-[12.5px] text-zinc-300 mt-0.5">{tr("Equalizer APO GraphicEQ, точная FIR-сетка частот")}</div>
                </button>
                <button
                  onClick={() => handleAddModule("equalizer_apo_convolution")}
                  className="w-full text-left px-3.5 py-2.5 text-[12.5px] text-white hover:bg-white/5 transition-colors border-0"
                >
                  <div className="font-semibold">{tr("Сверточный процессор (IR Convolver)")}</div>
                  <div className="text-[12.5px] text-zinc-300 mt-0.5">{tr("Импульсы помещений и наушников (.wav, .flac)")}</div>
                </button>
                <button
                  onClick={() => handleAddModule("convolver")}
                  className="w-full text-left px-3.5 py-2.5 text-[12.5px] text-white hover:bg-white/5 transition-colors border-0"
                >
                  <div className="font-semibold">{tr("Реверберация зала (Convolver)")}</div>
                  <div className="text-[12.5px] text-zinc-300 mt-0.5">{tr("Встроенные импульсы комнаты, студии и зала")}</div>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Section 3: Global Preamp — independent of any loaded EQ profile */}
        <div className="bg-[var(--bg-surface-elevated)] p-4 rounded-2xl border-0 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <div className="text-[13.5px] font-bold text-white flex items-center gap-2">
                <span>{tr("Преамп DSP")}</span>
              </div>
              <div className="text-[12.5px] text-zinc-300 mt-0.5">
                {tr("Дополнительное усиление независимо от загруженного профиля")}
              </div>
            </div>
            {preampDb !== 0 && (
              <button
                onClick={() => handlePreampChange(0)}
                className="text-[12.5px] font-mono tabular-nums px-2.5 py-1 rounded-xl bg-white/10 hover:bg-white/15 text-[var(--text-dim)] hover:text-white border-0 transition-colors flex-none shadow-sm cursor-pointer"
                title={tr("Сбросить в 0 dB")}
              >
                {tr("Сброс")}
              </button>
            )}
          </div>
          <div className="flex items-center justify-between text-[12.5px]">
            <span className="text-zinc-300">{tr("Усиление:")}</span>
            <span className={`font-mono tabular-nums font-bold ${preampDb !== 0 ? "text-[var(--accent)]" : "text-zinc-300"}`}>
              {preampDb > 0 ? "+" : ""}
              {preampDb.toFixed(1)} dB
            </span>
          </div>
          <input
            type="range"
            min={-20}
            max={20}
            step={0.5}
            value={preampDb}
            onChange={(e) => handlePreampChange(parseFloat(e.target.value))}
            className="w-full accent-[var(--accent)] cursor-pointer h-1.5"
          />
          <div className="flex justify-between text-[12.5px] text-zinc-300 font-mono tabular-nums">
            <span>-20 dB</span>
            <span>0 dB</span>
            <span>+20 dB</span>
          </div>
          <div className="text-[12.5px] text-zinc-300 leading-relaxed pt-1 border-0">
            {tr("Дополняет громкость плеера — итоговая громкость = громкость × преамп.")}
          </div>
        </div>

        {/* Section 4: 3-Mode Output Safety Limiter */}
        <div className="bg-[var(--bg-surface-elevated)] p-4 rounded-2xl border-0 shadow-sm space-y-3">
          <div>
            <div className="text-[13.5px] font-bold text-white flex items-center justify-between gap-2">
              <span>{tr("Защита выхода от клиппинга (Output Safety)")}</span>
              <span className="text-[12px] font-mono text-cyan-300 bg-cyan-500/15 px-2 py-0.5 rounded-md">
                {(settings.outputLimiterMode ?? "off") === "off"
                  ? tr("Без лимитера")
                  : settings.outputLimiterMode === "soft_clip"
                  ? "Soft Clip"
                  : "Lookahead"}
              </span>
            </div>
            <div className="text-[12.5px] text-zinc-300 mt-1 leading-relaxed">
              {(settings.outputLimiterMode ?? "off") === "off"
                ? tr("Прямой вывод 32-bit float в аудиодвижок Windows без компрессора/лимитера.")
                : settings.outputLimiterMode === "soft_clip"
                ? tr("Мягко закругляет только пики выше 0 dBFS без снижения общей громкости (без пампа). Всё ≤ 0 dBFS проходит 100% bit-exact.")
                : tr("Плавное упреждающее ограничение огибающей с настраиваемым порогом Ceiling.")}
            </div>
          </div>

          <div className="grid grid-cols-3 gap-1.5">
            {(
              [
                { key: "off", label: tr("Выкл") },
                { key: "soft_clip", label: "Soft Clip" },
                { key: "limiter", label: "Lookahead" },
              ] as const
            ).map((opt) => {
              const active = (settings.outputLimiterMode ?? "off") === opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() =>
                    onUpdateSettings({
                      outputLimiterMode: opt.key,
                      hardLimiterEnabled: opt.key === "limiter",
                    })
                  }
                  className={`min-h-[34px] rounded-xl px-2 py-1.5 text-[12px] font-semibold transition-all cursor-pointer ${
                    active
                      ? "bg-[var(--accent)] text-[#090a14] font-bold shadow-sm"
                      : "bg-[var(--bg-well)] text-white/80 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {(settings.outputLimiterMode ?? "off") === "limiter" && (
            <div className="pt-2 border-0 space-y-2">
              <div className="flex items-center justify-between text-[12.5px]">
                <span className="text-zinc-300">{tr("Порог среза пиков (Ceiling):")}</span>
                <span className="font-mono tabular-nums font-bold text-[var(--accent)]">
                  {(settings.hardLimiterThresholdDb ?? 0).toFixed(1)} dB
                </span>
              </div>
              <input
                type="range"
                min={-12}
                max={0}
                step={0.5}
                value={settings.hardLimiterThresholdDb ?? 0}
                onChange={(e) => onUpdateSettings({ hardLimiterThresholdDb: parseFloat(e.target.value) })}
                className="w-full accent-[var(--accent)] cursor-pointer h-1.5"
              />
              <div className="flex justify-between text-[12.5px] text-zinc-300 font-mono tabular-nums">
                <span>{tr("-12 dB (Мягко/Ночной)")}</span>
                <span>-6 dB</span>
                <span>{tr("0 dB (Максимум)")}</span>
              </div>
            </div>
          )}
        </div>

        {/* Section 5: Dialogue Boost */}
        <div className="flex items-center justify-between bg-[var(--bg-surface-elevated)] p-4 rounded-2xl border-0 shadow-sm">
          <div>
            <div className="text-[13.5px] font-bold text-white">
              {tr("Усиление диалогов и речи")}
            </div>
            <div className="text-[12.5px] text-zinc-300 mt-0.5">
              {tr("Выравнивает громкость и усиливает тихие диалоги в фильмах")}
            </div>
          </div>
          <label
            className="ui-switch flex-none cursor-pointer"
            title={settings.dialogueBoost ? tr("Отключить усиление диалогов") : tr("Включить усиление диалогов")}
          >
            <input
              type="checkbox"
              checked={settings.dialogueBoost}
              onChange={() => onUpdateSettings({ dialogueBoost: !settings.dialogueBoost })}
            />
            <span className="ui-slider-toggle" />
          </label>
        </div>
      </div>

      <CinemaEqConfigModal
        item={configuringItem}
        onClose={() => setConfiguringItemId(null)}
        onUpdateItem={handleUpdateChainItem}
      />
    </div>
  );
};
