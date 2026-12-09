#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Duration;
use rayon::prelude::*;
use tauri::{AppHandle, State};

use crate::app::events::{self, ConverterProgressPayload};
use crate::app::state::AppState;
use crate::audio::dsp::replaygain::TrackLoudness;
use crate::audio::dsp::DspItemConfig;
use crate::library::db::Pool;
use crate::library::loudness as loudness_db;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x08000000;

static CANCEL_REQUESTED: AtomicBool = AtomicBool::new(false);
static IS_RUNNING: AtomicBool = AtomicBool::new(false);
static CURRENT_PID: Mutex<Option<u32>> = Mutex::new(None);

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct ConverterDepsInfo {
    pub ffmpeg_available: bool,
    pub ffmpeg_version: String,
    pub ffmpeg_path: Option<String>,
    pub native_wav_available: bool,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct OutputFormatConfig {
    pub codec: String,          // "mp3" | "flac" | "wav" | "opus" | "aac" | "vorbis" | "alac"
    pub mode: Option<String>,    // "cbr" | "vbr"
    pub bitrate: Option<String>, // "128k", "192k", "256k", "320k", "v0", "v2"
    pub compression_level: Option<u32>, // 0..8 for FLAC
    pub sample_rate: Option<u32>,
    pub bit_depth: Option<u32>, // 16, 24
}

fn default_true() -> bool {
    true
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct DestinationConfig {
    pub mode: String, // "source_dir" | "custom_dir"
    pub custom_path: Option<String>,
    pub pattern: String, // e.g. "%artist% - %title%"
    #[serde(default)]
    pub preserve_folder_structure: bool,
    #[serde(default)]
    pub source_root_path: Option<String>,
    #[serde(default = "default_true")]
    pub include_root_folder: bool,
    #[serde(default)]
    pub copy_additional_files: bool,
    #[serde(default)]
    pub smart_passthrough: bool,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct FolderScanResult {
    pub folder_path: String,
    pub root_name: String,
    pub total_audio_files: usize,
    pub total_subfolders: usize,
    pub additional_files_count: usize,
    pub tracks: Vec<ConvertTrackItem>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct ConvertTrackItem {
    pub id: i64,
    pub path: String,
    pub title: String,
    pub artist: Option<String>,
    pub album_artist: Option<String>,
    pub album: Option<String>,
    pub track_no: Option<u32>,
    pub year: Option<i32>,
    pub genre: Option<String>,
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct ConvertParams {
    pub tracks: Vec<ConvertTrackItem>,
    pub format: OutputFormatConfig,
    pub destination: DestinationConfig,
    pub transfer_tags: bool,
    pub transfer_art: bool,
    pub overwrite_mode: String, // "overwrite" | "skip" | "rename"
    /// Whether to bake the DSP chain below into the exported audio. An
    /// explicit per-job snapshot sent by the frontend (not read from any
    /// live "currently active" server-side chain) — the job's effective
    /// chain never changes after `converter_start` is called, even if the
    /// user edits the live DSP chain mid-batch.
    #[serde(default)]
    pub apply_dsp: bool,
    /// Same `DspItemConfig` shape `player_set_dsp_chain` already takes. Any
    /// `vst_*` item is ignored server-side (VST export isn't supported yet —
    /// see `filter_vst_items`) even if the frontend fails to filter it out.
    #[serde(default)]
    pub dsp_chain: Vec<DspItemConfig>,
}

/// Locates the ffmpeg executable across multiple potential locations:
/// 1. Near the current application executable: `<exe_dir>/resources/bin/ffmpeg.exe` or `<exe_dir>/ffmpeg.exe`
/// 2. Inside AppData: `<app_data_dir>/bin/ffmpeg.exe`
/// 3. In the system PATH
pub fn resolve_ffmpeg(_app: &AppHandle) -> Option<PathBuf> {
    crate::audio::ffmpeg::resolve_ffmpeg()
}

fn system32_exe(name: &str) -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        if let Ok(sys_root) = std::env::var("SystemRoot") {
            let p = PathBuf::from(sys_root).join("System32").join(name);
            if p.exists() {
                return p;
            }
        }
    }
    PathBuf::from(name)
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug)]
pub struct FfmpegInfo {
    pub available: bool,
    pub version: Option<String>,
    pub path: Option<String>,
    pub location_type: String, // "bundled" | "app_data" | "system" | "not_found"
}

#[tauri::command]
pub fn get_ffmpeg_info() -> Result<FfmpegInfo, String> {
    let (ffmpeg_path, location_type) = crate::audio::ffmpeg::resolve_ffmpeg_with_origin();
    let mut version = None;
    let mut available = false;

    if let Some(ref p) = ffmpeg_path {
        let mut cmd = Command::new(p);
        cmd.arg("-version");
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        if let Ok(out) = cmd.output() {
            if out.status.success() {
                available = true;
                let s = String::from_utf8_lossy(&out.stdout);
                if let Some(first_line) = s.lines().next() {
                    version = Some(first_line.to_string());
                }
            }
        }
    }

    Ok(FfmpegInfo {
        available,
        version,
        path: ffmpeg_path.map(|p| p.to_string_lossy().to_string()),
        location_type,
    })
}

static IS_UPDATING_FFMPEG: AtomicBool = AtomicBool::new(false);

#[tauri::command]
pub async fn update_ffmpeg(app: AppHandle) -> Result<String, String> {
    if IS_UPDATING_FFMPEG.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return Err(crate::i18n::tr3("FFmpeg update is already running", "Оновлення FFmpeg уже виконується", "Обновление FFmpeg уже выполняется").to_string());
    }

    let app_clone = app.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        struct UpdatingGuard;
        impl Drop for UpdatingGuard {
            fn drop(&mut self) {
                IS_UPDATING_FFMPEG.store(false, Ordering::SeqCst);
            }
        }
        let _guard = UpdatingGuard;
        perform_ffmpeg_update(&app_clone)
    }).await.map_err(|e| format!("{}: {e}", crate::i18n::tr3("Update task error", "Помилка завдання оновлення", "Ошибка задачи обновления")))?;

    res
}

