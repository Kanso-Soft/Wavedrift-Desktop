use std::collections::HashMap;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::app::error::{AppError, AppResult};
use crate::app::state::AppState;

const KV_PREFIX: &str = "kv:";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredPlaylistDto {
    pub id: String,
    pub name: String,
    pub track_ids: Vec<i64>,
    pub track_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteTrackInput {
    pub track_id: i64,
    pub path: String,
    pub payload_json: String,
    pub added_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FavoriteAlbumInput {
    pub album_key: String,
    pub payload_json: String,
    pub added_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageBootstrapDto {
    pub kv: HashMap<String, String>,
    pub playlists: Vec<StoredPlaylistDto>,
    pub favorite_tracks: Vec<String>,
    pub favorite_albums: Vec<String>,
}

pub(crate) fn load_bootstrap_conn(conn: &rusqlite::Connection) -> AppResult<StorageBootstrapDto> {
    let mut kv = HashMap::new();
    {
        let mut stmt = conn.prepare("SELECT key, value FROM ui_state WHERE key LIKE 'kv:%'")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let full_key: String = row.get(0)?;
            let val: String = row.get(1)?;
            if let Some(stripped) = full_key.strip_prefix(KV_PREFIX) {
                kv.insert(stripped.to_string(), val);
            }
        }
    }

    let mut playlists = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT id, name FROM playlists ORDER BY sort_order ASC, rowid ASC")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            playlists.push(StoredPlaylistDto {
                id: row.get(0)?,
                name: row.get(1)?,
                track_ids: Vec::new(),
                track_paths: Vec::new(),
            });
        }
    }

    if !playlists.is_empty() {
        let mut index_by_id: HashMap<String, usize> = HashMap::with_capacity(playlists.len());
        for (idx, pl) in playlists.iter().enumerate() {
            index_by_id.insert(pl.id.clone(), idx);
        }
        let mut stmt = conn.prepare(
            "SELECT playlist_id, track_id, track_path FROM playlist_items ORDER BY playlist_id ASC, position ASC",
        )?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            let pid: String = row.get(0)?;
            let tid: Option<i64> = row.get(1)?;
            let tpath: String = row.get(2)?;
            if let Some(&idx) = index_by_id.get(&pid) {
                if let Some(id) = tid {
                    playlists[idx].track_ids.push(id);
                }
                if !tpath.is_empty() {
                    playlists[idx].track_paths.push(tpath);
                }
            }
        }
    }

    let mut favorite_tracks = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT payload_json FROM favorite_tracks ORDER BY rowid ASC")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            favorite_tracks.push(row.get(0)?);
        }
    }

    let mut favorite_albums = Vec::new();
    {
        let mut stmt = conn.prepare("SELECT payload_json FROM favorite_albums ORDER BY rowid ASC")?;
        let mut rows = stmt.query([])?;
        while let Some(row) = rows.next()? {
            favorite_albums.push(row.get(0)?);
        }
    }

    Ok(StorageBootstrapDto {
        kv,
        playlists,
        favorite_tracks,
        favorite_albums,
    })
}

pub(crate) fn set_batch_conn(
    conn: &mut rusqlite::Connection,
    entries: &HashMap<String, String>,
    remove_keys: &[String],
) -> AppResult<()> {
    if entries.is_empty() && remove_keys.is_empty() {
        return Ok(());
    }
    let tx = conn.transaction()?;
    {
        let mut upsert = tx.prepare(
            "INSERT INTO ui_state (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        )?;
        for (k, v) in entries {
            let full_key = format!("{KV_PREFIX}{k}");
            upsert.execute(rusqlite::params![full_key, v])?;
        }
        let mut del = tx.prepare("DELETE FROM ui_state WHERE key = ?1")?;
        for k in remove_keys {
            let full_key = format!("{KV_PREFIX}{k}");
            del.execute(rusqlite::params![full_key])?;
        }
    }
    tx.commit()?;
    Ok(())
}

pub(crate) fn sync_playlists_conn(
    conn: &mut rusqlite::Connection,
    playlists: &[StoredPlaylistDto],
) -> AppResult<()> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM playlist_items", [])?;
    tx.execute("DELETE FROM playlists", [])?;
    {
        let mut insert_pl = tx.prepare(
            "INSERT INTO playlists (id, name, sort_order, updated_at) VALUES (?1, ?2, ?3, ?4)",
        )?;
        let mut insert_item = tx.prepare(
            "INSERT INTO playlist_items (playlist_id, position, track_id, track_path) VALUES (?1, ?2, ?3, ?4)",
        )?;
        for (sort_idx, pl) in playlists.iter().enumerate() {
            insert_pl.execute(rusqlite::params![pl.id, pl.name, sort_idx as i64, now_ms])?;
            let max_len = pl.track_ids.len().max(pl.track_paths.len());
            for pos in 0..max_len {
                let tid = pl.track_ids.get(pos).copied();
                let tpath = pl.track_paths.get(pos).map(String::as_str).unwrap_or("");
                insert_item.execute(rusqlite::params![pl.id, pos as i64, tid, tpath])?;
            }
        }
    }
    tx.commit()?;
    Ok(())
}

