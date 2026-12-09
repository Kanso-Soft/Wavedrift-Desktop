use rusqlite::{params_from_iter, types::Value, Connection};

use super::model::{FacetKind, FacetValue, LibraryQuery, Page, Track};
use crate::app::error::AppResult;

const COLUMNS: &str = "id, path, folder, duration_ms, sample_rate, channels, codec, bitrate_kbps,
                        title, artist, album_artist, album, genre, year, track_no, added_at, play_count, last_played_at, missing_since, has_art, art_hash";

/// One shared WHERE builder for `query_tracks`/`ordered_ids`/`facet_values`
/// — every caller passes a `LibraryQuery`, never positional filter args, so
/// the faceted-browser panes can send an arbitrary combination of active
/// filters without needing one API endpoint per facet. `exclude` drops one
/// facet's own filter from the clause (a pane must not filter against
/// itself, or picking "Rock" in the Genre pane would immediately narrow
/// the Genre pane down to just "Rock").
fn build_where(_conn: &Connection, q: &LibraryQuery, exclude: Option<FacetKind>) -> (String, Vec<Value>) {
    let mut sql = String::from("missing_since IS NULL AND has_root = 1");
    let mut args: Vec<Value> = Vec::new();

    if let Some(search) = q.search.as_ref().filter(|s| !s.trim().is_empty()) {
        let tokens = crate::library::diacritics::tokenize_search_query(search);
        for token in tokens {
            sql.push_str(" AND search_text LIKE ?");
            args.push(Value::Text(format!("%{}%", token)));
        }
    }

    const KINDS: [FacetKind; 6] = [
        FacetKind::Folder,
        FacetKind::Artist,
        FacetKind::AlbumArtist,
        FacetKind::Album,
        FacetKind::Genre,
        FacetKind::Year,
    ];

    for kind in KINDS {
        if Some(kind) == exclude {
            continue;
        }
        let values: Vec<&str> = q
            .filters
            .iter()
            .filter(|f| f.kind == kind)
            .map(|f| f.value.as_str())
            .collect();

        if values.is_empty() {
            continue;
        }

        let col = kind.column();
        if values.len() == 1 {
            if kind == FacetKind::Year {
                sql.push_str(" AND year = ?");
                args.push(values[0].parse::<i64>().map(Value::Integer).unwrap_or(Value::Null));
            } else if kind == FacetKind::AlbumArtist {
                sql.push_str(" AND COALESCE(NULLIF(album_artist, ''), artist) = ? COLLATE NOCASE");
                args.push(Value::Text(values[0].to_string()));
            } else {
                sql.push_str(&format!(" AND {col} = ? COLLATE NOCASE"));
                args.push(Value::Text(values[0].to_string()));
            }
        } else {
            let placeholders = vec!["?"; values.len()].join(",");
            if kind == FacetKind::Year {
                sql.push_str(&format!(" AND year IN ({placeholders})"));
                for v in values {
                    args.push(v.parse::<i64>().map(Value::Integer).unwrap_or(Value::Null));
                }
            } else if kind == FacetKind::AlbumArtist {
                sql.push_str(&format!(" AND COALESCE(NULLIF(album_artist, ''), artist) COLLATE NOCASE IN ({placeholders})"));
                for v in values {
                    args.push(Value::Text(v.to_string()));
                }
            } else {
                sql.push_str(&format!(" AND {col} COLLATE NOCASE IN ({placeholders})"));
                for v in values {
                    args.push(Value::Text(v.to_string()));
                }
            }
        }
    }

    (sql, args)
}

fn order_sql(sort: Option<&str>) -> &'static str {
    match sort {
        Some("title") => "title COLLATE NOCASE ASC",
        Some("added_at") => "added_at DESC",
        Some("play_count") => "play_count DESC, COALESCE(last_played_at, 0) DESC, title COLLATE NOCASE ASC",
        _ => "album_artist COLLATE NOCASE ASC, album COLLATE NOCASE ASC, CASE WHEN track_no IS NOT NULL AND track_no > 0 THEN 0 ELSE 1 END ASC, track_no ASC, path ASC, title COLLATE NOCASE ASC",
    }
}

