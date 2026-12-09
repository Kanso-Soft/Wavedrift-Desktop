import { memo, useMemo, useState } from "react";
import type { Track } from "../types";
import { useFavorites, type FavoriteTrack, type FavoriteAlbum } from "../lib/favorites";
import { LazyArt } from "./LazyArt";
import { getFacetPlural } from "./FacetColumn";
import { tr, trf, useLanguage } from "../lib/i18n";
import { appDialog } from "../lib/appDialog";
import { ModalShell } from "./ModalShell";
import {
  AlbumIcon,
  CloseIcon,
  InfoIcon,
  MusicNoteIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  StarIcon,
} from "./icons";

interface Props {
  isOpen: boolean;
  onClose: () => void;
  allTracks: Track[];
  onPlayTrack: (track: Track, queue?: Track[]) => void;
  onPlayAlbum?: (albumName: string, artist?: string) => void;
  onOpenFavoritesPlaylist?: (tracks: Track[]) => void;
  onAddTracksToPlaylist?: (tracks: Track[]) => void;
  onEnqueueTracks?: (tracks: Track[]) => void;
}

function fmtDuration(ms?: number): string {
  if (!ms || ms <= 0) return "--:--";
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const remS = s % 60;
  return `${m}:${remS < 10 ? "0" : ""}${remS}`;
}

