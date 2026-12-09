use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use crate::audio::dsp::vst_host::{
    find_vst3_bundle_binary, has_vst2_entry, is_pe_64bit, resolve_vst_binary_path,
    standard_vst_search_dirs,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VstPluginInfo {
    pub id: String,
    pub name: String,
    pub vendor: String,
    pub path: String,
    pub format: String,
    pub is_64bit: bool,
    pub file_size: u64,
}

/// Hard ceiling on directories visited across one scan — without this, a
/// custom search path pointing at something huge (`C:\`, `C:\Windows`)
/// walks tens of thousands of directories even bounded by depth alone, and
/// there's no way to cancel a scan already in flight from the frontend.
const MAX_DIRS_VISITED: usize = 20_000;

fn scan_dir_recursive(
    dir: &Path,
    plugins: &mut Vec<VstPluginInfo>,
    seen_paths: &mut HashSet<String>,
    depth: usize,
    dirs_visited: &mut usize,
) {
    if depth > 5 { return; }
    *dirs_visited += 1;
    if *dirs_visited > MAX_DIRS_VISITED { return; }
    let Ok(entries) = fs::read_dir(dir) else { return };

    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            // Check if directory is a .vst3 bundle
            if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
                if ext.eq_ignore_ascii_case("vst3") {
                    if let Some(inner_bin) = find_vst3_bundle_binary(&path) {
                        let name = path.file_stem().and_then(|s| s.to_str()).unwrap_or("VST3 Plugin").to_string();
                        let canonical_path = inner_bin.to_string_lossy().to_string();
                        if seen_paths.insert(canonical_path.clone()) {
                            let is_64 = is_pe_64bit(&inner_bin);
                            let bundle_size = fs::metadata(&inner_bin).ok().map(|m| m.len()).unwrap_or(0);
                            let parent_name = path.parent().and_then(|p| p.file_name()).and_then(|s| s.to_str()).unwrap_or("VST3");

                            plugins.push(VstPluginInfo {
                                id: format!("vst3_{}_{}", parent_name, name).to_lowercase().replace(' ', "_"),
                                name,
                                vendor: parent_name.to_string(),
                                path: canonical_path,
                                format: "VST3".to_string(),
                                is_64bit: is_64,
                                file_size: bundle_size,
                            });
                        }
                    }
                    continue;
                }
            }
            scan_dir_recursive(&path, plugins, seen_paths, depth + 1, dirs_visited);
        } else if path.is_file() {
            let Some(ext) = path.extension().and_then(|s| s.to_str()) else { continue };
            let is_vst3 = ext.eq_ignore_ascii_case("vst3");
            let is_dll = ext.eq_ignore_ascii_case("dll");
            if !is_vst3 && !is_dll { continue; }

            // Only surface PE binaries exposing VSTPluginMain / main so non-plugin helper
            // DLLs (e.g. iZTonalBalanceControl2.dll) or pure-VST3 binaries don't fail to open.
            if !has_vst2_entry(&path) {
                continue;
            }

            let canonical_path = path.to_string_lossy().to_string();
            if !seen_paths.insert(canonical_path.clone()) { continue; }

            let is_64 = is_pe_64bit(&path);
            let name = path.file_stem().and_then(|s| s.to_str()).unwrap_or("Plugin").to_string();
            let parent_name = path.parent().and_then(|p| p.file_name()).and_then(|s| s.to_str()).unwrap_or("VST");
            let meta = fs::metadata(&path).ok();

            plugins.push(VstPluginInfo {
                id: format!("{}_{}_{}", if is_vst3 { "vst3" } else { "vst2" }, parent_name, name)
                    .to_lowercase()
                    .replace(' ', "_"),
                name,
                vendor: parent_name.to_string(),
                path: canonical_path,
                format: if is_vst3 { "VST3".to_string() } else { "VST2".to_string() },
                is_64bit: is_64,
                file_size: meta.map(|m| m.len()).unwrap_or(0),
            });
        }
    }
}

