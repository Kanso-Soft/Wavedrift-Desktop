use rusqlite::Row;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
pub struct Track {
    pub id: i64,
    pub path: String,
    pub folder: String,
    pub duration_ms: i64,
    pub sample_rate: Option<i64>,
    pub channels: Option<i64>,
    pub codec: Option<String>,
    pub bitrate_kbps: Option<i64>,
    pub title: String,
    pub artist: String,
    pub album_artist: String,
    pub album: String,
    pub genre: String,
    pub year: Option<i64>,
    pub track_no: Option<i64>,
    pub added_at: i64,
    pub play_count: i64,
    pub last_played_at: Option<i64>,
    pub missing: bool,
    pub has_art: bool,
    pub art_hash: Option<String>,
}

impl Track {
    pub fn from_row(row: &Row) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get("id")?,
            path: row.get("path")?,
            folder: row.get("folder")?,
            duration_ms: row.get("duration_ms")?,
            sample_rate: row.get("sample_rate")?,
            channels: row.get("channels")?,
            codec: row.get("codec")?,
            bitrate_kbps: row.get("bitrate_kbps")?,
            title: row.get("title")?,
            artist: row.get("artist")?,
            album_artist: row.get("album_artist")?,
            album: row.get("album")?,
            genre: row.get("genre")?,
            year: row.get("year")?,
            track_no: row.get("track_no")?,
            added_at: row.get("added_at")?,
            play_count: row.get::<_, Option<i64>>("play_count")?.unwrap_or(0),
            last_played_at: row.get::<_, Option<i64>>("last_played_at").ok().flatten(),
            missing: {
                let v: Option<i64> = row.get("missing_since")?;
                v.is_some()
            },
            has_art: row.get::<_, i64>("has_art").map(|v| v != 0).unwrap_or(false),
            art_hash: row
                .get::<_, Option<String>>("art_hash")
                .ok()
                .flatten()
                .filter(|h| !h.trim().is_empty()),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FacetKind {
    Folder,
    Artist,
    AlbumArtist,
    Album,
    Genre,
    Year,
}

impl FacetKind {
    pub fn column(self) -> &'static str {
        match self {
            FacetKind::Folder => "folder",
            FacetKind::Artist => "artist",
            FacetKind::AlbumArtist => "album_artist",
            FacetKind::Album => "album",
            FacetKind::Genre => "genre",
            FacetKind::Year => "year",
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub struct FacetFilter {
    pub kind: FacetKind,
    pub value: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct LibraryQuery {
    #[serde(default)]
    pub search: Option<String>,
    #[serde(default)]
    pub filters: Vec<FacetFilter>,
    #[serde(default)]
    pub sort: Option<String>, // "title" | "artist" | "album" | "added_at" (default: artist,album,track_no)
    #[serde(default)]
    pub offset: i64,
    #[serde(default = "default_limit")]
    pub limit: i64,
}

fn default_limit() -> i64 {
    200
}

#[derive(Debug, Clone, Serialize)]
pub struct Page<T> {
    pub items: Vec<T>,
    pub total: i64,
    pub offset: i64,
}

#[derive(Debug, Clone, Serialize)]
pub struct FacetValue {
    pub value: String,
    pub count: i64,
    /// One representative track in this group (the lowest id with art, or lowest id) — grid-view
    /// tiles use it to fetch real cover art instead of a monogram
    /// placeholder, without needing a dedicated "art for this facet value"
    /// endpoint.
    pub sample_track_id: i64,
    pub has_art: bool,
    pub art_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TrackTagEdit {
    pub track_id: i64,
    pub title: String,
    pub artist: String,
    pub album: String,
    pub genre: String,
    #[serde(default)]
    pub album_artist: Option<String>,
    #[serde(default)]
    pub year: Option<i64>,
    #[serde(default)]
    pub clear_year: bool,
    #[serde(default)]
    pub track_no: Option<i64>,
    #[serde(default)]
    pub clear_track_no: bool,
    #[serde(default)]
    pub cover_art_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TagWriteResult {
    pub track_id: i64,
    pub ok: bool,
    pub error: Option<String>,
}
