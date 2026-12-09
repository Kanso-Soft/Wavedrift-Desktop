use std::path::Path;

use r2d2_sqlite::SqliteConnectionManager;
use rusqlite::Connection;

use crate::app::error::{AppError, AppResult};

pub type Pool = r2d2::Pool<SqliteConnectionManager>;

pub fn open_pool(db_path: &Path) -> AppResult<Pool> {
    let manager = SqliteConnectionManager::file(db_path).with_init(configure_connection);
    let pool = r2d2::Pool::builder()
        .max_size(32)
        .connection_timeout(std::time::Duration::from_secs(10))
        .build(manager)
        .map_err(|e| AppError::db(e.to_string()))?;

    // migrations need a plain, single connection — do it once up front, not
    // per pooled connection
    let mut conn = Connection::open(db_path)?;
    configure_connection(&mut conn)?;
    super::migrations::run(&mut conn)?;

    Ok(pool)
}

fn configure_connection(conn: &mut Connection) -> Result<(), rusqlite::Error> {
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA busy_timeout = 10000;
         PRAGMA foreign_keys = ON;
         PRAGMA cache_size = -64000;
         PRAGMA mmap_size = 268435456;
         PRAGMA temp_store = MEMORY;",
    )
}