fn perform_ffmpeg_update(app: &AppHandle) -> Result<String, String> {
    let bin_dir = crate::audio::ffmpeg::get_appdata_bin_dir()
        .ok_or_else(|| crate::i18n::tr3("Failed to locate target AppData directory", "Не вдалося визначити цільову теку в AppData", "Не удалось определить целевую папку в AppData").to_string())?;

    std::fs::create_dir_all(&bin_dir)
        .map_err(|e| format!("{} {:?}: {e}", crate::i18n::tr3("Failed to create folder", "Не вдалося створити теку", "Не удалось создать папку"), bin_dir))?;

    let temp_dir = std::env::temp_dir().join("wavedrift_ffmpeg_update");
    if temp_dir.exists() {
        let _ = std::fs::remove_dir_all(&temp_dir);
    }
    std::fs::create_dir_all(&temp_dir)
        .map_err(|e| format!("{}: {e}", crate::i18n::tr3("Failed to create temporary directory", "Не вдалося створити тимчасову теку", "Не удалось создать временную папку")))?;

    let zip_path = temp_dir.join("ffmpeg.zip");

    events::emit(
        app,
        events::FFMPEG_UPDATE_PROGRESS,
        events::FfmpegUpdatePayload {
            status: "downloading".to_string(),
            percent: 0.0,
            message: crate::i18n::tr3("Connecting to gyan.dev...", "Підключення до gyan.dev...", "Подключение к gyan.dev...").to_string(),
        },
    );

    let url = "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip";
    let mut curl_cmd = Command::new(system32_exe("curl.exe"));
    curl_cmd.args(["--fail", "--proto", "=https", "-L", "-o", &zip_path.to_string_lossy(), url]);
    #[cfg(target_os = "windows")]
    curl_cmd.creation_flags(CREATE_NO_WINDOW);

    let curl_child = curl_cmd.spawn()
        .map_err(|e| format!("{}: {e}", crate::i18n::tr3("Failed to start curl.exe", "Не вдалося запустити curl.exe", "Не удалось запустить curl.exe")))?;

    let mut guard = ChildKillGuard(Some(curl_child));

    let total_est = 111_253_802.0f32; // ~106MB

    loop {
        let child_ref = guard.0.as_mut().unwrap();
        match child_ref.try_wait() {
            Ok(Some(status)) => {
                guard.0 = None; // disarm guard
                if !status.success() {
                    let _ = std::fs::remove_dir_all(&temp_dir);
                    events::emit(
                        app,
                        events::FFMPEG_UPDATE_PROGRESS,
                        events::FfmpegUpdatePayload {
                            status: "error".to_string(),
                            percent: 0.0,
                            message: format!("{}: {:?}", crate::i18n::tr3("Error downloading via curl", "Помилка завантаження через curl", "Ошибка загрузки через curl"), status.code()),
                        },
                    );
                    return Err(format!("{} {:?}", crate::i18n::tr3("Error: curl exited with code", "Помилка: curl завершився з кодом", "Ошибка: curl завершился с кодом"), status.code()));
                }
                break;
            }
            Ok(None) => {
                if let Ok(meta) = std::fs::metadata(&zip_path) {
                    let bytes = meta.len() as f32;
                    let mb = bytes / (1024.0 * 1024.0);
                    let pct = (bytes / total_est * 85.0).clamp(1.0, 85.0);
                    events::emit(
                        app,
                        events::FFMPEG_UPDATE_PROGRESS,
                        events::FfmpegUpdatePayload {
                            status: "downloading".to_string(),
                            percent: pct,
                            message: format!("{}: {:.1} MB / ~106 MB ({:.0}%)", crate::i18n::tr3("Downloading", "Завантаження", "Загрузка"), mb, pct),
                        },
                    );
                }
                std::thread::sleep(std::time::Duration::from_millis(300));
            }
            Err(e) => {
                let _ = std::fs::remove_dir_all(&temp_dir);
                return Err(format!("{}: {e}", crate::i18n::tr3("Error waiting for curl", "Помилка очікування curl", "Ошибка ожидания curl")));
            }
        }
    }

    events::emit(
        app,
        events::FFMPEG_UPDATE_PROGRESS,
        events::FfmpegUpdatePayload {
            status: "extracting".to_string(),
            percent: 88.0,
            message: crate::i18n::tr3("Extracting FFmpeg archive...", "Розпакування архіву FFmpeg...", "Распаковка архива FFmpeg...").to_string(),
        },
    );

    let extract_dir = temp_dir.join("extracted");
    std::fs::create_dir_all(&extract_dir)
        .map_err(|e| format!("{}: {e}", crate::i18n::tr3("Failed to create extraction directory", "Не вдалося створити теку розпакування", "Не удалось создать папку распаковки")))?;

    let mut tar_cmd = Command::new(system32_exe("tar.exe"));
    tar_cmd.args(["-xf", &zip_path.to_string_lossy(), "-C", &extract_dir.to_string_lossy()]);
    #[cfg(target_os = "windows")]
    tar_cmd.creation_flags(CREATE_NO_WINDOW);

    let tar_status = tar_cmd.status()
        .map_err(|e| format!("{}: {e}", crate::i18n::tr3("Failed to start tar.exe", "Не вдалося запустити tar.exe", "Не удалось запустить tar.exe")))?;

    if !tar_status.success() {
        let _ = std::fs::remove_dir_all(&temp_dir);
        events::emit(
            app,
            events::FFMPEG_UPDATE_PROGRESS,
            events::FfmpegUpdatePayload {
                status: "error".to_string(),
                percent: 0.0,
                message: crate::i18n::tr3("Failed to extract archive with tar.exe", "Помилка розпакування архіву tar.exe", "Ошибка распаковки архива tar.exe").to_string(),
            },
        );
        return Err(format!("{} {:?}", crate::i18n::tr3("Error: tar.exe exited with code", "Помилка: tar.exe завершився з кодом", "Ошибка: tar.exe завершился с кодом"), tar_status.code()));
    }

    events::emit(
        app,
        events::FFMPEG_UPDATE_PROGRESS,
        events::FfmpegUpdatePayload {
            status: "installing".to_string(),
            percent: 95.0,
            message: crate::i18n::tr3("Installing components into player...", "Встановлення компонентів у плеєр...", "Установка компонентов в плеер...").to_string(),
        },
    );

    let mut found_ffmpeg = false;
    let mut found_ffprobe = false;

    for entry in walkdir::WalkDir::new(&extract_dir).into_iter().filter_map(|e| e.ok()) {
        let file_name = entry.file_name().to_string_lossy().to_lowercase();
        if file_name == "ffmpeg.exe" {
            let dest = bin_dir.join("ffmpeg.exe");
            if dest.exists() {
                let _ = std::fs::remove_file(&dest);
            }
            std::fs::copy(entry.path(), &dest)
                .map_err(|e| format!("{}: {e}", crate::i18n::tr3("Error copying ffmpeg.exe", "Помилка копіювання ffmpeg.exe", "Ошибка копирования ffmpeg.exe")))?;
            found_ffmpeg = true;
        } else if file_name == "ffprobe.exe" {
            let dest = bin_dir.join("ffprobe.exe");
            if dest.exists() {
                let _ = std::fs::remove_file(&dest);
            }
            std::fs::copy(entry.path(), &dest)
                .map_err(|e| format!("{}: {e}", crate::i18n::tr3("Error copying ffprobe.exe", "Помилка копіювання ffprobe.exe", "Ошибка копирования ffprobe.exe")))?;
            found_ffprobe = true;
        }
    }

    let _ = std::fs::remove_dir_all(&temp_dir);

    if !found_ffmpeg {
        return Err(crate::i18n::tr3("Error: ffmpeg.exe not found in extracted archive", "Помилка: ffmpeg.exe не знайдено у розпакованому архіві", "Ошибка: ffmpeg.exe не найден в распакованном архиве").to_string());
    }
    if !found_ffprobe {
        log::warn!("ffprobe.exe не найден в распакованном архиве");
    }

    let installed_ffmpeg = bin_dir.join("ffmpeg.exe");
    let mut ver_cmd = Command::new(&installed_ffmpeg);
    ver_cmd.arg("-version");
    #[cfg(target_os = "windows")]
    ver_cmd.creation_flags(CREATE_NO_WINDOW);

    let version_str = match ver_cmd.output() {
        Ok(out) if out.status.success() => {
            let s = String::from_utf8_lossy(&out.stdout);
            s.lines().next().unwrap_or("FFmpeg").to_string()
        }
        _ => crate::i18n::tr3("FFmpeg (updated successfully)", "FFmpeg (успішно оновлено)", "FFmpeg (успешно обновлён)").to_string(),
    };

    events::emit(
        app,
        events::FFMPEG_UPDATE_PROGRESS,
        events::FfmpegUpdatePayload {
            status: "done".to_string(),
            percent: 100.0,
            message: format!("{} {}", crate::i18n::tr3("Update complete!", "Оновлення завершено!", "Обновление завершено!"), version_str),
        },
    );

    log::info!("FFmpeg successfully updated to AppData: {}", version_str);
    Ok(version_str)
}

#[tauri::command]
pub fn converter_check_dependencies(app: AppHandle) -> Result<ConverterDepsInfo, String> {
    let ffmpeg_p = resolve_ffmpeg(&app);
    let mut version = String::new();
    let mut available = false;

    if let Some(ref p) = ffmpeg_p {
        let mut cmd = Command::new(p);
        cmd.arg("-version");
        #[cfg(target_os = "windows")]
        cmd.creation_flags(CREATE_NO_WINDOW);

        if let Ok(out) = cmd.output() {
            if out.status.success() {
                available = true;
                let s = String::from_utf8_lossy(&out.stdout);
                if let Some(first_line) = s.lines().next() {
                    version = first_line.to_string();
                }
            }
        }
    }

    Ok(ConverterDepsInfo {
        ffmpeg_available: available,
        ffmpeg_version: if version.is_empty() { crate::i18n::tr3("Not found", "Не знайдено", "Не найден").to_string() } else { version },
        ffmpeg_path: ffmpeg_p.map(|p| p.to_string_lossy().to_string()),
        native_wav_available: false,
    })
}

#[tauri::command]
pub fn converter_cancel() -> Result<(), String> {
    CANCEL_REQUESTED.store(true, Ordering::SeqCst);
    if let Some(pid) = *CURRENT_PID.lock().unwrap_or_else(|e| e.into_inner()) {
        kill_pid(pid);
    }
    Ok(())
}

/// Force-kills a child process by PID — shared by `converter_cancel` (the
/// user hit "Прервать") and the DSP-export stdin watchdog (ffmpeg stopped
/// draining its input pipe and a blocking `write` would otherwise hang
/// forever, see `execute_transcode_dsp`).
fn kill_pid(pid: u32) {
    #[cfg(target_os = "windows")]
    {
        let mut kill_cmd = Command::new(system32_exe("taskkill.exe"));
        kill_cmd.args(["/F", "/T", "/PID", &pid.to_string()]);
        kill_cmd.creation_flags(CREATE_NO_WINDOW);
        let _ = kill_cmd.output();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = Command::new("kill").args(["-9", &pid.to_string()]).output();
    }
}

/// Kills (and reaps) the wrapped child if dropped while still `Some` —
/// i.e. only on an early-return/panic path that didn't explicitly `.take()`
/// it for a clean `wait()`. Prevents an orphaned `ffmpeg.exe` from lingering
/// with a lock on the (possibly partial) output file.
struct ChildKillGuard(Option<Child>);
impl Drop for ChildKillGuard {
    fn drop(&mut self) {
        if let Some(mut c) = self.0.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
}

fn sanitize_path_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|' => out.push('_'),
            c if c.is_control() => out.push('_'),
            c => out.push(c),
        }
    }
    let trimmed = out.trim().trim_matches('.');
    let upper = trimmed.to_ascii_uppercase();
    let is_reserved = matches!(
        upper.as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9"
            | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    );
    if is_reserved {
        format!("_{trimmed}")
    } else if trimmed.is_empty() {
        "_".to_string()
    } else {
        trimmed.to_string()
    }
}

fn format_filename(pattern: &str, track: &ConvertTrackItem) -> String {
    let input_path = Path::new(&track.path);
    let original_stem = input_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| track.title.clone());

    let artist_str = track.artist.as_deref().unwrap_or(crate::i18n::tr3("Unknown Artist", "Невідомий виконавець", "Неизвестный артист"));
    let album_artist_str = track.album_artist.as_deref().unwrap_or(artist_str);
    let album_str = track.album.as_deref().unwrap_or(crate::i18n::tr3("Unknown Album", "Невідомий альбом", "Неизвестный альбом"));
    let title_str = if track.title.is_empty() { &original_stem } else { &track.title };
    let track_str = track
        .track_no
        .map(|n| format!("{n:02}"))
        .unwrap_or_else(|| "00".to_string());
    let year_str = track
        .year
        .map(|y| y.to_string())
        .unwrap_or_default();
    let genre_str = track.genre.as_deref().unwrap_or_default();

    let mut result = pattern.to_string();
    result = result.replace("%artist%", &sanitize_path_component(artist_str));
    result = result.replace("%album_artist%", &sanitize_path_component(album_artist_str));
    result = result.replace("%album%", &sanitize_path_component(album_str));
    result = result.replace("%title%", &sanitize_path_component(title_str));
    result = result.replace("%track%", &track_str);
    result = result.replace("%tracknumber%", &track_str);
    result = result.replace("%year%", &sanitize_path_component(&year_str));
    result = result.replace("%genre%", &sanitize_path_component(genre_str));
    result = result.replace("%filename%", &sanitize_path_component(&original_stem));

    let sanitized = sanitize_path_component(&result);
    if sanitized.is_empty() {
        sanitize_path_component(title_str)
    } else {
        sanitized
    }
}

fn get_extension_for_codec(codec: &str) -> &'static str {
    match codec.to_lowercase().as_str() {
        "mp3" => "mp3",
        "flac" => "flac",
        "wav" => "wav",
        "opus" => "opus",
        "aac" => "m4a",
        "alac" => "m4a",
        "vorbis" | "ogg" => "ogg",
        _ => "m4a",
    }
}