/// Increments a track's play counter and updates `last_played_at` atomically in SQLite,
/// returning `(play_count, last_played_at)` if the track exists.
pub fn record_track_play(conn: &Connection, track_id: i64) -> AppResult<Option<(i64, i64)>> {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let updated = conn.execute(
        "UPDATE tracks SET play_count = play_count + 1, last_played_at = ?1 WHERE id = ?2",
        rusqlite::params![now, track_id],
    )?;
    if updated == 0 {
        return Ok(None);
    }
    let row = conn.query_row(
        "SELECT play_count, COALESCE(last_played_at, ?1) FROM tracks WHERE id = ?2",
        rusqlite::params![now, track_id],
        |r| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?)),
    )?;
    Ok(Some(row))
}

pub fn query_tracks(conn: &Connection, q: &LibraryQuery) -> AppResult<Page<Track>> {
    let (where_sql, args) = build_where(conn, q, None);

    let total: i64 = conn.query_row(
        &format!("SELECT COUNT(*) FROM tracks WHERE {where_sql}"),
        params_from_iter(args.iter()),
        |r| r.get(0),
    )?;

    let limit = q.limit.clamp(1, 100_000);
    let offset = q.offset.max(0);
    let sql = format!(
        "SELECT {COLUMNS} FROM tracks WHERE {where_sql} ORDER BY {} LIMIT ? OFFSET ?",
        order_sql(q.sort.as_deref())
    );
    let mut stmt = conn.prepare(&sql)?;
    let mut all_args = args.clone();
    all_args.push(Value::Integer(limit));
    all_args.push(Value::Integer(offset));
    let items = stmt
        .query_map(params_from_iter(all_args.iter()), Track::from_row)?
        .collect::<Result<Vec<_>, _>>()?;

    Ok(Page { items, total, offset })
}

/// Every track whose file lives under `root` (a watched-folder path, not a
/// facet value — `folder` in the schema is a track's *immediate* parent
/// directory, so an exact match against a root would miss anything in a
/// subfolder; this needs a real path-prefix match instead). Used for
/// scoping a cache-clear to one watched folder.
pub fn track_ids_under_path(conn: &Connection, root: &std::path::Path) -> AppResult<Vec<i64>> {
    let key_raw = crate::app::paths::path_key(root);
    let key_clean = key_raw.trim_end_matches(['\\', '/']);
    let prefix_bs = key_clean.replace('/', "\\");
    let prefix_fs = key_clean.replace('\\', "/");
    let escaped_bs = prefix_bs.replace('^', "^^").replace('%', "^%").replace('_', "^_");
    let escaped_fs = prefix_fs.replace('^', "^^").replace('%', "^%").replace('_', "^_");
    let pattern_bs = format!("{}\\%", escaped_bs);
    let pattern_fs = format!("{}/%", escaped_fs);

    let mut stmt = conn.prepare(
        "SELECT id FROM tracks WHERE path_key = ?1 OR path_key = ?2 OR (path_key LIKE ?3 ESCAPE '^') OR (path_key LIKE ?4 ESCAPE '^')",
    )?;
    let ids = stmt
        .query_map(rusqlite::params![prefix_bs, prefix_fs, pattern_bs, pattern_fs], |r| r.get(0))?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(ids)
}

pub fn track_by_id(conn: &Connection, id: i64) -> AppResult<Option<Track>> {
    let sql = format!("SELECT {COLUMNS} FROM tracks WHERE id = ?");
    let mut stmt = conn.prepare(&sql)?;
    let mut rows = stmt.query_map([id], Track::from_row)?;
    Ok(rows.next().transpose()?)
}

pub fn tracks_by_ids(conn: &Connection, ids: &[i64]) -> AppResult<Vec<Track>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    let mut map = std::collections::HashMap::new();
    for chunk in ids.chunks(500) {
        let placeholders = chunk.iter().map(|_| "?").collect::<Vec<_>>().join(",");
        let sql = format!("SELECT {COLUMNS} FROM tracks WHERE id IN ({placeholders})");
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(chunk.iter()), Track::from_row)?;
        for r in rows {
            let t = r?;
            map.insert(t.id, t);
        }
    }
    let result = ids.iter().filter_map(|id| map.get(id).cloned()).collect();
    Ok(result)
}

