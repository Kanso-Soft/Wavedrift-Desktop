import React, { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { APP_THEMES, type AppThemeKey } from "../lib/themes";
import { cloneDspChain, type DspItemConfig, type DspPreset } from "../lib/dsp";
import { appStorage } from "../lib/appStorage";
import { tr, trf, useLanguage } from "../lib/i18n";
import { LanguageDropdown } from "../components/LanguageDropdown";
import { CheckIcon, SlidersIcon } from "../components/icons";
import { CinemaIcon } from "../components/CinemaIcon";
import { resolveVideoTheme, type VideoSettings } from "./videoSettings";

interface VideoTitleBarProps {
  settings: VideoSettings;
  onUpdateSettings: (patch: Partial<VideoSettings>) => void;
  onOpenEqualizer: () => void;
  onOpenCommandPalette?: () => void;
  onShowToast?: (msg: string, durationMs?: number) => void;
}

interface PresetOption {
  id: string;
  name: string;
  description?: string;
  chain: DspItemConfig[];
}

function readStudioDspPresets(): PresetOption[] {
  const presets: PresetOption[] = [];
  try {
    const raw = appStorage.getItem("wavedrift.settings.v1");
    if (raw) {
      const parsed = JSON.parse(raw) as { dspCustomPresets?: unknown };
      if (Array.isArray(parsed.dspCustomPresets)) {
        for (const item of parsed.dspCustomPresets) {
          if (
            item &&
            typeof item === "object" &&
            typeof (item as DspPreset).id === "string" &&
            typeof (item as DspPreset).name === "string" &&
            Array.isArray((item as DspPreset).chain)
          ) {
            const p = item as DspPreset;
            presets.push({
              id: p.id,
              name: p.name,
              description: p.description,
              chain: p.chain,
            });
          }
        }
      }
    }
  } catch {
    /* ignore malformed studio settings */
  }
  presets.push({
    id: "preset_flat",
    name: "Чистый звук (без DSP)",
    description: "Отключает все фильтры и эквалайзеры",
    chain: [],
  });
  return presets;
}

/**
 * Custom frameless themed window header for Wavedrift Cinema, mirroring
 * Studio's `.app-titlebar` with draggable caption space, Cinema DSP switcher,
 * full `APP_THEMES` picker (+ Studio sync), and per-window `_ [] X` controls.
 */
export const VideoTitleBar: React.FC<VideoTitleBarProps> = ({
  settings,
  onUpdateSettings,
  onOpenEqualizer,
  onOpenCommandPalette,
  onShowToast,
}) => {
  useLanguage();
  const [isMaximized, setIsMaximized] = useState(false);
  const [themeDropdownOpen, setThemeDropdownOpen] = useState(false);
  const [dspDropdownOpen, setDspDropdownOpen] = useState(false);
  const [studioPresets, setStudioPresets] = useState<PresetOption[]>(() => readStudioDspPresets());
  const [, setStorageTick] = useState(0);

  const themeDropdownRef = useRef<HTMLDivElement>(null);
  const dspDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    try {
      const win = getCurrentWindow();
      win.isMaximized().then(setIsMaximized).catch(() => {});
      win.onResized(() => {
        win.isMaximized().then(setIsMaximized).catch(() => {});
      })
        .then((fn) => {
          unlisten = fn;
        })
        .catch(() => {});
    } catch {
      /* browser preview fallback */
    }
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === "wavedrift.settings.v1") {
        setStudioPresets(readStudioDspPresets());
        setStorageTick((n) => n + 1);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (dspDropdownOpen) {
      setStudioPresets(readStudioDspPresets());
    }
  }, [dspDropdownOpen]);

  useEffect(() => {
    if (!themeDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (themeDropdownRef.current && !themeDropdownRef.current.contains(e.target as Node)) {
        setThemeDropdownOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setThemeDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEscape, true);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEscape, true);
    };
  }, [themeDropdownOpen]);

  useEffect(() => {
    if (!dspDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (dspDropdownRef.current && !dspDropdownRef.current.contains(e.target as Node)) {
        setDspDropdownOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setDspDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEscape, true);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEscape, true);
    };
  }, [dspDropdownOpen]);

  const handleMinimize = async () => {
    try {
      await getCurrentWindow().minimize();
    } catch {
      invoke("minimize_app").catch(() => {});
    }
  };

  const handleToggleMaximize = async () => {
    try {
      const win = getCurrentWindow();
      setIsMaximized((prev) => !prev);
      await win.toggleMaximize();
      setIsMaximized(await win.isMaximized());
    } catch {
      invoke<boolean>("toggle_maximize_app")
        .then((res) => setIsMaximized(Boolean(res)))
        .catch(() => {});
    }
  };

  const handleClose = async () => {
    try {
      await getCurrentWindow().close();
    } catch {
      invoke("close_app").catch(() => {});
    }
  };

  const handleHeaderDoubleClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    if (
      target &&
      target.closest('button, input, select, .no-drag, [role="button"], [data-tauri-drag-region="false"]')
    ) {
      return;
    }
    void handleToggleMaximize();
  };

  const resolvedThemeKey: AppThemeKey = resolveVideoTheme(settings);
  const resolvedThemeObj = APP_THEMES[resolvedThemeKey] || APP_THEMES.wavedrift;
  const studioThemeKey: AppThemeKey = resolveVideoTheme({ ...settings, inheritStudioTheme: true, appTheme: "inherit" });

  const dspEnabled = settings.cinemaDsp.enabled;
  const dspChain = settings.cinemaDsp.chain;
  const activeModules = dspChain.filter((i) => i.enabled);
  const activeProfile = studioPresets.find((p) => p.id === settings.cinemaDsp.activeProfileId) || null;
  const dspStatusLabel = !dspEnabled
    ? tr("DSP: Выкл")
    : activeProfile
      ? tr(activeProfile.name)
      : activeModules.length > 0
        ? tr(activeModules[0].name)
        : tr("Чистый звук");

  const handleToggleMasterDsp = () => {
    const next = !dspEnabled;
    onUpdateSettings({
      cinemaDsp: {
        ...settings.cinemaDsp,
        enabled: next,
      },
    });
    onShowToast?.(next ? tr("DSP Cinema: ВКЛ") : tr("DSP Cinema: ВЫКЛ (Bypass)"));
  };

  const handleApplyDspPreset = (preset: PresetOption) => {
    const isFlat = preset.chain.length === 0;
    onUpdateSettings({
      cinemaDsp: {
        enabled: !isFlat,
        chain: cloneDspChain(preset.chain, true),
        activeProfileId: preset.id,
      },
    });
    setDspDropdownOpen(false);
    onShowToast?.(trf("DSP профиль: {0}", tr(preset.name)));
  };

  const handleToggleChainModule = (itemId: string) => {
    const nextChain = dspChain.map((item) =>
      item.id === itemId ? { ...item, enabled: !item.enabled } : item
    );
    onUpdateSettings({
      cinemaDsp: {
        ...settings.cinemaDsp,
        enabled: true,
        chain: nextChain,
      },
    });
  };

  const handleSelectTheme = (key: AppThemeKey) => {
    onUpdateSettings({
      appTheme: key,
      inheritStudioTheme: false,
    });
    setThemeDropdownOpen(false);
    onShowToast?.(trf("Тема: {0}", APP_THEMES[key]?.name || key));
  };

  const handleSyncWithStudio = () => {
    onUpdateSettings({
      appTheme: "inherit",
      inheritStudioTheme: true,
    });
    setThemeDropdownOpen(false);
    onShowToast?.(tr("Тема синхронизирована со Студией"));
  };

  return (
    <div
      className="app-titlebar flex-none z-[80]"
      role="banner"
      data-tauri-drag-region
      onDoubleClick={handleHeaderDoubleClick}
    >
      <div className="titlebar-brand" data-tauri-drag-region>
        <div className="brand-mark" data-tauri-drag-region>
          <CinemaIcon size={20} variant="crest" />
        </div>
        <span className="titlebar-title" data-tauri-drag-region>
          Wavedrift Cinema
        </span>
      </div>

      <div className="titlebar-center flex items-center justify-center min-w-0 px-2" data-tauri-drag-region />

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

        {/* DSP Quick-Switcher Pill */}
        <div className="relative flex-none" ref={dspDropdownRef} data-tauri-drag-region="false">
          <button
            type="button"
            className="theme-dropdown-trigger max-w-[215px]"
            onClick={() => {
              setThemeDropdownOpen(false);
              setDspDropdownOpen((v) => !v);
            }}
            aria-haspopup="menu"
            aria-expanded={dspDropdownOpen}
            title={
              dspEnabled
                ? trf("DSP Cinema активен ({0} модулей). Нажмите для переключения", activeModules.length)
                : tr("DSP отключен (Bypass). Нажмите для управления модулями")
            }
          >
            <span
              className={`h-2 w-2 rounded-full flex-none ${
                dspEnabled && activeModules.length > 0
                  ? "bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.85)]"
                  : dspEnabled
                    ? "bg-[var(--accent)]"
                    : "bg-zinc-500"
              }`}
            />
            <SlidersIcon className="w-3.5 h-3.5 flex-none text-[var(--accent)]" />
            <span className="theme-trigger-name truncate min-w-0">{dspStatusLabel}</span>
            {dspEnabled && activeModules.length > 0 && (
              <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums flex-none">
                {activeModules.length}
              </span>
            )}
            <svg
              className={`theme-trigger-chevron flex-none ${dspDropdownOpen ? "rotate-180" : ""}`}
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>

          {dspDropdownOpen && (
            <div
              className="theme-dropdown-menu"
              style={{ width: 320, maxWidth: "min(340px, 92vw)" }}
              role="menu"
              data-tauri-drag-region="false"
            >
              <div className="flex items-center justify-between gap-2 px-3 py-2.5 border-b border-white/8">
                <div className="min-w-0">
                  <div className="text-[12.5px] font-bold text-white">{tr("DSP эффекты Cinema")}</div>
                  <div className="text-[12px] text-[var(--text-muted)] truncate">
                    {dspEnabled
                      ? trf("Активно модулей: {0}", activeModules.length)
                      : tr("Bypass (чистый вывод звука)")}
                  </div>
                </div>
                <label
                  className="ui-switch flex-none cursor-pointer"
                  title={dspEnabled ? tr("Отключить DSP (Bypass)") : tr("Включить DSP")}
                >
                  <input type="checkbox" checked={dspEnabled} onChange={handleToggleMasterDsp} />
                  <span className="ui-slider-toggle" />
                </label>
              </div>

              <div className="p-2 space-y-1 max-h-[260px] overflow-y-auto">
                <div className="px-2 py-0.5 text-[12px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  {tr("Пресеты и профили")}
                </div>
                {studioPresets.map((prof) => {
                  const isActive = settings.cinemaDsp.activeProfileId === prof.id && dspEnabled === (prof.chain.length > 0);
                  const activeCount = prof.chain.filter((i) => i.enabled).length;
                  return (
                    <button
                      key={prof.id}
                      type="button"
                      onClick={() => handleApplyDspPreset(prof)}
                      className={`w-full flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left text-[12.5px] transition-colors cursor-pointer border-0 ${
                        isActive
                          ? "bg-[var(--accent)]/15 text-white font-semibold"
                          : "bg-transparent hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)]"
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="truncate">{tr(prof.name)}</div>
                        <div className="text-[12px] text-[var(--text-muted)] truncate">
                          {prof.description ? tr(prof.description) : trf("{0} мод.", activeCount)}
                        </div>
                      </div>
                      <span className="text-[12px] font-mono text-[var(--accent)] tabular-nums flex-none">
                        {activeCount}
                      </span>
                    </button>
                  );
                })}

                {dspChain.length > 0 && (
                  <div className="pt-1.5 mt-1 border-t border-white/8 space-y-1">
                    <div className="px-2 py-0.5 text-[12px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      {tr("Активные модули цепи")}
                    </div>
                    {dspChain.map((item) => (
                      <div
                        key={item.id}
                        className="flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-[12px] bg-white/[0.03]"
                      >
                        <button
                          type="button"
                          onClick={() => handleToggleChainModule(item.id)}
                          className={`flex items-center gap-1.5 min-w-0 flex-1 text-left bg-transparent border-0 cursor-pointer ${
                            item.enabled && dspEnabled ? "text-white font-medium" : "text-[var(--text-muted)]"
                          }`}
                          title={item.enabled ? tr("Выключить модуль") : tr("Включить модуль")}
                        >
                          <span
                            className={`h-2 w-2 rounded-full flex-none ${
                              item.enabled && dspEnabled ? "bg-[var(--accent)]" : "bg-zinc-600"
                            }`}
                          />
                          <span className="truncate">{tr(item.name)}</span>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="px-2.5 py-2 border-t border-white/8 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setDspDropdownOpen(false);
                    onOpenEqualizer();
                  }}
                  className="w-full rounded-xl bg-white/8 hover:bg-[var(--accent)] hover:text-[#0b0f19] px-3 py-1.5 text-[12.5px] font-bold text-white transition-colors border-0 cursor-pointer"
                >
                  {tr("Открыть эквалайзер и DSP...")}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Theme Switcher Dropdown */}
        <div className="custom-theme-dropdown relative" ref={themeDropdownRef} data-tauri-drag-region="false">
          <button
            type="button"
            className="theme-dropdown-trigger"
            onClick={() => {
              setDspDropdownOpen(false);
              setThemeDropdownOpen((v) => !v);
            }}
            aria-haspopup="listbox"
            aria-expanded={themeDropdownOpen}
            title={
              settings.inheritStudioTheme
                ? trf("Тема оформления: {0} (как в Студии)", tr(resolvedThemeObj.name))
                : trf("Тема оформления: {0}", tr(resolvedThemeObj.name))
            }
          >
            <span className="theme-trigger-icon">{resolvedThemeObj.icon}</span>
            <span className="theme-trigger-name">{tr(resolvedThemeObj.name)}</span>
            <svg
              className={`theme-trigger-chevron ${themeDropdownOpen ? "rotate-180" : ""}`}
              width="12"
              height="12"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>

          {themeDropdownOpen && (
            <div className="theme-dropdown-menu" role="listbox" data-tauri-drag-region="false">
              <div className="theme-dropdown-header">{tr("Тема оформления")}</div>
              <div className="theme-dropdown-list">
                <button
                  type="button"
                  role="option"
                  aria-selected={settings.inheritStudioTheme}
                  className={`theme-menu-item ${settings.inheritStudioTheme ? "is-active" : ""}`}
                  onClick={handleSyncWithStudio}
                >
                  <span className="theme-item-icon flex items-center justify-center">
                    <svg
                      className="w-4 h-4 text-[var(--accent)]"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M21.5 2v6h-6M2.5 22v-6h6M2 11.5a10 10 0 0 1 18.8-4.3M22 12.5a10 10 0 0 1-18.8 4.2" />
                    </svg>
                  </span>
                  <div className="theme-item-info">
                    <span className="theme-item-name">{tr("Как в Студии")}</span>
                  </div>
                  <div className="theme-item-colors">
                    {APP_THEMES[studioThemeKey].palette.slice(0, 3).map((hex, i) => (
                      <span key={i} className="theme-mini-dot" style={{ backgroundColor: hex }} />
                    ))}
                  </div>
                  <span className="theme-item-check">
                    {settings.inheritStudioTheme && <CheckIcon className="w-3.5 h-3.5" />}
                  </span>
                </button>

                <div className="my-1 border-t border-white/8" />

                {Object.entries(APP_THEMES).map(([key, t]) => {
                  const isActive = !settings.inheritStudioTheme && resolvedThemeKey === key;
                  return (
                    <button
                      key={key}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`theme-menu-item ${isActive ? "is-active" : ""}`}
                      onClick={() => handleSelectTheme(key as AppThemeKey)}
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
                        {isActive && <CheckIcon className="w-3.5 h-3.5" />}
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
          onSelectLanguage={(lang) => {
            onShowToast?.(
              lang === "uk"
                ? "Мова: Українська"
                : lang === "en"
                  ? "Language: English"
                  : "Язык: Русский",
            );
          }}
        />

        {/* Custom Window Controls */}
        <div className="window-controls" data-tauri-drag-region="false">
          <button
            type="button"
            className="win-btn"
            onClick={handleMinimize}
            title={tr("Свернуть")}
            aria-label={tr("Свернуть")}
          >
            <svg width="11" height="11" viewBox="0 0 12 12">
              <path d="M2 6h8" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
            </svg>
          </button>
          <button
            type="button"
            className="win-btn"
            onClick={handleToggleMaximize}
            title={isMaximized ? tr("Восстановить") : tr("Развернуть")}
            aria-label={tr("Развернуть")}
          >
            {isMaximized ? (
              <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
                <rect x="2" y="3.5" width="6.5" height="6.5" rx="0.8" stroke="currentColor" strokeWidth="1.1" />
                <path
                  d="M4 3.5V2.5C4 2.22386 4.22386 2 4.5 2H9.5C9.77614 2 10 2.22386 10 2.5V7.5C10 7.77614 9.77614 8 9.5 8H8.5"
                  stroke="currentColor"
                  strokeWidth="1.1"
                />
              </svg>
            ) : (
              <svg width="11" height="11" viewBox="0 0 12 12" fill="none">
                <rect x="2.2" y="2.2" width="7.6" height="7.6" rx="1" stroke="currentColor" strokeWidth="1.15" />
              </svg>
            )}
          </button>
          <button
            type="button"
            className="win-btn close"
            onClick={handleClose}
            title={tr("Закрыть")}
            aria-label={tr("Закрыть")}
          >
            <svg width="11" height="11" viewBox="0 0 12 12">
              <path
                d="M2.5 2.5l7 7M9.5 2.5l-7 7"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
};