fn resolve_destination_path(
    track: &ConvertTrackItem,
    dest_config: &DestinationConfig,
    codec: &str,
    overwrite_mode: &str,
) -> Result<PathBuf, String> {
    let base_dir = if dest_config.mode == "custom_dir" {
        if let Some(ref p) = dest_config.custom_path {
            let mut pb = PathBuf::from(p);

            // Check if folder structure preservation is enabled
            if dest_config.preserve_folder_structure {
                if let Some(ref src_root_str) = dest_config.source_root_path {
                    let src_root = Path::new(src_root_str);
                    let track_path = Path::new(&track.path);

                    if let Ok(rel_path) = track_path.strip_prefix(src_root) {
                        let root_folder_name = src_root.file_name().and_then(|n| n.to_str());

                        // If include_root_folder is true, and destination path does not already end with that folder name:
                        let should_add_root = dest_config.include_root_folder
                            && root_folder_name.is_some()
                            && pb.file_name().and_then(|n| n.to_str()) != root_folder_name;

                        if should_add_root {
                            if let Some(rf) = root_folder_name {
                                pb = pb.join(rf);
                            }
                        }

                        // Add the subfolder hierarchy
                        if let Some(rel_parent) = rel_path.parent() {
                            if !rel_parent.as_os_str().is_empty() {
                                pb = pb.join(rel_parent);
                            }
                        }
                    }
                }
            }

            if !pb.exists() {
                std::fs::create_dir_all(&pb).map_err(|e| format!("{} {:?}: {e}", crate::i18n::tr3("Failed to create folder", "Не вдалося створити теку", "Не удалось создать папку"), pb))?;
            }
            pb
        } else {
            return Err(crate::i18n::tr3("Destination folder not specified", "Не вказано цільову теку для збереження", "Не указана целевая папка для сохранения").to_string());
        }
    } else {
        Path::new(&track.path)
            .parent()
            .map(|p| p.to_path_buf())
            .unwrap_or_else(|| PathBuf::from("."))
    };

    let filename = format_filename(&dest_config.pattern, track);
    let ext = get_extension_for_codec(codec);
    let candidate = base_dir.join(format!("{filename}.{ext}"));

    if candidate.exists() {
        if overwrite_mode == "skip" {
            return Ok(candidate); // caller will check skip
        } else if overwrite_mode == "rename" {
            for i in 1..1000 {
                let renamed = base_dir.join(format!("{filename} ({i}).{ext}"));
                if !renamed.exists() {
                    return Ok(renamed);
                }
            }
        }
    }

    Ok(candidate)
}

static EXPORT_SESSION_ID: AtomicU64 = AtomicU64::new(1);

/// Prepares the DSP chain for offline export.
/// VST instances are isolated from the live playback engine by prefixing
/// their IDs with a unique export session ID (`export_{session_id}_{item.id}`).
/// This completely prevents lock contention or interference with live audio
/// playback, while applying the exact VST parameters and curves.
fn prepare_export_dsp_chain(chain: Vec<DspItemConfig>, session_id: u64) -> Vec<DspItemConfig> {
    chain.into_iter().map(|mut item| {
        if item.dsp_type.starts_with("vst_") {
            item.id = format!("export_{session_id}_{}", item.id);
        }
        item
    }).collect()
}

/// Analyzes whatever tracks in this job lack a cached ReplayGain loudness
/// row, before the conversion pass starts — reuses the existing ReplayGain
/// background-scan thread pool (`rg_pool`, already capped/background-priority)
/// rather than standing up a third one. Idempotent with respect to a
/// concurrently running library-wide RG scan (both just write the same
/// `track_loudness` cache via `INSERT ... ON CONFLICT DO UPDATE`).
fn analyze_missing_loudness_for_batch(app: &AppHandle, pool: &Pool, tracks: &[ConvertTrackItem]) {
    let missing: Vec<(i64, PathBuf, String)> = {
        let conn = match pool.get() {
            Ok(c) => c,
            Err(e) => {
                log::warn!("DSP export: RG pre-pass skipped, no DB connection: {e}");
                return;
            }
        };
        tracks
            .iter()
            .filter(|t| loudness_db::get_cached(&conn, t.id).is_none())
            .map(|t| (t.id, PathBuf::from(&t.path), t.title.clone()))
            .collect()
    };

    if missing.is_empty() {
        return;
    }

    let total = missing.len();
    log::info!("DSP export: analyzing {total} track(s) with no cached ReplayGain loudness before conversion");
    let done = AtomicUsize::new(0);

    crate::commands::replaygain::rg_pool().install(|| {
        missing.par_iter().for_each(|(track_id, path, title)| {
            if CANCEL_REQUESTED.load(Ordering::SeqCst) {
                return;
            }
            let current = done.fetch_add(1, Ordering::Relaxed) + 1;
            events::emit(
                app,
                events::CONVERTER_PROGRESS,
                ConverterProgressPayload {
                    index: current,
                    total,
                    current_track: title.clone(),
                    output_path: String::new(),
                    percent: (current as f32 / total as f32) * 100.0,
                    status: match crate::i18n::current_lang() {
                        crate::i18n::AppLang::En => format!("Analyzing loudness: {title} ({current} of {total})"),
                        crate::i18n::AppLang::Uk => format!("Аналіз гучності: {title} ({current} із {total})"),
                        crate::i18n::AppLang::Ru => format!("Анализ громкости: {title} ({current} из {total})"),
                    },
                    error: None,
                    completed: false,
                    cancelled: false,
                },
            );
            match crate::audio::loudness::analyze(path) {
                Ok(result) => {
                    if let Ok(conn) = pool.get() {
                        loudness_db::store(&conn, *track_id, &result);
                    }
                }
                Err(e) => log::debug!("DSP export: RG pre-pass analyze skipped for {}: {e}", path.display()),
            }
        });
    });
}

const SUPPORTED_AUDIO_EXTENSIONS: &[&str] = &[
    "mp3", "flac", "wav", "m4a", "aac", "ogg", "opus", "alac", "wma", "ape", "wv", "aiff", "aif",
];

const ADDITIONAL_EXTENSIONS: &[&str] = &[
    "cue", "txt", "jpg", "jpeg", "png", "webp", "gif", "m3u", "m3u8", "log", "pdf", "nfo", "accurip",
];

fn copy_companion_files(source_root_str: &str, dest_config: &DestinationConfig) {
    let src_root = Path::new(source_root_str);
    if !src_root.exists() || !src_root.is_dir() {
        return;
    }
    let custom_path = match dest_config.custom_path.as_ref() {
        Some(p) => PathBuf::from(p),
        None => return,
    };

    let root_folder_name = src_root.file_name().and_then(|n| n.to_str());
    let should_add_root = dest_config.include_root_folder
        && root_folder_name.is_some()
        && custom_path.file_name().and_then(|n| n.to_str()) != root_folder_name;

    let target_base = if should_add_root {
        if let Some(rf) = root_folder_name {
            custom_path.join(rf)
        } else {
            custom_path
        }
    } else {
        custom_path
    };

    for entry in walkdir::WalkDir::new(src_root).follow_links(true).into_iter().filter_map(|e| e.ok()) {
        let p = entry.path();
        if p.is_file() {
            if let Some(ext) = p.extension().and_then(|s| s.to_str()).map(|s| s.to_lowercase()) {
                if ADDITIONAL_EXTENSIONS.contains(&ext.as_str()) {
                    if let Ok(rel) = p.strip_prefix(src_root) {
                        let target_file = target_base.join(rel);
                        if let Some(parent) = target_file.parent() {
                            let _ = std::fs::create_dir_all(parent);
                        }
                        if !target_file.exists() {
                            let _ = std::fs::copy(p, &target_file);
                        }
                    }
                }
            }
        }
    }
}

#[tauri::command]
pub async fn converter_scan_folder(folder_path: String) -> Result<FolderScanResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root_path = PathBuf::from(&folder_path);
        if !root_path.exists() || !root_path.is_dir() {
            return Err(format!("{}: {folder_path}", crate::i18n::tr3("Folder not found", "Теку не знайдено", "Папка не найдена")));
        }

        let root_name = root_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_else(|| "Music".to_string());

        let mut audio_paths = Vec::new();
        let mut subfolders = std::collections::HashSet::new();
        let mut additional_count = 0usize;

        for entry in walkdir::WalkDir::new(&root_path)
            .follow_links(true)
            .into_iter()
            .filter_map(|e| e.ok())
        {
            let p = entry.path();
            if p.is_dir() {
                if p != root_path {
                    subfolders.insert(p.to_path_buf());
                }
                continue;
            }

            if let Some(ext) = p.extension().and_then(|s| s.to_str()).map(|s| s.to_lowercase()) {
                if SUPPORTED_AUDIO_EXTENSIONS.contains(&ext.as_str()) {
                    audio_paths.push(p.to_path_buf());
                } else if ADDITIONAL_EXTENSIONS.contains(&ext.as_str()) {
                    additional_count += 1;
                }
            }
        }

        audio_paths.sort();

        let tracks: Vec<ConvertTrackItem> = audio_paths
            .into_iter()
            .enumerate()
            .map(|(idx, p)| {
                let path_str = p.to_string_lossy().to_string();
                let tag = crate::library::tags::read_tags_fast(&p);

                ConvertTrackItem {
                    id: (idx + 1) as i64,
                    path: path_str,
                    title: tag.title,
                    artist: if tag.artist.is_empty() { None } else { Some(tag.artist) },
                    album_artist: if tag.album_artist.is_empty() { None } else { Some(tag.album_artist) },
                    album: if tag.album.is_empty() { None } else { Some(tag.album) },
                    track_no: tag.track_no.map(|t| t as u32),
                    year: tag.year.map(|y| y as i32),
                    genre: if tag.genre.is_empty() { None } else { Some(tag.genre) },
                }
            })
            .collect();

        Ok(FolderScanResult {
            folder_path,
            root_name,
            total_audio_files: tracks.len(),
            total_subfolders: subfolders.len(),
            additional_files_count: additional_count,
            tracks,
        })
    })
    .await
    .map_err(|e| format!("{}: {e}", crate::i18n::tr3("Folder scan task error", "Помилка завдання сканування теки", "Ошибка задачи сканирования папки")))?
}

