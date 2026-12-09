import { memo, useEffect, useMemo, useState } from "react";
import {
  searchAutoEqModels,
  fetchAutoEqProfileText,
  updateAutoEqIndexFromGithub,
  getAutoEqLastUpdated,
  type AutoEqHeadphoneModel,
  type AutoEqProfile,
} from "../lib/autoeq";
import { parseEqualizerApoConfig, type EqualizerApoParsed, type ParametricBand } from "../lib/dsp";
import { saveEqProfile } from "../lib/eqProfiles";
import { tr, trf, useLanguage } from "../lib/i18n";
import { ModalShell } from "./ModalShell";
import { CloseIcon, HeadphonesIcon, RefreshIcon, SearchIcon } from "./icons";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  onApplyParametric?: (bands: ParametricBand[], preamp: number, modelName: string, source: string) => void;
  onApplyGraphic?: (bands: number[], preamp: number, modelName: string, source: string, frequencies?: number[]) => void;
  initialQuery?: string;
  zIndexClass?: string;
}

const POPULAR_BRANDS = [
  "Sennheiser",
  "Sony",
  "Beyerdynamic",
  "Hifiman",
  "Apple",
  "Audio-Technica",
  "Moondrop",
  "AKG",
  "Audeze",
  "Bose",
  "Shure",
  "Focal",
];

