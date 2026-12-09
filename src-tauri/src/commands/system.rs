#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::process::Command;

use tauri::State;

use crate::app::error::{AppError, AppResult};
use crate::app::state::AppState;
use crate::library::query;

/// Takes a track_id (never a raw path from the frontend) and resolves it
/// from the DB. Opens Windows Explorer highlighting the file.
/// On Windows, explorer requires `/select,"C:\path with spaces"` where `/select,`
/// is OUTSIDE quotes. `Command::arg` quotes the whole string (`"/select,C:\..."`),
/// causing explorer to ignore the switch and fall back to Documents.
/// We use `CommandExt::raw_arg` to pass the verbatim command line with backslashes.
#[tauri::command]
pub fn sys_reveal_in_explorer(state: State<AppState>, track_id: i64) -> AppResult<()> {
    let track = {
        let conn = state.db.get()?;
        query::track_by_id(&conn, track_id)?.ok_or_else(|| AppError::not_found("track not found"))?
    };

    let path = Path::new(&track.path);
    if !path.exists() {
        return Err(AppError::not_found("file not found on disk"));
    }

    open_file_in_explorer(path)
}

#[tauri::command]
pub fn sys_reveal_path(path: String) -> AppResult<()> {
    let p = Path::new(&path);
    if !p.exists() {
        if let Some(parent) = p.parent() {
            if parent.exists() {
                return open_dir_in_explorer(parent);
            }
        }
        return Err(AppError::not_found("path not found on disk"));
    }

    if p.is_dir() {
        open_dir_in_explorer(p)
    } else {
        open_file_in_explorer(p)
    }
}

