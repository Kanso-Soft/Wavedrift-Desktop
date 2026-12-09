pub mod biquad;
pub mod channels;
pub mod convolver;
pub mod crossfeed;
pub mod equalizer;
pub mod limiter;
pub mod pulse;
pub mod replaygain;
pub mod reverb;
pub mod vst_host;

use std::panic::{self, AssertUnwindSafe};
use std::sync::{Arc, Mutex};
use channels::{DownmixMono, MonoToStereo};
use equalizer::{GraphicEqualizer, ParametricBandConfig, ParametricEqualizer};
use crossfeed::Crossfeed;
use limiter::{LimiterConfig, PeakLimiter};
pub use limiter::OutputSafetyLimiter;
use pulse::Pulse;
use replaygain::{ReplayGainStage, TrackLoudness};
use reverb::Reverb;
use vst_host::{VstPluginInstance, get_or_load_vst};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct DspItemConfig {
    pub id: String,
    #[serde(rename = "dspType")]
    pub dsp_type: String,
    pub name: String,
    pub category: String,
    pub enabled: bool,
    #[serde(default)]
    pub params: serde_json::Value,
    #[serde(default, rename = "targetDevices")]
    pub target_devices: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DspProfileRule {
    pub id: String,
    #[serde(default)]
    pub target_device: Option<String>,
    #[serde(default)]
    pub chain: Vec<DspItemConfig>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DspRoutingConfig {
    pub master_enabled: bool,
    #[serde(default)]
    pub raw_chain: Vec<DspItemConfig>,
    #[serde(default)]
    pub profiles: Vec<DspProfileRule>,
    #[serde(default)]
    pub active_profile_id: Option<String>,
    #[serde(default)]
    pub fallback_profile_id: Option<String>,
    #[serde(default)]
    pub auto_switch_by_device: bool,
}

pub fn normalize_device_key(name: Option<&str>) -> String {
    let raw = name.unwrap_or("").trim();
    if raw.is_empty() {
        return String::new();
    }
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub fn does_device_match(target: Option<&str>, active_device: Option<&str>) -> bool {
    let norm_target = normalize_device_key(target);
    if norm_target.is_empty() || norm_target == "all" {
        return true;
    }
    let norm_active = normalize_device_key(active_device);
    if norm_active.is_empty() {
        return false;
    }
    norm_target == norm_active
}

pub fn is_dsp_item_routed_to_device(item: &DspItemConfig, active_device: Option<&str>) -> bool {
    let Some(targets) = item.target_devices.as_ref() else {
        return true;
    };
    if targets.is_empty() {
        return true;
    }
    if targets.iter().any(|t| normalize_device_key(Some(t)) == "all") {
        return true;
    }
    let norm_active = normalize_device_key(active_device);
    if norm_active.is_empty() {
        return false;
    }
    targets.iter().any(|t| normalize_device_key(Some(t)) == norm_active)
}

pub fn filter_dsp_chain_for_device(chain: &[DspItemConfig], active_device: Option<&str>) -> Vec<DspItemConfig> {
    chain
        .iter()
        .filter(|item| item.enabled && is_dsp_item_routed_to_device(item, active_device))
        .cloned()
        .collect()
}

fn is_profile_unbound(p: &DspProfileRule) -> bool {
    match p.target_device.as_deref() {
        None => true,
        Some(t) => {
            let k = normalize_device_key(Some(t));
            k.is_empty() || k == "all"
        }
    }
}

/// Resolves auto-switched DSP profile + device-filtered active chain synchronously inside the audio engine.
pub fn resolve_routing_for_device(routing: &mut DspRoutingConfig, active_device: Option<&str>) -> Vec<DspItemConfig> {
    if routing.auto_switch_by_device && !routing.profiles.is_empty() {
        if let Some(dev) = active_device.filter(|d| !d.trim().is_empty()) {
            let matched = routing.profiles.iter().find(|p| {
                !is_profile_unbound(p) && does_device_match(p.target_device.as_deref(), Some(dev))
            });
            let current_profile = routing
                .active_profile_id
                .as_deref()
                .and_then(|id| routing.profiles.iter().find(|p| p.id == id));

            if let Some(m) = matched {
                if routing.active_profile_id.as_deref() != Some(m.id.as_str()) {
                    let is_current_unbound = current_profile.map_or(true, is_profile_unbound);
                    if is_current_unbound {
                        routing.fallback_profile_id = routing.active_profile_id.clone();
                    }
                    let next_id = m.id.clone();
                    let next_chain = m.chain.clone();
                    routing.active_profile_id = Some(next_id);
                    routing.raw_chain = next_chain;
                }
            } else {
                let current_is_bound_elsewhere = current_profile.map_or(false, |cp| {
                    !is_profile_unbound(cp) && !does_device_match(cp.target_device.as_deref(), Some(dev))
                });
                if current_is_bound_elsewhere {
                    let fallback = routing
                        .fallback_profile_id
                        .as_deref()
                        .and_then(|fid| routing.profiles.iter().find(|p| p.id == fid && is_profile_unbound(p)))
                        .or_else(|| routing.profiles.iter().find(|p| is_profile_unbound(p)));
                    if let Some(fb) = fallback {
                        if routing.active_profile_id.as_deref() != Some(fb.id.as_str()) {
                            let fb_id = fb.id.clone();
                            let fb_chain = fb.chain.clone();
                            routing.active_profile_id = Some(fb_id.clone());
                            routing.fallback_profile_id = Some(fb_id);
                            routing.raw_chain = fb_chain;
                        }
                    }
                }
            }
        }
    }

    if !routing.master_enabled {
        return Vec::new();
    }
    filter_dsp_chain_for_device(&routing.raw_chain, active_device)
}

enum DspStage {
    ReplayGain(ReplayGainStage),
    Parametric(ParametricEqualizer),
    Graphic(GraphicEqualizer),
    Convolver(convolver::Convolver),
    Crossfeed(Crossfeed),
    Limiter(PeakLimiter),
    MonoToStereo(MonoToStereo),
    MonoDownmix(DownmixMono),
    Pulse(Pulse),
    Reverb(Reverb),
    Vst(Arc<Mutex<VstPluginInstance>>),
}

pub struct DspChainProcessor {
    stages: Vec<DspStage>,
    current_sample_rate: u32,
    raw_configs: Vec<DspItemConfig>,
    /// The currently playing track's analyzed loudness (if any) — kept
    /// outside `stages` so it survives a mid-track `rebuild_stages()` (e.g.
    /// the user tweaks another DSP item's params while a ReplayGain stage is
    /// already active) instead of resetting to "no data" every rebuild.
    track_loudness: Option<TrackLoudness>,
    /// Set by `recover_from_panic`, cleared by `take_panic_notice` — lets
    /// the engine notice "a stage just crashed and got disabled" without
    /// this module needing any way to reach the frontend itself (it can't:
    /// no `AppHandle` on the decode thread). Silently logging a panic and
    /// carrying on is correct for keeping audio alive, but leaving the user
    /// with no idea their DSP chain just died is not — the engine polls
    /// this once per tick and turns it into a visible `player:error` toast.
    pending_panic_notice: Option<String>,
    /// Lookahead safety limiter used when `process_interleaved` runs without downstream
    /// player volume (offline converter / fixed-1.0 export path).
    converter_safety: OutputSafetyLimiter,
}

impl DspChainProcessor {
    pub fn new(sample_rate: u32) -> Self {
        Self {
            stages: Vec::new(),
            current_sample_rate: sample_rate.max(8000),
            raw_configs: Vec::new(),
            track_loudness: None,
            pending_panic_notice: None,
            converter_safety: OutputSafetyLimiter::new(),
        }
    }

    #[allow(dead_code)]
    pub fn is_empty(&self) -> bool {
        self.stages.is_empty()
    }

    /// Takes (clearing) whatever panic-recovery notice is pending — `None`
    /// on every normal tick, `Some(message)` exactly once right after a
    /// stage crashed. Meant to be polled by the engine once per tick.
    pub fn take_panic_notice(&mut self) -> Option<String> {
        self.pending_panic_notice.take()
    }

    /// A bug in any one DSP stage (this codebase's newest, least-battle-tested
    /// surface — user-supplied params feed straight into `f32` math) must
    /// never be able to kill the decoder thread: `run()` in `engine.rs` is a
    /// plain `std::thread`, and an unwinding panic there silently ends it
    /// forever — no more decoding, no more playback, on *any* track, until
    /// the whole app is restarted, while Tauri's own command IPC keeps
    /// running fine (it lives on a separate runtime), so the UI stays fully
    /// responsive and just... does nothing audible. Every public entry point
    /// below therefore runs its real work inside `catch_unwind` and, on a
    /// panic, drops every stage (and — for `set_chain` — the configs that
    /// produced them) so the engine keeps running as a DSP-less passthrough
    /// instead of dying.
    fn recover_from_panic(&mut self, where_: &str, clear_configs: bool) {
        log::error!("DSP chain panicked in {where_} — disabling all DSP stages to keep playback alive");
        self.stages.clear();
        self.converter_safety.reset();
        if clear_configs {
            self.raw_configs.clear();
        }
        let msg = match crate::i18n::current_lang() {
            crate::i18n::AppLang::En => format!(
                "The DSP effect chain failed with an error in \"{where_}\" and was disabled so playback is not interrupted. Check your effect settings."
            ),
            crate::i18n::AppLang::Uk => format!(
                "Ланцюг ефектів (DSP) впав із помилкою в «{where_}» і був вимкнений, щоб не переривати відтворення. Перевірте налаштування ефектів."
            ),
            crate::i18n::AppLang::Ru => format!(
                "Цепочка эффектов (DSP) упала с ошибкой в «{where_}» и была отключена, чтобы не прерывать воспроизведение. Проверьте настройки эффектов."
            ),
        };
        self.pending_panic_notice = Some(msg);
    }

    pub fn raw_configs(&self) -> &[DspItemConfig] {
        &self.raw_configs
    }

    pub fn track_loudness(&self) -> Option<TrackLoudness> {
        self.track_loudness
    }

    pub fn has_active_replaygain(&self) -> bool {
        self.stages
            .iter()
            .any(|stage| matches!(stage, DspStage::ReplayGain(_)))
    }

    pub fn set_chain(&mut self, configs: Vec<DspItemConfig>, sample_rate: u32) {
        self.current_sample_rate = sample_rate.max(8000);
        self.raw_configs = configs;
        if panic::catch_unwind(AssertUnwindSafe(|| self.rebuild_stages())).is_err() {
            self.recover_from_panic("set_chain", true);
        }
    }

    /// Called by the engine once per track: on `LoadAndPlay` with `None`
    /// (analysis not ready yet — the ReplayGain stage, if any, falls back to
    /// its bare preamp until this is called again), and later with `Some`
    /// once the command layer's background analysis (or a cache hit)
    /// resolves, via `PlayerCommand::SetTrackLoudness`.
    pub fn set_track_loudness(&mut self, loudness: Option<TrackLoudness>) {
        self.track_loudness = loudness;
        let result = panic::catch_unwind(AssertUnwindSafe(|| {
            for stage in &mut self.stages {
                if let DspStage::ReplayGain(rg) = stage {
                    rg.set_loudness(loudness);
                }
            }
        }));
        if result.is_err() {
            self.recover_from_panic("set_track_loudness", false);
        }
    }

    pub fn set_sample_rate(&mut self, sample_rate: u32) {
        let sr = sample_rate.max(8000);
        if self.current_sample_rate == sr {
            return;
        }
        self.current_sample_rate = sr;
        let result = panic::catch_unwind(AssertUnwindSafe(|| {
            for stage in &mut self.stages {
                match stage {
                    DspStage::ReplayGain(rg) => rg.update_sample_rate(sr),
                    DspStage::Parametric(eq) => eq.update_sample_rate(sr),
                    DspStage::Graphic(eq) => eq.update_sample_rate(sr),
                    DspStage::Crossfeed(cf) => cf.update_sample_rate(sr),
                    DspStage::Limiter(lim) => lim.update_sample_rate(sr),
                    DspStage::Pulse(p) => p.update_sample_rate(sr),
                    DspStage::Reverb(rv) => rv.update_sample_rate(sr),
                    DspStage::Convolver(..) => {}
                    DspStage::MonoToStereo(m2s) => m2s.update_sample_rate(sr),
                    DspStage::MonoDownmix(..) => {}
                    DspStage::Vst(vst) => {
                        if let Ok(mut locked) = vst.lock() {
                            locked.set_sample_rate(sr);
                        }
                    }
                }
            }
        }));
        if result.is_err() {
            self.recover_from_panic("set_sample_rate", false);
        }
    }

    fn rebuild_stages(&mut self) {
        let mut new_stages = Vec::new();
        let sr = self.current_sample_rate;

        for item in &self.raw_configs {
            if !item.enabled {
                continue;
            }

            match item.dsp_type.as_str() {
                "replaygain" => {
                    let mode_album = item.params.get("mode").and_then(|v| v.as_str()) == Some("album");
                    let target_lufs = item.params.get("targetLufs").and_then(|v| v.as_f64()).unwrap_or(-18.0) as f32;
                    let preamp_db = item.params.get("preampDb").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    let prevent_clipping = item.params.get("preventClipping").and_then(|v| v.as_bool()).unwrap_or(true);
                    let mut stage = ReplayGainStage::new(mode_album, target_lufs, preamp_db, prevent_clipping, sr);
                    stage.set_loudness(self.track_loudness);
                    new_stages.push(DspStage::ReplayGain(stage));
                }
                "equalizer_apo_param" => {
                    let preamp = item.params.get("preamp").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    let bands = item.params.get("bands")
                        .and_then(|v| serde_json::from_value::<Vec<ParametricBandConfig>>(v.clone()).ok())
                        .unwrap_or_default();
                    new_stages.push(DspStage::Parametric(ParametricEqualizer::new(preamp, bands, sr)));
                }
                "equalizer_31" => {
                    let preamp = item.params.get("preamp").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    let bands: Vec<f32> = item.params.get("bands")
                        .and_then(|v| v.as_array())
                        .map(|arr| arr.iter().filter_map(|x| x.as_f64().map(|f| f as f32)).collect())
                        .unwrap_or_default();
                    new_stages.push(DspStage::Graphic(GraphicEqualizer::new_31_band(preamp, &bands, sr)));
                }
                "equalizer_apo_graphic" => {
                    let preamp = item.params.get("preamp").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    let mut bands: Vec<f32> = item.params.get("bands")
                        .and_then(|v| v.as_array())
                        .map(|arr| arr.iter().filter_map(|x| x.as_f64().map(|f| f as f32)).collect())
                        .unwrap_or_default();
                    let freqs: Vec<f32> = item.params.get("frequencies")
                        .and_then(|v| v.as_array())
                        .map(|arr| arr.iter().filter_map(|x| x.as_f64().map(|f| f as f32)).collect())
                        .filter(|v: &Vec<f32>| v.len() >= 2)
                        .unwrap_or_else(|| equalizer::EQ31_FREQUENCIES_HZ.to_vec());
                    let normalize_peaks = item.params.get("normalizePeaks").and_then(|v| v.as_bool()).unwrap_or(true);

                    if bands.len() < freqs.len() {
                        bands.resize(freqs.len(), 0.0);
                    }
                    match convolver::Convolver::from_graphic_eq_curve(preamp, &freqs, &bands, normalize_peaks, sr) {
                        Ok(conv) => {
                            new_stages.push(DspStage::Convolver(conv));
                        }
                        Err(err) => {
                            log::warn!("Не удалось построить FIR GraphicEQ: {err}, откат на биквады");
                            new_stages.push(DspStage::Graphic(GraphicEqualizer::new_custom(preamp, &freqs, &bands, sr)));
                        }
                    }
                }
                "equalizer_apo_convolution" => {
                    let path_str = item.params.get("impulsePath")
                        .or_else(|| item.params.get("path"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let dry_wet = item.params.get("dryWet").and_then(|v| v.as_f64()).unwrap_or(100.0) as f32 / 100.0;
                    let gain_db = item.params.get("gainDb").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    let normalize_peaks = item.params.get("normalizePeaks").and_then(|v| v.as_bool()).unwrap_or(true);

                    if !path_str.is_empty() {
                        let path = std::path::Path::new(path_str);
                        if path.exists() {
                            match convolver::Convolver::from_wav_path(path, dry_wet, gain_db, normalize_peaks, sr) {
                                Ok(conv) => new_stages.push(DspStage::Convolver(conv)),
                                Err(e) => log::warn!("Не удалось загрузить импульс свёртки '{path_str}': {e}"),
                            }
                        } else {
                            log::warn!("Файл импульса свёртки не найден: '{path_str}'");
                        }
                    }
                }
                "equalizer_18" => {
                    let preamp = item.params.get("preamp").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    let bands: Vec<f32> = item.params.get("bands")
                        .and_then(|v| v.as_array())
                        .map(|arr| arr.iter().filter_map(|x| x.as_f64().map(|f| f as f32)).collect())
                        .unwrap_or_default();
                    new_stages.push(DspStage::Graphic(GraphicEqualizer::new_18_band(preamp, &bands, sr)));
                }
                "crossfeed_bauer" => {
                    let cutoff = item.params.get("cutoffHz").and_then(|v| v.as_f64()).unwrap_or(700.0) as f32;
                    let feed_db = item.params.get("feedLevelDb").and_then(|v| v.as_f64()).unwrap_or(-4.5) as f32;
                    new_stages.push(DspStage::Crossfeed(Crossfeed::new(cutoff, feed_db, sr)));
                }
                "crossfeed_meier" => {
                    let level = item.params.get("level").and_then(|v| v.as_f64()).unwrap_or(3.0) as f32;
                    // Jan Meier binaural crossfeed: 650 Hz cutoff, level 1..5 maps from -9.0 dB to -3.0 dB
                    let feed_db = -10.5 + level.clamp(1.0, 5.0) * 1.5;
                    new_stages.push(DspStage::Crossfeed(Crossfeed::new(650.0, feed_db, sr)));
                }
                "limiter_advanced" => {
                    let threshold_db = item.params.get("thresholdDb").and_then(|v| v.as_f64()).unwrap_or(-0.2) as f32;
                    let release_ms = item.params.get("releaseMs").and_then(|v| v.as_f64()).unwrap_or(50.0) as f32;
                    let cfg = LimiterConfig {
                        enabled: true,
                        threshold_db,
                        release_ms,
                        hard_clip: false,
                    };
                    new_stages.push(DspStage::Limiter(PeakLimiter::new(cfg, sr)));
                }
                "limiter_hard" => {
                    let threshold_db = item.params.get("thresholdDb").and_then(|v| v.as_f64()).unwrap_or(-6.0) as f32;
                    let cfg = LimiterConfig {
                        enabled: true,
                        threshold_db,
                        release_ms: 20.0,
                        hard_clip: true,
                    };
                    new_stages.push(DspStage::Limiter(PeakLimiter::new(cfg, sr)));
                }
                "downmix_mono" => {
                    let sum_gain_db = item.params.get("sumGainDb").and_then(|v| v.as_f64()).unwrap_or(-3.0) as f32;
                    let mode = item.params.get("mode").and_then(|v| v.as_str()).unwrap_or("sum");
                    new_stages.push(DspStage::MonoDownmix(DownmixMono::new(mode, sum_gain_db)));
                }
                "pulse" => {
                    let freq_hz = item.params.get("freqHz").and_then(|v| v.as_f64()).unwrap_or(60.0) as f32;
                    let boost_db = item.params.get("boostDb").and_then(|v| v.as_f64()).unwrap_or(3.5) as f32;
                    new_stages.push(DspStage::Pulse(Pulse::new(freq_hz, boost_db, sr)));
                }
                "convolver" => {
                    let path_str = item.params.get("impulsePath")
                        .or_else(|| item.params.get("path"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let dry_wet = item.params.get("dryWet").and_then(|v| v.as_f64()).unwrap_or(25.0) as f32 / 100.0;
                    let gain_db = item.params.get("gainDb").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    let normalize_peaks = item.params.get("normalizePeaks").and_then(|v| v.as_bool()).unwrap_or(true);

                    let mut loaded = false;
                    if !path_str.is_empty() {
                        let path = std::path::Path::new(path_str);
                        if path.exists() && path.is_file() {
                            match convolver::Convolver::from_wav_path(path, dry_wet, gain_db, normalize_peaks, sr) {
                                Ok(conv) => {
                                    new_stages.push(DspStage::Convolver(conv));
                                    loaded = true;
                                }
                                Err(e) => log::warn!("Не удалось загрузить импульс {path_str}: {e}"),
                            }
                        }
                    }

                    if !loaded {
                        let preset = item.params.get("impulse").and_then(|v| v.as_str()).unwrap_or("studio_hall");
                        let (room_size, damping) = reverb::preset_room_damping(preset);
                        let width_pct = item.params.get("stereoWidth").and_then(|v| v.as_f64()).unwrap_or(100.0) as f32;
                        new_stages.push(DspStage::Reverb(Reverb::new(room_size, damping, dry_wet * 100.0, width_pct / 100.0, sr)));
                    }
                }
                "mono_to_stereo" => {
                    let pan = item.params.get("pan").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    let width = item.params.get("width").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    let gain_db = item.params.get("gainDb").and_then(|v| v.as_f64()).unwrap_or(0.0) as f32;
                    new_stages.push(DspStage::MonoToStereo(MonoToStereo::new(pan, width, gain_db, sr)));
                }
                s if s.starts_with("vst_") => {
                    let dll_path = item.params.get("dllPath")
                        .or_else(|| item.params.get("path"))
                        .and_then(|v| v.as_str());

                    if let Some(path_str) = dll_path {
                        let path = std::path::Path::new(path_str);
                        match get_or_load_vst(&item.id, path, sr) {
                                Ok((vst_arc, is_new)) => {
                                    if is_new {
                                        if let Some(state_b64) = item.params.get("stateBase64").and_then(|v| v.as_str()) {
                                            use base64::Engine;
                                            if let Ok(bytes) = base64::engine::general_purpose::STANDARD.decode(state_b64) {
                                                if let Ok(mut locked) = vst_arc.lock() {
                                                    locked.set_chunk(&bytes);
                                                }
                                            }
                                        }
                                    }
                                    new_stages.push(DspStage::Vst(vst_arc));
                                }
                                Err(err) => {
                                    log::warn!("Не удалось инициализировать VST {}: {err}", item.name);
                                }
                            }
                    }
                }
                _ => {
                    // Other DSP plugins (e.g. resampler is handled natively by rubato)
                }
            }
        }

        // ReplayGain is a level-matching stage, not a tone-shaping one — it
        // must see (and correct) the track's original level before anything
        // else (EQ, crossfeed, limiter) reacts to it, regardless of where
        // the user dragged it in the UI chain order.
        if let Some(rg_idx) = new_stages.iter().position(|s| matches!(s, DspStage::ReplayGain(_))) {
            let rg = new_stages.remove(rg_idx);
            new_stages.insert(0, rg);
        }

        self.stages = new_stages;
    }

    /// Processes stereo interleaved f32 audio samples in-place, preserving full
    /// 32-bit float headroom above 0 dBFS for live playback (`engine.rs`) where player
    /// volume and output safety limiting apply downstream in WASAPI.
    #[inline]
    pub fn process_interleaved_float(&mut self, samples: &mut [f32], sample_rate: u32) {
        if self.stages.is_empty() {
            return;
        }

        if self.current_sample_rate != sample_rate {
            self.set_sample_rate(sample_rate);
        }

        let panicked = {
            let stages = &mut self.stages;
            panic::catch_unwind(AssertUnwindSafe(|| {
                Self::run_stages(stages, &mut *samples);
            }))
            .is_err()
        };
        if panicked {
            self.recover_from_panic("process_interleaved", false);
            for s in samples.iter_mut() {
                *s = s.clamp(-1.0, 1.0);
            }
            return;
        }

        // Preserve +30 dBFS float headroom for downstream volume attenuation; guard NaN/Inf runaway.
        for s in samples.iter_mut() {
            *s = if s.is_finite() { s.clamp(-32.0, 32.0) } else { 0.0 };
        }
    }

    /// Processes stereo interleaved f32 audio samples in-place with final 0 dBFS safety limiting
    /// (for offline conversion / unity-volume callers).
    #[inline]
    pub fn process_interleaved(&mut self, samples: &mut [f32], sample_rate: u32) {
        self.process_interleaved_float(samples, sample_rate);
        if samples.is_empty() {
            return;
        }

        // Only skip post-chain safety if a user-configured limiter sits at the very end;
        // if EQ/Preamp follows a Limiter—or if stages is empty (lossy decoder / resampler /
        // 5.1 downmix overshoots)—run lookahead safety (bit-exact passthrough <= 0 dBFS).
        let ends_with_limiter = matches!(self.stages.last(), Some(DspStage::Limiter(_)));
        if !ends_with_limiter {
            self.converter_safety
                .process_interleaved(samples, 2, self.current_sample_rate);
        } else {
            for s in samples.iter_mut() {
                *s = super::dsp::limiter::soft_ceiling_sample(*s, 0.996);
            }
        }
    }

    fn run_stages(stages: &mut [DspStage], samples: &mut [f32]) {
        for stage in stages.iter_mut() {
            match stage {
                DspStage::ReplayGain(rg) => {
                    for chunk in samples.chunks_exact_mut(2) {
                        let (nl, nr) = rg.process_sample(chunk[0], chunk[1]);
                        chunk[0] = nl;
                        chunk[1] = nr;
                    }
                }
                DspStage::Parametric(eq) => {
                    for chunk in samples.chunks_exact_mut(2) {
                        let (nl, nr) = eq.process_sample(chunk[0], chunk[1]);
                        chunk[0] = nl;
                        chunk[1] = nr;
                    }
                }
                DspStage::Graphic(eq) => {
                    for chunk in samples.chunks_exact_mut(2) {
                        let (nl, nr) = eq.process_sample(chunk[0], chunk[1]);
                        chunk[0] = nl;
                        chunk[1] = nr;
                    }
                }
                DspStage::Crossfeed(cf) => {
                    for chunk in samples.chunks_exact_mut(2) {
                        let (nl, nr) = cf.process_sample(chunk[0], chunk[1]);
                        chunk[0] = nl;
                        chunk[1] = nr;
                    }
                }
                DspStage::Limiter(lim) => {
                    for chunk in samples.chunks_exact_mut(2) {
                        let (nl, nr) = lim.process_sample(chunk[0], chunk[1]);
                        chunk[0] = nl;
                        chunk[1] = nr;
                    }
                }
                DspStage::MonoToStereo(m2s) => {
                    for chunk in samples.chunks_exact_mut(2) {
                        let (nl, nr) = m2s.process_sample(chunk[0], chunk[1]);
                        chunk[0] = nl;
                        chunk[1] = nr;
                    }
                }
                DspStage::MonoDownmix(dm) => {
                    for chunk in samples.chunks_exact_mut(2) {
                        let (nl, nr) = dm.process_sample(chunk[0], chunk[1]);
                        chunk[0] = nl;
                        chunk[1] = nr;
                    }
                }
                DspStage::Pulse(p) => {
                    for chunk in samples.chunks_exact_mut(2) {
                        let (nl, nr) = p.process_sample(chunk[0], chunk[1]);
                        chunk[0] = nl;
                        chunk[1] = nr;
                    }
                }
                DspStage::Reverb(rv) => {
                    for chunk in samples.chunks_exact_mut(2) {
                        let (nl, nr) = rv.process_sample(chunk[0], chunk[1]);
                        chunk[0] = nl;
                        chunk[1] = nr;
                    }
                }
                DspStage::Convolver(conv) => {
                    conv.process_interleaved(samples);
                }
                DspStage::Vst(vst) => {
                    // This runs on the engine thread, not a realtime
                    // callback — the ring already provides `buffer_ms` of
                    // slack, so briefly blocking on a UI thread's parameter
                    // write is strictly preferable to `try_lock` silently
                    // skipping the plugin for a whole buffer (an audible
                    // level/timbre discontinuity on ordinary UI interaction,
                    // not just under real contention).
                    let mut locked = vst.lock().unwrap_or_else(|p| p.into_inner());
                    locked.process_interleaved(samples);
                }
            }
        }
    }

    pub fn reset_state(&mut self) {
        self.converter_safety.reset();
        let result = panic::catch_unwind(AssertUnwindSafe(|| {
            for stage in &mut self.stages {
                match stage {
                    DspStage::ReplayGain(rg) => rg.reset_state(),
                    DspStage::Parametric(eq) => eq.reset_state(),
                    DspStage::Graphic(eq) => eq.reset_state(),
                    DspStage::Convolver(conv) => conv.reset_state(),
                    DspStage::Crossfeed(cf) => cf.reset_state(),
                    DspStage::Limiter(lim) => lim.reset_state(),
                    DspStage::MonoToStereo(m2s) => m2s.reset_state(),
                    DspStage::MonoDownmix(dm) => dm.reset_state(),
                    DspStage::Pulse(p) => p.reset_state(),
                    DspStage::Reverb(rv) => rv.reset_state(),
                    DspStage::Vst(..) => {}
                }
            }
        }));
        if result.is_err() {
            self.recover_from_panic("reset_state", false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_dsp_chain_empty_passthrough() {
        let mut chain = DspChainProcessor::new(44100);
        let mut samples = vec![0.5, -0.5, 0.25, -0.25];
        chain.process_interleaved(&mut samples, 44100);
        assert_eq!(samples, vec![0.5, -0.5, 0.25, -0.25]);
    }

    #[test]
    fn test_dsp_chain_parametric_boost() {
        let mut chain = DspChainProcessor::new(48000);
        let config = DspItemConfig {
            id: "eq1".to_string(),
            dsp_type: "equalizer_apo_param".to_string(),
            name: "Parametric EQ".to_string(),
            category: "eq".to_string(),
            enabled: true,
            params: serde_json::json!({
                "preamp": 0.0,
                "bands": [
                    {
                        "id": "b1",
                        "enabled": true,
                        "type": "PK",
                        "freq": 1000.0,
                        "gain": 6.0,
                        "q": 1.0
                    }
                ]
            }),
            target_devices: None,
        };
        chain.set_chain(vec![config], 48000);
        assert!(!chain.is_empty());

        let mut samples = vec![0.1; 200];
        chain.process_interleaved(&mut samples, 48000);
        // After processing, samples should be valid floats, bounded [-1.0, 1.0]
        for &s in &samples {
            assert!(s >= -1.0 && s <= 1.0);
            assert!(!s.is_nan());
        }
    }

    #[test]
    fn test_dsp_chain_clamping() {
        let mut chain = DspChainProcessor::new(44100);
        let config = DspItemConfig {
            id: "eq_boost".to_string(),
            dsp_type: "equalizer_apo_param".to_string(),
            name: "Boost".to_string(),
            category: "eq".to_string(),
            enabled: true,
            params: serde_json::json!({
                "preamp": 20.0, // +20dB preamp!
                "bands": []
            }),
            target_devices: None,
        };
        chain.set_chain(vec![config], 44100);
        let mut samples = vec![0.8, -0.8];
        chain.process_interleaved(&mut samples, 44100);
        // Lookahead safety keeps boosted output strictly within [-1.0, 1.0] (around target 0.998)
        assert!(samples[0] <= 1.0 && samples[0] > 0.99, "Expected smooth ceiling in (0.99, 1.0], got {}", samples[0]);
        assert!(samples[1] >= -1.0 && samples[1] < -0.99, "Expected smooth ceiling in [-1.0, -0.99), got {}", samples[1]);
    }

    #[test]
    fn test_dsp_chain_crossfeed() {
        let mut chain = DspChainProcessor::new(48000);
        let config = DspItemConfig {
            id: "cf1".to_string(),
            dsp_type: "crossfeed_bauer".to_string(),
            name: "Crossfeed".to_string(),
            category: "spatial".to_string(),
            enabled: true,
            params: serde_json::json!({
                "cutoffHz": 700.0,
                "feedLevelDb": -4.5
            }),
            target_devices: None,
        };
        chain.set_chain(vec![config], 48000);
        let mut samples = vec![1.0, 0.0, 1.0, 0.0]; // hard panned left
        chain.process_interleaved(&mut samples, 48000);
        // Right channel should receive crossfeed signal (> 0.0)
        assert!(samples[1] > 0.0);
        assert!(samples[3] > 0.0);
    }

    #[test]
    fn test_dsp_chain_limiter() {
        let mut chain = DspChainProcessor::new(48000);
        let config = DspItemConfig {
            id: "lim1".to_string(),
            dsp_type: "limiter_hard".to_string(),
            name: "Hard Limiter".to_string(),
            category: "dynamics".to_string(),
            enabled: true,
            params: serde_json::json!({
                "thresholdDb": -6.0
            }),
            target_devices: None,
        };
        chain.set_chain(vec![config], 48000);
        let mut samples = vec![1.0, -1.0];
        chain.process_interleaved(&mut samples, 48000);
        assert!(samples[0] <= 0.502 && samples[0] >= -0.502);
        assert!(samples[1] <= 0.502 && samples[1] >= -0.502);
    }

    #[test]
    fn test_dsp_chain_mono_downmix() {
        let mut chain = DspChainProcessor::new(48000);
        let config = DspItemConfig {
            id: "mono1".to_string(),
            dsp_type: "downmix_mono".to_string(),
            name: "Mono Downmix".to_string(),
            category: "channel".to_string(),
            enabled: true,
            params: serde_json::json!({
                "sumGainDb": 0.0 // 0 dB = (L+R)*0.5 * 1.0
            }),
            target_devices: None,
        };
        chain.set_chain(vec![config], 48000);
        let mut samples = vec![1.0, 0.0];
        chain.process_interleaved(&mut samples, 48000);
        assert!((samples[0] - 0.5).abs() < 1e-5);
        assert!((samples[1] - 0.5).abs() < 1e-5);
    }

    #[test]
    fn test_dsp_chain_crossfeed_meier() {
        let mut chain = DspChainProcessor::new(48000);
        let config = DspItemConfig {
            id: "cf_meier".to_string(),
            dsp_type: "crossfeed_meier".to_string(),
            name: "Meier Crossfeed".to_string(),
            category: "spatial".to_string(),
            enabled: true,
            params: serde_json::json!({
                "level": 3.0
            }),
            target_devices: None,
        };
        chain.set_chain(vec![config], 48000);
        let mut samples = vec![1.0, 0.0, 1.0, 0.0]; // hard panned left
        chain.process_interleaved(&mut samples, 48000);
        // Right channel should receive crossfeed signal (> 0.0)
        assert!(samples[1] > 0.0);
        assert!(samples[3] > 0.0);
    }

    #[test]
    fn test_resolve_routing_for_device_switches_and_restores_without_bleed() {
        let make_lim = |id: &str, targets: Option<Vec<&str>>| DspItemConfig {
            id: id.to_string(),
            dsp_type: "limiter_hard".to_string(),
            name: id.to_string(),
            category: "dynamics".to_string(),
            enabled: true,
            params: serde_json::json!({ "thresholdDb": -6.0 }),
            target_devices: targets.map(|v| v.into_iter().map(String::from).collect()),
        };

        let mut routing = DspRoutingConfig {
            master_enabled: true,
            raw_chain: vec![make_lim("main_global", None), make_lim("spk_only", Some(vec!["Speakers (Realtek)"]))],
            profiles: vec![
                DspProfileRule {
                    id: "main".to_string(),
                    target_device: None,
                    chain: vec![make_lim("main_global", None), make_lim("spk_only", Some(vec!["Speakers (Realtek)"]))],
                },
                DspProfileRule {
                    id: "hp".to_string(),
                    target_device: Some("Headphones (Meizu HiFi)".to_string()),
                    chain: vec![make_lim("hp_eq", Some(vec!["Headphones (Meizu HiFi)"]))],
                },
            ],
            active_profile_id: Some("main".to_string()),
            fallback_profile_id: Some("main".to_string()),
            auto_switch_by_device: true,
        };

        // 1. On Speakers: gets main_global + spk_only
        let spk_chain = resolve_routing_for_device(&mut routing, Some("Speakers (Realtek)"));
        assert_eq!(spk_chain.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), vec!["main_global", "spk_only"]);
        assert_eq!(routing.active_profile_id.as_deref(), Some("main"));

        // 2. Switch to Headphones: immediately switches to "hp" profile (zero old spk_only or main_global)
        let hp_chain = resolve_routing_for_device(&mut routing, Some("  headphones   (meizu hifi) "));
        assert_eq!(hp_chain.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), vec!["hp_eq"]);
        assert_eq!(routing.active_profile_id.as_deref(), Some("hp"));
        assert_eq!(routing.fallback_profile_id.as_deref(), Some("main"));

        // 3. Switch to unknown HDMI monitor: restores "main" fallback, omits spk_only!
        let hdmi_chain = resolve_routing_for_device(&mut routing, Some("LG ULTRAGEAR (NVIDIA)"));
        assert_eq!(hdmi_chain.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(), vec!["main_global"]);
        assert_eq!(routing.active_profile_id.as_deref(), Some("main"));

        // 4. Master disabled yields empty chain cleanly
        routing.master_enabled = false;
        let off_chain = resolve_routing_for_device(&mut routing, Some("Speakers (Realtek)"));
        assert!(off_chain.is_empty());
    }

    #[test]
    fn test_dsp_chain_subbass_18db_anti_clipping() {
        let mut chain = DspChainProcessor::new(48000);
        let config = DspItemConfig {
            id: "sub18".to_string(),
            dsp_type: "equalizer_apo_param".to_string(),
            name: "Sub Boost".to_string(),
            category: "eq".to_string(),
            enabled: true,
            params: serde_json::json!({
                "preamp": 0.0,
                "bands": [
                    { "id": "b1", "enabled": true, "type": "LS", "freq": 20.0, "gain": 18.0, "q": 0.71 }
                ]
            }),
            target_devices: None,
        };
        chain.set_chain(vec![config], 48000);

        // 30 Hz @ -3 dBFS + 1 kHz @ -12 dBFS processed without an explicit Limiter module:
        // lookahead safety ceiling must prevent brutal rectangular hard-clipping!
        let mut samples = vec![0.0f32; 48000 * 2];
        for i in 0..48000 {
            let t = i as f32 / 48000.0;
            let s = 0.70 * (2.0 * std::f32::consts::PI * 30.0 * t).sin()
                + 0.25 * (2.0 * std::f32::consts::PI * 1000.0 * t).sin();
            samples[i * 2] = s;
            samples[i * 2 + 1] = s;
        }
        for chunk in samples.chunks_mut(2048) {
            chain.process_interleaved(chunk, 48000);
        }

        // Verify strictly bounded [-1.0, 1.0] and smooth envelope (safety_gain settled below 1.0)
        for &s in &samples {
            assert!(s >= -1.0 && s <= 1.0 && s.is_finite());
        }
        // Check mid-high transient smoothness: no consecutive flat-topped +/-1.0 runs
        let flat_ones = samples.windows(4).filter(|w| w.iter().all(|v| v.abs() > 0.9999)).count();
        assert_eq!(flat_ones, 0, "Expected smooth lookahead gain reduction instead of flat-top clipping");
    }

    #[test]
    fn test_converter_empty_chain_protects_overshoots_and_keeps_clean_bit_exact() {
        let mut chain = DspChainProcessor::new(48000);
        // Clean <= 1.0 stays bit-exact untouched
        let mut clean = vec![0.0f32, 0.5, -0.5, 1.0, -1.0, 0.25];
        let expected = clean.clone();
        chain.process_interleaved(&mut clean, 48000);
        assert_eq!(clean, expected);

        // Lossy/resampler/5.1 downmix overshoot > 1.0 with empty DSP chain still safely bounded
        let mut hot = vec![1.35f32, -1.35f32].repeat(64);
        chain.process_interleaved(&mut hot, 48000);
        for &s in &hot {
            assert!(s >= -1.0 && s <= 1.0 && s.is_finite());
        }
    }

    #[test]
    fn test_converter_protects_boost_after_user_limiter() {
        let mut chain = DspChainProcessor::new(48000);
        let lim = DspItemConfig {
            id: "lim".to_string(),
            dsp_type: "limiter_advanced".to_string(),
            name: "Limiter".to_string(),
            category: "dynamics".to_string(),
            enabled: true,
            params: serde_json::json!({ "thresholdDb": -1.0, "releaseMs": 50.0 }),
            target_devices: None,
        };
        let post_eq = DspItemConfig {
            id: "eq".to_string(),
            dsp_type: "equalizer_apo_param".to_string(),
            name: "Post EQ".to_string(),
            category: "eq".to_string(),
            enabled: true,
            params: serde_json::json!({
                "preamp": 12.0,
                "bands": []
            }),
            target_devices: None,
        };
        chain.set_chain(vec![lim, post_eq], 48000);

        let mut samples = vec![0.5f32; 2048 * 2];
        for i in 0..2048 {
            let v = 0.6 * (2.0 * std::f32::consts::PI * 440.0 * (i as f32) / 48000.0).sin();
            samples[i * 2] = v;
            samples[i * 2 + 1] = v;
        }
        chain.process_interleaved(&mut samples, 48000);
        for &s in &samples {
            assert!(s >= -1.0 && s <= 1.0 && s.is_finite());
        }
        let flat_ones = samples.windows(4).filter(|w| w.iter().all(|v| v.abs() > 0.9999)).count();
        assert_eq!(flat_ones, 0, "Expected smooth lookahead reduction even when boost follows limiter");
    }

    #[test]
    fn test_replaygain_routing_json_resampler_plus_replaygain_changes_level() {
        let routing_json = serde_json::json!({
            "masterEnabled": true,
            "rawChain": [
                {
                    "id": "resamp1",
                    "dspType": "resampler",
                    "name": "Resampler (SoX)",
                    "category": "resampler",
                    "enabled": true,
                    "params": { "sampleRate": 48000 }
                },
                {
                    "id": "rg1",
                    "dspType": "replaygain",
                    "name": "ReplayGain 2.0 (EBU R128)",
                    "category": "dynamics",
                    "enabled": true,
                    "params": {
                        "mode": "album",
                        "targetLufs": -18,
                        "preventClipping": true,
                        "preampDb": 0
                    }
                }
            ],
            "profiles": [],
            "activeProfileId": "profile_main",
            "fallbackProfileId": "profile_main",
            "autoSwitchByDevice": true
        });
        let mut routing: DspRoutingConfig =
            serde_json::from_value(routing_json).expect("TS DspRoutingConfig JSON must deserialize");
        let effective = resolve_routing_for_device(&mut routing, Some("Speakers"));

        let mut chain = DspChainProcessor::new(48000);
        chain.set_chain(effective, 48000);
        assert!(chain.has_active_replaygain());

        // Typical hot track (-10 LUFS track, -11 LUFS album)
        chain.set_track_loudness(Some(TrackLoudness {
            track_lufs: -10.0,
            album_lufs: Some(-11.0),
            peak: 0.99,
        }));

        let mut samples = vec![0.2f32; 512];
        chain.process_interleaved_float(&mut samples, 48000);
        // -18 - (-11) = -7 dB
        let expected_18 = 0.2f32 * 10.0f32.powf(-7.0 / 20.0);
        assert!(
            (samples[510] - expected_18).abs() < 1e-3,
            "expected -18 target -> {expected_18}, got {}",
            samples[510]
        );

        // Update targetLufs to -23 while keeping track_loudness cached inside processor
        let mut updated_chain = chain.raw_configs().to_vec();
        updated_chain[1].params["targetLufs"] = serde_json::json!(-23);
        chain.set_chain(updated_chain, 48000);
        assert!(chain.track_loudness().is_some());

        let mut samples23 = vec![0.2f32; 512];
        chain.process_interleaved_float(&mut samples23, 48000);
        // -23 - (-11) = -12 dB
        let expected_23 = 0.2f32 * 10.0f32.powf(-12.0 / 20.0);
        assert!(
            (samples23[510] - expected_23).abs() < 1e-3,
            "expected -23 target -> {expected_23}, got {}",
            samples23[510]
        );
    }
}