export const AutoEqModal = memo(function AutoEqModal({
  isOpen,
  onClose,
  onApplyParametric,
  onApplyGraphic,
  initialQuery = "",
  zIndexClass,
}: Props) {
  useLanguage();
  const [search, setSearch] = useState(initialQuery);
  const [selectedModel, setSelectedModel] = useState<AutoEqHeadphoneModel | null>(null);
  const [selectedProfileIdx, setSelectedProfileIdx] = useState<number>(0);
  const [format, setFormat] = useState<"parametric" | "graphic">("parametric");
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [profileText, setProfileText] = useState<string | null>(null);
  const [parsedData, setParsedData] = useState<EqualizerApoParsed | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [syncingGithub, setSyncingGithub] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<string | null>(getAutoEqLastUpdated());
  const [copied, setCopied] = useState(false);

  // Search results
  const searchResults = useMemo(() => {
    return searchAutoEqModels(search, 100);
  }, [search]);

  // Auto-select first model when search results change
  useEffect(() => {
    if (searchResults.length > 0 && (!selectedModel || !searchResults.some((m) => m.name === selectedModel.name))) {
      setSelectedModel(searchResults[0]);
      setSelectedProfileIdx(0);
    }
  }, [searchResults, selectedModel]);

  // Active profile
  const activeProfile: AutoEqProfile | null = useMemo(() => {
    if (!selectedModel || selectedModel.profiles.length === 0) return null;
    return selectedModel.profiles[selectedProfileIdx] ?? selectedModel.profiles[0];
  }, [selectedModel, selectedProfileIdx]);

  // Load profile text when activeProfile or format changes
  useEffect(() => {
    if (!isOpen || !activeProfile) {
      setProfileText(null);
      setParsedData(null);
      return;
    }

    let isMounted = true;
    setLoadingProfile(true);
    setErrorMsg(null);

    fetchAutoEqProfileText(activeProfile, format)
      .then((text) => {
        if (!isMounted) return;
        setProfileText(text);
        const parsed = parseEqualizerApoConfig(text);
        setParsedData(parsed);
      })
      .catch((err) => {
        if (!isMounted) return;
        console.error("AutoEq fetch error:", err);
        setErrorMsg(err.message || tr("Ошибка загрузки профиля с GitHub"));
        setProfileText(null);
        setParsedData(null);
      })
      .finally(() => {
        if (isMounted) setLoadingProfile(false);
      });

    return () => {
      isMounted = false;
    };
  }, [isOpen, activeProfile, format]);

  // Sync index from GitHub
  const handleSyncGithub = async () => {
    setSyncingGithub(true);
    setSyncNotice(null);
    try {
      const res = await updateAutoEqIndexFromGithub();
      setLastUpdated(res.updatedAt);
      setSyncNotice(trf("База успешно обновлена: {0} моделей ({1} профилей).", res.modelsCount, res.profilesCount));
      setTimeout(() => setSyncNotice(null), 5000);
    } catch (err: any) {
      setSyncNotice(trf("Ошибка синхронизации: {0}", err.message || err));
    } finally {
      setSyncingGithub(false);
    }
  };

  const handleApply = () => {
    if (!parsedData || !selectedModel || !activeProfile) return;

    if (format === "parametric" && onApplyParametric) {
      saveEqProfile({
        name: `${selectedModel.name} (${activeProfile.source})`,
        eqType: "parametric",
        source: "autoeq",
        preamp: parsedData.preamp,
        bands: parsedData.bands,
        notes: trf("AutoEq профиль: {0} от {1}", selectedModel.name, activeProfile.source),
      });
      onApplyParametric(parsedData.bands, parsedData.preamp, selectedModel.name, activeProfile.source);
      onClose();
    } else if (format === "graphic" && onApplyGraphic) {
      const bands = parsedData.graphicEqBands ?? [];
      const frequencies = parsedData.graphicEqFrequencies;
      saveEqProfile({
        name: `${selectedModel.name} (${activeProfile.source})`,
        eqType: "graphic",
        source: "autoeq",
        preamp: parsedData.preamp,
        graphicBands: bands,
        graphicFrequencies: frequencies,
        notes: trf("AutoEq GraphicEQ-профиль ({0} полос): {1} от {2}", bands.length, selectedModel.name, activeProfile.source),
      });
      onApplyGraphic(bands, parsedData.preamp, selectedModel.name, activeProfile.source, frequencies);
      onClose();
    }
  };

  const handleCopyConfig = () => {
    if (profileText) {
      navigator.clipboard.writeText(profileText);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <ModalShell
      isOpen={isOpen}
      onClose={onClose}
      size="wide"
      heightMode="fixed"
      zIndexClass={zIndexClass}
      bodyClassName="p-0 flex flex-col overflow-hidden"
      icon={
        <span className="flex h-9 w-9 flex-none items-center justify-center rounded-xl bg-cyan-500/20 text-cyan-400">
          <HeadphonesIcon className="h-5 w-5" />
        </span>
      }
      title={
        <span className="flex items-center gap-2">
          <span>{tr("База профилей AutoEq (6000+ наушников)")}</span>
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[12px] font-mono font-semibold bg-[var(--accent)]/15 text-[var(--accent)] border-0 whitespace-nowrap">
            AutoEq + Oratory1990 + Crinacle
          </span>
        </span>
      }
      subtitle={tr("Калибровочные кривые по стандарту Harman Target для компенсации неравномерности АЧХ")}
      headerActions={
        <button
          type="button"
          onClick={handleSyncGithub}
          disabled={syncingGithub}
          title={tr("Загрузить самое свежее обновление базы с официального GitHub репозитория AutoEq")}
          className="flex h-[34px] items-center gap-1.5 rounded-xl bg-white/5 px-3.5 text-[12.5px] font-semibold text-white hover:bg-white/10 transition-colors disabled:opacity-50 border-0 cursor-pointer"
        >
          <RefreshIcon className={`h-3.5 w-3.5 ${syncingGithub ? "animate-spin" : ""}`} />
          <span>{syncingGithub ? tr("Синхронизация...") : tr("Обновить с GitHub")}</span>
        </button>
      }
    >
        {/* Sync notification banner */}
        {syncNotice && (
          <div className="border-0 shadow-sm bg-cyan-950/60 px-5 py-2.5 text-[12.5px] text-cyan-200 flex items-center justify-between flex-none">
            <span>{syncNotice}</span>
            <button onClick={() => setSyncNotice(null)} className="text-cyan-400 hover:text-white p-1">
              <CloseIcon className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Search & Quick Brands */}
        <div className="border-0 p-4 bg-[var(--bg-surface)] space-y-3 flex-none">
          <div className="relative">
            <input
              type="text"
              autoFocus
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={tr("Поиск по 6,000+ моделям наушников (например: HD 600, WH-1000XM4, DT 770, AirPods Max, Sundara)...")}
              className="w-full h-11 rounded-xl border-0 bg-[var(--bg-well)] px-4 pl-10 text-[13.5px] font-medium text-white placeholder:text-[var(--text-muted)] focus:ring-2 focus:ring-[var(--accent)] focus:outline-none transition-all shadow-inner"
            />
            <span className="absolute left-3.5 top-3.5 text-[var(--text-muted)]">
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="8" />
                <line x1="21" y1="21" x2="16.65" y2="16.65" />
              </svg>
            </span>
            {search && (
              <button
                type="button"
                onClick={() => setSearch("")}
                title={tr("Очистить поиск")}
                className="absolute right-3.5 top-3.5 text-[var(--text-muted)] hover:text-white transition-colors"
              >
                <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <line x1="18" y1="6" x2="6" y2="18" />
                  <line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            )}
          </div>

          {/* Quick brand chips */}
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <span className="text-[12px] font-bold text-[var(--text-muted)] uppercase tracking-wider mr-1 select-none">
              {tr("Бренды:")}
            </span>
            {POPULAR_BRANDS.map((brand) => {
              const isSelected = search.toLowerCase() === brand.toLowerCase();
              return (
                <button
                  key={brand}
                  type="button"
                  onClick={() => setSearch(isSelected ? "" : brand)}
                  className={`h-7 px-3 rounded-full text-[12px] font-semibold transition-all border-0 ${
                    isSelected
                      ? "bg-[var(--accent)] text-[#0b0f19] font-bold"
                      : "bg-white/5 text-[var(--text-secondary)] hover:bg-white/10 hover:text-white"
                  }`}
                >
                  {brand}
                </button>
              );
            })}
          </div>
        </div>

        {/* Main Content: Split Master-Detail */}
        <div className="flex flex-1 min-h-0 overflow-hidden">
          {/* Left Column: Models List */}
          <div className="w-2/5 min-h-0 border-r-0 overflow-y-auto bg-[var(--bg-well)] flex flex-col">
            <div className="px-4 py-2.5 text-[12px] uppercase font-bold text-[var(--text-secondary)] tracking-wider border-0 bg-[var(--bg-surface)] flex justify-between items-center shadow-sm sticky top-0 z-10">
              <span>{tr("Найдено моделей:")} {searchResults.length}</span>
              {lastUpdated && <span className="font-mono text-[12px] text-[var(--text-muted)] normal-case tabular-nums">{tr("Обновлено:")} {lastUpdated}</span>}
            </div>

            {searchResults.length === 0 ? (
              <div className="p-8 text-center text-[13px] text-[var(--text-muted)]">
                {tr("Модели по запросу «")}{search}{tr("» не найдены. Попробуйте изменить формулировку.")}
              </div>
            ) : (
              <div className="p-2 space-y-1">
                {searchResults.map((model) => {
                  const isSelected = selectedModel?.name === model.name;
                  return (
                    <button
                      key={model.name}
                      type="button"
                      onClick={() => {
                        setSelectedModel(model);
                        setSelectedProfileIdx(0);
                      }}
                      className={`w-full text-left px-3.5 py-2.5 rounded-xl transition-all flex items-center justify-between border-0 ${
                        isSelected
                          ? "bg-[var(--accent)]/15 text-white shadow-sm font-semibold ring-1 ring-[var(--accent)]/40"
                          : "text-[var(--text-secondary)] hover:bg-white/5 hover:text-white"
                      }`}
                    >
                      <div className="pr-2 min-w-0">
                        <div className="text-[13.5px] font-semibold text-white truncate">{model.name}</div>
                        <div className="text-[12px] text-[var(--text-muted)] truncate mt-0.5">
                          {tr("Источники:")} {model.profiles.map((p) => decodeURIComponent(p.source.split(" ")[0])).join(", ")}
                        </div>
                      </div>
                      <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-mono tabular-nums font-medium ${
                        isSelected
                          ? "bg-[var(--accent)]/25 text-[var(--accent)]"
                          : "bg-white/5 text-[var(--text-muted)]"
                      }`}>
                        {model.profiles.length} {model.profiles.length === 1 ? tr("замер") : tr("замера")}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right Column: Selected Model Details & Profile Preview */}
          <div className="w-3/5 min-h-0 flex flex-col bg-[var(--bg-canvas)] overflow-hidden">
            {selectedModel ? (
              <>
                <div className="flex-1 min-h-0 overflow-y-auto p-6 space-y-4">
                {/* Model Header */}
                <div>
                  <div className="text-[12px] uppercase font-bold text-[var(--accent)] tracking-wider">
                    {tr("Выбранная модель")}
                  </div>
                  <h3 className="text-xl font-bold text-white mt-0.5 tracking-tight">{selectedModel.name}</h3>
                </div>

                {/* Multiple Measurement Sources Selector */}
                <div className="space-y-2">
                  <label className="text-[12.5px] font-semibold text-white flex items-center justify-between">
                    <span>{tr("Доступные замеры и калибровки (")}{selectedModel.profiles.length}):</span>
                    <span className="text-[12px] text-[var(--text-muted)]">
                      {tr("Рекомендуется: oratory1990 или crinacle")}
                    </span>
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {selectedModel.profiles.map((p, idx) => {
                      const isSelected = selectedProfileIdx === idx;
                      const sourceDecoded = decodeURIComponent(p.source);
                      const targetDecoded = decodeURIComponent(p.path.split("/")[1] || "harman");
                      const isOratory = sourceDecoded.toLowerCase().includes("oratory");
                      const isCrinacle = sourceDecoded.toLowerCase().includes("crinacle");
                      return (
                        <button
                          key={p.path}
                          type="button"
                          onClick={() => setSelectedProfileIdx(idx)}
                          className={`flex flex-col text-left px-3.5 py-2.5 rounded-xl border-0 transition-all ${
                            isSelected
                              ? "bg-[var(--accent)]/20 text-white shadow-md font-medium ring-1 ring-[var(--accent)]/50"
                              : "bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)]/80 hover:text-white"
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-[13px] font-semibold">{sourceDecoded}</span>
                            {(isOratory || isCrinacle) && (
                              <span className="px-2 py-0.5 rounded-full text-[12px] font-bold bg-emerald-500/15 text-emerald-400">
                                {tr("Топ")}
                              </span>
                            )}
                          </div>
                          <span className="text-[12px] text-[var(--text-muted)] truncate mt-1 font-mono">
                            {targetDecoded}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Format Toggle (Parametric vs Graphic 31) */}
                <div className="flex items-center gap-3 border-0 pb-1">
                  <span className="text-[13px] font-semibold text-white">{tr("Формат эквалайзера:")}</span>
                  <div className="inline-flex rounded-xl bg-[var(--bg-well)] p-1 border-0">
                    <button
                      type="button"
                      onClick={() => setFormat("parametric")}
                      className={`px-3.5 py-1.5 rounded-lg text-[12.5px] font-semibold transition-all border-0 ${
                        format === "parametric"
                          ? "bg-[var(--accent)]/20 text-[var(--accent)] shadow-sm font-bold"
                          : "text-[var(--text-secondary)] hover:text-white"
                      }`}
                    >
                      {tr("Параметрический (PEQ)")}
                    </button>
                    <button
                      type="button"
                      onClick={() => setFormat("graphic")}
                      className={`px-3.5 py-1.5 rounded-lg text-[12.5px] font-semibold transition-all border-0 ${
                        format === "graphic"
                          ? "bg-[var(--accent)]/20 text-[var(--accent)] shadow-sm font-bold"
                          : "text-[var(--text-secondary)] hover:text-white"
                      }`}
                    >
                      GraphicEQ
                    </button>
                  </div>
                </div>

                {/* Profile Live Preview / Content */}
                <div className="flex-1 space-y-3">
                  {loadingProfile ? (
                    <div className="flex flex-col items-center justify-center p-12 space-y-2 text-[var(--text-dim)]">
                      <svg className="h-6 w-6 animate-spin text-[var(--cyan)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="23 4 23 10 17 10" />
                        <polyline points="1 20 1 14 7 14" />
                        <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
                      </svg>
                      <span className="text-[12.5px]">{tr("Загрузка профиля калибровки с GitHub...")}</span>
                    </div>
                  ) : errorMsg ? (
                    <div className="rounded-xl border-0 bg-red-950/40 p-4 text-[12.5px] text-red-200 shadow-sm">
                      {errorMsg}
                    </div>
                  ) : parsedData ? (
                    <div className="space-y-3">
                      {/* Preamp Badge */}
                      <div className="flex items-center justify-between rounded-xl bg-[var(--bg-surface-elevated)] p-4 border-0 shadow-sm">
                        <div>
                          <div className="text-[12px] text-[var(--text-muted)] uppercase font-bold tracking-wider">
                            {tr("Компенсация пред-усиления (Preamp)")}
                          </div>
                          <div className="text-xl font-bold text-[var(--accent)] font-mono mt-0.5 tabular-nums">
                            {parsedData.preamp >= 0 ? "+" : ""}
                            {parsedData.preamp.toFixed(1)} dB
                          </div>
                        </div>
                        <div className="text-[12.5px] text-[var(--text-secondary)] max-w-xs text-right leading-relaxed">
                          {tr("Предотвращает цифровой клиппинг при подъеме частот")}
                        </div>
                      </div>

                      {/* Filter Bands Summary */}
                      {format === "parametric" && parsedData.bands.length > 0 && (
                        <div className="space-y-2">
                          <span className="text-[13px] font-semibold text-white">
                            {tr("Параметры полос фильтрации (")}{parsedData.bands.length}):
                          </span>
                          <div className="max-h-48 overflow-y-auto rounded-xl border-0 bg-[var(--bg-well)] shadow-inner">
                            <table className="w-full text-left text-[12.5px]">
                              <thead>
                                <tr className="border-0 bg-white/5 text-[12px] uppercase tracking-wider text-[var(--text-secondary)] font-bold sticky top-0 z-10 backdrop-blur-sm">
                                  <th className="py-2.5 px-3">{tr("Тип")}</th>
                                  <th className="py-2.5 px-3">{tr("Частота")}</th>
                                  <th className="py-2.5 px-3">{tr("Усиление")}</th>
                                  <th className="py-2.5 px-3">{tr("Добротность (Q)")}</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-white/5 font-mono tabular-nums text-[12.5px]">
                                {parsedData.bands.map((b, i) => (
                                  <tr key={b.id || i} className="hover:bg-white/5 transition-colors">
                                    <td className="py-2 px-3 font-bold text-[var(--accent)]">
                                      <span className="px-2 py-0.5 rounded-md bg-[var(--accent)]/15 text-[var(--accent)]">
                                        {b.type}
                                      </span>
                                    </td>
                                    <td className="py-2 px-3 text-white font-medium tabular-nums">{Math.round(b.freq)} Hz</td>
                                    <td className={`py-2 px-3 font-bold tabular-nums ${b.gain > 0 ? "text-emerald-400" : b.gain < 0 ? "text-rose-400" : "text-white"}`}>
                                      {b.gain > 0 ? "+" : ""}{b.gain.toFixed(1)} dB
                                    </td>
                                    <td className="py-2 px-3 text-[var(--text-secondary)] tabular-nums">{b.q.toFixed(2)}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}

                      {/* Raw text preview toggle */}
                      <details className="text-[12.5px] text-[var(--text-muted)] group">
                        <summary className="cursor-pointer hover:text-white font-medium select-none flex items-center gap-1.5">
                          <svg className="w-3.5 h-3.5 transition-transform group-open:rotate-90 text-[var(--accent)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="9 18 15 12 9 6" />
                          </svg>
                          <span>{tr("Исходный текст Equalizer APO...")}</span>
                        </summary>
                        <pre className="mt-2 p-3.5 rounded-xl border-0 bg-[var(--bg-canvas)] text-[12px] font-mono text-[var(--accent)] overflow-x-auto max-h-36 leading-relaxed">
                          {profileText}
                        </pre>
                      </details>
                    </div>
                  ) : null}
                </div>
                </div>

                {/* Pinned Footer Action Buttons */}
                <div className="flex-none px-6 py-3.5 flex flex-wrap items-center justify-between gap-2.5 border-0 bg-[var(--bg-surface)]">
                  <button
                    type="button"
                    onClick={handleCopyConfig}
                    disabled={!profileText}
                    className="h-10 flex items-center gap-2 rounded-xl bg-white/5 border-0 px-4 text-[13px] font-semibold text-white hover:bg-white/10 transition-colors disabled:opacity-40 whitespace-nowrap"
                  >
                    {copied ? (
                      <>
                        <svg className="h-4 w-4 text-emerald-400" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                        <span className="text-emerald-400">{tr("Скопировано!")}</span>
                      </>
                    ) : (
                      <>
                        <svg className="h-4 w-4 text-[var(--text-muted)]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                          <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                        </svg>
                        <span>{tr("Скопировать конфиг APO")}</span>
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={handleApply}
                    disabled={!parsedData || loadingProfile}
                    className="h-10 px-5 rounded-xl bg-[var(--accent)] text-[#0b0f19] font-bold text-[13.5px] hover:brightness-110 active:brightness-95 transition-all flex items-center gap-2 shadow-[0_0_16px_var(--accent-glow)] disabled:opacity-50 disabled:pointer-events-none whitespace-nowrap"
                  >
                    <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                      <polyline points="20 6 9 17 4 12" />
                    </svg>
                    <span>
                      {format === "parametric"
                        ? tr("Применить к параметрическому EQ")
                        : trf("Применить к графическому EQ{0}", parsedData?.graphicEqBands?.length ? trf(" ({0} полос)", parsedData.graphicEqBands.length) : "")}
                    </span>
                  </button>
                </div>
              </>
            ) : (
              <div className="flex flex-col items-center justify-center flex-1 text-[var(--text-dim)]">
                <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white/5 text-[var(--text-dim)] mb-2">
                  <SearchIcon className="h-6 w-6" />
                </div>
                <span className="text-[13px]">{tr("Выберите модель наушников слева")}</span>
              </div>
            )}
          </div>
        </div>
    </ModalShell>
  );
});
