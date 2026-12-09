import React, { useEffect, useRef, useState } from "react";
import {
  APP_LANGUAGE_OPTIONS,
  getAppLanguage,
  setAppLanguage,
  tr,
  trf,
  useLanguage,
  type AppLanguage,
} from "../lib/i18n";
import { CheckIcon } from "./icons";

interface LanguageDropdownProps {
  onBeforeOpen?: () => void;
  onSelectLanguage?: (lang: AppLanguage) => void;
}

/**
 * Compact themed language switcher pill for Studio and Cinema custom titlebars.
 * Uses pure SVG Globe icon + ISO code (`RU`/`UK`/`EN`) with zero emoji flags
 * and strict `data-tauri-drag-region="false"` isolation.
 */
export const LanguageDropdown: React.FC<LanguageDropdownProps> = ({
  onBeforeOpen,
  onSelectLanguage,
}) => {
  const currentLang = useLanguage();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const handleOutside = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    window.addEventListener("keydown", handleEscape, true);
    return () => {
      document.removeEventListener("mousedown", handleOutside);
      window.removeEventListener("keydown", handleEscape, true);
    };
  }, [open]);

  const activeOption =
    APP_LANGUAGE_OPTIONS.find((opt) => opt.id === (currentLang || getAppLanguage())) ??
    APP_LANGUAGE_OPTIONS[0];

  const handleChoose = (lang: AppLanguage) => {
    setAppLanguage(lang);
    onSelectLanguage?.(lang);
    setOpen(false);
  };

  return (
    <div className="relative flex-none" ref={rootRef} data-tauri-drag-region="false">
      <button
        type="button"
        className="theme-dropdown-trigger"
        onClick={() => {
          if (!open) onBeforeOpen?.();
          setOpen((v) => !v);
        }}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={trf("Язык интерфейса: {0}", activeOption.label)}
        aria-label={trf("Язык интерфейса: {0}", activeOption.label)}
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
          <circle cx="12" cy="12" r="10" />
          <line x1="2" y1="12" x2="22" y2="12" />
          <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z" />
        </svg>
        <span className="font-mono text-[12px] font-bold tracking-wide text-[var(--text-primary)] tabular-nums">
          {activeOption.code}
        </span>
        <svg
          className={`theme-trigger-chevron flex-none ${open ? "rotate-180" : ""}`}
          viewBox="0 0 24 24"
          width="11"
          height="11"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {open && (
        <div
          className="theme-dropdown-menu"
          style={{ width: "212px", maxWidth: "90vw" }}
          role="listbox"
          aria-label={tr("Язык интерфейса")}
          data-tauri-drag-region="false"
        >
          <div className="theme-dropdown-header">{tr("Язык интерфейса")}</div>
          <div className="theme-dropdown-list">
            {APP_LANGUAGE_OPTIONS.map((opt) => {
              const isActive = opt.id === activeOption.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  className={`theme-menu-item ${isActive ? "is-active" : ""}`}
                  onClick={() => handleChoose(opt.id)}
                  data-tauri-drag-region="false"
                >
                  <span className="inline-flex h-5 w-7 items-center justify-center rounded-md bg-[var(--bg-canvas)] font-mono text-[12px] font-bold text-[var(--accent)] tabular-nums flex-none">
                    {opt.code}
                  </span>
                  <div className="theme-item-info">
                    <span className="theme-item-name">{opt.label}</span>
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
  );
};
