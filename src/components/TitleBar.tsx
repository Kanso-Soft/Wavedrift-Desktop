import { useCallback, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { library } from "../api";
import { ReplayGainPill } from "./ReplayGainPill";
import { APP_THEMES, applyAppTheme } from "../lib/themes";
import {
  BUILTIN_DSP_PRESETS,
  cloneDspChain,
  formatDspTargetLabel,
  isDspItemRoutedToDevice,
  normalizeDeviceKey,
  type DspItemConfig,
} from "../lib/dsp";
import { tr, trf, useLanguage } from "../lib/i18n";
import { LanguageDropdown } from "./LanguageDropdown";
import type { WavedriftSettings } from "../lib/settings";
import type { ScanProgressPayload } from "../types";

interface TitleBarProps {
  safeModeModalReason: "crash" | "shift_key" | null;
  scan: ScanProgressPayload | null;
  onCancelScan: () => void;
  settings: WavedriftSettings;
  updateSettings: (patch: Partial<WavedriftSettings>) => void;
  activeOutputDevice: string | null;
  effectiveDspChain: DspItemConfig[];
  onSyncOutputDevices: () => void;
  onOpenDspManager: () => void;
  onOpenCommandPalette?: () => void;
}

export function TitleBar({
  safeModeModalReason,
  scan,
  onCancelScan,
  settings,
  updateSettings,
  activeOutputDevice,
  effectiveDspChain,
  onSyncOutputDevices,
  onOpenDspManager,
  onOpenCommandPalette,
}: TitleBarProps) {
  useLanguage();
  const [isWindowMaximized, setIsWindowMaximized] = useState(false);
  const [themeDropdownOpen, setThemeDropdownOpen] = useState(false);
  const themeDropdownRef = useRef<HTMLDivElement>(null);
  const [dspDropdownOpen, setDspDropdownOpen] = useState(false);
  const dspDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    try {
      const win = getCurrentWindow();
      const checkMax = async () => setIsWindowMaximized(await win.isMaximized());
      checkMax();
      win.onResized(checkMax).then((fn) => { unlisten = fn; }).catch(() => {});
    } catch {}
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  const handleWindowMinimize = useCallback(async () => {
    try {
      await getCurrentWindow().minimize();
    } catch {
      invoke("minimize_app").catch(() => {});
    }
  }, []);

  const handleWindowToggleMaximize = useCallback(async () => {
    try {
      const win = getCurrentWindow();
      setIsWindowMaximized((prev) => !prev);
      await win.toggleMaximize();
      setIsWindowMaximized(await win.isMaximized());
    } catch {
      invoke("toggle_maximize_app").then((res) => setIsWindowMaximized(Boolean(res))).catch(() => {});
    }
  }, []);

  const handleWindowClose = useCallback(async () => {
    try {
      await getCurrentWindow().close();
    } catch {
      invoke("close_app").catch(() => {});
    }
  }, []);

  const handleHeaderDoubleClick = useCallback(
    (e: React.MouseEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest('button, input, select, .no-drag, [role="button"], [data-tauri-drag-region="false"]')) {
        return;
      }
      handleWindowToggleMaximize();
    },
    [handleWindowToggleMaximize],
  );

  useEffect(() => {
    if (!themeDropdownOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (themeDropdownRef.current && !themeDropdownRef.current.contains(e.target as Node)) {
        setThemeDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setThemeDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [themeDropdownOpen]);

  useEffect(() => {
    if (!dspDropdownOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (dspDropdownRef.current && !dspDropdownRef.current.contains(e.target as Node)) {
        setDspDropdownOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setDspDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutsideClick);
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", handleOutsideClick);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [dspDropdownOpen]);

  const customProfiles = settings.dspCustomPresets ?? [];
  const activeProfile =
    customProfiles.find((p) => p.id === settings.activeDspProfileId) ??
    BUILTIN_DSP_PRESETS.find((p) => p.id === settings.activeDspProfileId) ??
    null;
  const totalEnabledCount = (settings.dspChain ?? []).filter((d) => d.enabled).length;
  const routedCount = effectiveDspChain.length;
  const profileLabel = !settings.dspMasterEnabled
    ? "DSP: Bypass"
    : activeProfile
    ? `DSP: ${tr(activeProfile.name)}`
    : `DSP (${routedCount})`;

  return (
    <div className="app-titlebar" role="banner" data-tauri-drag-region onDoubleClick={handleHeaderDoubleClick}>
      <div className="titlebar-brand" data-tauri-drag-region>
        <div className="brand-mark" data-tauri-drag-region>
          <svg width="20" height="20" viewBox="0 0 128 128" fill="none">
            <defs>
              <linearGradient id="wd_hdr_st_l" x1="14" y1="30" x2="64" y2="104" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#38e8f5" />
                <stop offset="100%" stopColor="#2563eb" />
              </linearGradient>
              <linearGradient id="wd_hdr_st_m" x1="46" y1="16" x2="94" y2="106" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#c4f7ff" />
                <stop offset="42%" stopColor="#6d5bf6" />
                <stop offset="100%" stopColor="#4338ca" />
              </linearGradient>
              <linearGradient id="wd_hdr_st_r" x1="80" y1="30" x2="116" y2="88" gradientUnits="userSpaceOnUse">
                <stop offset="0%" stopColor="#f0abfc" />
                <stop offset="100%" stopColor="#7c3aed" />
              </linearGradient>
            </defs>
            <path d="M11 44 C11 33 24 29 30 38 L52 84 C56 93 47 102 38 99 C33 97 30 93 27 87 L13 56 C11.5 52 11 48 11 44 Z" fill="url(#wd_hdr_st_l)" />
            <path d="M84 36 C90 27 105 29 109 40 L117 62 C121 73 113 84 102 82 C96 80 92 75 89 69 L82 49 C80 44 81 40 84 36 Z" fill="url(#wd_hdr_st_r)" />
            <path d="M35 95 L56 23 C60 13 74 13 78 23 L97 90 C100 99 91 107 82 104 C77 102 74 97 72 92 L66 71 L58 97 C55 105 43 107 38 101 C36 99 35 97 35 95 Z" fill="url(#wd_hdr_st_m)" />
          </svg>
        </div>
        <span className="titlebar-title" data-tauri-drag-region>Wavedrift</span>
        {safeModeModalReason && (
          <span className="font-mono text-xs px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-400 font-semibold border-none" data-tauri-drag-region="false">
            Safe Mode
          </span>
        )}
      </div>

      <div className="titlebar-center flex items-center justify-center min-w-0 px-2" data-tauri-drag-region>
        {scan && (
          <div className="flex items-center gap-2 px-2.5 py-0.5 rounded-full bg-[var(--panel-3)] border-0 shadow-sm" data-tauri-drag-region="false">
            <span className="font-mono text-xs text-[var(--text-dim)] font-medium">
              {scan.total === 0
                ? tr("Сканирование…")
                : trf("{0} {1}/{2}…", scan.phase === "reconciling" ? tr("Проверка") : scan.phase === "rescanning" ? tr("Обновить") : scan.phase === "art" ? tr("Обложки") : tr("Импорт"), scan.done, scan.total)}
            </span>
            <button
              type="button"
              onClick={() => {
                library.cancelScan().catch(() => {});
                onCancelScan();
              }}
              title={tr("Отменить сканирование")}
              className="flex items-center gap-1 rounded-full border-0 bg-red-500/15 px-2 py-0.5 text-xs font-medium text-red-400 hover:bg-red-500/25 transition-colors shadow-sm"
            >
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5">
                <line x1="18" y1="6" x2="6" y2="18" />
                <line x1="6" y1="6" x2="18" y2="18" />
              </svg>
              <span>{tr("Отмена")}</span>
            </button>
          </div>
        )}
        <ReplayGainPill scanActive={Boolean(scan)} />
      </div>

      <div className="titlebar-actions" data-tauri-drag-region="false">
        {onOpenCommandPalette && (
          <button
            type="button"
            className="theme-dropdown-trigger flex-none"
            onClick={() => {
              setThemeDropdownOpen(false);
              setDspDropdownOpen(false);
              onOpenCommandPalette();
            }}
            title={tr("Палитра команд (Ctrl+K)")}
            aria-label={tr("Палитра команд (Ctrl+K)")}
            data-tauri-drag-region="false"
          >
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="flex-none text-[var(--accent)]"
            >
              <circle cx="11" cy="11" r="8" />
              <line x1="21" y1="21" x2="16.65" y2="16.65" />
            </svg>
            <span className="hidden lg:inline text-[12px] font-medium text-[var(--text-secondary)]">
              {tr("Команды")}
            </span>
            <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums">
              Ctrl+K
            </span>
          </button>
        )}

        <div className="relative flex-none" ref={dspDropdownRef} data-tauri-drag-region="false">
          <button
            type="button"
            className="theme-dropdown-trigger max-w-[205px]"
            onClick={() => {
              setThemeDropdownOpen(false);
              setDspDropdownOpen((v) => {
                if (!v) onSyncOutputDevices();
                return !v;
              });
            }}
            title={
              activeOutputDevice
                ? trf("Профиль и маршрутизация DSP • Выход: {0}", activeOutputDevice)
                : tr("Быстрое переключение профилей DSP")
            }
            data-tauri-drag-region="false"
          >
            <span
              className={`h-2 w-2 rounded-full flex-none ${
                !settings.dspMasterEnabled
                  ? "bg-amber-400"
                  : routedCount > 0
                  ? "bg-[var(--accent)] shadow-[0_0_6px_var(--accent)]"
                  : "bg-white/35"
              }`}
            />
            <svg
              width="13"
              height="13"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              className="flex-none text-[var(--accent)]"
            >
              <line x1="4" y1="21" x2="4" y2="14" />
              <line x1="4" y1="10" x2="4" y2="3" />
              <line x1="12" y1="21" x2="12" y2="12" />
              <line x1="12" y1="8" x2="12" y2="3" />
              <line x1="20" y1="21" x2="20" y2="16" />
              <line x1="20" y1="12" x2="20" y2="3" />
              <line x1="1" y1="14" x2="7" y2="14" />
              <line x1="9" y1="8" x2="15" y2="8" />
              <line x1="17" y1="16" x2="23" y2="16" />
            </svg>
            <span className="theme-trigger-name truncate min-w-0">{profileLabel}</span>
            {settings.dspMasterEnabled && totalEnabledCount > 0 && (
              <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums flex-none">
                {routedCount}
              </span>
            )}
            <svg
              className={`theme-trigger-chevron flex-none ${dspDropdownOpen ? "rotate-180" : ""}`}
              viewBox="0 0 24 24"
              width="11"
              height="11"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>

          {dspDropdownOpen && (
            <div
              className="theme-dropdown-menu"
              style={{ width: "336px", maxWidth: "92vw" }}
              role="dialog"
              aria-label={tr("Профили и маршрутизация DSP")}
              data-tauri-drag-region="false"
            >
              <div className="flex items-center justify-between gap-2 px-3 py-2.5 border-b border-white/8">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-bold text-white">{tr("Профили DSP")}</div>
                  <div
                    className="text-[12px] text-[var(--text-muted)] truncate"
                    title={activeOutputDevice ?? tr("Системное устройство")}
                  >
                    {tr("Выход:")} {activeOutputDevice ?? tr("Системное устройство")}
                  </div>
                </div>
                <label
                  title={settings.dspMasterEnabled ? tr("Отключить весь DSP (Bypass)") : tr("Включить DSP")}
                  className="ui-switch flex-none cursor-pointer"
                  data-tauri-drag-region="false"
                >
                  <input
                    type="checkbox"
                    checked={settings.dspMasterEnabled}
                    onChange={() => updateSettings({ dspMasterEnabled: !settings.dspMasterEnabled })}
                  />
                  <span className="ui-slider-toggle" />
                </label>
              </div>

              <div className="p-2 space-y-1 max-h-[240px] overflow-y-auto">
                {customProfiles.map((prof) => {
                  const isSel = prof.id === settings.activeDspProfileId;
                  const boundLabel = prof.targetDevice && normalizeDeviceKey(prof.targetDevice) !== "all"
                    ? prof.targetDevice
                    : null;
                  return (
                    <button
                      key={prof.id}
                      type="button"
                      onClick={() => {
                        updateSettings({
                          activeDspProfileId: prof.id,
                          dspChain: cloneDspChain(prof.chain, false),
                          dspMasterEnabled: true,
                        });
                        setDspDropdownOpen(false);
                      }}
                      className={`w-full flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] transition-colors cursor-pointer border-0 ${
                        isSel
                          ? "bg-[var(--accent)]/18 text-white font-semibold"
                          : "bg-transparent text-[var(--text-secondary)] hover:bg-white/8 hover:text-white"
                      }`}
                      data-tauri-drag-region="false"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate">{tr(prof.name)}</div>
                        <div className="text-[12px] text-[var(--text-muted)] truncate">
                          {boundLabel ? trf("Авто: {0}", boundLabel) : tr("Все устройства")}
                        </div>
                      </div>
                      <span className="text-[12px] font-mono text-[var(--accent)] tabular-nums flex-none">
                        {prof.chain.filter((x) => x.enabled).length} {tr("акт.")}
                      </span>
                    </button>
                  );
                })}

                {(settings.dspChain ?? []).length > 0 && (
                  <div className="pt-1.5 mt-1 border-t border-white/8 space-y-1">
                    <div className="px-2 py-0.5 text-[12px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      {tr("Вывод для модулей")}
                    </div>
                    {(settings.dspChain ?? []).map((item) => {
                      const routed = isDspItemRoutedToDevice(item, activeOutputDevice);
                      const targetLabel = formatDspTargetLabel(item.targetDevices);
                      return (
                        <div
                          key={item.id}
                          className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-[12px] bg-white/[0.03]"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              const nextChain = (settings.dspChain ?? []).map((d) =>
                                d.id === item.id ? { ...d, enabled: !d.enabled } : d,
                              );
                              updateSettings({ dspChain: nextChain });
                            }}
                            className={`flex items-center gap-1.5 min-w-0 flex-1 text-left bg-transparent border-0 cursor-pointer ${
                              item.enabled && routed ? "text-white" : "text-[var(--text-muted)] line-through"
                            }`}
                            title={tr(item.name)}
                            data-tauri-drag-region="false"
                          >
                            <span className="truncate">{tr(item.name)}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              const curTargets = item.targetDevices ?? [];
                              const isAll = curTargets.length === 0 || curTargets.some((t) => normalizeDeviceKey(t) === "all");
                              const nextTargets = isAll && activeOutputDevice ? [activeOutputDevice] : undefined;
                              const nextChain = (settings.dspChain ?? []).map((d) =>
                                d.id === item.id ? { ...d, targetDevices: nextTargets } : d,
                              );
                              updateSettings({ dspChain: nextChain });
                            }}
                            disabled={!activeOutputDevice}
                            title={
                              targetLabel === "ALL"
                                ? trf("Переключить только на «{0}»", activeOutputDevice ?? tr("текущий выход"))
                                : tr("Переключить на ALL (все устройства)")
                            }
                            className={`px-2 py-0.5 rounded-md text-[12px] font-semibold max-w-[125px] truncate border-0 cursor-pointer flex-none ${
                              targetLabel === "ALL"
                                ? "bg-cyan-500/15 text-cyan-300 hover:bg-cyan-500/25"
                                : routed
                                ? "bg-emerald-500/20 text-emerald-300 hover:bg-emerald-500/30"
                                : "bg-amber-500/20 text-amber-300 hover:bg-amber-500/30"
                            }`}
                            data-tauri-drag-region="false"
                          >
                            {targetLabel}
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="px-2.5 py-2 border-t border-white/8 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setDspDropdownOpen(false);
                    onOpenDspManager();
                  }}
                  className="w-full rounded-xl bg-white/8 hover:bg-[var(--accent)] hover:text-[#0b0f19] px-3 py-1.5 text-[12.5px] font-bold text-white transition-colors border-0 cursor-pointer"
                  data-tauri-drag-region="false"
                >
                  {tr("Открыть DSP Менеджер…")}
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="custom-theme-dropdown relative" ref={themeDropdownRef} data-tauri-drag-region="false">
          <button
            type="button"
            className="theme-dropdown-trigger"
            onClick={() => setThemeDropdownOpen((v) => !v)}
            title={tr("Выбрать тему оформления")}
            data-tauri-drag-region="false"
          >
            <span className="theme-trigger-icon">{APP_THEMES[settings.appTheme]?.icon || "🌊"}</span>
            <span className="theme-trigger-name">{tr(APP_THEMES[settings.appTheme]?.name || "Wavedrift")}</span>
            <svg
              className={`theme-trigger-chevron ${themeDropdownOpen ? "rotate-180" : ""}`}
              viewBox="0 0 24 24"
              width="11"
              height="11"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
          {themeDropdownOpen && (
            <div className="theme-dropdown-menu" role="listbox" data-tauri-drag-region="false">
              <div className="theme-dropdown-header">{tr("Тема оформления")}</div>
              <div className="theme-dropdown-list">
                {Object.values(APP_THEMES).map((t) => {
                  const isActive = t.id === settings.appTheme;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      className={`theme-menu-item ${isActive ? "is-active" : ""}`}
                      onClick={() => {
                        updateSettings({ appTheme: t.id });
                        applyAppTheme(t.id);
                        setThemeDropdownOpen(false);
                      }}
                      data-tauri-drag-region="false"
                    >
                      <span className="theme-item-icon">{t.icon}</span>
                      <div className="theme-item-info">
                        <span className="theme-item-name">{tr(t.name)}</span>
                      </div>
                      <div className="theme-item-colors">
                        {t.palette.slice(0, 3).map((hex, i) => (
                          <span key={i} className="theme-mini-dot" style={{ backgroundColor: hex }} />
                        ))}
                      </div>
                      <span className="theme-item-check">
                        {isActive && (
                          <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="20 6 9 17 4 12" />
                          </svg>
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <LanguageDropdown
          onBeforeOpen={() => {
            setThemeDropdownOpen(false);
            setDspDropdownOpen(false);
          }}
          onSelectLanguage={(lang) => updateSettings({ language: lang })}
        />

        <div className="window-controls" data-tauri-drag-region="false">
          <button
            type="button"
            className="win-btn"
            onClick={handleWindowMinimize}
            title={tr("Свернуть")}
            aria-label={tr("Свернуть")}
            data-tauri-drag-region="false"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <path d="M0.5 5.5H9.5" stroke="currentColor" strokeWidth="1.1" />
            </svg>
          </button>

          <button
            type="button"
            className="win-btn"
            onClick={handleWindowToggleMaximize}
            title={isWindowMaximized ? tr("Восстановить") : tr("Развернуть")}
            aria-label={isWindowMaximized ? tr("Восстановить") : tr("Развернуть")}
            data-tauri-drag-region="false"
          >
            {isWindowMaximized ? (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                <path d="M3 3V1H9V7H7" stroke="currentColor" strokeWidth="1.1" />
                <rect x="1" y="3" width="6" height="6" stroke="currentColor" strokeWidth="1.1" />
              </svg>
            ) : (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                <rect x="1" y="1" width="8" height="8" stroke="currentColor" strokeWidth="1.1" />
              </svg>
            )}
          </button>

          <button
            type="button"
            className="win-btn close"
            onClick={handleWindowClose}
            title={tr("Закрыть")}
            aria-label={tr("Закрыть")}
            data-tauri-drag-region="false"
          >
            <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
              <path d="M1 1L9 9M9 1L1 9" stroke="currentColor" strokeWidth="1.1" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}
