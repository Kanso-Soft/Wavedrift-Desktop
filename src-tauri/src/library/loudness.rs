//! Persistence + lookup for `track_loudness` (see migration V9) — the
//! ReplayGain DSP stage's per-track data source. Analysis itself
//! (`audio::loudness::analyze`) lives in the audio module since it reuses
//! the decode pipeline; this module only ever touches the DB.

use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};

use crate::audio::dsp::replaygain::TrackLoudness;
use crate::audio::loudness::LoudnessResult;

fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Looks up a cached analysis for `track_id` and, opportunistically, its
/// album's aggregate loudness. Returns `None` only when the track itself has
/// never been analyzed — a missing/incomplete album aggregate just leaves
/// `album_lufs` as `None`, which the ReplayGain stage treats as "fall back
/// to track-mode loudness".
pub fn get_cached(conn: &Connection, track_id: i64) -> Option<TrackLoudness> {
    let row = conn
        .query_row(
            "SELECT lufs, sample_peak FROM track_loudness WHERE track_id = ?1",
            params![track_id],
            |r| Ok((r.get::<_, f64>(0)?, r.get::<_, f64>(1)?)),
        )
        .ok()?;
    Some(TrackLoudness {
        track_lufs: row.0 as f32,
        album_lufs: album_lufs_for(conn, track_id),
        peak: row.1 as f32,
    })
}

pub fn store(conn: &Connection, track_id: i64, result: &LoudnessResult) {
    let _ = conn.execute(
        "INSERT INTO track_loudness (track_id, lufs, sample_peak, gated_mean_square, gated_blocks, analyzed_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(track_id) DO UPDATE SET
            lufs = excluded.lufs,
            sample_peak = excluded.sample_peak,
            gated_mean_square = excluded.gated_mean_square,
            gated_blocks = excluded.gated_blocks,
            analyzed_at = excluded.analyzed_at",
        params![
            track_id,
            result.lufs as f64,
            result.sample_peak as f64,
            result.gated_mean_square,
            result.gated_blocks,
            now_secs(),
        ],
    );
}

/// BS.1770 block-count-weighted combination of every already-analyzed track
/// in the same `album_artist`/`album` group as `track_id` — `None` unless
/// *every* non-missing track in that group has a cached row, so a
/// partially-analyzed album never biases the aggregate low or high.
///
/// Single-query implementation: fetches the album identity, total track count,
/// and loudness data in one round-trip using conditional aggregation.
/// Requires the `idx_tracks_album_artist_album` index (V10 migration).
fn album_lufs_for(conn: &Connection, track_id: i64) -> Option<f32> {
    // Step 1: get album identity (fast PK lookup)
    let (album_artist, album): (String, String) = conn
        .query_row(
            "SELECT album_artist, album FROM tracks WHERE id = ?1",
            params![track_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok()?;
    if album.trim().is_empty() {
        return None;
    }

    // Step 2: single aggregation query — counts all non-missing tracks in the
    // album, counts how many have loudness data, and sums the weighted values.
    // If analyzed_count < total_count the album is partial and we return None.
    let row: Option<(i64, i64, f64, i64)> = conn
        .query_row(
            "SELECT
                COUNT(t.id)                                              AS total,
                COUNT(tl.track_id)                                       AS analyzed,
                COALESCE(SUM(tl.gated_mean_square * tl.gated_blocks), 0) AS weighted_sum,
                COALESCE(SUM(tl.gated_blocks), 0)                        AS total_blocks
             FROM tracks t
             LEFT JOIN track_loudness tl ON tl.track_id = t.id
             WHERE t.album_artist = ?1 COLLATE NOCASE
               AND t.album = ?2 COLLATE NOCASE
               AND t.missing_since IS NULL",
            params![album_artist, album],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .ok();

    let (total, analyzed, weighted_sum, total_blocks) = row?;
    if total == 0 || analyzed < total || total_blocks == 0 {
        return None;
    }

    let weighted_ms = weighted_sum / total_blocks as f64;
    Some((-0.691 + 10.0 * weighted_ms.max(1e-12).log10()) as f32)
}

/// Returns all non-missing track IDs sharing `(album_artist, album)` with `track_id`
/// (matching `album_lufs_for` grouping). Falls back to `[track_id]` when album is empty.
pub fn album_track_ids(conn: &Connection, track_id: i64) -> Vec<i64> {
    let identity: Option<(String, String)> = conn
        .query_row(
            "SELECT album_artist, album FROM tracks WHERE id = ?1",
            params![track_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .ok();
    let Some((album_artist, album)) = identity else {
        return Vec::new();
    };
    if album.trim().is_empty() {
        return vec![track_id];
    }
    let mut stmt = match conn.prepare(
        "SELECT id FROM tracks
         WHERE album_artist = ?1 COLLATE NOCASE
           AND album = ?2 COLLATE NOCASE
           AND missing_since IS NULL
         ORDER BY track_no ASC, id ASC",
    ) {
        Ok(s) => s,
        Err(_) => return vec![track_id],
    };
    let ids: Vec<i64> = stmt
        .query_map(params![album_artist, album], |r| r.get(0))
        .ok()
        .map(|iter| iter.filter_map(|r| r.ok()).collect())
        .unwrap_or_default();
    if ids.is_empty() {
        vec![track_id]
    } else {
        ids
    }
}

#[derive(Debug, Clone)]
pub struct UnscannedTrack {
    pub id: i64,
    pub path: std::path::PathBuf,
    pub title: String,
}

pub fn unscanned_tracks(conn: &Connection) -> Vec<UnscannedTrack> {
    let mut stmt = match conn.prepare(
        "SELECT id, path, title FROM tracks
         WHERE missing_since IS NULL AND id NOT IN (SELECT track_id FROM track_loudness)
         ORDER BY id ASC",
    ) {
        Ok(s) => s,
        Err(_) => return Vec::new(),
    };

    stmt.query_map([], |r| {
        let id: i64 = r.get(0)?;
        let path_str: String = r.get(1)?;
        let title: String = r.get(2)?;
        Ok(UnscannedTrack {
            id,
            path: std::path::PathBuf::from(path_str),
            title,
        })
    })
    .ok()
    .map(|iter| iter.filter_map(|r| r.ok()).collect())
    .unwrap_or_default()
}

pub fn count_scanned_and_total(conn: &Connection) -> (u64, u64) {
    let scanned: u64 = conn
        .query_row("SELECT COUNT(*) FROM track_loudness", [], |r| r.get(0))
        .unwrap_or(0);
    let total: u64 = conn
        .query_row("SELECT COUNT(*) FROM tracks WHERE missing_since IS NULL", [], |r| r.get(0))
        .unwrap_or(0);
    (scanned, total)
}

pub fn delete_all(conn: &Connection) -> Result<usize, rusqlite::Error> {
    conn.execute("DELETE FROM track_loudness", [])
}