fn open_file_in_explorer(path: &Path) -> AppResult<()> {
    let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into());
    let explorer = format!(r"{windir}\explorer.exe");
    let mut cmd = Command::new(explorer);

    #[cfg(target_os = "windows")]
    {
        let normalized = path.to_string_lossy().replace('/', "\\");
        cmd.raw_arg(format!(r#"/select,"{}""#, normalized));
    }

    #[cfg(target_os = "macos")]
    {
        let _ = cmd;
        let mut mac_cmd = Command::new("open");
        mac_cmd.args(["-R", &path.to_string_lossy()]);
        mac_cmd.spawn().map_err(|e| AppError::io(e.to_string()))?;
        return Ok(());
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        if let Some(parent) = path.parent() {
            cmd.arg(parent);
        } else {
            cmd.arg(path);
        }
    }

    cmd.spawn().map_err(|e| AppError::io(e.to_string()))?;
    Ok(())
}

fn open_dir_in_explorer(path: &Path) -> AppResult<()> {
    let windir = std::env::var("WINDIR").unwrap_or_else(|_| r"C:\Windows".into());
    let explorer = format!(r"{windir}\explorer.exe");
    let mut cmd = Command::new(explorer);

    #[cfg(target_os = "windows")]
    {
        let normalized = path.to_string_lossy().replace('/', "\\");
        cmd.raw_arg(format!(r#""{}""#, normalized));
    }

    #[cfg(target_os = "macos")]
    {
        let _ = cmd;
        let mut mac_cmd = Command::new("open");
        mac_cmd.arg(&path.to_string_lossy().to_string());
        mac_cmd.spawn().map_err(|e| AppError::io(e.to_string()))?;
        return Ok(());
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        cmd.arg(path);
    }

    cmd.spawn().map_err(|e| AppError::io(e.to_string()))?;
    Ok(())
}

#[tauri::command]
pub fn system_set_minimize_to_tray(state: State<AppState>, enabled: bool) -> AppResult<()> {
    use std::sync::atomic::Ordering;
    state.minimize_to_tray.store(enabled, Ordering::Relaxed);
    let conn = state.db.get()?;
    let _ = conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('minimize_to_tray', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [if enabled { "1" } else { "0" }],
    );
    Ok(())
}

#[tauri::command]
pub fn system_set_cinema_separate_tray(state: State<AppState>, enabled: bool) -> AppResult<()> {
    use std::sync::atomic::Ordering;
    state.cinema_separate_tray.store(enabled, Ordering::Relaxed);
    crate::app::tray::set_cinema_tray_visible(enabled);
    let conn = state.db.get()?;
    let _ = conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('cinema_separate_tray', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [if enabled { "1" } else { "0" }],
    );
    Ok(())
}

#[tauri::command]
pub fn system_set_trim_ram_in_tray(state: State<AppState>, enabled: bool) -> AppResult<()> {
    use std::sync::atomic::Ordering;
    state.trim_ram_in_tray.store(enabled, Ordering::Relaxed);
    let conn = state.db.get()?;
    let _ = conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('trim_ram_in_tray', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [if enabled { "1" } else { "0" }],
    );
    Ok(())
}

/// Persists the embedded-vs-folder cover art priority — read fresh on every
/// resolution (`library::tags::art_prefers_embedded`), so unlike the two
/// commands below this one applies immediately to any track resolved after
/// the call, no restart needed. The frontend clears the art cache (`cache_clear`,
/// scope "art") right after calling this, so the whole library actually
/// gets re-evaluated under the new preference rather than only affecting
/// art resolved from here on.
#[tauri::command]
pub fn system_set_art_prefer_embedded(state: State<AppState>, enabled: bool) -> AppResult<()> {
    let conn = state.db.get()?;
    let _ = conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('art_prefer_embedded', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [if enabled { "1" } else { "0" }],
    );
    Ok(())
}

/// Persists the "ignore hidden files/folders" scan preference — read fresh
/// from `ui_state` by `library::import::{scan_root,import_paths}` and the
/// file watcher's `handle_events`, so (unlike `high_priority_audio` below)
/// this applies immediately to the next scan/watch event, no restart needed.
#[tauri::command]
pub fn system_set_ignore_hidden_files(state: State<AppState>, enabled: bool) -> AppResult<()> {
    let conn = state.db.get()?;
    let _ = conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('ignore_hidden_files', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [if enabled { "1" } else { "0" }],
    );
    Ok(())
}

/// Persists the list of excluded file extensions for library scanning and live watching.
/// Normalizes extensions (lowercase, trimmed, leading dot stripped) and stores as JSON array.
#[tauri::command]
pub fn system_set_excluded_extensions(state: State<AppState>, extensions: Vec<String>) -> AppResult<()> {
    let conn = state.db.get()?;
    let normalized: Vec<String> = extensions
        .into_iter()
        .map(|s| s.trim().trim_start_matches('.').to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();
    let json = serde_json::to_string(&normalized).unwrap_or_else(|_| "[]".to_string());
    let _ = conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('excluded_extensions', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [json],
    );
    Ok(())
}

/// Persists the "scan subfolders recursively" scan preference — read fresh
/// from `ui_state` by `library::import::{scan_root,import_paths}` and the
/// file watcher's `handle_events`, so this applies immediately to subsequent
/// scans or watch events.
#[tauri::command]
pub fn system_set_scan_subfolders(state: State<AppState>, enabled: bool) -> AppResult<()> {
    let conn = state.db.get()?;
    let _ = conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('scan_subfolders', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [if enabled { "1" } else { "0" }],
    );
    Ok(())
}

/// Persists only — the audio-engine thread's OS priority is set once at
/// spawn (`audio::PlayerHandle::spawn`, read from `ui_state` during
/// `setup()`, before this command can ever run), so a change here takes
/// effect on the next launch, not live. Same restart-required shape as
/// `cache_set_limit`, for the same reason (the thing being configured is
/// decided before the frontend exists to call this).
#[tauri::command]
pub fn system_set_high_priority_audio(state: State<AppState>, enabled: bool) -> AppResult<()> {
    use std::sync::atomic::Ordering;
    state.high_priority_audio.store(enabled, Ordering::Relaxed);
    let conn = state.db.get()?;
    let _ = conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('high_priority_audio', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [if enabled { "1" } else { "0" }],
    );
    Ok(())
}

#[tauri::command]
pub fn system_set_auto_scan_replaygain(app: tauri::AppHandle, state: State<AppState>, enabled: bool) -> AppResult<()> {
    use std::sync::atomic::Ordering;
    let prev = state.auto_scan_replaygain.swap(enabled, Ordering::Relaxed);
    let conn = state.db.get()?;
    let _ = conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('auto_scan_replaygain', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [if enabled { "1" } else { "0" }],
    );

    if enabled && !prev {
        crate::commands::replaygain::start_background_scan(&app, &state.db, false);
    } else if !enabled && prev {
        crate::commands::replaygain::cancel_scan();
    }

    Ok(())
}

#[tauri::command]
pub fn system_set_auto_scan_waveforms(app: tauri::AppHandle, state: State<AppState>, enabled: bool) -> AppResult<()> {
    use std::sync::atomic::Ordering;
    let prev = state.auto_scan_waveforms.swap(enabled, Ordering::Relaxed);
    let conn = state.db.get()?;
    let _ = conn.execute(
        "INSERT INTO ui_state (key, value) VALUES ('auto_scan_waveforms', ?1)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [if enabled { "1" } else { "0" }],
    );

    if enabled && !prev {
        crate::commands::waveform::start_background_scan(&app, &state.db, false);
    } else if !enabled && prev {
        crate::commands::waveform::cancel_scan();
    }

    Ok(())
}

#[tauri::command]
pub fn system_get_auto_scan_waveforms(state: State<AppState>) -> bool {
    state.auto_scan_waveforms.load(std::sync::atomic::Ordering::Relaxed)
}

#[tauri::command]
pub fn system_is_safe_mode() -> bool {
    crate::app::crash_guard::is_safe_mode_active()
}

#[tauri::command]
pub fn system_get_safe_mode_status() -> Option<String> {
    if crate::app::crash_guard::is_safe_mode_active() {
        crate::app::crash_guard::safe_mode_reason()
            .map(|s| s.to_string())
            .or(Some("crash".to_string()))
    } else {
        None
    }
}

#[tauri::command]
pub fn system_reset_safe_mode() {
    crate::app::crash_guard::reset_safe_mode();
}

fn is_video_file(p: &std::path::Path) -> bool {
    let ext = p.extension().and_then(|s| s.to_str()).map(|s| s.to_lowercase()).unwrap_or_default();
    matches!(
        ext.as_str(),
        "mp4" | "mkv" | "webm" | "avi" | "mov" | "flv" | "ts" | "m4v" | "wmv" | "3gp" | "ogv"
        | "vob" | "mpg" | "mpeg" | "m2ts" | "mts" | "divx" | "rm" | "rmvb" | "asf"
    )
}

#[tauri::command]
pub fn system_get_cli_args() -> Vec<String> {
    std::env::args()
        .skip(1)
        .filter(|arg| {
            if arg.starts_with("--") {
                return false;
            }
            let p = std::path::Path::new(arg);
            crate::app::paths::is_audio_file(p) && !is_video_file(p)
        })
        .collect()
}

const AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "flac", "wav", "opus", "ogg", "m4a", "aac", "alac", "aiff", "aif", "wma", "ape", "wv"
];

const VIDEO_EXTENSIONS: &[&str] = &[
    "mp4", "mkv", "webm", "avi", "mov", "flv", "ts", "m4v", "wmv", "3gp", "ogv",
    "vob", "mpg", "mpeg", "m2ts", "mts", "divx", "rm", "rmvb", "asf"
];

#[cfg(target_os = "windows")]
fn run_reg(args: &[&str]) -> bool {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    Command::new("reg")
        .args(args)
        .creation_flags(CREATE_NO_WINDOW)
        .status()
        .map(|s| s.success())
        .unwrap_or(false)
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Copy, Debug)]
pub struct FileAssociationsStatus {
    pub audio: bool,
    pub video: bool,
}

#[tauri::command]
pub async fn system_register_file_associations(
    include_audio: Option<bool>,
    include_video: Option<bool>,
) -> AppResult<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        {
            let inc_audio = include_audio.unwrap_or(true);
            let inc_video = include_video.unwrap_or(false);

        let current_exe = std::env::current_exe()
            .map_err(|e| AppError::io(e.to_string()))?;
        let exe_str = current_exe.to_string_lossy().to_string();
        let open_cmd = format!("\"{}\" \"%1\"", exe_str);
        let exe_dir = current_exe.parent().unwrap_or(&current_exe);
        let cinema_ico_res = exe_dir.join("resources").join("cinema.ico");
        let cinema_ico_direct = exe_dir.join("cinema.ico");
        let app_audio_icon = format!("\"{}\",0", exe_str);
        let app_video_icon = if cinema_ico_res.exists() {
            format!("\"{}\",0", cinema_ico_res.to_string_lossy())
        } else if cinema_ico_direct.exists() {
            format!("\"{}\",0", cinema_ico_direct.to_string_lossy())
        } else {
            app_audio_icon.clone()
        };

        // Cache or resolve icons in %LOCALAPPDATA%\wavedrift\formats (user-writable, no UAC needed)
        let local_formats_dir = std::env::var("LOCALAPPDATA")
            .ok()
            .map(|lad| std::path::PathBuf::from(lad).join("wavedrift").join("formats"));

        if let Some(ref lfd) = local_formats_dir {
            let _ = std::fs::create_dir_all(lfd);
            let res_formats = exe_dir.join("resources").join("formats");
            if res_formats.exists() {
                if let Ok(entries) = std::fs::read_dir(&res_formats) {
                    for entry in entries.flatten() {
                        let path = entry.path();
                        if path.extension().and_then(|e| e.to_str()) == Some("ico") {
                            if let Some(file_name) = path.file_name() {
                                let dest = lfd.join(file_name);
                                if !dest.exists() {
                                    let _ = std::fs::copy(&path, &dest);
                                }
                            }
                        }
                    }
                }
            }
        }

        let get_format_icon = |ext: &str, is_video: bool| -> String {
            // 1. Check local appdata formats dir
            if let Some(ref lfd) = local_formats_dir {
                let user_ico = lfd.join(format!("{}.ico", ext));
                if user_ico.exists() {
                    return format!("\"{}\",0", user_ico.to_string_lossy());
                }
            }
            // 2. Check exe_dir resources/formats
            let res_ico = exe_dir.join("resources").join("formats").join(format!("{}.ico", ext));
            if res_ico.exists() {
                return format!("\"{}\",0", res_ico.to_string_lossy());
            }
            // 3. Check exe_dir icons/formats
            let direct_ico = exe_dir.join("icons").join("formats").join(format!("{}.ico", ext));
            if direct_ico.exists() {
                return format!("\"{}\",0", direct_ico.to_string_lossy());
            }
            // 4. Default fallback: generic audio.ico or video.ico
            if is_video {
                if let Some(ref lfd) = local_formats_dir {
                    let fallback_ico = lfd.join("video.ico");
                    if fallback_ico.exists() {
                        return format!("\"{}\",0", fallback_ico.to_string_lossy());
                    }
                }
                let res_fallback = exe_dir.join("resources").join("formats").join("video.ico");
                if res_fallback.exists() {
                    return format!("\"{}\",0", res_fallback.to_string_lossy());
                }
                app_video_icon.clone()
            } else {
                if let Some(ref lfd) = local_formats_dir {
                    let fallback_ico = lfd.join("audio.ico");
                    if fallback_ico.exists() {
                        return format!("\"{}\",0", fallback_ico.to_string_lossy());
                    }
                }
                let res_fallback = exe_dir.join("resources").join("formats").join("audio.ico");
                if res_fallback.exists() {
                    return format!("\"{}\",0", res_fallback.to_string_lossy());
                }
                app_audio_icon.clone()
            }
        };

        // 1. Audio Association Handler
        if inc_audio {
            let audio_file_icon = get_format_icon("audio", false);
            run_reg(&["add", r"HKCU\Software\Classes\Wavedrift.Audio", "/ve", "/d", "Audio File (Wavedrift)", "/f"]);
            run_reg(&["add", r"HKCU\Software\Classes\Wavedrift.Audio\DefaultIcon", "/ve", "/d", &audio_file_icon, "/f"]);
            run_reg(&["add", r"HKCU\Software\Classes\Wavedrift.Audio\shell\open\command", "/ve", "/d", &open_cmd, "/f"]);
            run_reg(&["add", r"HKCU\Software\Classes\Wavedrift.Audio\shell\Play with Wavedrift\command", "/ve", "/d", &open_cmd, "/f"]);

            for ext in AUDIO_EXTENSIONS {
                let progid = format!("Wavedrift.{}", ext);
                let progid_key = format!(r"HKCU\Software\Classes\{}", progid);
                let format_icon = get_format_icon(ext, false);
                let desc = format!("{} Audio File (Wavedrift)", ext.to_uppercase());

                run_reg(&["add", &progid_key, "/ve", "/d", &desc, "/f"]);
                run_reg(&["add", &format!(r"{}\DefaultIcon", progid_key), "/ve", "/d", &format_icon, "/f"]);
                run_reg(&["add", &format!(r"{}\shell\open\command", progid_key), "/ve", "/d", &open_cmd, "/f"]);
                run_reg(&["add", &format!(r"{}\shell\Play with Wavedrift\command", progid_key), "/ve", "/d", &open_cmd, "/f"]);

                let dot_ext = format!(".{}", ext);
                let ext_key = format!(r"HKCU\Software\Classes\{}", dot_ext);
                let open_with_progids = format!(r"HKCU\Software\Classes\{}\OpenWithProgids", dot_ext);

                run_reg(&["add", &ext_key, "/ve", "/d", &progid, "/f"]);
                run_reg(&["add", &open_with_progids, "/v", &progid, "/t", "REG_SZ", "/d", "", "/f"]);
                run_reg(&["add", &open_with_progids, "/v", "Wavedrift.Audio", "/t", "REG_SZ", "/d", "", "/f"]);
                run_reg(&[
                    "add",
                    r"HKCU\Software\Clients\Media\Wavedrift\Capabilities\FileAssociations",
                    "/v",
                    &dot_ext,
                    "/t",
                    "REG_SZ",
                    "/d",
                    &progid,
                    "/f",
                ]);
            }
        } else {
            for ext in AUDIO_EXTENSIONS {
                let progid = format!("Wavedrift.{}", ext);
                let dot_ext = format!(".{}", ext);
                let open_with_progids = format!(r"HKCU\Software\Classes\{}\OpenWithProgids", dot_ext);
                run_reg(&["delete", &open_with_progids, "/v", &progid, "/f"]);
                run_reg(&["delete", &open_with_progids, "/v", "Wavedrift.Audio", "/f"]);
                run_reg(&["delete", &format!(r"HKCU\Software\Classes\{}", progid), "/f"]);
                run_reg(&[
                    "delete",
                    r"HKCU\Software\Clients\Media\Wavedrift\Capabilities\FileAssociations",
                    "/v",
                    &dot_ext,
                    "/f",
                ]);
            }
        }

        // 2. Video Association Handler
        if inc_video {
            let video_file_icon = get_format_icon("video", true);
            run_reg(&["add", r"HKCU\Software\Classes\Wavedrift.Video", "/ve", "/d", "Video File (Wavedrift Cinema)", "/f"]);
            run_reg(&["add", r"HKCU\Software\Classes\Wavedrift.Video\DefaultIcon", "/ve", "/d", &video_file_icon, "/f"]);
            run_reg(&["add", r"HKCU\Software\Classes\Wavedrift.Video\shell\open\command", "/ve", "/d", &open_cmd, "/f"]);
            run_reg(&["add", r"HKCU\Software\Classes\Wavedrift.Video\shell\Play with Wavedrift Cinema\command", "/ve", "/d", &open_cmd, "/f"]);

            for ext in VIDEO_EXTENSIONS {
                let progid = format!("Wavedrift.Cinema.{}", ext);
                let progid_key = format!(r"HKCU\Software\Classes\{}", progid);
                let format_icon = get_format_icon(ext, true);
                let desc = format!("{} Video File (Wavedrift Cinema)", ext.to_uppercase());

                run_reg(&["add", &progid_key, "/ve", "/d", &desc, "/f"]);
                run_reg(&["add", &format!(r"{}\DefaultIcon", progid_key), "/ve", "/d", &format_icon, "/f"]);
                run_reg(&["add", &format!(r"{}\shell\open\command", progid_key), "/ve", "/d", &open_cmd, "/f"]);
                run_reg(&["add", &format!(r"{}\shell\Play with Wavedrift Cinema\command", progid_key), "/ve", "/d", &open_cmd, "/f"]);

                let dot_ext = format!(".{}", ext);
                let ext_key = format!(r"HKCU\Software\Classes\{}", dot_ext);
                let open_with_progids = format!(r"HKCU\Software\Classes\{}\OpenWithProgids", dot_ext);

                run_reg(&["add", &ext_key, "/ve", "/d", &progid, "/f"]);
                run_reg(&["add", &open_with_progids, "/v", &progid, "/t", "REG_SZ", "/d", "", "/f"]);
                run_reg(&["add", &open_with_progids, "/v", "Wavedrift.Video", "/t", "REG_SZ", "/d", "", "/f"]);
                run_reg(&[
                    "add",
                    r"HKCU\Software\Clients\Media\Wavedrift\Capabilities\FileAssociations",
                    "/v",
                    &dot_ext,
                    "/t",
                    "REG_SZ",
                    "/d",
                    &progid,
                    "/f",
                ]);
            }
        } else {
            for ext in VIDEO_EXTENSIONS {
                let progid = format!("Wavedrift.Cinema.{}", ext);
                let dot_ext = format!(".{}", ext);
                let open_with_progids = format!(r"HKCU\Software\Classes\{}\OpenWithProgids", dot_ext);
                run_reg(&["delete", &open_with_progids, "/v", &progid, "/f"]);
                run_reg(&["delete", &open_with_progids, "/v", "Wavedrift.Video", "/f"]);
                run_reg(&["delete", &format!(r"HKCU\Software\Classes\{}", progid), "/f"]);
                run_reg(&[
                    "delete",
                    r"HKCU\Software\Clients\Media\Wavedrift\Capabilities\FileAssociations",
                    "/v",
                    &dot_ext,
                    "/f",
                ]);
            }
        }

        // 3. Register in RegisteredApplications
        run_reg(&[
            "add",
            r"HKCU\Software\Clients\Media\Wavedrift\Capabilities",
            "/v",
            "ApplicationDescription",
            "/d",
            "Wavedrift Audiophile Music & Cinema Video Player",
            "/f",
        ]);
        run_reg(&[
            "add",
            r"HKCU\Software\Clients\Media\Wavedrift\Capabilities",
            "/v",
            "ApplicationName",
            "/d",
            "Wavedrift",
            "/f",
        ]);

        run_reg(&[
            "add",
            r"HKCU\Software\RegisteredApplications",
            "/v",
            "Wavedrift",
            "/d",
            r"Software\Clients\Media\Wavedrift\Capabilities",
            "/f",
        ]);

        // 4. Notify Windows Shell that file associations changed
        unsafe {
            use windows_sys::Win32::UI::Shell::{SHChangeNotify, SHCNE_ASSOCCHANGED, SHCNF_IDLIST};
            SHChangeNotify(SHCNE_ASSOCCHANGED as i32, SHCNF_IDLIST, std::ptr::null(), std::ptr::null());
        }

        log::info!(
            "Registered file associations: audio={}, video={}",
            inc_audio,
            inc_video
        );
        Ok(true)
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(false)
    }
    })
    .await
    .map_err(|e| AppError::io(e.to_string()))?
}