#[tauri::command]
pub fn converter_start(app: AppHandle, state: State<AppState>, params: ConvertParams) -> Result<(), String> {
    let ffmpeg_path = resolve_ffmpeg(&app);
    if ffmpeg_path.is_none() {
        return Err(crate::i18n::tr3("FFmpeg codec not found on system. Install FFmpeg to convert audio.", "Кодек FFmpeg не знайдено в системі. Встановіть FFmpeg для конвертації аудіо.", "Кодек FFmpeg не найден в системе. Установите FFmpeg для конвертации аудио.").to_string());
    }

    if IS_RUNNING.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return Err(crate::i18n::tr3("Conversion process is already running.", "Процес конвертації вже запущено.", "Процесс конвертации уже запущен.").to_string());
    }

    CANCEL_REQUESTED.store(false, Ordering::SeqCst);
    *CURRENT_PID.lock().unwrap_or_else(|e| e.into_inner()) = None;

    let app_clone = app.clone();
    let pool = state.db.clone();

    let session_id = EXPORT_SESSION_ID.fetch_add(1, Ordering::Relaxed);
    let dsp_chain = prepare_export_dsp_chain(params.dsp_chain, session_id);
    let apply_dsp = params.apply_dsp && dsp_chain.iter().any(|i| i.enabled);
    let chain_has_replaygain = dsp_chain.iter().any(|i| i.enabled && i.dsp_type == "replaygain");

    let vst_ids_to_clean: Vec<String> = dsp_chain
        .iter()
        .filter(|i| i.dsp_type.starts_with("vst_"))
        .map(|i| i.id.clone())
        .collect();

    tauri::async_runtime::spawn_blocking(move || {
        struct RunningGuard {
            vst_ids: Vec<String>,
        }
        impl Drop for RunningGuard {
            fn drop(&mut self) {
                for id in &self.vst_ids {
                    crate::audio::dsp::vst_host::remove_vst(id);
                }
                IS_RUNNING.store(false, Ordering::SeqCst);
            }
        }
        let _guard = RunningGuard { vst_ids: vst_ids_to_clean };
        crate::commands::replaygain::apply_background_priority();

        let total = params.tracks.len();
        log::info!(
            "Starting batch conversion of {total} tracks to {}{}",
            params.format.codec,
            if apply_dsp { " (with DSP)" } else { "" }
        );

        if apply_dsp && chain_has_replaygain {
            analyze_missing_loudness_for_batch(&app_clone, &pool, &params.tracks);
            if CANCEL_REQUESTED.load(Ordering::SeqCst) {
                events::emit(
                    &app_clone,
                    events::CONVERTER_PROGRESS,
                    ConverterProgressPayload {
                        index: 0,
                        total,
                        current_track: String::new(),
                        output_path: String::new(),
                        percent: 0.0,
                        status: crate::i18n::tr3("Conversion cancelled", "Конвертацію скасовано", "Конвертация отменена").to_string(),
                        error: None,
                        completed: true,
                        cancelled: true,
                    },
                );
                return;
            }
        }

        let mut success_count = 0usize;
        let mut error_count = 0usize;
        let mut skipped_count = 0usize;

        if params.destination.copy_additional_files {
            if let Some(ref src_root_str) = params.destination.source_root_path {
                copy_companion_files(src_root_str, &params.destination);
            }
        }

        for (idx, track) in params.tracks.iter().enumerate() {
            if CANCEL_REQUESTED.load(Ordering::SeqCst) {
                log::info!("Conversion cancelled by user");
                events::emit(
                    &app_clone,
                    events::CONVERTER_PROGRESS,
                    ConverterProgressPayload {
                        index: idx,
                        total,
                        current_track: track.title.clone(),
                        output_path: String::new(),
                        percent: (idx as f32 / total as f32) * 100.0,
                        status: crate::i18n::tr3("Conversion cancelled", "Конвертацію скасовано", "Конвертация отменена").to_string(),
                        error: None,
                        completed: true,
                        cancelled: true,
                    },
                );
                return;
            }

            let dest_res = resolve_destination_path(track, &params.destination, &params.format.codec, &params.overwrite_mode);
            let out_path = match dest_res {
                Ok(p) => p,
                Err(err) => {
                    error_count += 1;
                    events::emit(
                        &app_clone,
                        events::CONVERTER_PROGRESS,
                        ConverterProgressPayload {
                            index: idx,
                            total,
                            current_track: track.title.clone(),
                            output_path: String::new(),
                            percent: (idx as f32 / total as f32) * 100.0,
                            status: crate::i18n::tr3("Path error", "Помилка шляху", "Ошибка пути").to_string(),
                            error: Some(err),
                            completed: false,
                            cancelled: false,
                        },
                    );
                    continue;
                }
            };

            let out_path_str = out_path.to_string_lossy().to_string();

            // Skip if destination already exists and mode is skip
            if out_path.exists() && params.overwrite_mode == "skip" {
                skipped_count += 1;
                events::emit(
                    &app_clone,
                    events::CONVERTER_PROGRESS,
                    ConverterProgressPayload {
                        index: idx + 1,
                        total,
                        current_track: track.title.clone(),
                        output_path: out_path_str,
                        percent: ((idx + 1) as f32 / total as f32) * 100.0,
                        status: crate::i18n::tr3("Skipped (already exists)", "Пропущено (вже існує)", "Пропущен (уже существует)").to_string(),
                        error: None,
                        completed: false,
                        cancelled: false,
                    },
                );
                continue;
            }

            // Emit starting status
            events::emit(
                &app_clone,
                events::CONVERTER_PROGRESS,
                ConverterProgressPayload {
                    index: idx,
                    total,
                    current_track: track.title.clone(),
                    output_path: out_path_str.clone(),
                    percent: (idx as f32 / total as f32) * 100.0,
                    status: format!("{}: {}", crate::i18n::tr3("Converting", "Конвертація", "Конвертация"), track.title),
                    error: None,
                    completed: false,
                    cancelled: false,
                },
            );

            // Check if smart passthrough can be used
            let is_passthrough = params.destination.smart_passthrough && !apply_dsp && {
                let src_ext = Path::new(&track.path)
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_lowercase())
                    .unwrap_or_default();
                let target_codec = params.format.codec.to_lowercase();
                (src_ext == "flac" && target_codec == "flac")
                    || (src_ext == "wav" && target_codec == "wav")
                    || (src_ext == "mp3" && target_codec == "mp3")
                    || (src_ext == "opus" && target_codec == "opus")
                    || ((src_ext == "m4a" || src_ext == "aac") && (target_codec == "aac" || target_codec == "alac"))
                    || (src_ext == "ogg" && target_codec == "vorbis")
            };

            // Execute transcode or direct copy
            let transcode_res = if is_passthrough {
                events::emit(
                    &app_clone,
                    events::CONVERTER_PROGRESS,
                    ConverterProgressPayload {
                        index: idx,
                        total,
                        current_track: track.title.clone(),
                        output_path: out_path_str.clone(),
                        percent: (idx as f32 / total as f32) * 100.0,
                        status: format!("{}: {}", crate::i18n::tr3("Copying (Pass-through)", "Копіювання (Pass-through)", "Копирование (Pass-through)"), track.title),
                        error: None,
                        completed: false,
                        cancelled: false,
                    },
                );
                std::fs::copy(&track.path, &out_path)
                    .map(|_| ())
                    .map_err(|e| format!("{}: {e}", crate::i18n::tr3("Direct copy error", "Помилка прямого копіювання", "Ошибка прямого копирования")))
            } else if apply_dsp {
                let loudness = if chain_has_replaygain {
                    pool.get().ok().and_then(|conn| loudness_db::get_cached(&conn, track.id))
                } else {
                    None
                };
                execute_transcode_dsp(
                    &ffmpeg_path,
                    &track.path,
                    &out_path,
                    &params.format,
                    params.transfer_tags,
                    params.transfer_art,
                    dsp_chain.clone(),
                    loudness,
                )
            } else {
                execute_transcode(
                    &ffmpeg_path,
                    &track.path,
                    &out_path,
                    &params.format,
                    params.transfer_tags,
                    params.transfer_art,
                )
            };

            if let Err(err) = transcode_res {
                if CANCEL_REQUESTED.load(Ordering::SeqCst) {
                    if out_path.exists() {
                        let _ = std::fs::remove_file(&out_path);
                    }
                    events::emit(
                        &app_clone,
                        events::CONVERTER_PROGRESS,
                        ConverterProgressPayload {
                            index: idx,
                            total,
                            current_track: track.title.clone(),
                            output_path: String::new(),
                            percent: (idx as f32 / total as f32) * 100.0,
                            status: crate::i18n::tr3("Conversion cancelled", "Конвертацію скасовано", "Конвертация отменена").to_string(),
                            error: None,
                            completed: true,
                            cancelled: true,
                        },
                    );
                    return;
                }
                error_count += 1;
                log::error!("Failed to transcode track {}: {err}", track.title);
                events::emit(
                    &app_clone,
                    events::CONVERTER_PROGRESS,
                    ConverterProgressPayload {
                        index: idx,
                        total,
                        current_track: track.title.clone(),
                        output_path: out_path_str,
                        percent: (idx as f32 / total as f32) * 100.0,
                        status: crate::i18n::tr3("Conversion error", "Помилка конвертації", "Ошибка конвертации").to_string(),
                        error: Some(err),
                        completed: false,
                        cancelled: false,
                    },
                );
            } else {
                success_count += 1;
                events::emit(
                    &app_clone,
                    events::CONVERTER_PROGRESS,
                    ConverterProgressPayload {
                        index: idx + 1,
                        total,
                        current_track: track.title.clone(),
                        output_path: out_path_str,
                        percent: ((idx + 1) as f32 / total as f32) * 100.0,
                        status: crate::i18n::tr3("Done", "Готово", "Готово").to_string(),
                        error: None,
                        completed: false,
                        cancelled: false,
                    },
                );
            }
        }

        // Final completion event
        let status_msg = if error_count > 0 {
            match crate::i18n::current_lang() {
                crate::i18n::AppLang::En => format!("Completed with errors: {success_count} succeeded, {error_count} failed"),
                crate::i18n::AppLang::Uk => format!("Завершено з помилками: успішно {success_count}, помилок {error_count}"),
                crate::i18n::AppLang::Ru => format!("Завершено с ошибками: успешно {success_count}, ошибок {error_count}"),
            }
        } else if skipped_count > 0 && success_count == 0 {
            match crate::i18n::current_lang() {
                crate::i18n::AppLang::En => format!("All tracks skipped ({skipped_count})"),
                crate::i18n::AppLang::Uk => format!("Усі треки пропущено ({skipped_count})"),
                crate::i18n::AppLang::Ru => format!("Все треки пропущены ({skipped_count})"),
            }
        } else {
            crate::i18n::tr3("All tracks converted successfully", "Усі треки успішно сконвертовано", "Все треки успешно сконвертированы").to_string()
        };

        events::emit(
            &app_clone,
            events::CONVERTER_PROGRESS,
            ConverterProgressPayload {
                index: total,
                total,
                current_track: String::new(),
                output_path: String::new(),
                percent: 100.0,
                status: status_msg,
                error: if error_count > 0 {
                    Some(match crate::i18n::current_lang() {
                        crate::i18n::AppLang::En => format!("{error_count} of {total} tracks failed"),
                        crate::i18n::AppLang::Uk => format!("{error_count} із {total} треків завершилися з помилкою"),
                        crate::i18n::AppLang::Ru => format!("{error_count} из {total} треков завершились с ошибкой"),
                    })
                } else {
                    None
                },
                completed: true,
                cancelled: false,
            },
        );
    });

    Ok(())
}

