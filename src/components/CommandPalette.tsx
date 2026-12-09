import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { tr, useLanguage } from "../lib/i18n";
import { SearchIcon } from "./icons";

export interface CommandPaletteItem {
  id: string;
  title: string;
  subtitle?: string;
  category: string;
  keywords?: string[];
  shortcut?: string;
  badge?: string;
  active?: boolean;
  icon: React.ReactNode;
  onExecute: () => void | Promise<void>;
}

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  items: CommandPaletteItem[];
  placeholder?: string;
  brandLabel?: string;
}

function normalizeQuery(text: string): string {
  return text.trim().toLowerCase();
}

function scoreCommandItem(item: CommandPaletteItem, tokens: string[]): number {
  if (tokens.length === 0) return 1;

  const title = item.title.toLowerCase();
  const subtitle = (item.subtitle || "").toLowerCase();
  const category = item.category.toLowerCase();
  const keywords = (item.keywords || []).join(" ").toLowerCase();
  const shortcut = (item.shortcut || "").toLowerCase();
  const haystack = `${title} ${subtitle} ${category} ${keywords} ${shortcut}`;

  for (const token of tokens) {
    if (!haystack.includes(token)) return -1;
  }

  let score = 0;
  const full = tokens.join(" ");
  if (title.startsWith(full)) score += 120;
  else if (title.includes(full)) score += 80;

  for (const token of tokens) {
    if (title.includes(token)) score += 30;
    else if (category.includes(token)) score += 18;
    else if (keywords.includes(token)) score += 14;
    else if (subtitle.includes(token)) score += 10;
  }
  return score;
}

/**
 * CommandPalette — WinZen-inspired keyboard-first command launcher (`Ctrl+K`)
 * styled with Wavedrift Luma matte surfaces, active theme accent tokens,
 * `>= 12px` typography floor, and zero system white scrollbars.
 */