#[tauri::command]
pub fn system_get_file_associations_status() -> FileAssociationsStatus {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let audio = Command::new("reg")
            .args(&["query", r"HKCU\Software\Classes\Wavedrift.Audio\shell\open\command"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        let video = Command::new("reg")
            .args(&["query", r"HKCU\Software\Classes\Wavedrift.Video\shell\open\command"])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false);
        FileAssociationsStatus { audio, video }
    }
    #[cfg(not(target_os = "windows"))]
    {
        FileAssociationsStatus { audio: false, video: false }
    }
}

#[tauri::command]
pub fn system_is_file_associations_registered() -> bool {
    let status = system_get_file_associations_status();
    status.audio || status.video
}

#[tauri::command]
pub fn system_open_default_apps() -> AppResult<()> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let _ = Command::new("cmd")
            .args(&["/c", "start", "ms-settings:defaultapps"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }
    Ok(())
}

/// Opens the Microsoft Store's search results for the free HEVC decode
/// extension. Deliberately a SEARCH link, not a direct product-page deep
/// link with a hardcoded Store product ID — that ID is an opaque string
/// this app has no reliable way to keep correct (a wrong/stale one either
/// 404s or silently opens the wrong listing), whereas a search query is
/// self-correcting as long as the listing's name doesn't change entirely.
/// The winget package id previously shown here (`Microsoft.HEVCVideoExtension`)
/// turned out not to exist in winget's catalog ("No package found matching
/// input criteria") — Store-sourced free codec packs generally aren't
/// winget-installable by a friendly id at all, hence this instead.
#[tauri::command]
pub fn system_open_hevc_store_search() -> AppResult<()> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let _ = Command::new("cmd")
            .args(&["/c", "start", "ms-windows-store://search/?query=HEVC%20Video%20Extensions"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn();
    }
    Ok(())
}