/// Audio codec arguments shared by both transcode paths (plain and
/// DSP-via-pipe) — everything except `-ar`, which the two callers handle
/// differently (an *output* `-ar` for the plain path; for the DSP/pipe path
/// the rate is already fixed by the raw-PCM *input* args, so adding another
/// output `-ar` would just ask ffmpeg to resample a second time).
fn build_codec_args(cmd: &mut Command, format: &OutputFormatConfig) {
    match format.codec.to_lowercase().as_str() {
        "mp3" => {
            cmd.arg("-c:a").arg("libmp3lame");
            if format.mode.as_deref() == Some("vbr") {
                let q = match format.bitrate.as_deref() {
                    Some("v0") => "0",
                    Some("v2") => "2",
                    Some("v4") => "4",
                    _ => "0",
                };
                cmd.arg("-q:a").arg(q);
            } else {
                let br = format.bitrate.as_deref().unwrap_or("320k");
                cmd.arg("-b:a").arg(br);
            }
        }
        "flac" => {
            cmd.arg("-c:a").arg("flac");
            let level = format.compression_level.unwrap_or(5);
            cmd.arg("-compression_level").arg(level.to_string());
        }
        "wav" => {
            let depth = format.bit_depth.unwrap_or(16);
            if depth == 24 {
                cmd.arg("-c:a").arg("pcm_s24le");
            } else {
                cmd.arg("-c:a").arg("pcm_s16le");
            }
        }
        "opus" => {
            cmd.arg("-c:a").arg("libopus");
            let br = format.bitrate.as_deref().unwrap_or("128k");
            cmd.arg("-b:a").arg(br);
        }
        "aac" => {
            cmd.arg("-c:a").arg("aac");
            let br = format.bitrate.as_deref().unwrap_or("256k");
            cmd.arg("-b:a").arg(br);
        }
        "alac" => {
            cmd.arg("-c:a").arg("alac");
        }
        "vorbis" | "ogg" => {
            cmd.arg("-c:a").arg("libvorbis");
            let q = match format.bitrate.as_deref() {
                Some("q4") => "4",
                Some("q6") => "6",
                Some("q8") => "8",
                Some("q10") => "10",
                _ => "6",
            };
            cmd.arg("-q:a").arg(q);
        }
        _ => {
            cmd.arg("-c:a").arg("copy");
        }
    }
}

/// If `input_path` and `output_path` name the same file (in-place convert),
/// ffmpeg can't read and write it at once — route the encode through a
/// sibling temp file and rename it over the original once encoding succeeds.
fn temp_output_path(input_path: &str, output_path: &Path) -> (PathBuf, bool) {
    let is_same_file = {
        let inp = Path::new(input_path);
        if inp == output_path {
            true
        } else if let (Ok(c1), Ok(c2)) = (std::fs::canonicalize(inp), std::fs::canonicalize(output_path)) {
            c1 == c2
        } else {
            false
        }
    };

    if is_same_file {
        let parent = output_path.parent().unwrap_or_else(|| Path::new("."));
        let ext = output_path.extension().and_then(|s| s.to_str()).unwrap_or("tmp");
        let stem = output_path.file_stem().and_then(|s| s.to_str()).unwrap_or("output");
        let temp_name = format!("{stem}.transcode_tmp.{ext}");
        (parent.join(temp_name), true)
    } else {
        (output_path.to_path_buf(), false)
    }
}

/// Renames the actually-written file into place once an encode has
/// definitively succeeded — never called on a cancelled/errored/partial
/// encode, so a `-1` exit or a cancellation never leaves a truncated file
/// looking like a finished one.
fn finalize_output(actual_out_path: &Path, output_path: &Path, is_temp: bool) -> Result<(), String> {
    if is_temp {
        #[cfg(target_os = "windows")]
        {
            let _ = std::fs::remove_file(output_path);
        }
        std::fs::rename(actual_out_path, output_path).map_err(|e| format!("{}: {e}", crate::i18n::tr3("Failed to replace target file", "Не вдалося замінити вихідний файл", "Не удалось заменить исходный файл")))?;
    }
    Ok(())
}

fn execute_transcode(
    ffmpeg_path: &Option<PathBuf>,
    input_path: &str,
    output_path: &Path,
    format: &OutputFormatConfig,
    transfer_tags: bool,
    transfer_art: bool,
) -> Result<(), String> {
    let bin = ffmpeg_path
        .as_ref()
        .ok_or_else(|| "FFmpeg binary is required for encoding".to_string())?;

    let mut cmd = Command::new(bin);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    cmd.arg("-y"); // overwrite output flag
    cmd.arg("-i").arg(input_path);

    build_codec_args(&mut cmd, format);

    if let Some(rate) = format.sample_rate {
        cmd.arg("-ar").arg(rate.to_string());
    }

    // Metadata mapping
    if transfer_tags {
        cmd.arg("-map_metadata").arg("0");
    } else {
        cmd.arg("-map_metadata").arg("-1");
    }

    // Picture transfer for MP3 / MP4 containers
    if transfer_art && (format.codec == "mp3" || format.codec == "flac") {
        cmd.arg("-c:v").arg("copy");
        if format.codec == "mp3" {
            cmd.arg("-id3v2_version").arg("3");
            cmd.arg("-metadata:s:v").arg("title=Album cover");
            cmd.arg("-metadata:s:v").arg("comment=Cover (front)");
        }
    } else {
        cmd.arg("-vn"); // strip video/pictures if not transferring art
    }

    let (actual_out_path, is_temp) = temp_output_path(input_path, output_path);
    cmd.arg(&actual_out_path);

    let mut child = crate::audio::ffmpeg::spawn_guarded(&mut cmd)
        .map_err(|e| format!("{}: {e}", crate::i18n::tr3("Failed to start FFmpeg", "Не вдалося запустити FFmpeg", "Не удалось запустить FFmpeg")))?;
    *CURRENT_PID.lock().unwrap_or_else(|e| e.into_inner()) = Some(child.id());

    let status = child.wait().map_err(|e| format!("{}: {e}", crate::i18n::tr3("Error waiting for FFmpeg process", "Помилка очікування процесу FFmpeg", "Ошибка ожидания процесса FFmpeg")))?;
    *CURRENT_PID.lock().unwrap_or_else(|e| e.into_inner()) = None;

    if !status.success() {
        if is_temp {
            let _ = std::fs::remove_file(&actual_out_path);
        }
        return Err(format!("{} {:?}", crate::i18n::tr3("FFmpeg exited with error code", "FFmpeg завершився з кодом помилки", "FFmpeg завершился с кодом ошибки"), status.code()));
    }

    finalize_output(&actual_out_path, output_path, is_temp)?;

    if transfer_art {
        if let Err(e) = crate::library::tags::transfer_art_between_files(Path::new(input_path), output_path) {
            log::warn!("Failed to transfer cover art from {input_path} to {}: {e}", output_path.display());
        }
    }

    Ok(())
}