#[tauri::command]
pub async fn vst_scan_plugins(custom_paths: Vec<String>) -> Result<Vec<VstPluginInfo>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let custom_bufs: Vec<PathBuf> = custom_paths.into_iter().map(PathBuf::from).collect();
        let default_paths = standard_vst_search_dirs(&custom_bufs);

        let mut plugins = Vec::new();
        let mut seen = HashSet::new();
        // Shared across every search path, not per-path — several huge
        // custom paths would otherwise each get their own full budget.
        let mut dirs_visited = 0usize;

        for dir in default_paths {
            if dir.exists() {
                scan_dir_recursive(&dir, &mut plugins, &mut seen, 0, &mut dirs_visited);
            }
        }

        plugins.sort_by(|a, b| a.name.to_lowercase().cmp(&b.name.to_lowercase()));
        Ok(plugins)
    })
    .await
    .map_err(|e| format!("{}: {e}", crate::i18n::tr3("Background VST scan error", "Помилка фонового сканування VST", "Ошибка фонового сканирования VST")))?
}

#[tauri::command]
pub async fn vst_open_editor(
    app: tauri::AppHandle,
    instance_id: String,
    path: Option<String>,
    dll_path: Option<String>,
    title: Option<String>,
    state_base64: Option<String>,
    initial_state: Option<String>,
) -> Result<(), String> {
    let raw_path = path
        .or(dll_path)
        .ok_or_else(|| crate::i18n::tr3("Plugin file path not specified", "Не вказано шлях до файлу плагіна", "Не указан путь к файлу плагина").to_string())?;
    let p = resolve_vst_binary_path(&PathBuf::from(&raw_path), &[])?;

    let current_sr = crate::audio::dsp::vst_host::CURRENT_VST_SAMPLE_RATE
        .load(std::sync::atomic::Ordering::Relaxed)
        .max(22050);
    let (inst_arc, is_new) = crate::audio::dsp::vst_host::get_or_load_vst(&instance_id, &p, current_sr)?;

    // Restore state chunk ONLY if plugin was freshly loaded into memory
    if is_new {
        let raw_state = state_base64.or(initial_state);
        if let Some(b64) = raw_state {
            use base64::Engine;
            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(b64) {
                if let Ok(mut locked) = inst_arc.lock() {
                    locked.set_chunk(&bytes);
                }
            }
        }
    }

    let app_clone = app.clone();
    let id_clone = instance_id.clone();
    let win_title = title.unwrap_or_else(|| "VST Plugin".to_string());

    let mut locked = inst_arc.lock().map_err(|e| e.to_string())?;
    locked.open_editor(&win_title, move |chunk_opt| {
        use base64::Engine;
        let b64_opt = chunk_opt.map(|bytes| base64::engine::general_purpose::STANDARD.encode(bytes));
        crate::app::events::emit(
            &app_clone,
            crate::app::events::VST_STATE_CHANGED,
            crate::app::events::VstStateChangedPayload {
                instance_id: id_clone.clone(),
                state_base64: b64_opt,
            },
        );
    })?;

    Ok(())
}

#[tauri::command]
pub async fn vst_close_editor(instance_id: String) -> Result<(), String> {
    let registry = crate::audio::dsp::vst_host::get_vst_registry();
    let map = registry.lock().map_err(|e| e.to_string())?;
    if let Some(inst_arc) = map.get(&instance_id) {
        let mut locked = inst_arc.lock().map_err(|e| e.to_string())?;
        locked.hide_editor();
    }
    Ok(())
}

#[tauri::command]
pub async fn vst_get_state(instance_id: String) -> Result<Option<String>, String> {
    use base64::Engine;
    let registry = crate::audio::dsp::vst_host::get_vst_registry();
    let map = registry.lock().map_err(|e| e.to_string())?;
    if let Some(inst_arc) = map.get(&instance_id) {
        let mut locked = inst_arc.lock().map_err(|e| e.to_string())?;
        let chunk = locked.get_chunk();
        Ok(chunk.map(|c| base64::engine::general_purpose::STANDARD.encode(c)))
    } else {
        Ok(None)
    }
}

