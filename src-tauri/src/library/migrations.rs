use rusqlite::Connection;
use rusqlite_migration::{Migrations, M};

use crate::app::error::{AppError, AppResult};

const V1_INIT: &str = "
CREATE TABLE tracks (
    id              INTEGER PRIMARY KEY,
    path            TEXT NOT NULL,
    path_key        TEXT NOT NULL UNIQUE,
    folder          TEXT NOT NULL,
    file_size       INTEGER NOT NULL,
    file_mtime      INTEGER NOT NULL,
    duration_ms     INTEGER NOT NULL DEFAULT 0,
    sample_rate     INTEGER,
    channels        INTEGER,
    codec           TEXT,
    bitrate_kbps    INTEGER,
    title           TEXT NOT NULL,
    artist          TEXT NOT NULL DEFAULT '',
    album_artist    TEXT NOT NULL DEFAULT '',
    album           TEXT NOT NULL DEFAULT '',
    genre           TEXT NOT NULL DEFAULT '',
    year            INTEGER,
    track_no        INTEGER,
    added_at        INTEGER NOT NULL,
    missing_since   INTEGER,
    search_text     TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_tracks_folder ON tracks(folder);
CREATE INDEX idx_tracks_album_artist ON tracks(album_artist);
CREATE INDEX idx_tracks_album ON tracks(album);
CREATE INDEX idx_tracks_genre ON tracks(genre);
CREATE INDEX idx_tracks_year ON tracks(year);
CREATE INDEX idx_tracks_missing ON tracks(missing_since);

CREATE TABLE watched_roots (
    path        TEXT PRIMARY KEY,
    added_at    INTEGER NOT NULL
);

CREATE TABLE ui_state (
    key     TEXT PRIMARY KEY,
    value   TEXT NOT NULL
);
";

const V2_ART_CACHE: &str = "
ALTER TABLE tracks ADD COLUMN has_art INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tracks ADD COLUMN art_hash TEXT;
CREATE TABLE IF NOT EXISTS art_cache (
    art_hash    TEXT PRIMARY KEY,
    mime        TEXT NOT NULL,
    data_base64 TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tracks_has_art ON tracks(has_art);
";

const V3_WAVEFORMS: &str = "
CREATE TABLE IF NOT EXISTS track_waveforms (
    track_id    INTEGER PRIMARY KEY,
    peaks       BLOB NOT NULL
);
";

const V4_PERF_INDEXES: &str = "
CREATE INDEX IF NOT EXISTS idx_tracks_art_hash ON tracks(art_hash);
CREATE INDEX IF NOT EXISTS idx_tracks_artist_album_sort ON tracks(album_artist COLLATE NOCASE, album COLLATE NOCASE, track_no);
CREATE INDEX IF NOT EXISTS idx_tracks_artist ON tracks(artist);
";

const V5_CLEANUP_TRIGGERS: &str = "
CREATE TRIGGER IF NOT EXISTS trg_delete_track_waveforms AFTER DELETE ON tracks
BEGIN
    DELETE FROM track_waveforms WHERE track_id = old.id;
END;
";

const V6_SEARCH_TEXT_ALBUM_ARTIST: &str = "
UPDATE tracks
SET search_text = LOWER(TRIM(title || ' ' || COALESCE(artist, '') || ' ' || COALESCE(album_artist, '') || ' ' || COALESCE(album, '') || ' ' || COALESCE(genre, '')))
WHERE album_artist IS NOT NULL AND album_artist != '';
";

const V7_UNROOTED_TRACKS: &str = "
ALTER TABLE tracks ADD COLUMN has_root INTEGER NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS idx_tracks_has_root ON tracks(has_root);
";

const V8_NOCASE_FACET_INDEXES: &str = "
CREATE INDEX IF NOT EXISTS idx_tracks_genre_nocase ON tracks(genre COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_tracks_album_nocase ON tracks(album COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_tracks_artist_nocase ON tracks(artist COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_tracks_album_artist_nocase ON tracks(album_artist COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_tracks_folder_nocase ON tracks(folder COLLATE NOCASE);
";

const V9_TRACK_LOUDNESS: &str = "
CREATE TABLE IF NOT EXISTS track_loudness (
    track_id          INTEGER PRIMARY KEY,
    lufs              REAL NOT NULL,
    sample_peak       REAL NOT NULL,
    gated_mean_square REAL NOT NULL,
    gated_blocks      INTEGER NOT NULL,
    analyzed_at       INTEGER NOT NULL
);
CREATE TRIGGER IF NOT EXISTS trg_delete_track_loudness AFTER DELETE ON tracks
BEGIN
    DELETE FROM track_loudness WHERE track_id = old.id;
END;
";

/// Composite covering index for the album loudness aggregation query in
/// `library::loudness::album_lufs_for`. Without this, every `get_cached` call
/// in Album-ReplayGain mode does a full scan of `tracks` (+ join to
/// `track_loudness`) which on a large library causes Play to visibly hang.
const V10_ALBUM_LOUDNESS_INDEX: &str = "
CREATE INDEX IF NOT EXISTS idx_tracks_album_artist_album
    ON tracks(album_artist COLLATE NOCASE, album COLLATE NOCASE)
    WHERE missing_since IS NULL;
";

const V11_MOVE_DETECTION_INDEX: &str = "
CREATE INDEX IF NOT EXISTS idx_tracks_move_sig
    ON tracks(file_size, duration_ms);
";

const V12_ART_BLOB: &str = "
ALTER TABLE art_cache ADD COLUMN data_blob BLOB;
";

/// `thumb_blob`: a ~256px-longest-side JPEG re-encode of the cover, served
/// by the `art://` protocol for grid tiles instead of the (often
/// 800-3000px) original — see `library/thumbnails.rs`.
/// `micro_blob`: a ~24px JPEG derived from the thumbnail, small enough
/// (measured ~0.7KB mean on this app's real library) to ship the ENTIRE
/// library's worth in one IPC call at startup and render as an instant
/// blurred placeholder — see `library_art_micro_map`. Both start NULL;
/// populated by a background backfill, never inline in this migration
/// (image decode/resize is real CPU work, unlike the base64->blob copy
/// V12's backfill does — must not block app startup).
const V13_ART_THUMBS: &str = "
ALTER TABLE art_cache ADD COLUMN thumb_blob BLOB;
ALTER TABLE art_cache ADD COLUMN micro_blob BLOB;
";

/// Wavedrift Cinema's own persistent caches, deliberately separate tables
/// from `art_cache`/`tracks` (different key shape — path+mtime+size, not a
/// content hash off a `tracks.art_hash` FK — and a different lifetime: a
/// user can clear video caches without touching album art or vice versa).
///
/// `video_cache` indexes on-disk remuxed/transcoded `.mp4` outputs living
/// under `%APPDATA%/wavedrift/video_remux/` — the table is the source of
/// truth for LRU eviction and staleness, the files themselves are just
/// payload. `cache_key` is an explicit FNV-1a hex digest (never
/// `DefaultHasher`, whose output isn't guaranteed stable across Rust
/// versions, and this hash IS persisted to disk across app updates).
/// `params_version` is the invalidation lever: bumping the constant in
/// `commands::video` invalidates every existing row's output on next use
/// without a migration, by simply no longer matching on lookup.
///
/// `video_thumbs` mirrors `art_cache`'s thumb/micro split for the video
/// gallery grid, served through the existing `art://` protocol under a
/// `video/<key>` path so it reuses that handler's RAM LRU cache instead of
/// round-tripping base64 over IPC like the original Cinema implementation did.
const V14_VIDEO_CACHE: &str = "
CREATE TABLE IF NOT EXISTS video_cache (
    cache_key       TEXT PRIMARY KEY,
    source_path     TEXT NOT NULL,
    source_mtime    INTEGER NOT NULL,
    source_size     INTEGER NOT NULL,
    audio_track     INTEGER NOT NULL,
    mode            TEXT NOT NULL,
    params_version  INTEGER NOT NULL,
    out_path        TEXT NOT NULL,
    out_bytes       INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL DEFAULT 'pending',
    created_ts      INTEGER NOT NULL,
    last_used_ts    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_video_cache_lru ON video_cache(last_used_ts);

CREATE TABLE IF NOT EXISTS video_thumbs (
    cache_key    TEXT PRIMARY KEY,
    source_path  TEXT NOT NULL,
    source_mtime INTEGER NOT NULL,
    source_size  INTEGER NOT NULL,
    mime         TEXT NOT NULL,
    blob         BLOB NOT NULL,
    created_ts   INTEGER NOT NULL,
    last_used_ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_video_thumbs_lru ON video_thumbs(last_used_ts);
";

/// V15 moves durable user state (custom playlists, favorites) into first-class
/// SQLite tables so WebView2 cache resets can never wipe user collections.
const V15_APP_PERSISTENCE: &str = "
CREATE TABLE IF NOT EXISTS playlists (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS playlist_items (
    playlist_id TEXT NOT NULL,
    position    INTEGER NOT NULL,
    track_id    INTEGER,
    track_path  TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (playlist_id, position),
    FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_playlist_items_track_id ON playlist_items(track_id);

CREATE TABLE IF NOT EXISTS favorite_tracks (
    path         TEXT PRIMARY KEY,
    track_id     INTEGER NOT NULL,
    payload_json TEXT NOT NULL,
    added_at     INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_favorite_tracks_id ON favorite_tracks(track_id);

CREATE TABLE IF NOT EXISTS favorite_albums (
    album_key    TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    added_at     INTEGER NOT NULL DEFAULT 0
);
";

/// V16 adds persistent per-track play statistics so cache views and play-count
/// sorting survive app restarts and track moves.
const V16_PLAY_STATS: &str = "
ALTER TABLE tracks ADD COLUMN play_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tracks ADD COLUMN last_played_at INTEGER;
CREATE INDEX IF NOT EXISTS idx_tracks_play_count ON tracks(play_count DESC);
";

/// `ui_state` key marking that the one-time `has_root` backfill already ran.
const HAS_ROOT_BACKFILL_KEY: &str = "migration.has_root_backfill.v1";

/// V7 added `has_root` with `DEFAULT 1`, which silently declared every row
/// that predated it to be "owned by a watched root" — including the loose,
/// drag-dropped files the flag exists to protect. The first launch with an
/// empty `watched_roots` then purged exactly those rows (see the orphan purge
/// in `lib.rs` / `library_clean_orphans`).
///
/// This is deliberately Rust rather than SQL in the `M::up`: the prefix test
/// has to match the one the purge passes use (`key_is_under`, separator-aware
/// so `c:\music` never claims `c:\musicarchive`), and it has to lowercase
/// non-ASCII paths, which SQLite's `LOWER()` will not do. It also has to stay
/// out of the migration list itself because V7 has already been applied on
/// existing installs and rewriting an applied migration is a no-op.
///
/// Only ever clears 1 -> 0. Promoting 0 -> 1 would hand rows *back* to the
/// purge, which is the exact failure being repaired here. When
/// `watched_roots` is empty every row is treated as rootless — that is the
/// conservative direction: nothing is deleted, and a later `watch_add`
/// re-establishes ownership through the normal scan path.
fn backfill_has_root(conn: &mut Connection) {
    let already: i64 = conn
        .query_row(
            "SELECT count(*) FROM ui_state WHERE key = ?1",
            rusqlite::params![HAS_ROOT_BACKFILL_KEY],
            |r| r.get(0),
        )
        .unwrap_or(0);
    if already > 0 {
        return;
    }

    let root_keys: Vec<String> = match conn.prepare("SELECT path FROM watched_roots") {
        Ok(mut stmt) => stmt
            .query_map([], |r| r.get::<_, String>(0))
            .map(|iter| {
                iter.filter_map(|r| r.ok())
                    .map(|p| crate::app::paths::root_key(std::path::Path::new(&p)))
                    .filter(|k| !k.is_empty())
                    .collect()
            })
            .unwrap_or_default(),
        Err(_) => Vec::new(),
    };

    let rooted: Vec<(i64, String)> = match conn.prepare("SELECT id, path_key FROM tracks WHERE has_root = 1") {
        Ok(mut stmt) => stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map(|iter| iter.filter_map(|r| r.ok()).collect())
            .unwrap_or_default(),
        Err(_) => Vec::new(),
    };

    let to_clear: Vec<i64> = rooted
        .into_iter()
        .filter(|(_, key)| !root_keys.iter().any(|rk| crate::app::paths::key_is_under(key, rk)))
        .map(|(id, _)| id)
        .collect();

    let tx = match conn.transaction() {
        Ok(tx) => tx,
        Err(e) => {
            log::warn!("has_root backfill: could not open transaction: {e}");
            return;
        }
    };

    if !to_clear.is_empty() {
        log::info!("has_root backfill: clearing has_root on {} pre-V7 track(s) with no watched root", to_clear.len());
        for chunk in to_clear.chunks(500) {
            let placeholders = vec!["?"; chunk.len()].join(",");
            let sql = format!("UPDATE tracks SET has_root = 0 WHERE id IN ({placeholders})");
            if let Err(e) = tx.execute(&sql, rusqlite::params_from_iter(chunk.iter())) {
                log::warn!("has_root backfill failed: {e}");
                return;
            }
        }
    }

    // The marker is written in the same transaction as the updates, so a crash
    // mid-backfill re-runs the whole thing instead of half-applying it.
    if let Err(e) = tx.execute(
        "INSERT OR REPLACE INTO ui_state (key, value) VALUES (?1, '1')",
        rusqlite::params![HAS_ROOT_BACKFILL_KEY],
    ) {
        log::warn!("has_root backfill marker failed: {e}");
        return;
    }
    if let Err(e) = tx.commit() {
        log::warn!("has_root backfill commit failed: {e}");
    }
}

pub fn run(conn: &mut Connection) -> AppResult<()> {
    let migrations = Migrations::new(vec![
        M::up(V1_INIT),
        M::up(V2_ART_CACHE),
        M::up(V3_WAVEFORMS),
        M::up(V4_PERF_INDEXES),
        M::up(V5_CLEANUP_TRIGGERS),
        M::up(V6_SEARCH_TEXT_ALBUM_ARTIST),
        M::up(V7_UNROOTED_TRACKS),
        M::up(V8_NOCASE_FACET_INDEXES),
        M::up(V9_TRACK_LOUDNESS),
        M::up(V10_ALBUM_LOUDNESS_INDEX),
        M::up(V11_MOVE_DETECTION_INDEX),
        M::up(V12_ART_BLOB),
        M::up(V13_ART_THUMBS),
        M::up(V14_VIDEO_CACHE),
        M::up(V15_APP_PERSISTENCE),
        M::up(V16_PLAY_STATS),
    ]);
    match migrations.to_latest(conn) {
        Ok(()) => {}
        Err(rusqlite_migration::Error::MigrationDefinition(
            rusqlite_migration::MigrationDefinitionError::DatabaseTooFarAhead,
        )) => {
            // If a newer build (e.g. dev vs release) added backwards-compatible columns/tables,
            // verify this build's expected schema still queries cleanly instead of crashing on startup.
            conn.prepare(
                "SELECT id, path, play_count, last_played_at FROM tracks LIMIT 0",
            )
            .map_err(|e| {
                AppError::db(format!(
                    "Database version is newer than this build and schema is incompatible: {e}"
                ))
            })?;
            log::warn!(
                "Database schema version is ahead of this build; continuing with compatible schema"
            );
        }
        Err(e) => return Err(AppError::db(e.to_string())),
    }

    backfill_has_root(conn);

    // One-time Unicode backfill for Cyrillic / non-ASCII search_text:
    // SQLite's built-in LOWER() only lowercases ASCII characters [A-Z].
    // If any track's search_text contains uppercase Cyrillic, recompute it
    // with Rust's full Unicode to_lowercase().
    let needs_backfill: bool = conn
        .query_row(
            "SELECT count(*) FROM tracks WHERE search_text GLOB '*[А-ЯЁ]*'",
            [],
            |r| r.get::<_, i64>(0),
        )
        .map(|c| c > 0)
        .unwrap_or(false);

    if needs_backfill {
        log::info!("Backfilling Unicode search_text for tracks with Cyrillic uppercase...");
        let updates: Vec<(i64, String)> = {
            if let Ok(mut stmt) = conn.prepare("SELECT id, title, artist, album_artist, album, genre FROM tracks WHERE search_text GLOB '*[А-ЯЁ]*'") {
                stmt
                    .query_map([], |r| {
                        let id: i64 = r.get(0)?;
                        let title: String = r.get(1)?;
                        let artist: String = r.get(2)?;
                        let album_artist: Option<String> = r.get(3)?;
                        let album: String = r.get(4)?;
                        let genre: String = r.get(5)?;
                        let st = crate::library::import::build_search_text(
                            &title,
                            &artist,
                            album_artist.as_deref(),
                            &album,
                            &genre,
                        );
                        Ok((id, st))
                    })
                    .ok()
                    .map(|iter| iter.filter_map(|r| r.ok()).collect())
                    .unwrap_or_default()
            } else {
                Vec::new()
            }
        };

        if let Ok(tx) = conn.transaction() {
            for (id, st) in updates {
                let _ = tx.execute("UPDATE tracks SET search_text = ?1 WHERE id = ?2", rusqlite::params![st, id]);
            }
            let _ = tx.commit();
        }
    }

    backfill_art_blobs(conn);
    backfill_diacritics_search_text(conn);
    backfill_track_numbers_from_filename(conn);

    Ok(())
}

fn backfill_track_numbers_from_filename(conn: &mut Connection) {
    let already: i64 = conn
        .query_row(
            "SELECT count(*) FROM ui_state WHERE key = 'migration.track_no_filename_backfill.v1'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    if already > 0 {
        return;
    }

    let unnumbered: Vec<(i64, String)> = match conn.prepare("SELECT id, path FROM tracks WHERE track_no IS NULL") {
        Ok(mut stmt) => stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .map(|iter| iter.filter_map(|r| r.ok()).collect())
            .unwrap_or_default(),
        Err(e) => {
            log::warn!("track_no backfill prepare failed: {e}");
            return;
        }
    };

    if unnumbered.is_empty() {
        let _ = conn.execute(
            "INSERT OR REPLACE INTO ui_state (key, value) VALUES ('migration.track_no_filename_backfill.v1', '1')",
            [],
        );
        return;
    }

    let updates: Vec<(i64, i64)> = unnumbered
        .into_iter()
        .filter_map(|(id, path)| {
            let track_no = crate::library::tags::extract_track_no_from_path(std::path::Path::new(&path))?;
            Some((id, track_no))
        })
        .collect();

    let tx = match conn.transaction() {
        Ok(t) => t,
        Err(e) => {
            log::warn!("track_no backfill transaction failed: {e}");
            return;
        }
    };

    if !updates.is_empty() {
        log::info!("Backfilling track_no on {} track(s) from filenames...", updates.len());
        for chunk in updates.chunks(500) {
            for (id, track_no) in chunk {
                if let Err(e) = tx.execute(
                    "UPDATE tracks SET track_no = ?1 WHERE id = ?2",
                    rusqlite::params![track_no, id],
                ) {
                    log::warn!("track_no update failed for track {id}: {e}");
                }
            }
        }
    }

    let _ = tx.execute(
        "INSERT OR REPLACE INTO ui_state (key, value) VALUES ('migration.track_no_filename_backfill.v1', '1')",
        [],
    );

    if let Err(e) = tx.commit() {
        log::warn!("track_no backfill commit failed: {e}");
    }
}

fn backfill_art_blobs(conn: &mut Connection) {
    let unblobbed: usize = conn
        .query_row(
            "SELECT count(*) FROM art_cache WHERE data_blob IS NULL",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);

    if unblobbed == 0 {
        return;
    }

    log::info!("Backfilling {unblobbed} art_cache data_blob rows...");
    let mut stmt = match conn.prepare("SELECT art_hash, data_base64 FROM art_cache WHERE data_blob IS NULL") {
        Ok(s) => s,
        Err(e) => {
            log::warn!("Failed to prepare art_blob backfill: {e}");
            return;
        }
    };

    let rows: Vec<(String, String)> = match stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?))) {
        Ok(mapped) => mapped.filter_map(|r| r.ok()).collect(),
        Err(e) => {
            log::warn!("Failed to query art_blob rows: {e}");
            return;
        }
    };
    drop(stmt);

    let tx = match conn.transaction() {
        Ok(t) => t,
        Err(e) => {
            log::warn!("Failed to start art_blob transaction: {e}");
            return;
        }
    };

    {
        let mut update_stmt = match tx.prepare("UPDATE art_cache SET data_blob = ? WHERE art_hash = ?") {
            Ok(s) => s,
            Err(e) => {
                log::warn!("Failed to prepare update statement: {e}");
                return;
            }
        };

        use base64::Engine;
        for (hash, b64) in rows {
            if let Ok(raw) = base64::engine::general_purpose::STANDARD.decode(&b64) {
                let _ = update_stmt.execute(rusqlite::params![raw, hash]);
            }
        }
    }

    if let Err(e) = tx.commit() {
        log::warn!("Failed to commit art_blob backfill: {e}");
    } else {
        log::info!("Art blob backfill complete ({unblobbed} rows).");
    }
}

fn backfill_diacritics_search_text(conn: &mut Connection) {
    let already_done: bool = conn
        .query_row(
            "SELECT 1 FROM ui_state WHERE key = 'diacritics_search_text_v1'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);

    if already_done {
        return;
    }

    log::info!("Backfilling folded search_text for all tracks in library...");
    let updates: Vec<(i64, String)> = {
        if let Ok(mut stmt) = conn.prepare("SELECT id, title, artist, album_artist, album, genre, path FROM tracks") {
            stmt
                .query_map([], |r| {
                    let id: i64 = r.get(0)?;
                    let title: String = r.get(1)?;
                    let artist: String = r.get(2)?;
                    let album_artist: Option<String> = r.get(3)?;
                    let album: String = r.get(4)?;
                    let genre: String = r.get(5)?;
                    let path_str: String = r.get(6)?;
                    let p = std::path::Path::new(&path_str);
                    let st = crate::library::import::build_search_text_ext(
                        &title,
                        &artist,
                        album_artist.as_deref(),
                        &album,
                        &genre,
                        Some(p),
                    );
                    Ok((id, st))
                })
                .ok()
                .map(|iter| iter.filter_map(|r| r.ok()).collect())
                .unwrap_or_default()
        } else {
            Vec::new()
        }
    };

    if let Ok(tx) = conn.transaction() {
        for (id, st) in updates {
            let _ = tx.execute("UPDATE tracks SET search_text = ?1 WHERE id = ?2", rusqlite::params![st, id]);
        }
        let _ = tx.execute(
            "INSERT OR REPLACE INTO ui_state (key, value) VALUES ('diacritics_search_text_v1', '1')",
            [],
        );
        let _ = tx.commit();
        log::info!("Backfilled folded search_text completed successfully.");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_database_too_far_ahead_is_handled_when_schema_compatible() {
        let mut conn = Connection::open_in_memory().unwrap();
        run(&mut conn).unwrap();
        conn.pragma_update(None, "user_version", 999i64).unwrap();
        assert!(run(&mut conn).is_ok());
    }
}