/// DSP-export variant of `execute_transcode`: instead of letting ffmpeg
/// decode the source file itself, the track is decoded and DSP-processed
/// in-process (`audio::render::render_track`, the same decode/resample/DSP
/// pipeline the live engine uses) and piped into ffmpeg as raw f32le PCM —
/// ffmpeg only encodes here, never decodes or resamples. A second `-i` on
/// the original file supplies tags/art (the PCM pipe carries no metadata of
/// its own).
fn execute_transcode_dsp(
    ffmpeg_path: &Option<PathBuf>,
    input_path: &str,
    output_path: &Path,
    format: &OutputFormatConfig,
    transfer_tags: bool,
    transfer_art: bool,
    chain: Vec<DspItemConfig>,
    loudness: Option<TrackLoudness>,
) -> Result<(), String> {
    let bin = ffmpeg_path
        .as_ref()
        .ok_or_else(|| "FFmpeg binary is required for encoding".to_string())?;

    let native_rate = crate::audio::ffmpeg::fast_audio_info(Path::new(input_path))
        .map(|info| info.sample_rate)
        .unwrap_or(44100);
    let target_rate = format.sample_rate.unwrap_or(native_rate).max(8000);

    let (actual_out_path, is_temp) = temp_output_path(input_path, output_path);

    let mut cmd = Command::new(bin);
    #[cfg(target_os = "windows")]
    cmd.creation_flags(CREATE_NO_WINDOW);

    cmd.arg("-y").arg("-v").arg("error");
    cmd.arg("-f").arg("f32le").arg("-ar").arg(target_rate.to_string()).arg("-ac").arg("2").arg("-i").arg("pipe:0");

    let has_meta_input = transfer_tags || transfer_art;
    if has_meta_input {
        cmd.arg("-i").arg(input_path);
    }

    build_codec_args(&mut cmd, format);
    if format.codec.eq_ignore_ascii_case("flac") {
        // Raw input is always f32 — without an explicit target sample
        // format the FLAC encoder's default may not match what the user
        // picked as "bit depth" for the plain-transcode path.
        cmd.arg("-sample_fmt").arg(if format.bit_depth.unwrap_or(16) == 24 { "s32" } else { "s16" });
    }
    cmd.arg("-map").arg("0:a");

    if transfer_tags && has_meta_input {
        cmd.arg("-map_metadata").arg("1");
    } else {
        cmd.arg("-map_metadata").arg("-1");
    }

    if transfer_art && has_meta_input && (format.codec == "mp3" || format.codec == "flac") {
        cmd.arg("-map").arg("1:v?").arg("-c:v").arg("copy").arg("-disposition:v").arg("attached_pic");
        if format.codec == "mp3" {
            cmd.arg("-id3v2_version").arg("3");
            cmd.arg("-metadata:s:v").arg("title=Album cover");
            cmd.arg("-metadata:s:v").arg("comment=Cover (front)");
        }
    } else {
        cmd.arg("-vn");
    }

    cmd.arg(&actual_out_path);
    cmd.stdin(Stdio::piped());
    cmd.stdout(Stdio::null());
    cmd.stderr(Stdio::piped());

    let mut child = crate::audio::ffmpeg::spawn_guarded(&mut cmd)
        .map_err(|e| format!("{}: {e}", crate::i18n::tr3("Failed to start FFmpeg", "Не вдалося запустити FFmpeg", "Не удалось запустить FFmpeg")))?;
    let pid = child.id();
    *CURRENT_PID.lock().unwrap_or_else(|e| e.into_inner()) = Some(pid);

    // stderr MUST be drained on its own thread — `-v error` still emits
    // plenty on a bad input, and an undrained pipe fills, blocking ffmpeg's
    // write to it, which blocks our stdin write in turn (the exact
    // deadlock shape `FfmpegStream` was rewritten to avoid elsewhere in
    // this codebase).
    let mut stderr = child.stderr.take().ok_or_else(|| "failed to capture ffmpeg stderr".to_string())?;
    let stderr_handle = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr.read_to_end(&mut buf);
        let start = buf.len().saturating_sub(8192);
        String::from_utf8_lossy(&buf[start..]).trim().to_string()
    });

    let stdin = child.stdin.take().ok_or_else(|| "failed to open ffmpeg stdin".to_string())?;
    let mut writer = std::io::BufWriter::with_capacity(64 * 1024, stdin);
    let mut guard = ChildKillGuard(Some(child));

    // A blocking `write` to ffmpeg's stdin has no timeout in std — if ffmpeg
    // stops draining it (hung/crashed/starved), the write blocks forever.
    // This watchdog kills the child if no write has succeeded for a while,
    // which turns that stall into a clean `BrokenPipe` on the next write
    // instead of a frozen conversion job.
    const STDIN_STALL_TIMEOUT: Duration = Duration::from_secs(60);
    let last_write_ms = std::sync::Arc::new(AtomicU64::new(now_millis()));
    let watchdog_done = std::sync::Arc::new(AtomicBool::new(false));
    let watchdog_handle = {
        let last_write_ms = last_write_ms.clone();
        let watchdog_done = watchdog_done.clone();
        std::thread::spawn(move || {
            while !watchdog_done.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_secs(2));
                let elapsed = now_millis().saturating_sub(last_write_ms.load(Ordering::Relaxed));
                if elapsed > STDIN_STALL_TIMEOUT.as_millis() as u64 {
                    log::error!("DSP export: ffmpeg stdin stalled >{}s, killing pid {pid}", STDIN_STALL_TIMEOUT.as_secs());
                    kill_pid(pid);
                    break;
                }
            }
        })
    };

    let render_opts = crate::audio::render::RenderOptions {
        target_rate,
        chain,
        loudness,
        low_priority: true,
    };
    let render_result = crate::audio::render::render_track(Path::new(input_path), &render_opts, |samples| {
        if CANCEL_REQUESTED.load(Ordering::SeqCst) {
            return Err("cancelled".to_string());
        }
        let mut bytes = Vec::with_capacity(samples.len() * 4);
        for &s in samples {
            bytes.extend_from_slice(&s.to_le_bytes());
        }
        writer.write_all(&bytes).map_err(|e| format!("ffmpeg stdin write failed: {e}"))?;
        last_write_ms.store(now_millis(), Ordering::Relaxed);
        Ok(())
    });

    // Close stdin (drop the writer) before waiting, regardless of outcome —
    // otherwise ffmpeg never sees EOF on pipe:0 and `wait()` blocks forever.
    let _ = writer.flush();
    drop(writer);
    watchdog_done.store(true, Ordering::Relaxed);
    let _ = watchdog_handle.join();

    let status = if let Some(mut child) = guard.0.take() {
        child.wait().map_err(|e| format!("{}: {e}", crate::i18n::tr3("Error waiting for FFmpeg process", "Помилка очікування процесу FFmpeg", "Ошибка ожидания процесса FFmpeg")))?
    } else {
        return Err(crate::i18n::tr3("FFmpeg process was unexpectedly terminated", "Процес FFmpeg було несподівано завершено", "Процесс FFmpeg был неожиданно завершён").to_string());
    };
    drop(guard);
    *CURRENT_PID.lock().unwrap_or_else(|e| e.into_inner()) = None;
    let stderr_tail = stderr_handle.join().unwrap_or_default();

    if let Err(render_err) = render_result {
        if actual_out_path.exists() {
            let _ = std::fs::remove_file(&actual_out_path);
        }
        if render_err == "cancelled" {
            return Err(render_err);
        }
        return Err(format!("{}: {render_err}", crate::i18n::tr3("DSP processing error", "Помилка обробки DSP", "Ошибка обработки DSP")));
    }

    if !status.success() {
        if actual_out_path.exists() {
            let _ = std::fs::remove_file(&actual_out_path);
        }
        let tail = if stderr_tail.is_empty() { String::new() } else { format!(": {stderr_tail}") };
        return Err(format!("{} {:?}{tail}", crate::i18n::tr3("FFmpeg exited with error code", "FFmpeg завершився з кодом помилки", "FFmpeg завершился с кодом ошибки"), status.code()));
    }

    finalize_output(&actual_out_path, output_path, is_temp)?;

    if transfer_art {
        if let Err(e) = crate::library::tags::transfer_art_between_files(Path::new(input_path), output_path) {
            log::warn!("Failed to transfer cover art from {input_path} to {}: {e}", output_path.display());
        }
    }

    Ok(())
}