pub(crate) fn sync_favorites_conn(
    conn: &mut rusqlite::Connection,
    tracks: &[FavoriteTrackInput],
    albums: &[FavoriteAlbumInput],
) -> AppResult<()> {
    let tx = conn.transaction()?;
    tx.execute("DELETE FROM favorite_tracks", [])?;
    tx.execute("DELETE FROM favorite_albums", [])?;
    {
        let mut insert_track = tx.prepare(
            "INSERT OR REPLACE INTO favorite_tracks (path, track_id, payload_json, added_at) VALUES (?1, ?2, ?3, ?4)",
        )?;
        for t in tracks {
            let key = if t.path.is_empty() {
                format!("__id:{}", t.track_id)
            } else {
                t.path.clone()
            };
            insert_track.execute(rusqlite::params![key, t.track_id, t.payload_json, t.added_at])?;
        }
        let mut insert_album = tx.prepare(
            "INSERT OR REPLACE INTO favorite_albums (album_key, payload_json, added_at) VALUES (?1, ?2, ?3)",
        )?;
        for a in albums {
            insert_album.execute(rusqlite::params![a.album_key, a.payload_json, a.added_at])?;
        }
    }
    tx.commit()?;
    Ok(())
}

#[tauri::command]
pub async fn storage_bootstrap(state: State<'_, AppState>) -> AppResult<StorageBootstrapDto> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let conn = pool.get()?;
        load_bootstrap_conn(&conn)
    })
    .await
    .map_err(|e| AppError::io(e.to_string()))?
}

#[tauri::command]
pub async fn storage_set_batch(
    state: State<'_, AppState>,
    entries: HashMap<String, String>,
    remove_keys: Vec<String>,
) -> AppResult<()> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = pool.get()?;
        set_batch_conn(&mut conn, &entries, &remove_keys)
    })
    .await
    .map_err(|e| AppError::io(e.to_string()))?
}

#[tauri::command]
pub async fn storage_sync_playlists(
    state: State<'_, AppState>,
    playlists: Vec<StoredPlaylistDto>,
) -> AppResult<()> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = pool.get()?;
        sync_playlists_conn(&mut conn, &playlists)
    })
    .await
    .map_err(|e| AppError::io(e.to_string()))?
}

#[tauri::command]
pub async fn storage_sync_favorites(
    state: State<'_, AppState>,
    tracks: Vec<FavoriteTrackInput>,
    albums: Vec<FavoriteAlbumInput>,
) -> AppResult<()> {
    let pool = state.db.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut conn = pool.get()?;
        sync_favorites_conn(&mut conn, &tracks, &albums)
    })
    .await
    .map_err(|e| AppError::io(e.to_string()))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_conn() -> rusqlite::Connection {
        let mut conn = rusqlite::Connection::open_in_memory().expect("in-memory sqlite");
        crate::library::migrations::run(&mut conn).expect("run migrations");
        conn
    }

    #[test]
    fn roundtrip_kv_playlists_and_favorites() {
        let mut conn = test_conn();

        let mut entries = HashMap::new();
        entries.insert("wavedrift.settings.v1".to_string(), r#"{"appTheme":"obsidian"}"#.to_string());
        entries.insert("wavedrift.removeMe".to_string(), "1".to_string());
        set_batch_conn(&mut conn, &entries, &[]).expect("set batch");

        set_batch_conn(&mut conn, &HashMap::new(), &["wavedrift.removeMe".to_string()]).expect("remove batch");

        let playlists = vec![
            StoredPlaylistDto {
                id: "pl-1".to_string(),
                name: "Night Drive".to_string(),
                track_ids: vec![10, 20],
                track_paths: vec!["D:/Music/a.flac".to_string(), "D:/Music/b.flac".to_string()],
            },
            StoredPlaylistDto {
                id: "pl-2".to_string(),
                name: "Empty".to_string(),
                track_ids: vec![],
                track_paths: vec![],
            },
        ];
        sync_playlists_conn(&mut conn, &playlists).expect("sync playlists");

        let fav_tracks = vec![FavoriteTrackInput {
            track_id: 10,
            path: "D:/Music/a.flac".to_string(),
            payload_json: r#"{"id":10,"path":"D:/Music/a.flac","title":"Track A"}"#.to_string(),
            added_at: 1000,
        }];
        let fav_albums = vec![FavoriteAlbumInput {
            album_key: "album:::artist".to_string(),
            payload_json: r#"{"key":"album:::artist","name":"Album","artist":"Artist"}"#.to_string(),
            added_at: 2000,
        }];
        sync_favorites_conn(&mut conn, &fav_tracks, &fav_albums).expect("sync favorites");

        let boot = load_bootstrap_conn(&conn).expect("bootstrap");
        assert_eq!(boot.kv.get("wavedrift.settings.v1").map(String::as_str), Some(r#"{"appTheme":"obsidian"}"#));
        assert!(!boot.kv.contains_key("wavedrift.removeMe"));
        assert_eq!(boot.playlists, playlists);
        assert_eq!(boot.favorite_tracks.len(), 1);
        assert_eq!(boot.favorite_albums.len(), 1);
    }
}