export const FavoritesModal = memo(function FavoritesModal({
  isOpen,
  onClose,
  allTracks,
  onPlayTrack,
  onPlayAlbum,
  onOpenFavoritesPlaylist,
  onAddTracksToPlaylist,
  onEnqueueTracks,
}: Props) {
  useLanguage();
  const { favorites, removeTrack, removeAlbum, clearAll } = useFavorites();
  const [activeTab, setActiveTab] = useState<"albums" | "tracks">("albums");
  const [search, setSearch] = useState("");

  const resolvedTracks = useMemo(() => {
    const trackMapById = new Map<number, Track>();
    const trackMapByPath = new Map<string, Track>();
    for (const t of allTracks) {
      trackMapById.set(t.id, t);
      if (t.path) trackMapByPath.set(t.path, t);
    }
    return favorites.tracks.map((fav): { fav: FavoriteTrack; track?: Track } => {
      const full = trackMapById.get(fav.id) || (fav.path ? trackMapByPath.get(fav.path) : undefined);
      return { fav, track: full };
    });
  }, [favorites.tracks, allTracks]);

  const filteredAlbums = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return favorites.albums;
    return favorites.albums.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        a.artist.toLowerCase().includes(q) ||
        (a.year != null && String(a.year).includes(q)),
    );
  }, [favorites.albums, search]);

  const filteredTracks = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return resolvedTracks;
    return resolvedTracks.filter(
      ({ fav }) =>
        fav.title.toLowerCase().includes(q) ||
        fav.artist.toLowerCase().includes(q) ||
        (fav.album && fav.album.toLowerCase().includes(q)),
    );
  }, [resolvedTracks, search]);

  const resolveFavoriteTrack = (fav: FavoriteTrack, fullTrack?: Track): Track => {
    return (
      fullTrack || {
        id: fav.id,
        path: fav.path,
        folder: "",
        duration_ms: fav.duration_ms || 0,
        sample_rate: null,
        channels: null,
        codec: null,
        bitrate_kbps: null,
        title: fav.title,
        artist: fav.artist,
        album_artist: fav.album_artist || "",
        album: fav.album || "",
        genre: "",
        year: fav.year ?? null,
        track_no: fav.track_no ?? null,
        added_at: fav.addedAt,
        missing: false,
        has_art: fav.has_art,
        art_hash: fav.art_hash,
      }
    );
  };

  const handlePlayAllTracks = () => {
    const playable: Track[] = resolvedTracks.map(({ fav, track }) => resolveFavoriteTrack(fav, track));
    if (playable.length > 0) {
      onPlayTrack(playable[0], playable);
      onClose();
    }
  };

  const handleOpenFavoritesTab = () => {
    const playable: Track[] = resolvedTracks.map(({ fav, track }) => resolveFavoriteTrack(fav, track));
    if (playable.length > 0) {
      onOpenFavoritesPlaylist?.(playable);
      onClose();
    }
  };

  const handlePlaySingleTrack = (fav: FavoriteTrack, fullTrack?: Track) => {
    const target = resolveFavoriteTrack(fav, fullTrack);
    const queue: Track[] = resolvedTracks.map(({ fav: f, track: t }) => resolveFavoriteTrack(f, t));
    onPlayTrack(target, queue.length > 0 ? queue : [target]);
  };

  const handleEnqueueSingleTrack = (fav: FavoriteTrack, fullTrack?: Track) => {
    const target = resolveFavoriteTrack(fav, fullTrack);
    if (onEnqueueTracks) {
      onEnqueueTracks([target]);
    } else if (onAddTracksToPlaylist) {
      onAddTracksToPlaylist([target]);
    }
  };

  const handleAddSingleTrackToPlaylist = (fav: FavoriteTrack, fullTrack?: Track) => {
    const target = resolveFavoriteTrack(fav, fullTrack);
    if (onAddTracksToPlaylist) {
      onAddTracksToPlaylist([target]);
    }
  };

  const handlePlayAlbumCard = (alb: FavoriteAlbum) => {
    if (onPlayAlbum) {
      onPlayAlbum(alb.name, alb.artist);
      onClose();
      return;
    }
    const albTracks = allTracks.filter(
      (t) =>
        t.album &&
        t.album.toLowerCase() === alb.name.toLowerCase() &&
        (!alb.artist || (t.album_artist || t.artist || "").toLowerCase() === alb.artist.toLowerCase()),
    );
    if (albTracks.length > 0) {
      onPlayTrack(albTracks[0], albTracks);
      onClose();
    }
  };

  const handleEnqueueAlbumCard = (alb: FavoriteAlbum) => {
    const albTracks = allTracks.filter(
      (t) =>
        t.album &&
        t.album.toLowerCase() === alb.name.toLowerCase() &&
        (!alb.artist || (t.album_artist || t.artist || "").toLowerCase() === alb.artist.toLowerCase()),
    );
    if (albTracks.length > 0) {
      if (onEnqueueTracks) {
        onEnqueueTracks(albTracks);
      } else if (onAddTracksToPlaylist) {
        onAddTracksToPlaylist(albTracks);
      }
    }
  };

  const handleAddAlbumToPlaylist = (alb: FavoriteAlbum) => {
    const albTracks = allTracks.filter(
      (t) =>
        t.album &&
        t.album.toLowerCase() === alb.name.toLowerCase() &&
        (!alb.artist || (t.album_artist || t.artist || "").toLowerCase() === alb.artist.toLowerCase()),
    );
    if (albTracks.length > 0 && onAddTracksToPlaylist) {
      onAddTracksToPlaylist(albTracks);
    }
  };

  return (
    <ModalShell
      isOpen={isOpen}
      onClose={onClose}
      size="wide"
      heightMode="full"
      bodyClassName="p-0 flex flex-col overflow-hidden"
      icon={<StarIcon className="h-5 w-5 text-[var(--accent)]" />}
      title={tr("Коллекция избранного")}
      subtitle={`${favorites.albums.length} ${getFacetPlural("album", favorites.albums.length)}, ${favorites.tracks.length} ${getFacetPlural("track", favorites.tracks.length)}`}
      headerActions={
        <>
          {favorites.tracks.length > 0 && (
            <button
              onClick={handlePlayAllTracks}
              title={tr("Воспроизвести все избранные треки")}
              className="flex items-center gap-1.5 rounded-xl bg-[var(--accent)] hover:brightness-110 text-[#090a14] px-3.5 py-1.5 text-[12.5px] font-bold transition-all shadow-md active:scale-95 border-0 cursor-pointer"
            >
              <PlayIcon className="h-3.5 w-3.5" />
              <span>{tr("Слушать треки")}</span>
            </button>
          )}
          {onOpenFavoritesPlaylist && favorites.tracks.length > 0 && (
            <button
              onClick={handleOpenFavoritesTab}
              title={tr("Открыть табличную вкладку «Избранное»")}
              className="flex items-center gap-1.5 rounded-xl border-0 bg-[var(--bg-surface-elevated)] hover:bg-[var(--panel-3)] px-3 py-1.5 text-[12.5px] font-semibold text-zinc-200 transition-all shadow-sm cursor-pointer"
            >
              <StarIcon className="h-3.5 w-3.5 text-amber-400" />
              <span>{tr("Открыть таблицей")}</span>
            </button>
          )}
        </>
      }
      footer={
        <>
          <div className="flex items-center gap-2 text-[12.5px] text-[var(--text-muted)]">
            <InfoIcon className="h-4 w-4 text-[var(--accent)] flex-none" />
            <span>
              {tr("Нажмите")} <kbd className="rounded-md bg-white/10 px-1.5 py-0.5 font-mono text-[12px] text-zinc-200">{tr("ПКМ")}</kbd> {tr("на любом элементе в библиотеке для добавления в избранное")}
            </span>
          </div>

          <div className="flex items-center gap-3">
            {(favorites.albums.length > 0 || favorites.tracks.length > 0) && (
              <button
                onClick={async () => {
                  const ok = await appDialog.confirm({
                    title: tr("Очистить избранное"),
                    message: tr("Очистить всё избранное? Это действие нельзя отменить."),
                    confirmLabel: tr("Очистить всё"),
                    tone: "danger",
                  });
                  if (ok) {
                    clearAll("all");
                  }
                }}
                className="px-3.5 py-2 rounded-xl text-[12.5px] font-semibold text-[var(--text-muted)] hover:text-white hover:bg-white/5 transition-all cursor-pointer border-0"
              >
                {tr("Очистить всё")}
              </button>
            )}
            <button
              onClick={onClose}
              className="px-6 py-2 rounded-xl bg-[var(--accent)] hover:brightness-110 active:scale-95 text-[#090a14] font-bold text-[13.5px] transition-all shadow-md cursor-pointer border-0"
            >
              {tr("Готово")}
            </button>
          </div>
        </>
      }
    >

        {/* Toolbar: Segmented Tabs & Search */}
        <div className="flex flex-none items-center justify-between gap-4 border-0 bg-[var(--bg-surface)] px-6 py-3 select-none">
          {/* Segmented Switcher */}
          <div className="flex items-center gap-1.5 p-1 rounded-xl bg-[var(--bg-well)] border-0 shadow-inner">
            <button
              type="button"
              onClick={() => setActiveTab("albums")}
              className={`flex items-center gap-2 px-4 py-1.5 rounded-lg text-[13px] transition-all cursor-pointer border-0 ${
                activeTab === "albums"
                  ? "bg-[var(--status-accent-bg)] text-[var(--accent)] font-bold shadow-sm"
                  : "text-[var(--text-muted)] hover:text-white hover:bg-white/5 font-semibold"
              }`}
            >
              <AlbumIcon className="h-4 w-4 flex-none" />
              <span>{tr("Альбомы")}</span>
              <span className="font-mono text-[12px] tabular-nums opacity-85">({favorites.albums.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("tracks")}
              className={`flex items-center gap-2 px-4 py-1.5 rounded-lg text-[13px] transition-all cursor-pointer border-0 ${
                activeTab === "tracks"
                  ? "bg-[var(--status-accent-bg)] text-[var(--accent)] font-bold shadow-sm"
                  : "text-[var(--text-muted)] hover:text-white hover:bg-white/5 font-semibold"
              }`}
            >
              <MusicNoteIcon className="h-4 w-4 flex-none" />
              <span>{tr("Треки")}</span>
              <span className="font-mono text-[12px] tabular-nums opacity-85">({favorites.tracks.length})</span>
            </button>
          </div>

          {/* Search Input */}
          <div className="relative w-72">
            <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)]">
              <SearchIcon className="h-4 w-4" />
            </span>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={activeTab === "albums" ? tr("Поиск по альбомам…") : tr("Поиск по трекам…")}
              className="w-full h-9 rounded-xl border-0 bg-[var(--bg-well)] pl-9 pr-8 text-[13px] text-white placeholder:text-[var(--text-muted)] focus:ring-1 focus:ring-[var(--accent)] focus:outline-none transition-all shadow-inner"
            />
            {search && (
              <button
                onClick={() => setSearch("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)] hover:text-white cursor-pointer border-0 bg-transparent flex items-center justify-center p-0.5"
              >
                <CloseIcon className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Content Area */}
        <div className="flex-1 overflow-y-auto p-6 [scrollbar-gutter:stable] bg-[var(--bg-canvas)]">
          {activeTab === "albums" ? (
            filteredAlbums.length === 0 ? (
              <div className="flex h-full min-h-[300px] flex-col items-center justify-center text-center py-12 px-6 select-none">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent)]/10 text-[var(--accent)] mb-3.5 shadow-sm">
                  <AlbumIcon className="h-7 w-7" />
                </div>
                <p className="font-display text-[15.5px] font-bold text-white mb-1.5">
                  {search ? tr("Альбомы не найдены") : tr("В избранном пока нет альбомов")}
                </p>
                <p className="max-w-md text-[13px] text-[var(--text-muted)] leading-relaxed">
                  {search
                    ? trf("По запросу «{0}» ничего не найдено.", search)
                    : tr("Чтобы добавить альбом в избранное, нажмите правой кнопкой мыши на альбом в Витрине или Студии и выберите «В избранное».")}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {filteredAlbums.map((alb) => (
                  <div
                    key={alb.key}
                    className="group relative flex flex-col rounded-xl border-0 bg-[var(--bg-surface-elevated)] p-3 transition-all hover:bg-[var(--bg-surface-hover)] hover:shadow-lg shadow-sm"
                  >
                    {/* Cover Art */}
                    <div className="relative aspect-square w-full overflow-hidden rounded-lg bg-[var(--bg-well)] mb-2.5 shadow-sm">
                      <LazyArt
                        trackId={alb.sampleTrackId ?? 0}
                        artHash={alb.artHash}
                        hasArt={alb.hasArt}
                        fallbackLabel={alb.name}
                        className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
                      />

                      {/* Hover Overlay with play button */}
                      <div className="absolute inset-0 flex items-center justify-center gap-2 bg-black/60 opacity-0 group-hover:opacity-100 transition-opacity">
                        <button
                          onClick={() => handlePlayAlbumCard(alb)}
                          title={tr("Воспроизвести альбом")}
                          className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--accent)] text-[#090a14] shadow-lg hover:scale-110 active:scale-95 transition-transform font-bold cursor-pointer border-0"
                        >
                          <PlayIcon className="h-4 w-4 ml-0.5" />
                        </button>
                        {onEnqueueTracks && (
                          <button
                            onClick={() => handleEnqueueAlbumCard(alb)}
                            title={tr("Добавить альбом в очередь воспроизведения")}
                            className="flex h-8 w-8 items-center justify-center rounded-full bg-white/20 text-white backdrop-blur hover:bg-white/30 hover:scale-110 active:scale-95 transition-all shadow-md cursor-pointer border-0"
                          >
                            <PlusIcon className="h-3.5 w-3.5" />
                          </button>
                        )}
                        {onAddTracksToPlaylist && (
                          <button
                            onClick={() => handleAddAlbumToPlaylist(alb)}
                            title={tr("Добавить альбом в плейлист")}
                            className="flex h-8 w-8 items-center justify-center rounded-full bg-white/20 text-white backdrop-blur hover:bg-white/30 hover:scale-110 active:scale-95 transition-all shadow-md cursor-pointer border-0"
                          >
                            <svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z" />
                            </svg>
                          </button>
                        )}
                      </div>

                      {/* Favorite Star Toggle */}
                      <button
                        onClick={() => removeAlbum(alb.key)}
                        title={tr("Удалить из избранного")}
                        className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-black/70 text-amber-400 hover:text-amber-300 hover:scale-110 transition-all shadow-sm cursor-pointer border-0"
                      >
                        <StarIcon className="h-4 w-4" />
                      </button>
                    </div>

                    {/* Metadata */}
                    <div className="min-w-0">
                      <div
                        className="truncate text-[13.5px] font-bold text-white group-hover:text-[var(--accent)] transition-colors"
                        title={alb.name}
                      >
                        {alb.name}
                      </div>
                      <div
                        className="truncate text-[12.5px] text-zinc-300 font-medium mt-0.5"
                        title={alb.artist}
                      >
                        {alb.artist}
                      </div>
                      <div className="mt-2 flex items-center justify-between text-[12px] font-mono text-[var(--text-muted)]">
                        <span>{alb.year || "—"}</span>
                        <span className="font-semibold text-zinc-400">
                          {alb.trackCount ?? 0} {getFacetPlural("track", alb.trackCount ?? 0)}
                        </span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )
          ) : (
            /* Tracks Tab */
            filteredTracks.length === 0 ? (
              <div className="flex h-full min-h-[300px] flex-col items-center justify-center text-center py-12 px-6 select-none">
                <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent)]/10 text-[var(--accent)] mb-3.5 shadow-sm">
                  <MusicNoteIcon className="h-7 w-7" />
                </div>
                <p className="font-display text-[15.5px] font-bold text-white mb-1.5">
                  {search ? tr("Треки не найдены") : tr("В избранном пока нет треков")}
                </p>
                <p className="max-w-md text-[13px] text-[var(--text-muted)] leading-relaxed">
                  {search
                    ? trf("По запросу «{0}» ничего не найдено.", search)
                    : tr("Чтобы добавить трек в избранное, нажмите правой кнопкой мыши на трек в списке и выберите «В избранное».")}
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                {filteredTracks.map(({ fav, track }, index) => (
                  <div
                    key={`${fav.id}_${fav.path}`}
                    className="group flex items-center justify-between gap-3 rounded-xl border-0 bg-[var(--bg-surface-elevated)] hover:bg-[var(--bg-surface-hover)] p-3 transition-all shadow-sm"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <span className="font-mono text-[12.5px] font-semibold text-[var(--text-muted)] w-6 text-center tabular-nums flex-none">
                        {index + 1}
                      </span>

                      <button
                        onClick={() => handlePlaySingleTrack(fav, track)}
                        title={tr("Воспроизвести")}
                        className="flex h-8 w-8 flex-none items-center justify-center rounded-lg bg-[var(--accent)]/15 text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[#090a14] transition-all cursor-pointer border-0 font-bold shadow-sm"
                      >
                        <PlayIcon className="h-3.5 w-3.5 ml-0.5" />
                      </button>

                      <div className="min-w-0 flex-1">
                        <div className="truncate text-[13.5px] font-semibold text-white group-hover:text-[var(--accent)] transition-colors">
                          {fav.title}
                        </div>
                        <div className="truncate text-[12.5px] text-zinc-300 font-medium mt-0.5">
                          {fav.artist} {fav.album ? `— ${fav.album}` : ""}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-none">
                      <span className="font-mono tabular-nums text-[12.5px] font-medium text-zinc-400 mr-2">
                        {fmtDuration(fav.duration_ms)}
                      </span>

                      {onEnqueueTracks && (
                        <button
                          onClick={() => handleEnqueueSingleTrack(fav, track)}
                          title={tr("Добавить в текущую очередь воспроизведения")}
                          className="opacity-0 group-hover:opacity-100 flex h-7 px-3 items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)]/15 hover:bg-[var(--accent)]/25 text-[var(--accent)] transition-all text-[12.5px] font-bold border-0 shadow-sm cursor-pointer"
                        >
                          <PlusIcon className="h-3 w-3" />
                          <span>{tr("В очередь")}</span>
                        </button>
                      )}

                      {onAddTracksToPlaylist && (
                        <button
                          onClick={() => handleAddSingleTrackToPlaylist(fav, track)}
                          title={tr("Добавить в плейлист")}
                          className="opacity-0 group-hover:opacity-100 flex h-7 w-7 items-center justify-center rounded-lg bg-white/10 hover:bg-white/20 text-zinc-200 hover:text-white transition-all border-0 cursor-pointer shadow-sm"
                        >
                          <PlusIcon className="h-3.5 w-3.5" />
                        </button>
                      )}

                      <button
                        onClick={() => removeTrack(fav.id, fav.path)}
                        title={tr("Удалить из избранного")}
                        className="text-amber-400 hover:text-amber-300 hover:scale-110 p-1.5 transition-all flex items-center justify-center border-0 bg-transparent cursor-pointer"
                      >
                        <StarIcon className="h-4.5 w-4.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )
          )}
        </div>
    </ModalShell>
  );
});
