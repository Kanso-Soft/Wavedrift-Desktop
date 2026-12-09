import { memo, useMemo, useEffect, useRef, useState, useCallback } from "react";
import { player } from "../api";
import type { Track } from "../types";
import { getTrackLyrics, getActiveLyricIndex, type ParsedLyrics, type LyricLine } from "../lib/lyrics";
import { tr, useLanguage } from "../lib/i18n";
import { appStorage } from "../lib/appStorage";
import { CheckIcon, CloseIcon } from "./icons";

interface Props {
  track: Track | null;
  positionMs?: number;
  className?: string;
  compact?: boolean;
}

function renderHighlightedText(text: string, query: string, isCurrentMatch: boolean) {
  if (!query.trim()) return text;
  const q = query.trim().toLowerCase();
  const lower = text.toLowerCase();
  const parts: React.ReactNode[] = [];
  let start = 0;
  let idx = lower.indexOf(q, start);

  while (idx !== -1) {
    if (idx > start) {
      parts.push(text.slice(start, idx));
    }
    const matchStr = text.slice(idx, idx + q.length);
    parts.push(
      <mark
        key={idx}
        className={`rounded px-0.5 font-bold ${
          isCurrentMatch
            ? "bg-amber-400 text-black shadow-[0_0_10px_rgba(251,191,36,0.7)]"
            : "bg-amber-400/35 text-amber-200"
        }`}
      >
        {matchStr}
      </mark>,
    );
    start = idx + q.length;
    idx = lower.indexOf(q, start);
  }

  if (start < text.length) {
    parts.push(text.slice(start));
  }

  return parts;
}

function SearchIcon({ className = "h-3 w-3" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="8" />
      <line x1="21" y1="21" x2="16.65" y2="16.65" />
    </svg>
  );
}

function MusicIcon({ className = "h-3 w-3" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 18V5l12-2v13" />
      <circle cx="6" cy="18" r="3" />
      <circle cx="18" cy="16" r="3" />
    </svg>
  );
}

function ZapIcon({ className = "h-2.5 w-2.5" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2" />
    </svg>
  );
}