/// Opens a plain, empty interactive PowerShell window — never runs any
/// command itself (no `-Command`/`-EncodedCommand` argument at all). Used
/// so the Cinema settings' HEVC-extension helper can hand the user a
/// terminal to paste the (already-clipboard-copied) `winget install`
/// command into and run themselves, without this app ever installing or
/// executing anything on their behalf.
#[tauri::command]
pub fn system_open_powershell() -> AppResult<()> {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        Command::new("cmd")
            .args(&["/c", "start", "powershell.exe"])
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()
            .map_err(|e| AppError::io(e.to_string()))?;
    }
    Ok(())
}

#[tauri::command]
pub fn system_write_text_file(path: String, content: String) -> AppResult<()> {
    std::fs::write(&path, content).map_err(|e| AppError::io(format!("Failed to write file {path}: {e}")))?;
    Ok(())
}

#[tauri::command]
pub fn system_read_text_file(path: String) -> AppResult<String> {
    std::fs::read_to_string(&path).map_err(|e| AppError::io(format!("Failed to read file {path}: {e}")))
}

#[tauri::command]
pub fn minimize_app(window: tauri::Window) {
    let _ = window.minimize();
}

#[tauri::command]
pub fn close_app(window: tauri::Window) {
    let _ = window.close();
}

#[tauri::command]
pub fn toggle_maximize_app(window: tauri::Window) -> bool {
    let is_max = window.is_maximized().unwrap_or(false);
    if is_max {
        let _ = window.unmaximize();
        false
    } else {
        let _ = window.maximize();
        true
    }
}