fn now_millis() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f32::consts::PI;

    fn create_test_wav(
        path: &Path,
        sample_rate: u32,
        channels: u16,
        duration_secs: f32,
        freq_hz: f32,
        amp: f32,
    ) -> std::io::Result<()> {
        let total_samples = (sample_rate as f32 * duration_secs) as usize;
        let mut pcm = Vec::with_capacity(total_samples * (channels as usize));
        for i in 0..total_samples {
            let t = i as f32 / sample_rate as f32;
            let val = (t * freq_hz * 2.0 * PI).sin() * amp;
            let sample_i16 = (val * 32767.0).clamp(-32768.0, 32767.0) as i16;
            for _ in 0..channels {
                pcm.push(sample_i16);
            }
        }

        let mut file = std::fs::File::create(path)?;
        let data_len = (pcm.len() * 2) as u32;
        let file_len = 36 + data_len;
        file.write_all(b"RIFF")?;
        file.write_all(&file_len.to_le_bytes())?;
        file.write_all(b"WAVE")?;
        file.write_all(b"fmt ")?;
        file.write_all(&16u32.to_le_bytes())?; // Subchunk1Size (16 for PCM)
        file.write_all(&1u16.to_le_bytes())?;  // AudioFormat (1 = PCM)
        file.write_all(&channels.to_le_bytes())?;
        file.write_all(&sample_rate.to_le_bytes())?;
        let byte_rate = sample_rate * (channels as u32) * 2;
        file.write_all(&byte_rate.to_le_bytes())?;
        let block_align = channels * 2;
        file.write_all(&block_align.to_le_bytes())?;
        file.write_all(&16u16.to_le_bytes())?; // BitsPerSample (16)
        file.write_all(b"data")?;
        file.write_all(&data_len.to_le_bytes())?;
        for &s in &pcm {
            file.write_all(&s.to_le_bytes())?;
        }
        file.flush()?;
        Ok(())
    }

    #[test]
    fn test_format_filename_patterns() {
        let track = ConvertTrackItem {
            id: 1,
            path: r"C:\Music\test_track.flac".to_string(),
            title: "Song Title".to_string(),
            artist: Some("Artist Name".to_string()),
            album_artist: Some("Album Artist".to_string()),
            album: Some("Great Album".to_string()),
            track_no: Some(7),
            year: Some(2024),
            genre: Some("Rock".to_string()),
        };

        // Pattern with all tokens
        let out = format_filename("%track% - %artist% - %album% - %title% (%year%)", &track);
        assert_eq!(out, "07 - Artist Name - Great Album - Song Title (2024)");

        // Track number formatting with single digit (padded to 2 digits)
        let out_tr = format_filename("%tracknumber% - %title%", &track);
        assert_eq!(out_tr, "07 - Song Title");

        // Windows illegal characters replacement
        let dirty_track = ConvertTrackItem {
            id: 2,
            path: r"C:\Music\song.mp3".to_string(),
            title: "AC/DC: Live <2020> *Special?* \"Cut\" | Best".to_string(),
            artist: Some("AC/DC".to_string()),
            album_artist: None,
            album: Some("Live/Tour".to_string()),
            track_no: None,
            year: None,
            genre: None,
        };
        let out_dirty = format_filename("%artist% - %title%", &dirty_track);
        assert!(!out_dirty.contains('/'));
        assert!(!out_dirty.contains('\\'));
        assert!(!out_dirty.contains(':'));
        assert!(!out_dirty.contains('*'));
        assert!(!out_dirty.contains('?'));
        assert!(!out_dirty.contains('"'));
        assert!(!out_dirty.contains('<'));
        assert!(!out_dirty.contains('>'));
        assert!(!out_dirty.contains('|'));

        // Reserved Windows DOS device name
        let con_track = ConvertTrackItem {
            id: 3,
            path: r"C:\Music\con.mp3".to_string(),
            title: "CON".to_string(),
            artist: None,
            album_artist: None,
            album: None,
            track_no: None,
            year: None,
            genre: None,
        };
        let out_con = format_filename("%title%", &con_track);
        assert_eq!(out_con, "_CON");
    }

    #[test]
    fn test_get_extension_for_codec() {
        assert_eq!(get_extension_for_codec("mp3"), "mp3");
        assert_eq!(get_extension_for_codec("MP3"), "mp3");
        assert_eq!(get_extension_for_codec("flac"), "flac");
        assert_eq!(get_extension_for_codec("FLAC"), "flac");
        assert_eq!(get_extension_for_codec("wav"), "wav");
        assert_eq!(get_extension_for_codec("opus"), "opus");
        assert_eq!(get_extension_for_codec("aac"), "m4a");
        assert_eq!(get_extension_for_codec("alac"), "m4a");
        assert_eq!(get_extension_for_codec("vorbis"), "ogg");
        assert_eq!(get_extension_for_codec("ogg"), "ogg");
    }

    #[test]
    fn test_build_codec_args() {
        // MP3 CBR
        let mut cmd = Command::new("ffmpeg");
        let mp3_cbr = OutputFormatConfig {
            codec: "mp3".to_string(),
            mode: Some("cbr".to_string()),
            bitrate: Some("320k".to_string()),
            compression_level: None,
            sample_rate: None,
            bit_depth: None,
        };
        build_codec_args(&mut cmd, &mp3_cbr);
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().to_string()).collect();
        assert!(args.contains(&"-c:a".to_string()));
        assert!(args.contains(&"libmp3lame".to_string()));
        assert!(args.contains(&"-b:a".to_string()));
        assert!(args.contains(&"320k".to_string()));

        // MP3 VBR
        let mut cmd = Command::new("ffmpeg");
        let mp3_vbr = OutputFormatConfig {
            codec: "mp3".to_string(),
            mode: Some("vbr".to_string()),
            bitrate: Some("v2".to_string()),
            compression_level: None,
            sample_rate: None,
            bit_depth: None,
        };
        build_codec_args(&mut cmd, &mp3_vbr);
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().to_string()).collect();
        assert!(args.contains(&"-q:a".to_string()));
        assert!(args.contains(&"2".to_string()));

        // FLAC
        let mut cmd = Command::new("ffmpeg");
        let flac = OutputFormatConfig {
            codec: "flac".to_string(),
            mode: None,
            bitrate: None,
            compression_level: Some(8),
            sample_rate: None,
            bit_depth: None,
        };
        build_codec_args(&mut cmd, &flac);
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().to_string()).collect();
        assert!(args.contains(&"-c:a".to_string()));
        assert!(args.contains(&"flac".to_string()));
        assert!(args.contains(&"-compression_level".to_string()));
        assert!(args.contains(&"8".to_string()));

        // WAV 24-bit
        let mut cmd = Command::new("ffmpeg");
        let wav24 = OutputFormatConfig {
            codec: "wav".to_string(),
            mode: None,
            bitrate: None,
            compression_level: None,
            sample_rate: None,
            bit_depth: Some(24),
        };
        build_codec_args(&mut cmd, &wav24);
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().to_string()).collect();
        assert!(args.contains(&"pcm_s24le".to_string()));

        // Opus
        let mut cmd = Command::new("ffmpeg");
        let opus = OutputFormatConfig {
            codec: "opus".to_string(),
            mode: None,
            bitrate: Some("160k".to_string()),
            compression_level: None,
            sample_rate: None,
            bit_depth: None,
        };
        build_codec_args(&mut cmd, &opus);
        let args: Vec<String> = cmd.get_args().map(|a| a.to_string_lossy().to_string()).collect();
        assert!(args.contains(&"libopus".to_string()));
        assert!(args.contains(&"160k".to_string()));
    }

    #[test]
    fn test_temp_output_path() {
        let input = "C:/Music/test.mp3";
        let output_diff = Path::new("C:/Music/test.flac");
        let (path_diff, is_temp_diff) = temp_output_path(input, output_diff);
        assert_eq!(path_diff, output_diff);
        assert!(!is_temp_diff);

        let output_same = Path::new("C:/Music/test.mp3");
        let (path_same, is_temp_same) = temp_output_path(input, output_same);
        assert!(is_temp_same);
        assert!(path_same.to_string_lossy().contains(".transcode_tmp."));
    }

    #[test]
    fn test_prepare_export_dsp_chain_vst_isolation() {
        let chain = vec![
            DspItemConfig {
                id: "vst_eq_1".to_string(),
                dsp_type: "vst_plugin".to_string(),
                name: "FabFilter Pro-Q 3".to_string(),
                category: "vst".to_string(),
                enabled: true,
                params: serde_json::json!({ "path": "test.dll" }),
                target_devices: None,
            },
            DspItemConfig {
                id: "limiter_1".to_string(),
                dsp_type: "limiter_advanced".to_string(),
                name: "Peak Limiter".to_string(),
                category: "dynamics".to_string(),
                enabled: true,
                params: serde_json::json!({ "thresholdDb": -0.2 }),
                target_devices: None,
            },
            DspItemConfig {
                id: "vst_comp_1".to_string(),
                dsp_type: "vst_plugin".to_string(),
                name: "Compressor".to_string(),
                category: "vst".to_string(),
                enabled: true,
                params: serde_json::json!({ "path": "comp.dll" }),
                target_devices: None,
            },
        ];

        let prepared = prepare_export_dsp_chain(chain, 9999);
        assert_eq!(prepared.len(), 3);
        assert_eq!(prepared[0].id, "export_9999_vst_eq_1");
        assert_eq!(prepared[1].id, "limiter_1"); // Non-VST id remains unchanged
        assert_eq!(prepared[2].id, "export_9999_vst_comp_1");
    }

    #[test]
    fn test_render_track_with_dsp_effects() {
        let temp_dir = std::env::temp_dir();
        let test_wav = temp_dir.join("test_converter_render_source.wav");

        // Create 0.5 second 440 Hz sine wave with 0.25 amplitude (~ -12 dB peak)
        create_test_wav(&test_wav, 44100, 2, 0.5, 440.0, 0.25).expect("failed to create test wav");

        // 1. Render without DSP
        let raw_opts = crate::audio::render::RenderOptions {
            target_rate: 44100,
            chain: Vec::new(),
            loudness: None,
            low_priority: false,
        };

        let mut raw_samples = Vec::new();
        let res = crate::audio::render::render_track(&test_wav, &raw_opts, |samples| {
            raw_samples.extend_from_slice(samples);
            Ok(())
        });
        assert!(res.is_ok(), "render raw track failed: {:?}", res.err());
        assert!(!raw_samples.is_empty());

        let raw_peak = raw_samples.iter().fold(0.0f32, |max, &s| max.max(s.abs()));
        assert!(raw_peak > 0.20 && raw_peak < 0.30, "expected peak near 0.25, got {raw_peak}");

        // 2. Render with Parametric EQ preamp +6 dB boost (~ 2.0x amplitude)
        let boost_opts = crate::audio::render::RenderOptions {
            target_rate: 44100,
            chain: vec![DspItemConfig {
                id: "boost_eq".to_string(),
                dsp_type: "equalizer_apo_param".to_string(),
                name: "EQ Boost".to_string(),
                category: "equalizer".to_string(),
                enabled: true,
                params: serde_json::json!({
                    "preamp": 6.0,
                    "bands": []
                }),
                target_devices: None,
            }],
            loudness: None,
            low_priority: false,
        };

        let mut boost_samples = Vec::new();
        let res_boost = crate::audio::render::render_track(&test_wav, &boost_opts, |samples| {
            boost_samples.extend_from_slice(samples);
            Ok(())
        });
        assert!(res_boost.is_ok(), "render boosted track failed: {:?}", res_boost.err());
        let boost_peak = boost_samples.iter().fold(0.0f32, |max, &s| max.max(s.abs()));

        // +6 dB is roughly double the linear amplitude
        assert!(
            boost_peak > raw_peak * 1.8,
            "boosted peak {boost_peak} should be ~2x raw peak {raw_peak}"
        );

        // 3. Render with Hard Limiter at -6 dB (~0.5 linear peak limit)
        // With +12 dB boost, the sine wave would normally reach ~1.0, but limiter must cap it
        let limit_opts = crate::audio::render::RenderOptions {
            target_rate: 44100,
            chain: vec![
                DspItemConfig {
                    id: "extreme_boost".to_string(),
                    dsp_type: "equalizer_apo_param".to_string(),
                    name: "Extreme Boost".to_string(),
                    category: "equalizer".to_string(),
                    enabled: true,
                    params: serde_json::json!({
                        "preamp": 12.0,
                        "bands": []
                    }),
                    target_devices: None,
                },
                DspItemConfig {
                    id: "limiter".to_string(),
                    dsp_type: "limiter_hard".to_string(),
                    name: "Hard Limiter".to_string(),
                    category: "dynamics".to_string(),
                    enabled: true,
                    params: serde_json::json!({
                        "thresholdDb": -6.0
                    }),
                    target_devices: None,
                },
            ],
            loudness: None,
            low_priority: false,
        };

        let mut limited_samples = Vec::new();
        let res_lim = crate::audio::render::render_track(&test_wav, &limit_opts, |samples| {
            limited_samples.extend_from_slice(samples);
            Ok(())
        });
        assert!(res_lim.is_ok(), "render limited track failed: {:?}", res_lim.err());
        let lim_peak = limited_samples.iter().fold(0.0f32, |max, &s| max.max(s.abs()));

        // -6 dB threshold is approx 0.5011 linear
        assert!(
            lim_peak <= 0.52,
            "limiter peak {lim_peak} should not exceed ~0.52"
        );

        // 4. Render with Sample Rate Conversion (44100 -> 48000)
        let resample_opts = crate::audio::render::RenderOptions {
            target_rate: 48000,
            chain: Vec::new(),
            loudness: None,
            low_priority: false,
        };

        let mut resampled_samples = Vec::new();
        let res_resample = crate::audio::render::render_track(&test_wav, &resample_opts, |samples| {
            resampled_samples.extend_from_slice(samples);
            Ok(())
        });
        assert!(res_resample.is_ok());
        let expected_frames = (raw_samples.len() / 2) as f64 * (48000.0 / 44100.0);
        let actual_frames = (resampled_samples.len() / 2) as f64;
        let frame_diff = (actual_frames - expected_frames).abs();
        assert!(
            frame_diff < 700.0,
            "resampled frames {actual_frames} should match expected {expected_frames} within FFT filter delay"
        );

        let _ = std::fs::remove_file(&test_wav);
    }

    #[test]
    fn test_resolve_destination_path_modes() {
        let temp_dir = std::env::temp_dir();
        let track = ConvertTrackItem {
            id: 10,
            path: temp_dir.join("origin.wav").to_string_lossy().to_string(),
            title: "Track Test".to_string(),
            artist: Some("Author".to_string()),
            album_artist: None,
            album: Some("Album".to_string()),
            track_no: Some(1),
            year: Some(2025),
            genre: None,
        };

        let dest_custom = DestinationConfig {
            mode: "custom_dir".to_string(),
            custom_path: Some(temp_dir.to_string_lossy().to_string()),
            pattern: "%artist% - %title%".to_string(),
            preserve_folder_structure: false,
            source_root_path: None,
            include_root_folder: false,
            copy_additional_files: false,
            smart_passthrough: false,
        };

        // 1. Initial resolution (target does not exist yet)
        let resolved = resolve_destination_path(&track, &dest_custom, "flac", "overwrite").unwrap();
        assert_eq!(resolved, temp_dir.join("Author - Track Test.flac"));

        // 2. Target exists, test "rename" mode
        let target_file = temp_dir.join("Author - Track Test.flac");
        std::fs::write(&target_file, b"dummy").unwrap();

        let resolved_rename = resolve_destination_path(&track, &dest_custom, "flac", "rename").unwrap();
        assert_eq!(resolved_rename, temp_dir.join("Author - Track Test (1).flac"));

        // Create the (1) file as well to test incrementing to (2)
        let target_file_1 = temp_dir.join("Author - Track Test (1).flac");
        std::fs::write(&target_file_1, b"dummy").unwrap();

        let resolved_rename_2 = resolve_destination_path(&track, &dest_custom, "flac", "rename").unwrap();
        assert_eq!(resolved_rename_2, temp_dir.join("Author - Track Test (2).flac"));

        // Cleanup
        let _ = std::fs::remove_file(&target_file);
        let _ = std::fs::remove_file(&target_file_1);
    }

    #[test]
    fn test_resolve_destination_path_mirrored_hierarchy() {
        let temp_dir = std::env::temp_dir();
        let source_root = temp_dir.join("MusicCatalog");
        let subfolder = source_root.join("SubFolder").join("Album");
        let origin_file = subfolder.join("track01.flac");

        let track = ConvertTrackItem {
            id: 11,
            path: origin_file.to_string_lossy().to_string(),
            title: "Track 01".to_string(),
            artist: Some("Artist".to_string()),
            album_artist: None,
            album: Some("Album".to_string()),
            track_no: Some(1),
            year: Some(2025),
            genre: None,
        };

        let target_root = temp_dir.join("TargetOutput");

        let dest_config = DestinationConfig {
            mode: "custom_dir".to_string(),
            custom_path: Some(target_root.to_string_lossy().to_string()),
            pattern: "%artist% - %title%".to_string(),
            preserve_folder_structure: true,
            source_root_path: Some(source_root.to_string_lossy().to_string()),
            include_root_folder: true,
            copy_additional_files: false,
            smart_passthrough: false,
        };

        let resolved = resolve_destination_path(&track, &dest_config, "mp3", "overwrite").unwrap();
        let expected = target_root
            .join("MusicCatalog")
            .join("SubFolder")
            .join("Album")
            .join("Artist - Track 01.mp3");

        assert_eq!(resolved, expected);

        // Cleanup directory if created
        let _ = std::fs::remove_dir_all(target_root.join("MusicCatalog"));
    }

    #[test]
    fn test_converter_plain_and_dsp_transcode() {
        let ffmpeg_opt = crate::audio::ffmpeg::resolve_ffmpeg();
        if ffmpeg_opt.is_none() {
            eprintln!("FFmpeg not available, skipping transcode execution test");
            return;
        }

        let temp_dir = std::env::temp_dir();
        let source_wav = temp_dir.join("test_convert_source.wav");
        create_test_wav(&source_wav, 44100, 2, 0.3, 440.0, 0.4).expect("failed to write source wav");
        let source_str = source_wav.to_string_lossy().to_string();

        // 1. Plain transcode to MP3
        let out_mp3 = temp_dir.join("test_convert_plain.mp3");
        let mp3_cfg = OutputFormatConfig {
            codec: "mp3".to_string(),
            mode: Some("cbr".to_string()),
            bitrate: Some("192k".to_string()),
            compression_level: None,
            sample_rate: Some(44100),
            bit_depth: None,
        };
        let res = execute_transcode(&ffmpeg_opt, &source_str, &out_mp3, &mp3_cfg, false, false);
        assert!(res.is_ok(), "plain transcode to MP3 failed: {:?}", res.err());
        assert!(out_mp3.exists() && std::fs::metadata(&out_mp3).unwrap().len() > 500);

        // 2. Plain transcode to FLAC
        let out_flac = temp_dir.join("test_convert_plain.flac");
        let flac_cfg = OutputFormatConfig {
            codec: "flac".to_string(),
            mode: None,
            bitrate: None,
            compression_level: Some(5),
            sample_rate: None,
            bit_depth: Some(16),
        };
        let res_flac = execute_transcode(&ffmpeg_opt, &source_str, &out_flac, &flac_cfg, false, false);
        assert!(res_flac.is_ok(), "plain transcode to FLAC failed: {:?}", res_flac.err());
        assert!(out_flac.exists() && std::fs::metadata(&out_flac).unwrap().len() > 500);

        // 3. Plain transcode to Opus
        let out_opus = temp_dir.join("test_convert_plain.opus");
        let opus_cfg = OutputFormatConfig {
            codec: "opus".to_string(),
            mode: None,
            bitrate: Some("128k".to_string()),
            compression_level: None,
            sample_rate: None,
            bit_depth: None,
        };
        let res_opus = execute_transcode(&ffmpeg_opt, &source_str, &out_opus, &opus_cfg, false, false);
        assert!(res_opus.is_ok(), "plain transcode to Opus failed: {:?}", res_opus.err());
        assert!(out_opus.exists() && std::fs::metadata(&out_opus).unwrap().len() > 500);

        // 4. Plain transcode to AAC (M4A)
        let out_aac = temp_dir.join("test_convert_plain.m4a");
        let aac_cfg = OutputFormatConfig {
            codec: "aac".to_string(),
            mode: None,
            bitrate: Some("192k".to_string()),
            compression_level: None,
            sample_rate: None,
            bit_depth: None,
        };
        let res_aac = execute_transcode(&ffmpeg_opt, &source_str, &out_aac, &aac_cfg, false, false);
        assert!(res_aac.is_ok(), "plain transcode to AAC failed: {:?}", res_aac.err());
        assert!(out_aac.exists() && std::fs::metadata(&out_aac).unwrap().len() > 500);

        // 5. Plain transcode to Vorbis/OGG
        let out_ogg = temp_dir.join("test_convert_plain.ogg");
        let ogg_cfg = OutputFormatConfig {
            codec: "vorbis".to_string(),
            mode: None,
            bitrate: Some("q6".to_string()),
            compression_level: None,
            sample_rate: None,
            bit_depth: None,
        };
        let res_ogg = execute_transcode(&ffmpeg_opt, &source_str, &out_ogg, &ogg_cfg, false, false);
        assert!(res_ogg.is_ok(), "plain transcode to OGG failed: {:?}", res_ogg.err());
        assert!(out_ogg.exists() && std::fs::metadata(&out_ogg).unwrap().len() > 500);

        // 6. Plain transcode to WAV 24-bit
        let out_wav24 = temp_dir.join("test_convert_plain_24.wav");
        let wav_cfg = OutputFormatConfig {
            codec: "wav".to_string(),
            mode: None,
            bitrate: None,
            compression_level: None,
            sample_rate: None,
            bit_depth: Some(24),
        };
        let res_wav = execute_transcode(&ffmpeg_opt, &source_str, &out_wav24, &wav_cfg, false, false);
        assert!(res_wav.is_ok(), "plain transcode to WAV 24-bit failed: {:?}", res_wav.err());
        assert!(out_wav24.exists() && std::fs::metadata(&out_wav24).unwrap().len() > 500);

        // 7. DSP transcode to MP3 with active Parametric EQ & Limiter
        let out_dsp_mp3 = temp_dir.join("test_convert_dsp.mp3");
        let dsp_chain = vec![
            DspItemConfig {
                id: "export_eq".to_string(),
                dsp_type: "equalizer_apo_param".to_string(),
                name: "Preamp Gain".to_string(),
                category: "equalizer".to_string(),
                enabled: true,
                params: serde_json::json!({
                    "preamp": 3.0,
                    "bands": []
                }),
                target_devices: None,
            },
            DspItemConfig {
                id: "export_lim".to_string(),
                dsp_type: "limiter_advanced".to_string(),
                name: "Limiter".to_string(),
                category: "dynamics".to_string(),
                enabled: true,
                params: serde_json::json!({
                    "thresholdDb": -0.5,
                    "releaseMs": 30.0
                }),
                target_devices: None,
            },
        ];

        let res_dsp = execute_transcode_dsp(
            &ffmpeg_opt,
            &source_str,
            &out_dsp_mp3,
            &mp3_cfg,
            false,
            false,
            dsp_chain.clone(),
            None,
        );
        assert!(res_dsp.is_ok(), "DSP transcode to MP3 failed: {:?}", res_dsp.err());
        assert!(out_dsp_mp3.exists() && std::fs::metadata(&out_dsp_mp3).unwrap().len() > 500);

        // 8. DSP transcode to FLAC with active chain
        let out_dsp_flac = temp_dir.join("test_convert_dsp.flac");
        let res_dsp_flac = execute_transcode_dsp(
            &ffmpeg_opt,
            &source_str,
            &out_dsp_flac,
            &flac_cfg,
            false,
            false,
            dsp_chain,
            None,
        );
        assert!(res_dsp_flac.is_ok(), "DSP transcode to FLAC failed: {:?}", res_dsp_flac.err());
        assert!(out_dsp_flac.exists() && std::fs::metadata(&out_dsp_flac).unwrap().len() > 500);

        // Cleanup
        let _ = std::fs::remove_file(&source_wav);
        let _ = std::fs::remove_file(&out_mp3);
        let _ = std::fs::remove_file(&out_flac);
        let _ = std::fs::remove_file(&out_opus);
        let _ = std::fs::remove_file(&out_aac);
        let _ = std::fs::remove_file(&out_ogg);
        let _ = std::fs::remove_file(&out_wav24);
        let _ = std::fs::remove_file(&out_dsp_mp3);
        let _ = std::fs::remove_file(&out_dsp_flac);
    }
}