export const CommandPalette: React.FC<CommandPaletteProps> = ({
  isOpen,
  onClose,
  items,
  placeholder,
  brandLabel = "Wavedrift Command Engine",
}) => {
  useLanguage();
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const titleId = useId();

  const filteredItems = useMemo(() => {
    const q = normalizeQuery(query);
    if (!q) return items;
    const tokens = q.split(/\s+/).filter(Boolean);
    const ranked: Array<{ item: CommandPaletteItem; score: number; index: number }> = [];
    items.forEach((item, index) => {
      const score = scoreCommandItem(item, tokens);
      if (score >= 0) {
        ranked.push({ item, score, index });
      }
    });
    ranked.sort((a, b) => b.score - a.score || a.index - b.index);
    return ranked.map((r) => r.item);
  }, [items, query]);

  useEffect(() => {
    if (!isOpen) {
      setQuery("");
      setSelectedIndex(0);
      return;
    }
    setSelectedIndex(0);
    const raf = requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
  }, [isOpen]);

  useEffect(() => {
    setSelectedIndex((prev) => {
      if (filteredItems.length === 0) return 0;
      return Math.min(prev, filteredItems.length - 1);
    });
  }, [filteredItems.length]);

  useEffect(() => {
    if (!isOpen) return;
    const activeEl = listRef.current?.querySelector<HTMLElement>(
      `[data-cp-index="${selectedIndex}"]`,
    );
    activeEl?.scrollIntoView({ block: "nearest" });
  }, [isOpen, selectedIndex, filteredItems.length]);

  const executeItem = (item: CommandPaletteItem) => {
    onClose();
    queueMicrotask(() => {
      void Promise.resolve(item.onExecute()).catch((err) => {
        console.error("CommandPalette action failed:", err);
      });
    });
  };

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
        return;
      }

      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.code === "KeyK") {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
        onClose();
        return;
      }

      if (e.key === "ArrowDown" || (e.ctrlKey && e.code === "KeyJ")) {
        e.preventDefault();
        e.stopPropagation();
        if (filteredItems.length > 0) {
          setSelectedIndex((prev) => (prev + 1) % filteredItems.length);
        }
        return;
      }

      if (e.key === "ArrowUp") {
        e.preventDefault();
        e.stopPropagation();
        if (filteredItems.length > 0) {
          setSelectedIndex((prev) => (prev - 1 + filteredItems.length) % filteredItems.length);
        }
        return;
      }

      if (e.key === "Home") {
        e.preventDefault();
        e.stopPropagation();
        setSelectedIndex(0);
        return;
      }

      if (e.key === "End") {
        e.preventDefault();
        e.stopPropagation();
        if (filteredItems.length > 0) {
          setSelectedIndex(filteredItems.length - 1);
        }
        return;
      }

      if (e.key === "Enter") {
        e.preventDefault();
        e.stopPropagation();
        const item = filteredItems[selectedIndex];
        if (item) {
          executeItem(item);
        }
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [isOpen, filteredItems, selectedIndex, onClose]);

  if (!isOpen) return null;

  const portalTarget =
    (typeof document !== "undefined" && (document.fullscreenElement as HTMLElement | null)) ||
    (typeof document !== "undefined" ? document.body : null);

  const paletteNode = (
    <div
      className="fixed inset-0 z-[950] flex items-start justify-center pt-[min(12vh,96px)] px-4 pb-6 bg-black/65 backdrop-blur-md select-none"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId}
      data-tauri-drag-region="false"
    >
      <div
        className="w-[min(760px,92vw)] max-h-[min(620px,80vh)] flex flex-col rounded-2xl bg-[var(--bg-surface)] border-0 overflow-hidden shadow-2xl"
        style={{
          boxShadow:
            "0 28px 72px -12px rgba(0, 0, 0, 0.92), 0 0 0 1px rgba(var(--accent-rgb, 47, 216, 230), 0.24), 0 0 36px rgba(var(--accent-rgb, 47, 216, 230), 0.12)",
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top Search Input Row */}
        <div className="flex items-center gap-3 px-4 py-3.5 bg-[var(--bg-surface-elevated)] flex-none">
          <SearchIcon className="w-5 h-5 text-[var(--accent)] flex-none" />
          <label id={titleId} className="sr-only">
            {tr("Палитра команд")}
          </label>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder={
              placeholder || tr("Введите команду, режим, DSP или настройку…")
            }
            className="flex-1 min-w-0 h-10 rounded-xl bg-[var(--bg-canvas)] px-3.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] border border-[var(--accent)]/60 focus:border-[var(--accent)] focus:outline-none focus:ring-2 focus:ring-[rgba(var(--accent-rgb,47,216,230),0.25)] transition-colors select-text"
            spellCheck={false}
            autoComplete="off"
          />
          {query.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setSelectedIndex(0);
                inputRef.current?.focus();
              }}
              className="h-8 px-2.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[12px] font-semibold text-[var(--text-secondary)] hover:text-white border-0 cursor-pointer transition-colors flex-none"
            >
              {tr("Очистить")}
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            title={tr("Закрыть (Esc)")}
            className="h-8 px-2.5 rounded-lg bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] text-[12px] font-mono font-bold tracking-wider text-[var(--text-secondary)] hover:text-white border-0 cursor-pointer transition-colors flex-none tabular-nums"
          >
            ESC
          </button>
        </div>

        {/* Scrollable Command List */}
        <div
          ref={listRef}
          className="dsp-scroll-area flex-1 min-h-0 overflow-y-auto px-3 py-2.5 space-y-1.5"
          role="listbox"
        >
          {filteredItems.length === 0 ? (
            <div className="py-12 px-4 text-center space-y-1.5">
              <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                {tr("Команды не найдены")}
              </div>
              <div className="text-[12.5px] text-[var(--text-muted)]">
                {tr("Попробуйте другой запрос, название раздела или опции.")}
              </div>
            </div>
          ) : (
            filteredItems.map((item, idx) => {
              const isSelected = idx === selectedIndex;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-cp-index={idx}
                  role="option"
                  aria-selected={isSelected}
                  onMouseEnter={() => setSelectedIndex(idx)}
                  onClick={() => executeItem(item)}
                  className={`w-full flex items-center gap-3.5 rounded-xl px-3.5 py-2.5 text-left border-0 cursor-pointer transition-colors ${
                    isSelected
                      ? "bg-[var(--bg-surface-hover)] text-white"
                      : "bg-transparent text-[var(--text-secondary)] hover:bg-[var(--bg-surface-elevated)]"
                  }`}
                  style={
                    isSelected
                      ? {
                          boxShadow:
                            "inset 3px 0 0 var(--accent), 0 4px 14px rgba(0, 0, 0, 0.28)",
                        }
                      : undefined
                  }
                >
                  {/* Icon Tile */}
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center flex-none transition-colors ${
                      isSelected
                        ? "bg-[rgba(var(--accent-rgb,47,216,230),0.18)] text-[var(--accent)]"
                        : "bg-[var(--bg-surface-elevated)] text-[var(--accent)]/85"
                    }`}
                  >
                    {item.icon}
                  </div>

                  {/* Title & Subtitle */}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={`text-[14px] font-semibold truncate ${
                          isSelected ? "text-white" : "text-[var(--text-primary)]"
                        }`}
                      >
                        {item.title}
                      </span>
                      {item.badge && (
                        <span className="shrink-0 rounded-full bg-[rgba(var(--accent-rgb,47,216,230),0.14)] px-2 py-0.5 text-[12px] font-semibold text-[var(--accent)] tabular-nums">
                          {item.badge}
                        </span>
                      )}
                      {item.active && (
                        <span className="shrink-0 rounded-full bg-emerald-500/18 px-2 py-0.5 text-[12px] font-semibold text-emerald-300">
                          {tr("Активно")}
                        </span>
                      )}
                    </div>
                    {item.subtitle && (
                      <div className="text-[12.5px] text-[var(--text-muted)] truncate mt-0.5">
                        {item.subtitle}
                      </div>
                    )}
                  </div>

                  {/* Shortcut + Category Pill */}
                  <div className="flex items-center gap-2 flex-none">
                    {item.shortcut && (
                      <span className="hidden sm:inline-flex items-center rounded-lg bg-[var(--bg-canvas)] px-2 py-1 text-[12px] font-mono font-semibold text-[var(--text-muted)] tabular-nums">
                        {item.shortcut}
                      </span>
                    )}
                    <span
                      className={`rounded-lg px-2.5 py-1 text-[12px] font-semibold transition-colors ${
                        isSelected
                          ? "bg-[var(--bg-surface)] text-white"
                          : "bg-[var(--bg-surface-elevated)] text-[var(--text-secondary)]"
                      }`}
                    >
                      {item.category}
                    </span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer Hints & Branding */}
        <div className="h-11 px-4 flex items-center justify-between gap-3 bg-[var(--bg-surface-elevated)] text-[12px] flex-none">
          <div className="flex items-center gap-1.5 text-[var(--text-muted)] truncate min-w-0">
            <span className="truncate">
              {tr("Используйте")} <strong className="text-[var(--text-primary)] font-semibold">↑ ↓</strong>{" "}
              {tr("для навигации")}, <strong className="text-[var(--text-primary)] font-semibold">Enter</strong>{" "}
              {tr("для запуска")}, <strong className="text-[var(--text-primary)] font-semibold">ESC</strong>{" "}
              {tr("для выхода")}
            </span>
          </div>
          <div className="flex items-center gap-2 flex-none">
            <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums">
              {filteredItems.length}/{items.length}
            </span>
            <span className="text-[12.5px] font-semibold text-[var(--accent)]">
              {tr(brandLabel)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );

  return portalTarget ? createPortal(paletteNode, portalTarget) : paletteNode;
};
