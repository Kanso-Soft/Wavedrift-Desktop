import { memo, useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { player, queue } from "../api";
import { tr, trf, useLanguage } from "../lib/i18n";
import { fmtTime } from "../lib/visual";
import type { Track } from "../types";
import { LazyArt } from "./LazyArt";
import { ModalShell } from "./ModalShell";
import { CloseIcon, MusicNoteIcon, PlayIcon, PlusIcon, QueueListIcon, TrashIcon } from "./icons";

interface UpNextModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentTrack: Track | null;
  onQueueCountChange?: (count: number) => void;
}

export const UpNextModal = memo(function UpNextModal({
  isOpen,
  onClose,
  currentTrack,
  onQueueCountChange,
}: UpNextModalProps) {
  useLanguage();
  const [explicit, setExplicit] = useState<Track[]>([]);
  const [upcoming, setUpcoming] = useState<Track[]>([]);

  const refresh = useCallback(async () => {
    try {
      const res = await queue.upcoming(25);
      setExplicit(res.explicit);
      setUpcoming(res.upcoming);
      onQueueCountChange?.(res.explicit.length);
    } catch {
      /* ignore */
    }
  }, [onQueueCountChange]);

  useEffect(() => {
    if (isOpen) {
      void refresh();
    }
  }, [isOpen, refresh, currentTrack?.id]);

  useEffect(() => {
    if (!isOpen) return;
    const unlisten = listen("player:state", () => {
      void refresh();
    });
    return () => {
      unlisten.then((fn) => fn()).catch(() => {});
    };
  }, [isOpen, refresh]);

  const handleMove = async (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= explicit.length) return;
    await queue.move(fromIdx, toIdx);
    await refresh();
  };

  const handleRemove = async (idx: number) => {
    await queue.remove(idx);
    await refresh();
  };

  const handleClear = async () => {
    await queue.clear();
    await refresh();
  };

  const handleEnqueueUpcoming = async (trackId: number) => {
    await queue.add([trackId]);
    await refresh();
  };

  const handlePlayNow = async (trackId: number, explicitIndex?: number) => {
    if (explicitIndex !== undefined) {
      await queue.remove(explicitIndex);
    }
    await player.play(trackId);
    await refresh();
  };

  return (
    <ModalShell
      isOpen={isOpen}
      onClose={onClose}
      size="dialog"
      heightMode="fixed"
      icon={<QueueListIcon className="w-5 h-5 text-[var(--accent)]" />}
      title={tr("Очередь воспроизведения (Up Next)")}
      subtitle={
        explicit.length > 0
          ? trf("{0} в приоритетной очереди", explicit.length)
          : tr("Приоритетная очередь пуста — показан порядок плейлиста")
      }
      headerActions={
        explicit.length > 0 && (
          <button
            type="button"
            onClick={handleClear}
            className="flex items-center gap-1.5 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 px-3 py-1.5 text-[12px] font-semibold text-rose-300 transition-colors border-0 cursor-pointer"
          >
            <TrashIcon className="w-3.5 h-3.5" />
            <span>{tr("Очистить очередь")}</span>
          </button>
        )
      }
      footer={
        <div className="flex items-center justify-between w-full">
          <span className="text-[12px] text-[var(--text-muted)]">
            {tr("Используйте ПКМ → «Воспроизвести следующим» на любом треке или альбоме")}
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl bg-[var(--accent)] px-5 py-1.5 text-[13px] font-bold text-[#0b0f19] hover:brightness-110 transition-all cursor-pointer border-0"
          >
            {tr("Готово")}
          </button>
        </div>
      }
    >
      {/* Priority Explicit Queue */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="text-[12.5px] font-bold uppercase tracking-wider text-[var(--accent)]">
            {tr("Следующие в очереди")} ({explicit.length})
          </h3>
        </div>

        {explicit.length === 0 ? (
          <div className="rounded-xl bg-[var(--bg-surface)] p-4 text-center text-[12.5px] text-[var(--text-muted)]">
            {tr("Нет добавленных треков. Треки воспроизведутся по порядку активного плейлиста.")}
          </div>
        ) : (
          <div className="space-y-1.5">
            {explicit.map((trk, idx) => (
              <div
                key={`exp_${trk.id}_${idx}`}
                className="group flex items-center gap-3 rounded-xl bg-[var(--bg-surface)] hover:bg-[var(--bg-surface-hover)] p-2 transition-colors"
              >
                <span className="w-5 text-center font-mono text-[12px] text-[var(--accent)] tabular-nums font-bold">
                  {idx + 1}
                </span>
                <div className="w-9 h-9 rounded-lg overflow-hidden bg-[var(--bg-well)] flex-none">
                  <LazyArt
                    trackId={trk.id}
                    hasArt={trk.has_art}
                    artHash={trk.art_hash}
                    fallbackLabel={trk.album || trk.title || "Track"}
                    format={trk.codec ?? undefined}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-semibold text-white truncate">{trk.title || "—"}</div>
                  <div className="text-[12px] text-[var(--text-muted)] truncate">
                    {trk.artist || "—"} {trk.album ? `• ${trk.album}` : ""}
                  </div>
                </div>
                <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums flex-none">
                  {fmtTime(trk.duration_ms)}
                </span>
                <div className="flex items-center gap-1 flex-none">
                  <button
                    type="button"
                    disabled={idx === 0}
                    onClick={() => handleMove(idx, idx - 1)}
                    title={tr("Выше")}
                    className="w-7 h-7 rounded-lg bg-white/5 hover:bg-white/15 disabled:opacity-30 text-white text-xs font-bold border-0 cursor-pointer"
                  >
                    ↑
                  </button>
                  <button
                    type="button"
                    disabled={idx === explicit.length - 1}
                    onClick={() => handleMove(idx, idx + 1)}
                    title={tr("Ниже")}
                    className="w-7 h-7 rounded-lg bg-white/5 hover:bg-white/15 disabled:opacity-30 text-white text-xs font-bold border-0 cursor-pointer"
                  >
                    ↓
                  </button>
                  <button
                    type="button"
                    onClick={() => handlePlayNow(trk.id, idx)}
                    title={tr("Воспроизвести сейчас")}
                    className="w-7 h-7 rounded-lg bg-[var(--accent)]/15 hover:bg-[var(--accent)] text-[var(--accent)] hover:text-[#0b0f19] flex items-center justify-center border-0 cursor-pointer transition-colors"
                  >
                    <PlayIcon className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => handleRemove(idx)}
                    title={tr("Убрать из очереди")}
                    className="w-7 h-7 rounded-lg bg-white/5 hover:bg-rose-500/25 text-[var(--text-muted)] hover:text-rose-300 flex items-center justify-center border-0 cursor-pointer transition-colors"
                  >
                    <CloseIcon className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Auto-advance Playlist Preview */}
      <div className="space-y-2 pt-2">
        <div className="flex items-center gap-2">
          <MusicNoteIcon className="w-4 h-4 text-[var(--text-muted)]" />
          <h3 className="text-[12.5px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
            {tr("Далее по плейлисту")} ({upcoming.length})
          </h3>
        </div>

        {upcoming.length === 0 ? (
          <div className="rounded-xl bg-[var(--bg-surface)] p-4 text-center text-[12.5px] text-[var(--text-muted)]">
            {tr("Следующих треков в текущем контексте воспроизведения нет")}
          </div>
        ) : (
          <div className="space-y-1">
            {upcoming.map((trk, idx) => (
              <div
                key={`up_${trk.id}_${idx}`}
                className="group flex items-center gap-3 rounded-xl bg-[var(--bg-surface)]/70 hover:bg-[var(--bg-surface)] p-2 transition-colors"
              >
                <span className="w-5 text-center font-mono text-[12px] text-[var(--text-muted)] tabular-nums">
                  {idx + 1}
                </span>
                <div className="w-8 h-8 rounded-lg overflow-hidden bg-[var(--bg-well)] flex-none">
                  <LazyArt
                    trackId={trk.id}
                    hasArt={trk.has_art}
                    artHash={trk.art_hash}
                    fallbackLabel={trk.album || trk.title || "Track"}
                    format={trk.codec ?? undefined}
                    className="w-full h-full object-cover"
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <div className="text-[13px] font-medium text-white truncate">{trk.title || "—"}</div>
                  <div className="text-[12px] text-[var(--text-muted)] truncate">{trk.artist || "—"}</div>
                </div>
                <span className="font-mono text-[12px] text-[var(--text-muted)] tabular-nums flex-none">
                  {fmtTime(trk.duration_ms)}
                </span>
                <button
                  type="button"
                  onClick={() => handleEnqueueUpcoming(trk.id)}
                  title={tr("Поднять в приоритетную очередь")}
                  className="opacity-0 group-hover:opacity-100 w-7 h-7 rounded-lg bg-white/8 hover:bg-[var(--accent)]/20 text-[var(--text-secondary)] hover:text-[var(--accent)] flex items-center justify-center border-0 cursor-pointer transition-all"
                >
                  <PlusIcon className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </ModalShell>
  );
});