pub fn unrooted_tracks(conn: &Connection) -> AppResult<Vec<Track>> {
    let sql = format!(
        "SELECT {COLUMNS} FROM tracks WHERE has_root = 0 ORDER BY artist COLLATE NOCASE, album COLLATE NOCASE, track_no, title COLLATE NOCASE"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map([], Track::from_row)?;
    let mut tracks = Vec::new();
    for r in rows {
        tracks.push(r?);
    }
    Ok(tracks)
}

/// The ordered id list backing auto-advance / "play this view" (see
/// `playback::Queue`) for whatever the current filtered view shows — same
/// WHERE/ORDER as `query_tracks` but unpaginated ids only.
pub fn ordered_ids(conn: &Connection, q: &LibraryQuery) -> AppResult<Vec<i64>> {
    let (where_sql, args) = build_where(conn, q, None);
    let sql = format!("SELECT id FROM tracks WHERE {where_sql} ORDER BY {}", order_sql(q.sort.as_deref()));
    let mut stmt = conn.prepare(&sql)?;
    let ids = stmt.query_map(params_from_iter(args.iter()), |r| r.get(0))?.collect::<Result<Vec<_>, _>>()?;
    Ok(ids)
}

/// What one faceted-browser pane renders: distinct values of `kind` (with
/// track counts) among tracks matching every OTHER currently active
/// filter/search — this is what makes picking a value in one pane actually
/// narrow the others.
pub fn facet_values(conn: &Connection, kind: FacetKind, q: &LibraryQuery) -> AppResult<Vec<FacetValue>> {
    let (where_sql, args) = build_where(conn, q, Some(kind));
    let col_expr = if kind == FacetKind::AlbumArtist {
        "COALESCE(NULLIF(album_artist, ''), artist)"
    } else {
        kind.column()
    };
    let sql = format!(
        "SELECT sub.v, sub.c, sub.sample_id, sub.has_art, t.art_hash
         FROM (
             SELECT {col_expr} AS v, COUNT(*) AS c,
                    COALESCE(MIN(CASE WHEN has_art = 1 THEN id END), MIN(id)) AS sample_id,
                    MAX(has_art) AS has_art
             FROM tracks
             WHERE {where_sql} AND {col_expr} IS NOT NULL AND {col_expr} != ''
             GROUP BY {col_expr} COLLATE NOCASE
         ) sub
         LEFT JOIN tracks t ON t.id = sub.sample_id
         ORDER BY sub.v COLLATE NOCASE ASC"
    );
    let mut stmt = conn.prepare(&sql)?;
    let items = stmt
        .query_map(params_from_iter(args.iter()), |r| {
            let v: Value = r.get("v")?;
            let value = match v {
                Value::Text(s) => s,
                Value::Integer(i) => i.to_string(),
                _ => String::new(),
            };
            let has_art: i64 = r.get("has_art").unwrap_or(0);
            let art_hash: Option<String> = r
                .get::<_, Option<String>>("art_hash")
                .ok()
                .flatten()
                .filter(|h| !h.trim().is_empty());
            Ok(FacetValue {
                value,
                count: r.get("c")?,
                sample_track_id: r.get("sample_id")?,
                has_art: has_art != 0,
                art_hash,
            })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(items)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::model::FacetFilter;

    #[test]
    fn test_build_where_multi_values() {
        let conn = Connection::open_in_memory().unwrap();
        let q = LibraryQuery {
            search: None,
            filters: vec![
                FacetFilter {
                    kind: FacetKind::Folder,
                    value: "Electro".into(),
                },
                FacetFilter {
                    kind: FacetKind::Folder,
                    value: "Rock".into(),
                },
                FacetFilter {
                    kind: FacetKind::Album,
                    value: "Hits".into(),
                },
            ],
            sort: None,
            offset: 0,
            limit: 100,
        };

        let (sql, args) = build_where(&conn, &q, None);
        assert!(sql.contains("folder COLLATE NOCASE IN (?,?)"));
        assert!(sql.contains("album = ? COLLATE NOCASE"));
        assert_eq!(args.len(), 3);
        assert_eq!(args[0], Value::Text("Electro".into()));
        assert_eq!(args[1], Value::Text("Rock".into()));
        assert_eq!(args[2], Value::Text("Hits".into()));
    }

    #[test]
    fn test_build_where_exclude_kind() {
        let conn = Connection::open_in_memory().unwrap();
        let q = LibraryQuery {
            search: None,
            filters: vec![
                FacetFilter {
                    kind: FacetKind::Folder,
                    value: "Electro".into(),
                },
                FacetFilter {
                    kind: FacetKind::Album,
                    value: "Hits".into(),
                },
            ],
            sort: None,
            offset: 0,
            limit: 100,
        };

        let (sql, args) = build_where(&conn, &q, Some(FacetKind::Folder));
        assert!(!sql.contains("folder"));
        assert!(sql.contains("album = ? COLLATE NOCASE"));
        assert_eq!(args.len(), 1);
    }

    #[test]
    fn test_build_where_has_root_filtering() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        let q = LibraryQuery {
            search: None,
            filters: vec![],
            sort: None,
            offset: 0,
            limit: 100,
        };

        // has_root = 1 is always enforced to isolate library from unrooted drops
        let (sql, _) = build_where(&conn, &q, None);
        assert!(sql.contains("has_root = 1"));
    }

    #[test]
    fn test_track_ids_under_path() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, title, added_at)
             VALUES (1, 'C:\\Music\\song1.mp3', 'c:\\music\\song1.mp3', 'C:\\Music', 100, 100, 'Song 1', 0),
                    (2, 'C:\\Music\\Sub\\song2.mp3', 'c:\\music\\sub\\song2.mp3', 'C:\\Music\\Sub', 100, 100, 'Song 2', 0),
                    (3, 'C:\\MusicArchive\\song3.mp3', 'c:\\musicarchive\\song3.mp3', 'C:\\MusicArchive', 100, 100, 'Song 3', 0)",
            [],
        ).unwrap();

        let ids = track_ids_under_path(&conn, std::path::Path::new("C:\\Music")).unwrap();
        assert_eq!(ids, vec![1, 2]);

        let ids_fs = track_ids_under_path(&conn, std::path::Path::new("C:/Music")).unwrap();
        assert_eq!(ids_fs, vec![1, 2]);

        let ids_trailing = track_ids_under_path(&conn, std::path::Path::new("C:\\Music\\")).unwrap();
        assert_eq!(ids_trailing, vec![1, 2]);

        let ids_archive = track_ids_under_path(&conn, std::path::Path::new("C:\\MusicArchive")).unwrap();
        assert_eq!(ids_archive, vec![3]);
    }

    #[test]
    fn test_album_artist_fallback_to_artist() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, title, artist, album_artist, album, added_at, has_root)
             VALUES (1, 'C:\\Music\\1.mp3', 'c:\\music\\1.mp3', 'C:\\Music', 100, 100, 'Track 1', 'aomine', '', 'Album A', 0, 1),
                    (2, 'C:\\Music\\2.mp3', 'c:\\music\\2.mp3', 'C:\\Music', 100, 100, 'Track 2', 'aomine', '', 'Album B', 0, 1),
                    (3, 'C:\\Music\\3.mp3', 'c:\\music\\3.mp3', 'C:\\Music', 100, 100, 'Track 3', 'other', 'Explicit AA', 'Album C', 0, 1)",
            [],
        ).unwrap();

        // 1. Facet values for AlbumArtist: both 'aomine' (via fallback) and 'Explicit AA' should appear
        let q = LibraryQuery::default();
        let fv = facet_values(&conn, FacetKind::AlbumArtist, &q).unwrap();
        let names: Vec<&str> = fv.iter().map(|f| f.value.as_str()).collect();
        assert_eq!(names, vec!["aomine", "Explicit AA"]);
        assert_eq!(fv[0].count, 2); // 2 tracks for aomine

        // 2. Query tracks with AlbumArtist = 'aomine': should match both tracks
        let q_filter = LibraryQuery {
            filters: vec![FacetFilter { kind: FacetKind::AlbumArtist, value: "aomine".into() }],
            limit: 100,
            ..Default::default()
        };
        let page = query_tracks(&conn, &q_filter).unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.items.len(), 2);
    }

    #[test]
    fn test_diacritic_and_multi_token_search() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        let st1 = crate::library::import::build_search_text_ext(
            "NO KÃI",
            "MXZI",
            Some("MXZI"),
            "Dance",
            "Electronic",
            Some(std::path::Path::new("E:\\Music\\MXZI - NO KÃI\\MXZI - NO KÃI.opus")),
        );
        let st2 = crate::library::import::build_search_text_ext(
            "NO KÃI (Slowed)",
            "MXZI",
            Some("MXZI"),
            "Dance",
            "Electronic",
            Some(std::path::Path::new("E:\\Music\\MXZI - NO KÃI\\MXZI - NO KÃI (Slowed).opus")),
        );

        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, title, artist, album_artist, album, added_at, has_root, search_text)
             VALUES (1, 'E:\\Music\\1.opus', 'key1', 'E:\\Music', 100, 100, 'NO KÃI', 'MXZI', 'MXZI', 'Dance', 0, 1, ?1),
                    (2, 'E:\\Music\\2.opus', 'key2', 'E:\\Music', 100, 100, 'NO KÃI (Slowed)', 'MXZI', 'MXZI', 'Dance', 0, 1, ?2)",
            rusqlite::params![st1, st2],
        ).unwrap();

        // 1. Search with macron: "NO KĀI"
        let q_macron = LibraryQuery {
            search: Some("NO KĀI".into()),
            limit: 10,
            ..Default::default()
        };
        let page = query_tracks(&conn, &q_macron).unwrap();
        assert_eq!(page.total, 2);

        // 2. Search with plain ascii: "no kai"
        let q_ascii = LibraryQuery {
            search: Some("no kai".into()),
            limit: 10,
            ..Default::default()
        };
        let page = query_tracks(&conn, &q_ascii).unwrap();
        assert_eq!(page.total, 2);

        // 3. Search multi-token reversed with punctuation: "MXZI - NO KĀI"
        let q_multi = LibraryQuery {
            search: Some("MXZI - NO KĀI".into()),
            limit: 10,
            ..Default::default()
        };
        let page = query_tracks(&conn, &q_multi).unwrap();
        assert_eq!(page.total, 2);

        // 4. Search specific slowed: "no kai (slowed)"
        let q_slowed = LibraryQuery {
            search: Some("no kai (slowed)".into()),
            limit: 10,
            ..Default::default()
        };
        let page = query_tracks(&conn, &q_slowed).unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.items[0].id, 2);
    }

    #[test]
    fn test_record_track_play_and_sort_by_play_count() {
        let mut conn = Connection::open_in_memory().unwrap();
        crate::library::migrations::run(&mut conn).unwrap();

        conn.execute(
            "INSERT INTO tracks (id, path, path_key, folder, file_size, file_mtime, title, artist, album_artist, album, added_at, has_root, search_text)
             VALUES (1, 'E:\\Music\\a.flac', 'k1', 'E:\\Music', 100, 100, 'Alpha', 'Artist', 'Artist', 'Album', 0, 1, 'alpha'),
                    (2, 'E:\\Music\\b.flac', 'k2', 'E:\\Music', 100, 100, 'Beta', 'Artist', 'Artist', 'Album', 0, 1, 'beta')",
            [],
        ).unwrap();

        assert_eq!(record_track_play(&conn, 2).unwrap().map(|r| r.0), Some(1));
        assert_eq!(record_track_play(&conn, 2).unwrap().map(|r| r.0), Some(2));
        assert_eq!(record_track_play(&conn, 1).unwrap().map(|r| r.0), Some(1));

        let q = LibraryQuery {
            sort: Some("play_count".into()),
            limit: 10,
            ..Default::default()
        };
        let page = query_tracks(&conn, &q).unwrap();
        assert_eq!(page.items.len(), 2);
        assert_eq!(page.items[0].id, 2);
        assert_eq!(page.items[0].play_count, 2);
        assert_eq!(page.items[1].id, 1);
        assert_eq!(page.items[1].play_count, 1);
    }
}