#[tauri::command]
pub async fn vst_set_state(instance_id: String, state_base64: String) -> Result<bool, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(state_base64)
        .map_err(|e| format!("Base64 decode error: {e}"))?;

    let registry = crate::audio::dsp::vst_host::get_vst_registry();
    let map = registry.lock().map_err(|e| e.to_string())?;
    if let Some(inst_arc) = map.get(&instance_id) {
        let mut locked = inst_arc.lock().map_err(|e| e.to_string())?;
        Ok(locked.set_chunk(&bytes))
    } else {
        Ok(false)
    }
}

#[tauri::command]
pub async fn vst_measure_frequency_response(
    instance_id: String,
    frequencies: Vec<f32>,
    sample_rate: Option<u32>,
) -> Result<Vec<f32>, String> {
    let registry = crate::audio::dsp::vst_host::get_vst_registry();
    let map = registry.lock().map_err(|e| e.to_string())?;
    let inst_arc = map.get(&instance_id).cloned().ok_or_else(|| {
        match crate::i18n::current_lang() {
            crate::i18n::AppLang::En => format!("Plugin with ID '{instance_id}' is not loaded or initialized"),
            crate::i18n::AppLang::Uk => format!("Плагін з ID '{instance_id}' не завантажений або не ініціалізований"),
            crate::i18n::AppLang::Ru => format!("Плагин с ID '{instance_id}' не загружен или не инициализирован"),
        }
    })?;
    drop(map);

    let mut locked = inst_arc.lock().map_err(|e| e.to_string())?;
    let sr = sample_rate.unwrap_or(locked.sample_rate).max(8000) as f32;

    // Test buffer size: 2048 samples is ~43ms at 48kHz, optimal for frequency resolution
    const N: usize = 2048;
    let mut test_buffer = vec![0.0f32; N * 2];
    test_buffer[0] = 1.0;
    test_buffer[1] = 1.0;

    // Process impulse through VST
    locked.process_interleaved(&mut test_buffer);

    // Flush filter state by running a zero buffer through it
    let mut flush_buffer = vec![0.0f32; 1024 * 2];
    locked.process_interleaved(&mut flush_buffer);

    // Extract impulse response h[n] from left channel
    let mut h = Vec::with_capacity(N);
    for i in 0..N {
        h.push(test_buffer[i * 2]);
    }

    // Compute magnitude at each requested frequency using DFT
    let mut gains_db = Vec::with_capacity(frequencies.len());
    let two_pi = 2.0 * std::f32::consts::PI;

    for &freq in &frequencies {
        let f = freq.max(10.0).min(sr * 0.499);
        let omega = two_pi * f / sr;

        let mut real = 0.0f32;
        let mut imag = 0.0f32;

        for (n, &val) in h.iter().enumerate() {
            let angle = omega * (n as f32);
            real += val * angle.cos();
            imag -= val * angle.sin();
        }

        let mag_sq = real * real + imag * imag;
        let gain_db = 10.0 * (mag_sq.max(1e-12)).log10();
        // Clamp to reasonable graph bounds (-60 dB to +40 dB)
        gains_db.push(gain_db.clamp(-60.0, 40.0));
    }

    Ok(gains_db)
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImpulseResponsePayload {
    pub left: Vec<f32>,
    pub right: Vec<f32>,
    pub sample_rate: u32,
    pub peak_db: f32,
}

#[tauri::command]
pub async fn dsp_load_impulse(path: String) -> Result<ImpulseResponsePayload, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let p = std::path::PathBuf::from(&path);
        if !p.exists() || !p.is_file() {
            return Err(format!("{}: {path}", crate::i18n::tr3("Impulse file not found", "Файл імпульсу не знайдено", "Файл импульса не найден")));
        }
        let (left, right, sample_rate, peak_db) = crate::audio::dsp::convolver::decode_impulse_audio(&p)?;
        Ok(ImpulseResponsePayload {
            left,
            right,
            sample_rate,
            peak_db,
        })
    })
    .await
    .map_err(|e| format!("{}: {e}", crate::i18n::tr3("Impulse decoding error", "Помилка декодування імпульсу", "Ошибка декодирования импульса")))?
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_vst_pe_checks_invalid_file() {
        assert!(!is_pe_64bit(Path::new("non_existent_file.dll")));
        assert!(!has_vst2_entry(Path::new("non_existent_file.dll")));
    }
}