function PauseIcon({ className = "h-2.5 w-2.5" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <rect x="6" y="4" width="4" height="16" />
      <rect x="14" y="4" width="4" height="16" />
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

function ChevronUpIcon({ className = "h-2.5 w-2.5" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="18 15 12 9 6 15" />
    </svg>
  );
}

function ChevronDownIcon({ className = "h-2.5 w-2.5" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="6 9 12 15 18 9" />
    </svg>
  );
}

function CopyIcon({ className = "h-3.5 w-3.5" }: { className?: string }) {
  useLanguage();
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </svg>
  );
}

export const LyricsView = memo(function LyricsView({
  track,
  positionMs = 0,
  className = "",
  compact = false,
}: Props) {
  useLanguage();
  const [lyrics, setLyrics] = useState<ParsedLyrics | null>(null);
  const [loading, setLoading] = useState(false);
  const [autoScroll, setAutoScroll] = useState<boolean>(() => {
    try {
      const saved = appStorage.getItem("wavedrift_lyrics_autoscroll");
      if (saved !== null) {
        return saved === "true";
      }
    } catch {}
    return false;
  });
  const [isUserScrolling, setIsUserScrolling] = useState(false);
  const [fontSize, setFontSize] = useState<number>(() => {
    try {
      const saved = appStorage.getItem("wavedrift_lyrics_fontsize");
      if (saved) {
        const num = Number(saved);
        if (num >= 12 && num <= 24) return num;
      }
    } catch {}
    return compact ? 13 : 15;
  });
  const [copied, setCopied] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const activeLineRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const userScrollTimeoutRef = useRef<number | null>(null);
  const isFirstScrollRef = useRef<boolean>(true);
  const prevTrackIdRef = useRef<number | null>(null);
  const lyricsRequestSeqRef = useRef(0);

  const loadLyrics = useCallback(async (t: Track | null, force = false) => {
    const reqId = ++lyricsRequestSeqRef.current;
    if (!t) {
      setLyrics(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await getTrackLyrics(t, force);
      if (lyricsRequestSeqRef.current === reqId) {
        setLyrics(res);
      }
    } catch {
      if (lyricsRequestSeqRef.current === reqId) {
        setLyrics(null);
      }
    } finally {
      if (lyricsRequestSeqRef.current === reqId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    loadLyrics(track);
  }, [track, loadLyrics]);

  // When track changes, reset scroll to top and clear manual user scroll pause / search
  useEffect(() => {
    if (track && track.id !== prevTrackIdRef.current) {
      prevTrackIdRef.current = track.id;
      isFirstScrollRef.current = true;
      setIsUserScrolling(false);
      setSearchQuery("");
      setActiveMatchIdx(0);
      if (userScrollTimeoutRef.current) {
        window.clearTimeout(userScrollTimeoutRef.current);
      }
      if (containerRef.current) {
        containerRef.current.scrollTop = 0;
      }
    }
  }, [track]);

  useEffect(() => {
    try {
      appStorage.setItem("wavedrift_lyrics_fontsize", String(fontSize));
    } catch {}
  }, [fontSize]);

  useEffect(() => {
    try {
      appStorage.setItem("wavedrift_lyrics_autoscroll", String(autoScroll));
    } catch {}
  }, [autoScroll]);

  const activeIdx = lyrics?.isSynced ? getActiveLyricIndex(lyrics.lines, positionMs) : -1;

  // Auto-scroll to active line
  useEffect(() => {
    if (!autoScroll || isUserScrolling || searchOpen || activeIdx === -1 || !activeLineRef.current || !containerRef.current) {
      return;
    }
    const container = containerRef.current;
    const el = activeLineRef.current;

    const elTop = el.offsetTop;
    const elHeight = el.offsetHeight;
    const containerHeight = container.clientHeight;

    const targetScroll = Math.max(0, elTop - containerHeight / 2 + elHeight / 2);
    if (Math.abs(container.scrollTop - targetScroll) > 2) {
      container.scrollTo({
        top: targetScroll,
        behavior: isFirstScrollRef.current ? "instant" : "smooth",
      });
      isFirstScrollRef.current = false;
    }
  }, [activeIdx, autoScroll, isUserScrolling, searchOpen]);

  // Handle user manual interaction: temporarily pause autoscroll
  const handleUserInteraction = useCallback(() => {
    if (!autoScroll) return;
    setIsUserScrolling(true);
    if (userScrollTimeoutRef.current) {
      window.clearTimeout(userScrollTimeoutRef.current);
    }
    userScrollTimeoutRef.current = window.setTimeout(() => {
      setIsUserScrolling(false);
    }, 3500);
  }, [autoScroll]);

  // Resume autoscroll immediately and scroll to active line
  const resumeAutoScroll = useCallback(() => {
    setIsUserScrolling(false);
    if (userScrollTimeoutRef.current) {
      window.clearTimeout(userScrollTimeoutRef.current);
    }
    if (containerRef.current && activeLineRef.current) {
      const container = containerRef.current;
      const el = activeLineRef.current;
      const targetScroll = Math.max(0, el.offsetTop - container.clientHeight / 2 + el.offsetHeight / 2);
      container.scrollTo({
        top: targetScroll,
        behavior: "smooth",
      });
    }
  }, []);

  const handleLineClick = useCallback((line: LyricLine) => {
    if (lyrics?.isSynced && line.timeMs >= 0) {
      player.seek(line.timeMs);
      resumeAutoScroll();
    }
  }, [lyrics?.isSynced, resumeAutoScroll]);

  const handleCopy = () => {
    if (!lyrics) return;
    navigator.clipboard.writeText(lyrics.plainText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  // Search matches calculation
  const matchingLineIndices = useMemo(() => {
    if (!lyrics || !searchQuery.trim()) return [];
    const q = searchQuery.trim().toLowerCase();
    const indices: number[] = [];
    lyrics.lines.forEach((l, i) => {
      if (l.text.toLowerCase().includes(q)) {
        indices.push(i);
      }
    });
    return indices;
  }, [lyrics, searchQuery]);

  const scrollToMatch = useCallback((targetLineIdx: number) => {
    if (!containerRef.current) return;
    const lineEl = containerRef.current.querySelector(`[data-line-index="${targetLineIdx}"]`) as HTMLElement | null;
    if (lineEl) {
      const container = containerRef.current;
      const targetScroll = Math.max(0, lineEl.offsetTop - container.clientHeight / 2 + lineEl.offsetHeight / 2);
      container.scrollTo({
        top: targetScroll,
        behavior: "smooth",
      });
    }
  }, []);

  useEffect(() => {
    if (matchingLineIndices.length > 0 && matchingLineIndices[activeMatchIdx] !== undefined) {
      scrollToMatch(matchingLineIndices[activeMatchIdx]);
    }
  }, [activeMatchIdx, matchingLineIndices, scrollToMatch]);

  const goToNextMatch = useCallback(() => {
    if (matchingLineIndices.length === 0) return;
    setActiveMatchIdx((prev) => (prev + 1) % matchingLineIndices.length);
  }, [matchingLineIndices.length]);

  const goToPrevMatch = useCallback(() => {
    if (matchingLineIndices.length === 0) return;
    setActiveMatchIdx((prev) => (prev - 1 + matchingLineIndices.length) % matchingLineIndices.length);
  }, [matchingLineIndices.length]);

  const handleSearchKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        e.preventDefault();
        if (e.shiftKey) {
          goToPrevMatch();
        } else {
          goToNextMatch();
        }
      } else if (e.key === "Escape") {
        e.preventDefault();
        setSearchOpen(false);
        setSearchQuery("");
        setActiveMatchIdx(0);
      }
    },
    [goToNextMatch, goToPrevMatch],
  );

  if (!track) {
    return (
      <div className={`flex h-full flex-col items-center justify-center p-4 text-center text-[var(--text-faint)] text-xs ${className}`}>
        <span className="inline-flex items-center gap-1.5">
          <MusicIcon className="h-3.5 w-3.5 text-[var(--cyan)]" />
          <span>{tr("Выберите трек для просмотра текста")}</span>
        </span>
      </div>
    );
  }

  if (loading) {
    return (
      <div className={`flex h-full flex-col items-center justify-center p-4 gap-2 text-center text-[var(--text-faint)] text-xs ${className}`}>
        <div className="h-4 w-4 animate-spin rounded-full border-2 border-[var(--cyan)] border-t-transparent" />
        <span>{tr("Поиск текста песни…")}</span>
      </div>
    );
  }

  if (!lyrics || lyrics.lines.length === 0) {
    return (
      <div className={`flex h-full flex-col items-center justify-center p-4 gap-2 text-center text-[var(--text-faint)] text-xs ${className}`}>
        <span>{tr("Текст для этого трека не найден")}</span>
        <button
          type="button"
          onClick={() => loadLyrics(track, true)}
          className="mt-1 inline-flex items-center gap-1.5 rounded-xl border-0 bg-white/10 hover:bg-white/15 px-3 py-1.5 text-xs font-semibold text-[var(--cyan)] transition-all shadow-sm"
        >
          <SearchIcon className="h-3 w-3" />
          <span>{tr("Попробовать снова")}</span>
        </button>
      </div>
    );
  }

  return (
    <div
      className={`relative flex h-full flex-col min-h-0 min-w-0 overflow-hidden select-none bg-[var(--panel-2)] ${className}`}
      style={{ containerType: "size" }}
    >
      {/* Mini Controls Bar — Single-row ModernUI Centered Toolbar */}
      <div className="flex flex-none items-center justify-center border-0 bg-[var(--bg-surface)] px-2 py-1 text-xs text-[var(--text-faint)] gap-1.5 z-10 shadow-sm min-h-[34px] w-full">
        {/* AutoScroll Mode Toggle */}
        {lyrics.isSynced && (
          <button
            type="button"
            onClick={() => {
              if (!autoScroll) {
                setAutoScroll(true);
                resumeAutoScroll();
              } else {
                setAutoScroll(false);
              }
            }}
            data-tooltip={
              autoScroll
                ? tr("Автоскролл: включён (клик — пауза)")
                : tr("Автоскролл: выключен (клик — старт)")
            }
            aria-label={autoScroll ? tr("Выключить автоскролл текста") : tr("Включить автоскролл текста")}
            className={`fast-tooltip fast-tooltip-left flex items-center justify-center h-7 w-8 rounded-lg transition-all ${
              autoScroll
                ? "bg-[var(--accent)]/15 text-[var(--accent)] shadow-sm"
                : "bg-[var(--bg-surface-elevated)] text-[var(--text-muted)] hover:text-white hover:bg-white/10 shadow-sm"
            }`}
          >
            {autoScroll ? (
              <ZapIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
            ) : (
              <PauseIcon className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            )}
          </button>
        )}

        {/* Font Size Stepper */}
        <div className="flex items-center h-7 rounded-lg bg-[var(--bg-surface-elevated)] box-border shadow-sm p-0.5 text-[12px]">
          <button
            type="button"
            onClick={() => setFontSize((f) => Math.max(12, f - 1))}
            data-tooltip={tr("Уменьшить шрифт")}
            aria-label={tr("Уменьшить шрифт")}
            className="fast-tooltip h-full px-2.5 rounded font-semibold text-[var(--text-muted)] hover:text-white hover:bg-white/10 transition-colors"
          >
            A-
          </button>
          <button
            type="button"
            onClick={() => setFontSize((f) => Math.min(22, f + 1))}
            data-tooltip={tr("Увеличить шрифт")}
            aria-label={tr("Увеличить шрифт")}
            className="fast-tooltip h-full px-2.5 rounded font-semibold text-[var(--text-muted)] hover:text-white hover:bg-white/10 transition-colors"
          >
            A+
          </button>
        </div>

        {/* Search Toggle Button */}
        <button
          type="button"
          onClick={() => {
            setSearchOpen((prev) => {
              const next = !prev;
              if (next) {
                setTimeout(() => searchInputRef.current?.focus(), 50);
              } else {
                setSearchQuery("");
                setActiveMatchIdx(0);
              }
              return next;
            });
          }}
          data-tooltip={searchOpen ? tr("Закрыть поиск") : tr("Поиск по тексту (Ctrl+F)")}
          aria-label={searchOpen ? tr("Закрыть поиск") : tr("Поиск по тексту песни")}
          className={`fast-tooltip flex items-center justify-center h-7 w-8 rounded-lg transition-all ${
            searchOpen
              ? "bg-[var(--accent)]/20 text-[var(--accent)] shadow-sm font-bold"
              : "bg-[var(--bg-surface-elevated)] text-[var(--text-muted)] hover:text-white hover:bg-white/10 shadow-sm"
          }`}
        >
          <SearchIcon className="h-3.5 w-3.5" />
        </button>

        {/* Copy Button */}
        <button
          type="button"
          onClick={handleCopy}
          data-tooltip={copied ? tr("Скопировано в буфер!") : tr("Скопировать текст песни")}
          aria-label={copied ? tr("Скопировано в буфер") : tr("Скопировать текст песни")}
          className={`fast-tooltip flex items-center justify-center h-7 w-8 rounded-lg transition-all shadow-sm ${
            copied
              ? "bg-emerald-500/20 text-emerald-400 font-semibold"
              : "bg-[var(--bg-surface-elevated)] text-[var(--text-muted)] hover:text-white hover:bg-white/10"
          }`}
        >
          {copied ? (
            <CheckIcon className="h-3.5 w-3.5 text-emerald-400" />
          ) : (
            <CopyIcon className="h-3.5 w-3.5" />
          )}
        </button>

        {/* Refresh Button */}
        <button
          type="button"
          onClick={() => loadLyrics(track, true)}
          data-tooltip={tr("Перезагрузить текст")}
          aria-label={tr("Обновить и перезагрузить текст")}
          className="fast-tooltip fast-tooltip-right flex items-center justify-center h-7 w-8 rounded-lg bg-[var(--bg-surface-elevated)] text-[var(--text-muted)] hover:text-white hover:bg-white/10 transition-all shadow-sm"
        >
          <RefreshIcon className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Mini Expandable Search Bar */}
      {searchOpen && (
        <div className="flex flex-none items-center gap-2 border-0 bg-[var(--bg-surface-elevated)] px-3 py-1.5 text-xs z-10 animate-fade-in shadow-xl">
          <SearchIcon className="h-3.5 w-3.5 text-[var(--cyan)] select-none pl-0.5 flex-none" />
          <input
            ref={searchInputRef}
            type="text"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setActiveMatchIdx(0);
            }}
            onKeyDown={handleSearchKeyDown}
            placeholder={tr("Поиск в тексте песни...")}
            className="flex-1 min-w-0 bg-transparent text-white text-xs placeholder:text-[var(--text-faint)] focus:outline-none"
          />
          {searchQuery.trim() && (
            <span className="font-mono text-xs tabular-nums text-[var(--text-dim)] flex-none">
              {matchingLineIndices.length > 0 ? `${activeMatchIdx + 1}/${matchingLineIndices.length}` : "0/0"}
            </span>
          )}
          {matchingLineIndices.length > 1 && (
            <div className="flex items-center gap-0.5 flex-none">
              <button
                type="button"
                onClick={goToPrevMatch}
                title={tr("Предыдущее (Shift+Enter)")}
                className="rounded-md px-1.5 py-0.5 text-xs text-[var(--text-dim)] hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <ChevronUpIcon className="h-2.5 w-2.5" />
              </button>
              <button
                type="button"
                onClick={goToNextMatch}
                title={tr("Следующее (Enter)")}
                className="rounded-md px-1.5 py-0.5 text-xs text-[var(--text-dim)] hover:text-white hover:bg-white/10 cursor-pointer"
              >
                <ChevronDownIcon className="h-2.5 w-2.5" />
              </button>
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              setSearchOpen(false);
              setSearchQuery("");
              setActiveMatchIdx(0);
            }}
            title={tr("Закрыть поиск (Esc)")}
            className="rounded-md px-1.5 py-0.5 text-xs text-[var(--text-faint)] hover:text-white hover:bg-white/10 cursor-pointer"
          >
            <CloseIcon className="h-3 w-3" />
          </button>
        </div>
      )}

      {/* Lyrics Scrollable Body */}
      <div
        ref={containerRef}
        onWheel={handleUserInteraction}
        onTouchMove={handleUserInteraction}
        className="flex-1 min-h-0 overflow-y-auto px-4 space-y-3.5 text-center no-scrollbar relative"
        style={{
          fontSize: `${fontSize}px`,
          lineHeight: 1.65,
          paddingTop: lyrics.isSynced ? "calc(50cqh - 1.75rem)" : "1rem",
          paddingBottom: lyrics.isSynced ? "calc(50cqh - 1.75rem)" : "2rem",
          maskImage: "linear-gradient(to bottom, transparent 0%, black 14%, black 86%, transparent 100%)",
          WebkitMaskImage: "linear-gradient(to bottom, transparent 0%, black 14%, black 86%, transparent 100%)",
        }}
      >
        {lyrics.lines.map((line, idx) => {
          const isActive = lyrics.isSynced && idx === activeIdx;
          const isPassed = lyrics.isSynced && activeIdx !== -1 && idx < activeIdx;
          const isBlank = !line.text.trim();
          const isMatchingLine = matchingLineIndices.includes(idx);
          const isCurrentMatchLine = matchingLineIndices[activeMatchIdx] === idx;

          return (
            <div
              key={`${line.timeMs}-${idx}`}
              data-line-index={idx}
              ref={isActive ? activeLineRef : undefined}
              onClick={() => handleLineClick(line)}
              className={`group relative rounded-lg px-2.5 py-1.5 transition-all duration-300 ${
                lyrics.isSynced && line.timeMs >= 0 ? "cursor-pointer" : "cursor-default select-text"
              } ${
                isCurrentMatchLine
                  ? "ring-2 ring-amber-400/80 bg-amber-400/15 scale-[1.04]"
                  : isMatchingLine
                  ? "bg-amber-400/15 text-amber-200"
                  : isActive
                  ? "bg-[var(--cyan)]/20 text-[var(--cyan)] font-bold scale-[1.04] shadow-[0_0_16px_rgba(0,242,254,0.18)]"
                  : isPassed
                  ? "text-[var(--text-faint)] opacity-55 hover:opacity-100 hover:text-white hover:bg-white/5"
                  : "text-[var(--text-dim)] hover:text-white hover:bg-white/5"
              }`}
            >
              {isBlank ? (
                <span className="text-[var(--text-faint)] opacity-35 inline-flex items-center justify-center">
                  <MusicIcon className="h-3 w-3" />
                </span>
              ) : searchQuery.trim() ? (
                <span>{renderHighlightedText(line.text, searchQuery, isCurrentMatchLine)}</span>
              ) : (
                <span>{line.text}</span>
              )}
            </div>
          );
        })}
      </div>

      {/* Floating "Return to Active Line" Button when user scrolls manually */}
      {isUserScrolling && autoScroll && !searchOpen && lyrics.isSynced && activeIdx !== -1 && (
        <button
          type="button"
          onClick={resumeAutoScroll}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 rounded-full bg-[var(--accent)] text-[#0b0f19] px-3.5 py-1.5 text-xs font-bold shadow-[0_8px_24px_rgba(0,0,0,0.6)] hover:brightness-110 active:scale-95 transition-all cursor-pointer border-0"
        >
          <ZapIcon className="h-3 w-3" />
          <span>{tr("К текущей строке")}</span>
        </button>
      )}
    </div>
  );
});
