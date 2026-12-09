// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    #[cfg(target_os = "windows")]
    {
        // Limit WebView2 disk cache so it doesn't grow unbounded over time (4 GB default cap or persisted setting)
        if std::env::var_os("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS").is_none() {
            let mut disk_bytes: u64 = 4294967296;
            if let Some(app_dir) = std::env::var_os("APPDATA") {
                let mut db_path = std::path::PathBuf::from(&app_dir)
                    .join("wavedrift")
                    .join("library.db");
                if !db_path.exists() {
                    let old_db = std::path::PathBuf::from(&app_dir)
                        .join("com.wavedrift.audioplayer")
                        .join("library.db");
                    if old_db.exists() {
                        db_path = old_db;
                    }
                }
                if db_path.exists() {
                    if let Ok(conn) = rusqlite::Connection::open_with_flags(
                        &db_path,
                        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
                    ) {
                        if let Ok(val) = conn.query_row::<String, _, _>(
                            "SELECT value FROM ui_state WHERE key = 'cache_limit_mb'",
                            [],
                            |r| r.get(0),
                        ) {
                            if let Ok(mb) = val.parse::<u64>() {
                                disk_bytes = mb.max(1024) * 1024 * 1024;
                            }
                        }
                    }
                }
            }
            let media_bytes = disk_bytes / 4;
            std::env::set_var(
                "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
                format!(
                    "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection \
                    --enable-features=PlatformHEVCDecoderSupport,HardwareAccelerationMode,CanvasOopRasterization,NvidiaVpSuperResolution,NvidiaVpTrueHDR,D3D11VideoDecoder,DirectCompositionVideoOverlays \
                    --enable-gpu-rasterization \
                    --enable-zero-copy \
                    --ignore-gpu-blocklist \
                    --autoplay-policy=no-user-gesture-required \
                    --disk-cache-size={disk_bytes} \
                    --media-cache-size={media_bytes}"
                ),
            );
        }
    }

    wavedrift_lib::run()
}
