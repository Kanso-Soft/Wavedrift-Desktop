import { useEffect, useState } from "react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { tags } from "../api";
import { clearArtCacheIds } from "../lib/artCache";
import { formatError } from "../lib/errors";
import { tr, trf, useLanguage } from "../lib/i18n";
import type { Track, TrackTagEdit } from "../types";
import { LazyArt } from "./LazyArt";
import { ModalShell } from "./ModalShell";
import { EditIcon, FolderOpenIcon, InfoIcon, TrashIcon } from "./icons";

interface Props {
  tracks: Track[] | null;
  onClose: () => void;
  onSaved: () => void;
}

function commonValue(tracks: Track[], pick: (t: Track) => string): { value: string; mixed: boolean } {
  if (tracks.length === 0) return { value: "", mixed: false };
  const first = pick(tracks[0]);
  const allSame = tracks.every((t) => pick(t) === first);
  return { value: allSame ? first : "", mixed: !allSame };
}

export function TagEditorModal({ tracks, onClose, onSaved }: Props) {
  useLanguage();
  const list = tracks ?? [];
  const isBatch = list.length > 1;

  const [title, setTitle] = useState("");
  const [artist, setArtist] = useState("");
  const [albumArtist, setAlbumArtist] = useState("");
  const [album, setAlbum] = useState("");
  const [genre, setGenre] = useState("");
  const [yearStr, setYearStr] = useState("");
  const [trackNoStr, setTrackNoStr] = useState("");
  const [autoNumberBatch, setAutoNumberBatch] = useState(false);
  const [coverArtPath, setCoverArtPath] = useState<string | null>(null);

  const [dirty, setDirty] = useState<Record<string, boolean>>({});
  const [mixedFields, setMixedFields] = useState<Record<string, boolean>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!tracks || tracks.length === 0) return;
    const tTitle = commonValue(tracks, (t) => t.title || "");
    const tArtist = commonValue(tracks, (t) => t.artist || "");
    const tAlbumArtist = commonValue(tracks, (t) => t.album_artist || "");
    const tAlbum = commonValue(tracks, (t) => t.album || "");
    const tGenre = commonValue(tracks, (t) => t.genre || "");
    const tYear = commonValue(tracks, (t) => (t.year != null ? String(t.year) : ""));
    const tTrackNo = commonValue(tracks, (t) => (t.track_no != null ? String(t.track_no) : ""));

    setTitle(tTitle.value);
    setArtist(tArtist.value);
    setAlbumArtist(tAlbumArtist.value);
    setAlbum(tAlbum.value);
    setGenre(tGenre.value);
    setYearStr(tYear.value);
    setTrackNoStr(tTrackNo.value);
    setAutoNumberBatch(false);
    setCoverArtPath(null);
    setDirty({});
    setMixedFields({
      title: tTitle.mixed,
      artist: tArtist.mixed,
      albumArtist: tAlbumArtist.mixed,
      album: tAlbum.mixed,
      genre: tGenre.mixed,
      year: tYear.mixed,
      trackNo: tTrackNo.mixed,
    });
    setError(null);
  }, [tracks]);

  async function pickCoverImage() {
    const selected = await openFileDialog({
      multiple: false,
      filters: [{ name: tr("Изображения обложек"), extensions: ["jpg", "jpeg", "png", "webp", "bmp"] }],
    });
    if (typeof selected === "string" && selected.trim()) {
      setCoverArtPath(selected);
    }
  }

  async function save() {
    if (list.length === 0) return;
    setSaving(true);
    setError(null);
    try {
      const parsedYear = yearStr.trim() === "" ? null : Number(yearStr.trim());
      if (parsedYear !== null && (!Number.isInteger(parsedYear) || parsedYear < 0 || parsedYear > 9999)) {
        setError(tr("Некорректный год (ожидается 4-значное число)"));
        setSaving(false);
        return;
      }

      const parsedTrackNo = trackNoStr.trim() === "" ? null : Number(trackNoStr.trim());
      if (!autoNumberBatch && parsedTrackNo !== null && (!Number.isInteger(parsedTrackNo) || parsedTrackNo < 0)) {
        setError(tr("Некорректный номер трека"));
        setSaving(false);
        return;
      }

      const edits: TrackTagEdit[] = list.map((trk, idx) => {
        const useTitle = !isBatch || dirty.title ? title : trk.title;
        const useArtist = !isBatch || dirty.artist ? artist : trk.artist;
        const useAlbum = !isBatch || dirty.album ? album : trk.album;
        const useGenre = !isBatch || dirty.genre ? genre : trk.genre;
        const useAlbumArtist = !isBatch || dirty.albumArtist ? albumArtist : undefined;

        const yearPatch =
          !isBatch || dirty.year
            ? parsedYear === null
              ? { clear_year: true }
              : { year: parsedYear }
            : {};

        const trackNoPatch = autoNumberBatch
          ? { track_no: idx + 1 }
          : !isBatch || dirty.trackNo
          ? parsedTrackNo === null
            ? { clear_track_no: true }
            : { track_no: parsedTrackNo }
          : {};

        return {
          track_id: trk.id,
          title: useTitle,
          artist: useArtist,
          album: useAlbum,
          genre: useGenre,
          ...(useAlbumArtist !== undefined ? { album_artist: useAlbumArtist } : {}),
          ...yearPatch,
          ...trackNoPatch,
          ...(coverArtPath ? { cover_art_path: coverArtPath } : {}),
        };
      });

      const results = await tags.write(edits);
      const firstErr = results.find((r) => !r.ok);
      if (firstErr) {
        setError(firstErr.error ?? tr("Не удалось сохранить теги"));
        return;
      }
      if (coverArtPath) {
        clearArtCacheIds(list.map((t) => t.id));
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(formatError(err) || tr("Не удалось сохранить теги"));
    } finally {
      setSaving(false);
    }
  }

  const firstTrack = list[0] ?? null;
  const markDirty = (field: string) => setDirty((prev) => ({ ...prev, [field]: true }));
  const mixedPlaceholder = (field: string) =>
    isBatch && mixedFields[field] && !dirty[field] ? tr("(Разные значения — не менять)") : "";

  return (
    <ModalShell
      isOpen={Boolean(tracks && tracks.length > 0)}
      onClose={onClose}
      size="dialog"
      zIndexClass="z-[70]"
      icon={
        <div className="w-8 h-8 rounded-lg bg-[var(--cyan)]/15 flex items-center justify-center text-[var(--cyan)]">
          <EditIcon className="w-4 h-4" />
        </div>
      }
      title={
        <span className="flex items-center gap-2.5">
          <span>{isBatch ? trf("Пакетное редактирование тегов ({0})", list.length) : tr("Редактировать теги")}</span>
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-[12px] font-mono font-semibold bg-[var(--accent)]/15 text-[var(--accent)] border-0">
            ID3 / Vorbis / MP4
          </span>
        </span>
      }
      footer={
        <>
          <div className="flex items-center gap-1.5 text-[12px] text-[var(--text-muted)]">
            <InfoIcon className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>{tr("Записывается напрямую в файл и обновляет медиатеку")}</span>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border-0 bg-white/5 px-4 py-2 text-[12.5px] font-semibold text-[var(--text-secondary)] hover:bg-white/10 hover:text-white transition-colors cursor-pointer"
            >
              {tr("Отмена")}
            </button>
            <button
              type="button"
              onClick={save}
              disabled={saving}
              className="rounded-xl bg-[var(--accent)] px-6 py-2 text-[13.5px] font-bold text-[#0b0f19] hover:brightness-110 active:scale-95 transition-all disabled:opacity-50 shadow-md cursor-pointer"
            >
              {saving ? tr("Сохранение…") : isBatch ? trf("Сохранить ({0})", list.length) : tr("Сохранить")}
            </button>
          </div>
        </>
      }
    >
      <div className="flex flex-col sm:flex-row gap-5">
        {/* Left: Cover preview & replacement */}
        <div className="flex flex-col items-center gap-2.5 sm:w-44 flex-none">
          <div className="w-36 h-36 rounded-2xl overflow-hidden bg-[var(--bg-well)] shadow-lg flex items-center justify-center relative">
            {firstTrack && !coverArtPath ? (
              <LazyArt
                trackId={firstTrack.id}
                hasArt={firstTrack.has_art}
                artHash={firstTrack.art_hash}
                fallbackLabel={album || title || firstTrack.title || "Album"}
                format={firstTrack.codec ?? undefined}
                className="w-full h-full object-cover"
              />
            ) : (
              <div className="px-3 text-center text-[12px] font-medium text-[var(--accent)] break-all">
                {coverArtPath ? coverArtPath.split(/[\\/]/).pop() : "—"}
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={pickCoverImage}
            className="w-full flex items-center justify-center gap-1.5 rounded-xl bg-white/8 hover:bg-white/15 px-3 py-1.5 text-[12px] font-semibold text-white transition-colors cursor-pointer border-0"
          >
            <FolderOpenIcon className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>{tr("Обложка…")}</span>
          </button>
          {coverArtPath && (
            <button
              type="button"
              onClick={() => setCoverArtPath(null)}
              className="w-full flex items-center justify-center gap-1 rounded-xl bg-rose-500/15 hover:bg-rose-500/25 px-3 py-1 text-[12px] font-semibold text-rose-300 transition-colors cursor-pointer border-0"
            >
              <TrashIcon className="w-3 h-3" />
              <span>{tr("Сбросить")}</span>
            </button>
          )}
        </div>

        {/* Right: Metadata grid */}
        <div className="flex-1 min-w-0 grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <span className="text-[12.5px] font-semibold text-white">{tr("Название трека")}</span>
            <input
              value={title}
              placeholder={mixedPlaceholder("title")}
              onChange={(e) => {
                setTitle(e.target.value);
                markDirty("title");
              }}
              className="rounded-xl border border-white/10 bg-[var(--bg-well)] px-3.5 py-2 text-[13.5px] text-white outline-none focus:ring-2 focus:ring-[var(--accent)] transition-all placeholder-[var(--text-muted)] font-medium shadow-inner"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[12.5px] font-semibold text-white">{tr("Исполнитель")}</span>
            <input
              value={artist}
              placeholder={mixedPlaceholder("artist")}
              onChange={(e) => {
                setArtist(e.target.value);
                markDirty("artist");
              }}
              className="rounded-xl border border-white/10 bg-[var(--bg-well)] px-3.5 py-2 text-[13.5px] text-white outline-none focus:ring-2 focus:ring-[var(--accent)] transition-all placeholder-[var(--text-muted)] font-medium shadow-inner"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[12.5px] font-semibold text-white">{tr("Исполнитель альбома")}</span>
            <input
              value={albumArtist}
              placeholder={mixedPlaceholder("albumArtist")}
              onChange={(e) => {
                setAlbumArtist(e.target.value);
                markDirty("albumArtist");
              }}
              className="rounded-xl border border-white/10 bg-[var(--bg-well)] px-3.5 py-2 text-[13.5px] text-white outline-none focus:ring-2 focus:ring-[var(--accent)] transition-all placeholder-[var(--text-muted)] font-medium shadow-inner"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[12.5px] font-semibold text-white">{tr("Альбом")}</span>
            <input
              value={album}
              placeholder={mixedPlaceholder("album")}
              onChange={(e) => {
                setAlbum(e.target.value);
                markDirty("album");
              }}
              className="rounded-xl border border-white/10 bg-[var(--bg-well)] px-3.5 py-2 text-[13.5px] text-white outline-none focus:ring-2 focus:ring-[var(--accent)] transition-all placeholder-[var(--text-muted)] font-medium shadow-inner"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[12.5px] font-semibold text-white">{tr("Жанр")}</span>
            <input
              value={genre}
              placeholder={mixedPlaceholder("genre")}
              onChange={(e) => {
                setGenre(e.target.value);
                markDirty("genre");
              }}
              className="rounded-xl border border-white/10 bg-[var(--bg-well)] px-3.5 py-2 text-[13.5px] text-white outline-none focus:ring-2 focus:ring-[var(--accent)] transition-all placeholder-[var(--text-muted)] font-medium shadow-inner"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-[12.5px] font-semibold text-white">{tr("Год")}</span>
            <input
              type="text"
              inputMode="numeric"
              value={yearStr}
              placeholder={mixedPlaceholder("year") || "2024"}
              onChange={(e) => {
                setYearStr(e.target.value);
                markDirty("year");
              }}
              className="rounded-xl border border-white/10 bg-[var(--bg-well)] px-3.5 py-2 text-[13.5px] font-mono tabular-nums text-white outline-none focus:ring-2 focus:ring-[var(--accent)] transition-all placeholder-[var(--text-muted)] font-medium shadow-inner"
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-white">{tr("Номер трека")}</span>
              {isBatch && (
                <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--accent)] cursor-pointer font-semibold">
                  <input
                    type="checkbox"
                    checked={autoNumberBatch}
                    onChange={(e) => setAutoNumberBatch(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>{tr("Авто (1..N)")}</span>
                </label>
              )}
            </div>
            <input
              type="text"
              inputMode="numeric"
              disabled={autoNumberBatch}
              value={autoNumberBatch ? `1 .. ${list.length}` : trackNoStr}
              placeholder={mixedPlaceholder("trackNo") || "1"}
              onChange={(e) => {
                setTrackNoStr(e.target.value);
                markDirty("trackNo");
              }}
              className="rounded-xl border border-white/10 bg-[var(--bg-well)] px-3.5 py-2 text-[13.5px] font-mono tabular-nums text-white outline-none focus:ring-2 focus:ring-[var(--accent)] transition-all placeholder-[var(--text-muted)] font-medium shadow-inner disabled:opacity-50"
            />
          </div>
        </div>
      </div>

      {error && <p className="text-[12.5px] text-red-400 font-medium">{error}</p>}
    </ModalShell>
  );
}
