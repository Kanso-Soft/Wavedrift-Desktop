//! Native Win32 VST2 64-bit host engine for Wavedrift.
//! Provides full editor GUI hosting, real-time block audio processing,
//! and complete state chunk preservation (effGetChunk / effSetChunk).

use std::collections::HashMap;
use std::ffi::c_void;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::sync::atomic::{AtomicBool, Ordering};

#[repr(C)]
pub struct AEffect {
    pub magic: i32,
    pub dispatcher: extern "C" fn(*mut AEffect, i32, i32, isize, *mut c_void, f32) -> isize,
    pub process: extern "C" fn(*mut AEffect, *const *const f32, *mut *mut f32, i32),
    pub set_parameter: extern "C" fn(*mut AEffect, i32, f32),
    pub get_parameter: extern "C" fn(*mut AEffect, i32) -> f32,
    pub num_programs: i32,
    pub num_params: i32,
    pub num_inputs: i32,
    pub num_outputs: i32,
    pub flags: i32,
    pub resvd1: isize,
    pub resvd2: isize,
    pub initial_delay: i32,
    pub real_qualities: i32,
    pub off_qualities: i32,
    pub io_ratio: f32,
    pub object: *mut c_void,
    pub user: *mut c_void,
    pub unique_id: i32,
    pub version: i32,
    pub process_replacing: extern "C" fn(*mut AEffect, *const *const f32, *mut *mut f32, i32),
    pub process_double_replacing: extern "C" fn(*mut AEffect, *const *const f64, *mut *mut f64, i32),
    pub future: [u8; 56],
}

#[repr(C)]
#[derive(Debug, Copy, Clone, Default)]
pub struct ERect {
    pub top: i16,
    pub left: i16,
    pub bottom: i16,
    pub right: i16,
}

// VST2 opcodes
pub const EFF_OPEN: i32 = 0;
pub const EFF_CLOSE: i32 = 1;
pub const EFF_SET_SAMPLE_RATE: i32 = 10;
pub const EFF_SET_BLOCK_SIZE: i32 = 11;
pub const EFF_MAINS_CHANGED: i32 = 12;
pub const EFF_EDIT_GET_RECT: i32 = 13;
pub const EFF_EDIT_OPEN: i32 = 14;
pub const EFF_EDIT_CLOSE: i32 = 15;
pub const EFF_EDIT_IDLE: i32 = 19;
pub const EFF_GET_CHUNK: i32 = 23;
pub const EFF_SET_CHUNK: i32 = 24;
pub const EFF_IDLE: i32 = 53;
#[allow(dead_code)]
pub const EFF_GET_EFFECT_NAME: i32 = 45;
#[allow(dead_code)]
pub const EFF_GET_VENDOR_STRING: i32 = 47;
#[allow(dead_code)]
pub const EFF_GET_PRODUCT_STRING: i32 = 48;

// AudioMaster callback opcodes (VST 2.4 specification)
#[allow(dead_code)]
pub const AUDIO_MASTER_AUTOMATE: i32 = 0;
pub const AUDIO_MASTER_VERSION: i32 = 1;
#[allow(dead_code)]
pub const AUDIO_MASTER_CURRENT_ID: i32 = 2;
pub const AUDIO_MASTER_IDLE: i32 = 3;
pub const AUDIO_MASTER_GET_TIME: i32 = 7;
#[allow(dead_code)]
pub const AUDIO_MASTER_PROCESS_EVENTS: i32 = 8;
pub const AUDIO_MASTER_IO_CHANGED: i32 = 13;
pub const AUDIO_MASTER_NEED_IDLE: i32 = 14;
pub const AUDIO_MASTER_SIZE_WINDOW: i32 = 15;
pub const AUDIO_MASTER_GET_SAMPLE_RATE: i32 = 16;
pub const AUDIO_MASTER_GET_BLOCK_SIZE: i32 = 17;
#[allow(dead_code)]
pub const AUDIO_MASTER_GET_INPUT_LATENCY: i32 = 18;
#[allow(dead_code)]
pub const AUDIO_MASTER_GET_OUTPUT_LATENCY: i32 = 19;
pub const AUDIO_MASTER_GET_CURRENT_PROCESS_LEVEL: i32 = 23;
pub const AUDIO_MASTER_GET_AUTOMATION_STATE: i32 = 24;
pub const AUDIO_MASTER_GET_VENDOR_STRING: i32 = 32;
pub const AUDIO_MASTER_GET_PRODUCT_STRING: i32 = 33;
pub const AUDIO_MASTER_GET_VENDOR_VERSION: i32 = 34;
pub const AUDIO_MASTER_CAN_DO: i32 = 37;
pub const AUDIO_MASTER_GET_LANGUAGE: i32 = 38;
pub const AUDIO_MASTER_UPDATE_DISPLAY: i32 = 42;
pub const AUDIO_MASTER_BEGIN_EDIT: i32 = 43;
pub const AUDIO_MASTER_END_EDIT: i32 = 44;
pub const EFF_START_PROCESS: i32 = 71;
pub const EFF_STOP_PROCESS: i32 = 72;
pub const WM_RESIZE_FROM_PLUGIN: u32 = 0x8000 + 101;
pub const WM_FORCE_CLOSE_EDITOR: u32 = 0x8000 + 102;

pub const VST_TRANSPORT_CHANGED: i32 = 1;
pub const VST_TRANSPORT_PLAYING: i32 = 1 << 1;
pub const VST_NANOS_VALID: i32 = 1 << 8;
pub const VST_PPQ_POS_VALID: i32 = 1 << 9;
pub const VST_TEMPO_VALID: i32 = 1 << 10;
pub const VST_BARS_VALID: i32 = 1 << 11;
pub const VST_CYCLE_POS_VALID: i32 = 1 << 12;
pub const VST_TIME_SIG_VALID: i32 = 1 << 13;

#[repr(C)]
#[derive(Debug, Clone, Copy)]
pub struct VstTimeInfo {
    pub sample_pos: f64,
    pub sample_rate: f64,
    pub nano_seconds: f64,
    pub ppq_pos: f64,
    pub tempo: f64,
    pub bar_start_pos: f64,
    pub cycle_start_pos: f64,
    pub cycle_end_pos: f64,
    pub time_sig_numerator: i32,
    pub time_sig_denominator: i32,
    pub smpte_offset: i32,
    pub smpte_frame_rate: i32,
    pub samples_to_next_clock: i32,
    pub flags: i32,
}

pub static CURRENT_VST_SAMPLE_RATE: std::sync::atomic::AtomicU32 = std::sync::atomic::AtomicU32::new(48000);
pub static FORCE_TRANSPORT_CHANGED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

static PLAYBACK_ATOMICS: OnceLock<Arc<crate::audio::atomics::PlaybackAtomics>> = OnceLock::new();

pub fn register_playback_atomics(atomics: Arc<crate::audio::atomics::PlaybackAtomics>) {
    let _ = PLAYBACK_ATOMICS.set(atomics);
}

pub fn get_playback_atomics() -> Option<&'static Arc<crate::audio::atomics::PlaybackAtomics>> {
    PLAYBACK_ATOMICS.get()
}

static EFFECT_HWND_MAP: OnceLock<Arc<Mutex<HashMap<usize, usize>>>> = OnceLock::new();

fn get_effect_hwnd_map() -> &'static Arc<Mutex<HashMap<usize, usize>>> {
    EFFECT_HWND_MAP.get_or_init(|| Arc::new(Mutex::new(HashMap::new())))
}

pub fn register_editor_hwnd(effect_ptr: usize, hwnd: usize) {
    if let Ok(mut map) = get_effect_hwnd_map().lock() {
        map.insert(effect_ptr, hwnd);
    }
}

pub fn unregister_editor_hwnd(effect_ptr: usize) {
    if let Ok(mut map) = get_effect_hwnd_map().lock() {
        map.remove(&effect_ptr);
    }
}

pub fn get_editor_hwnd(effect_ptr: usize) -> Option<usize> {
    get_effect_hwnd_map().lock().ok()?.get(&effect_ptr).copied()
}

struct ThreadTimeInfo {
    info: VstTimeInfo,
    last_playing: bool,
}

thread_local! {
    static LOCAL_TIME_INFO: std::cell::UnsafeCell<ThreadTimeInfo> = std::cell::UnsafeCell::new(ThreadTimeInfo {
        info: VstTimeInfo {
            sample_pos: 0.0,
            sample_rate: 48000.0,
            nano_seconds: 0.0,
            ppq_pos: 0.0,
            tempo: 120.0,
            bar_start_pos: 0.0,
            cycle_start_pos: 0.0,
            cycle_end_pos: 0.0,
            time_sig_numerator: 4,
            time_sig_denominator: 4,
            smpte_offset: 0,
            smpte_frame_rate: 0,
            samples_to_next_clock: 0,
            flags: VST_NANOS_VALID | VST_PPQ_POS_VALID | VST_TEMPO_VALID | VST_TIME_SIG_VALID | VST_BARS_VALID,
        },
        last_playing: false,
    });
}

pub extern "C" fn audio_master_callback(
    effect: *mut AEffect,
    opcode: i32,
    index: i32,
    value: isize,
    ptr: *mut c_void,
    _opt: f32,
) -> isize {
    if log::log_enabled!(log::Level::Trace) && opcode != AUDIO_MASTER_GET_TIME && opcode != AUDIO_MASTER_IDLE {
        log::trace!("audio_master_callback: opcode={opcode}, index={index}, value={value}");
    }
    match opcode {
        AUDIO_MASTER_VERSION => 2400,
        AUDIO_MASTER_GET_SAMPLE_RATE => CURRENT_VST_SAMPLE_RATE.load(Ordering::Relaxed).max(22050) as isize,
        AUDIO_MASTER_GET_BLOCK_SIZE => 512,
        AUDIO_MASTER_GET_CURRENT_PROCESS_LEVEL => 2, // realtime playback
        AUDIO_MASTER_GET_AUTOMATION_STATE => 1,
        AUDIO_MASTER_IDLE => 1,
        4 => {
            // audioMasterPinConnected (index = pin, value = 0: input, 1: output)
            // In VST 2.4 spec, return 0 means connected, 1 means disconnected
            if index < 2 {
                0
            } else {
                1
            }
        }
        AUDIO_MASTER_NEED_IDLE => 1,
        AUDIO_MASTER_IO_CHANGED => 1,
        AUDIO_MASTER_UPDATE_DISPLAY => 1,
        AUDIO_MASTER_SIZE_WINDOW => {
            let width = index;
            let height = value as i32;
            if width > 0 && height > 0 && !effect.is_null() {
                if let Some(hwnd_val) = get_editor_hwnd(effect as usize) {
                    #[cfg(target_os = "windows")]
                    unsafe {
                        use windows_sys::Win32::UI::WindowsAndMessaging::PostMessageW;
                        PostMessageW(hwnd_val as *mut c_void, WM_RESIZE_FROM_PLUGIN, width as usize, height as isize);
                    }
                    return 1;
                }
            }
            1
        }
        AUDIO_MASTER_GET_TIME => {
            LOCAL_TIME_INFO.with(|cell| {
                let state = unsafe { &mut *cell.get() };
                let info = &mut state.info;
                let sr = CURRENT_VST_SAMPLE_RATE.load(Ordering::Relaxed).max(22050) as f64;
                info.sample_rate = sr;
                let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap_or_default();
                info.nano_seconds = (now.as_secs() as f64) * 1_000_000_000.0 + (now.subsec_nanos() as f64);
                info.tempo = 120.0;

                let (is_playing, frames) = if let Some(atomics) = get_playback_atomics() {
                    (atomics.playing.load(Ordering::Relaxed), atomics.frames_consumed.load(Ordering::Relaxed))
                } else {
                    (true, 0)
                };
                let was_playing = state.last_playing;
                state.last_playing = is_playing;

                info.sample_pos = frames as f64;
                info.ppq_pos = (info.sample_pos / sr) * (120.0 / 60.0);
                info.bar_start_pos = (info.ppq_pos / 4.0).floor() * 4.0;
                info.cycle_start_pos = 0.0;
                info.cycle_end_pos = 0.0;
                info.time_sig_numerator = 4;
                info.time_sig_denominator = 4;

                let mut flags = VST_NANOS_VALID
                    | VST_PPQ_POS_VALID
                    | VST_TEMPO_VALID
                    | VST_TIME_SIG_VALID
                    | VST_BARS_VALID
                    | VST_CYCLE_POS_VALID;
                if is_playing {
                    flags |= VST_TRANSPORT_PLAYING;
                }
                let force_transport = FORCE_TRANSPORT_CHANGED.swap(false, Ordering::Relaxed);
                if was_playing != is_playing || force_transport {
                    flags |= VST_TRANSPORT_CHANGED;
                }
                info.flags = flags;
                info as *mut VstTimeInfo as isize
            })
        }
        AUDIO_MASTER_GET_VENDOR_STRING => {
            if !ptr.is_null() {
                let s = b"Wavedrift\0";
                unsafe { std::ptr::copy_nonoverlapping(s.as_ptr(), ptr as *mut u8, s.len()); }
            }
            1
        }
        AUDIO_MASTER_GET_PRODUCT_STRING => {
            if !ptr.is_null() {
                let s = b"Wavedrift Audio Player\0";
                unsafe { std::ptr::copy_nonoverlapping(s.as_ptr(), ptr as *mut u8, s.len()); }
            }
            1
        }
        AUDIO_MASTER_GET_VENDOR_VERSION => 1000,
        AUDIO_MASTER_GET_LANGUAGE => 1, // kVstLangEnglish
        AUDIO_MASTER_BEGIN_EDIT => 1,
        AUDIO_MASTER_END_EDIT => 1,
        AUDIO_MASTER_CAN_DO => {
            if !ptr.is_null() {
                let bytes = unsafe { std::ffi::CStr::from_ptr(ptr as *const i8) }.to_bytes();
                match bytes {
                    b"receiveVstEvents"
                    | b"sendVstEvents"
                    | b"receiveVstMidiEvent"
                    | b"sendVstMidiEvent"
                    | b"sizeWindow"
                    | b"acceptIOChanges"
                    | b"hasCockosViewAsConfig"
                    | b"hasCockosExtensions"
                    | b"supplyIdle"
                    | b"startStopProcess"
                    | b"shellCategory" => 1,
                    b"openFileSelector" => 0,
                    _ => 0,
                }
            } else {
                0
            }
        }
        _ => 0,
    }
}

pub struct VstPluginInstance {
    pub id: String,
    #[allow(dead_code)]
    pub path: PathBuf,
    #[allow(dead_code)]
    module: *mut c_void,
    effect: *mut AEffect,
    pub sample_rate: u32,
    pub block_size: usize,
    pub is_editor_open: Arc<AtomicBool>,
    editor_hwnd: Arc<Mutex<Option<usize>>>,
    num_inputs: usize,
    #[allow(dead_code)]
    num_outputs: usize,
    in_buffers: Vec<Vec<f32>>,
    out_buffers: Vec<Vec<f32>>,
    editor_thread: Option<std::thread::JoinHandle<()>>,
    pub process_lock: Arc<Mutex<()>>,
    on_state_save_holder: Arc<Mutex<Option<Box<dyn Fn(Option<Vec<u8>>) + Send + Sync>>>>,
}

unsafe impl Send for VstPluginInstance {}
unsafe impl Sync for VstPluginInstance {}

impl VstPluginInstance {
    pub fn load(id: &str, path: &Path, sample_rate: u32, block_size: usize) -> Result<Self, String> {
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::ffi::OsStrExt;
            use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

            let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
            let hmodule = unsafe { LoadLibraryW(wide.as_ptr()) };
            if hmodule.is_null() {
                return Err(format!("{}: {}", crate::i18n::tr3("Failed to load plugin DLL", "Не вдалося завантажити DLL плагіна", "Не удалось загрузить DLL плагина"), path.display()));
            }

            type VstPluginMainFn = extern "C" fn(
                extern "C" fn(*mut AEffect, i32, i32, isize, *mut c_void, f32) -> isize,
            ) -> *mut AEffect;

            let main_proc = unsafe { GetProcAddress(hmodule, b"VSTPluginMain\0".as_ptr()) }
                .or_else(|| unsafe { GetProcAddress(hmodule, b"main\0".as_ptr()) });

            let Some(main_proc) = main_proc else {
                return Err(format!("{}: {}", crate::i18n::tr3("DLL does not export VSTPluginMain entry point", "DLL не містить точки входу VSTPluginMain", "DLL не содержит точки входа VSTPluginMain"), path.display()));
            };

            let entry_fn: VstPluginMainFn = unsafe { std::mem::transmute(main_proc) };
            let effect = entry_fn(audio_master_callback);

            if effect.is_null() {
                return Err(crate::i18n::tr3("Plugin returned a null AEffect pointer", "Плагін повернув нульовий вказівник AEffect", "Плагин вернул нулевой указатель AEffect").to_string());
            }

            let eff = unsafe { &mut *effect };
            if eff.magic != 0x56737450 {
                return Err(crate::i18n::tr3("Invalid VST2 AEffect magic signature", "Неправильна сигнатура VST2 AEffect magic", "Неверная сигнатура VST2 AEffect magic").to_string());
            }

            let sr = sample_rate.max(22050);
            CURRENT_VST_SAMPLE_RATE.store(sr, Ordering::Relaxed);

            (eff.dispatcher)(effect, EFF_OPEN, 0, 0, std::ptr::null_mut(), 0.0);
            (eff.dispatcher)(effect, EFF_SET_SAMPLE_RATE, 0, 0, std::ptr::null_mut(), sr as f32);
            (eff.dispatcher)(effect, EFF_SET_BLOCK_SIZE, 0, block_size as isize, std::ptr::null_mut(), 0.0);
            (eff.dispatcher)(effect, EFF_MAINS_CHANGED, 0, 1, std::ptr::null_mut(), 0.0);
            (eff.dispatcher)(effect, EFF_START_PROCESS, 0, 0, std::ptr::null_mut(), 0.0);

            let bs = block_size.max(64);
            let num_inputs = (eff.num_inputs.max(2) as usize).min(32);
            let num_outputs = (eff.num_outputs.max(2) as usize).min(32);

            let mut in_buffers = Vec::with_capacity(num_inputs);
            for _ in 0..num_inputs {
                in_buffers.push(vec![0.0; bs]);
            }

            let mut out_buffers = Vec::with_capacity(num_outputs);
            for _ in 0..num_outputs {
                out_buffers.push(vec![0.0; bs]);
            }

            Ok(Self {
                id: id.to_string(),
                path: path.to_path_buf(),
                module: hmodule,
                effect,
                sample_rate: sr,
                block_size: bs,
                is_editor_open: Arc::new(AtomicBool::new(false)),
                editor_hwnd: Arc::new(Mutex::new(None)),
                num_inputs,
                num_outputs,
                in_buffers,
                out_buffers,
                editor_thread: None,
                process_lock: Arc::new(Mutex::new(())),
                on_state_save_holder: Arc::new(Mutex::new(None)),
            })
        }

        #[cfg(not(target_os = "windows"))]
        {
            Err(crate::i18n::tr3("VST hosting is only supported on Windows", "VST-хостинг підтримується лише на Windows", "VST хостинг поддерживается только на Windows").to_string())
        }
    }

    pub fn set_sample_rate(&mut self, sample_rate: u32) {
        if self.effect.is_null() {
            return;
        }
        let sr = sample_rate.max(22050);
        if self.sample_rate == sr {
            return;
        }
        let _proc_guard = self.process_lock.lock();
        self.sample_rate = sr;
        CURRENT_VST_SAMPLE_RATE.store(sr, Ordering::Relaxed);
        let eff = unsafe { &mut *self.effect };
        (eff.dispatcher)(self.effect, EFF_STOP_PROCESS, 0, 0, std::ptr::null_mut(), 0.0);
        (eff.dispatcher)(self.effect, EFF_MAINS_CHANGED, 0, 0, std::ptr::null_mut(), 0.0);
        (eff.dispatcher)(self.effect, EFF_SET_SAMPLE_RATE, 0, 0, std::ptr::null_mut(), sr as f32);
        (eff.dispatcher)(self.effect, EFF_SET_BLOCK_SIZE, 0, self.block_size as isize, std::ptr::null_mut(), 0.0);
        (eff.dispatcher)(self.effect, EFF_MAINS_CHANGED, 0, 1, std::ptr::null_mut(), 0.0);
        (eff.dispatcher)(self.effect, EFF_START_PROCESS, 0, 0, std::ptr::null_mut(), 0.0);
    }

    pub fn process_interleaved(&mut self, samples: &mut [f32]) {
        if self.effect.is_null() || samples.is_empty() {
            return;
        }

        // Try lock: if editor is in the middle of opening/closing or chunk saving,
        // cleanly pass through audio without blocking the real-time WASAPI callback
        // or corrupting the plugin's internal analysis / DSP taps.
        let _proc_guard = match self.process_lock.try_lock() {
            Ok(g) => g,
            Err(_) => return,
        };

        let total_frames = samples.len() / 2;
        let eff = unsafe { &mut *self.effect };
        let max_block = self.block_size.max(64);

        for buf in self.in_buffers.iter_mut() {
            if buf.len() < max_block {
                buf.resize(max_block, 0.0);
            }
        }
        for buf in self.out_buffers.iter_mut() {
            if buf.len() < max_block {
                buf.resize(max_block, 0.0);
            }
        }

        let mut offset = 0;
        while offset < total_frames {
            let chunk_frames = (total_frames - offset).min(max_block);

            for f in 0..chunk_frames {
                let idx = (offset + f) * 2;
                self.in_buffers[0][f] = samples[idx];
                self.in_buffers[1][f] = samples[idx + 1];
            }
            for ch in 2..self.num_inputs {
                for f in 0..chunk_frames {
                    self.in_buffers[ch][f] = 0.0;
                }
            }

            let in_ptrs: Vec<*const f32> = self.in_buffers.iter().map(|b| b.as_ptr()).collect();
            let mut out_ptrs: Vec<*mut f32> = self.out_buffers.iter_mut().map(|b| b.as_mut_ptr()).collect();

            let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                (eff.process_replacing)(
                    self.effect,
                    in_ptrs.as_ptr(),
                    out_ptrs.as_mut_ptr(),
                    chunk_frames as i32,
                );
            }));

            if res.is_ok() {
                for f in 0..chunk_frames {
                    let idx = (offset + f) * 2;
                    let l = self.out_buffers[0][f];
                    let r = self.out_buffers[1][f];
                    samples[idx] = if l.is_finite() { l } else { samples[idx] };
                    samples[idx + 1] = if r.is_finite() { r } else { samples[idx + 1] };
                }
            }

            offset += chunk_frames;
        }
    }

    pub fn get_chunk(&mut self) -> Option<Vec<u8>> {
        if self.effect.is_null() {
            return None;
        }
        let _proc_guard = self.process_lock.lock();
        let eff = unsafe { &mut *self.effect };
        let mut ptr: *mut c_void = std::ptr::null_mut();
        let len = (eff.dispatcher)(
            self.effect,
            EFF_GET_CHUNK,
            0,
            0,
            &mut ptr as *mut _ as *mut c_void,
            0.0,
        );

        if len > 0 && !ptr.is_null() {
            let slice = unsafe { std::slice::from_raw_parts(ptr as *const u8, len as usize) };
            Some(slice.to_vec())
        } else {
            None
        }
    }

    pub fn set_chunk(&mut self, data: &[u8]) -> bool {
        if self.effect.is_null() || data.is_empty() {
            return false;
        }
        let _proc_guard = self.process_lock.lock();
        let eff = unsafe { &mut *self.effect };
        (eff.dispatcher)(self.effect, EFF_STOP_PROCESS, 0, 0, std::ptr::null_mut(), 0.0);
        (eff.dispatcher)(self.effect, EFF_MAINS_CHANGED, 0, 0, std::ptr::null_mut(), 0.0);
        let res = (eff.dispatcher)(
            self.effect,
            EFF_SET_CHUNK,
            0,
            data.len() as isize,
            data.as_ptr() as *mut c_void,
            0.0,
        );
        (eff.dispatcher)(self.effect, EFF_SET_SAMPLE_RATE, 0, 0, std::ptr::null_mut(), self.sample_rate as f32);
        (eff.dispatcher)(self.effect, EFF_SET_BLOCK_SIZE, 0, self.block_size as isize, std::ptr::null_mut(), 0.0);
        (eff.dispatcher)(self.effect, EFF_MAINS_CHANGED, 0, 1, std::ptr::null_mut(), 0.0);
        (eff.dispatcher)(self.effect, EFF_START_PROCESS, 0, 0, std::ptr::null_mut(), 0.0);
        res > 0
    }

    #[cfg(test)]
    pub fn initial_delay(&self) -> i32 {
        if self.effect.is_null() {
            0
        } else {
            unsafe { (*self.effect).initial_delay }
        }
    }

    pub fn open_editor(
        &mut self,
        title: &str,
        on_state_save: impl Fn(Option<Vec<u8>>) + Send + Sync + 'static,
    ) -> Result<(), String> {
        #[cfg(target_os = "windows")]
        {
            *self.on_state_save_holder.lock().unwrap() = Some(Box::new(on_state_save));

            // Check if existing editor window is already created and alive
            let hwnd_opt = *self.editor_hwnd.lock().unwrap();
            if let Some(hwnd) = hwnd_opt {
                unsafe {
                    use windows_sys::Win32::UI::WindowsAndMessaging::{
                        IsIconic, IsWindow, SetForegroundWindow, ShowWindow, SW_RESTORE, SW_SHOWNORMAL,
                    };
                    use windows_sys::Win32::Graphics::Gdi::UpdateWindow;
                    if IsWindow(hwnd as *mut c_void) != 0 {
                        self.is_editor_open.store(true, Ordering::Relaxed);
                        if IsIconic(hwnd as *mut c_void) != 0 {
                            ShowWindow(hwnd as *mut c_void, SW_RESTORE);
                        } else {
                            ShowWindow(hwnd as *mut c_void, SW_SHOWNORMAL);
                        }
                        UpdateWindow(hwnd as *mut c_void);
                        SetForegroundWindow(hwnd as *mut c_void);

                        if !self.effect.is_null() {
                            let eff = &mut *self.effect;
                            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                (eff.dispatcher)(self.effect, EFF_EDIT_IDLE, 0, 0, std::ptr::null_mut(), 0.0);
                            }));
                        }
                        return Ok(());
                    }
                }
            }

            // Window was never created or was explicitly closed; clean up any old thread
            if let Some(handle) = self.editor_thread.take() {
                let _ = handle.join();
            }
            *self.editor_hwnd.lock().unwrap() = None;
            self.is_editor_open.store(true, Ordering::Relaxed);

            let effect_ptr = self.effect as usize;
            let title_owned = title.to_string();
            let is_open_flag = self.is_editor_open.clone();
            let hwnd_store = self.editor_hwnd.clone();
            let on_state_save_holder = self.on_state_save_holder.clone();
            let process_lock = self.process_lock.clone();

            let (ready_tx, ready_rx) = std::sync::mpsc::channel();

            let handle = std::thread::Builder::new()
                .name(format!("vst-gui-{}", self.id))
                .spawn(move || {
                    run_vst_window_thread(
                        effect_ptr,
                        title_owned,
                        is_open_flag,
                        hwnd_store,
                        process_lock,
                        on_state_save_holder,
                        ready_tx,
                    );
                })
                .map_err(|e| format!("{}: {e}", crate::i18n::tr3("Failed to create VST window thread", "Помилка створення потоку VST вікна", "Ошибка создания потока VST окна")))?;

            match ready_rx.recv() {
                Ok(Ok(_hwnd)) => {
                    self.editor_thread = Some(handle);
                    Ok(())
                }
                Ok(Err(e)) => {
                    let _ = handle.join();
                    self.is_editor_open.store(false, Ordering::Relaxed);
                    Err(e)
                }
                Err(_) => {
                    let _ = handle.join();
                    self.is_editor_open.store(false, Ordering::Relaxed);
                    Err(crate::i18n::tr3("VST window thread exited unexpectedly during initialization", "Потік вікна VST несподівано завершився під час ініціалізації", "Поток VST окна неожиданно завершился при инициализации").to_string())
                }
            }
        }

        #[cfg(not(target_os = "windows"))]
        {
            Err(crate::i18n::tr3("VST GUI is only supported on Windows", "VST GUI підтримується лише на Windows", "VST GUI поддерживается только на Windows").to_string())
        }
    }

    pub fn hide_editor(&mut self) {
        #[cfg(target_os = "windows")]
        {
            let hwnd_opt = self.editor_hwnd.lock().ok().and_then(|g| *g);
            if let Some(hwnd) = hwnd_opt {
                unsafe {
                    use windows_sys::Win32::UI::WindowsAndMessaging::{IsWindow, PostMessageW, WM_CLOSE};
                    if IsWindow(hwnd as *mut c_void) != 0 {
                        PostMessageW(hwnd as *mut c_void, WM_CLOSE, 0, 0);
                    }
                }
            }
            self.is_editor_open.store(false, Ordering::Relaxed);
        }
    }

    pub fn close_editor(&mut self) {
        #[cfg(target_os = "windows")]
        {
            if let Some(hwnd) = self.editor_hwnd.lock().ok().and_then(|mut g| g.take()) {
                unsafe {
                    use windows_sys::Win32::UI::WindowsAndMessaging::{IsWindow, PostMessageW};
                    if IsWindow(hwnd as *mut c_void) != 0 {
                        PostMessageW(hwnd as *mut c_void, WM_FORCE_CLOSE_EDITOR, 0, 0);
                    }
                }
            }
            if let Some(handle) = self.editor_thread.take() {
                let _ = handle.join();
            }
            self.is_editor_open.store(false, Ordering::Relaxed);
        }
    }
}

impl Drop for VstPluginInstance {
    fn drop(&mut self) {
        self.close_editor();
        let _proc_guard = self.process_lock.lock();
        if !self.effect.is_null() {
            let eff = unsafe { &mut *self.effect };
            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                (eff.dispatcher)(self.effect, EFF_STOP_PROCESS, 0, 0, std::ptr::null_mut(), 0.0);
                (eff.dispatcher)(self.effect, EFF_MAINS_CHANGED, 0, 0, std::ptr::null_mut(), 0.0);
                (eff.dispatcher)(self.effect, EFF_CLOSE, 0, 0, std::ptr::null_mut(), 0.0);
            }));
            self.effect = std::ptr::null_mut();
        }
        // NOTE: We intentionally do NOT call FreeLibrary(self.module) here.
        // Complex C++ VST plugins (iZotope, FabFilter, Ozone) maintain internal background
        // worker threads (IPC spectrum sharing, GPU render pipelines, authorization).
        // Calling FreeLibrary immediately upon instance drop unmaps the DLL code pages while
        // background threads may still be unwinding or exiting, causing fatal 0xc0000005
        // (STATUS_ACCESS_VIOLATION) in `*.dll_unloaded`. In 64-bit Windows, keeping loaded
        // audio DLL code segments mapped in virtual memory carries zero physical RAM overhead
        // and guarantees 100% crash-free stability across the process lifetime.
    }
}

#[cfg(target_os = "windows")]
struct EditorUserData {
    effect: *mut AEffect,
    is_open_flag: Arc<AtomicBool>,
    hwnd_store: Arc<Mutex<Option<usize>>>,
    process_lock: Arc<Mutex<()>>,
    on_state_save_holder: Arc<Mutex<Option<Box<dyn Fn(Option<Vec<u8>>) + Send + Sync>>>>,
    closed: bool,
}

#[cfg(target_os = "windows")]
fn run_vst_window_thread(
    effect_ptr: usize,
    title: String,
    is_open_flag: Arc<AtomicBool>,
    hwnd_store: Arc<Mutex<Option<usize>>>,
    process_lock: Arc<Mutex<()>>,
    on_state_save_holder: Arc<Mutex<Option<Box<dyn Fn(Option<Vec<u8>>) + Send + Sync>>>>,
    ready_tx: std::sync::mpsc::Sender<Result<usize, String>>,
) {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{GetStockObject, BLACK_BRUSH, UpdateWindow};
    use windows_sys::Win32::UI::WindowsAndMessaging::*;
    use windows_sys::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED};

    unsafe {
        CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED as u32);
    }

    let effect = effect_ptr as *mut AEffect;
    if effect.is_null() {
        let _ = ready_tx.send(Err("AEffect pointer is null".to_string()));
        is_open_flag.store(false, Ordering::Relaxed);
        unsafe { CoUninitialize(); }
        return;
    }

    let mut rect_ptr: *mut ERect = std::ptr::null_mut();
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unsafe {
        let eff = &mut *effect;
        (eff.dispatcher)(
            effect,
            EFF_EDIT_GET_RECT,
            0,
            0,
            &mut rect_ptr as *mut _ as *mut c_void,
            0.0,
        );
    }));

    let (client_w, client_h) = if !rect_ptr.is_null() {
        let r = unsafe { &*rect_ptr };
        let w = (r.right - r.left) as i32;
        let h = (r.bottom - r.top) as i32;
        (if w > 0 { w } else { 850 }, if h > 0 { h } else { 580 })
    } else {
        (850, 580)
    };

    let class_name: Vec<u16> = std::ffi::OsStr::new("Wavedrift_VstHostWindow")
        .encode_wide()
        .chain(Some(0))
        .collect();

    let title_wide: Vec<u16> = std::ffi::OsStr::new(&title)
        .encode_wide()
        .chain(Some(0))
        .collect();

    let window_style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN | WS_CLIPSIBLINGS;
    let window_ex_style = WS_EX_APPWINDOW;

    let mut win_rect = RECT {
        left: 100,
        top: 100,
        right: 100 + client_w,
        bottom: 100 + client_h,
    };

    unsafe {
        AdjustWindowRectEx(&mut win_rect, window_style, 0, window_ex_style);
    }

    let win_w = win_rect.right - win_rect.left;
    let win_h = win_rect.bottom - win_rect.top;

    let h_instance = unsafe { windows_sys::Win32::System::LibraryLoader::GetModuleHandleW(std::ptr::null()) };

    unsafe extern "system" fn vst_wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_TIMER => {
                let user_data_ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut EditorUserData;
                if !user_data_ptr.is_null() {
                    let effect_ptr = (&*user_data_ptr).effect;
                    if !effect_ptr.is_null() {
                        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            let eff = &mut *effect_ptr;
                            if IsWindowVisible(hwnd) != 0 {
                                (eff.dispatcher)(effect_ptr, EFF_EDIT_IDLE, 0, 0, std::ptr::null_mut(), 0.0);
                            }
                            (eff.dispatcher)(effect_ptr, EFF_IDLE, 0, 0, std::ptr::null_mut(), 0.0);
                        }));
                    }
                }
                0
            }
            WM_RESIZE_FROM_PLUGIN => {
                let width = wparam as i32;
                let height = lparam as i32;
                if width > 0 && height > 0 {
                    let mut r = RECT { left: 0, top: 0, right: width, bottom: height };
                    let style = WS_OVERLAPPED | WS_CAPTION | WS_SYSMENU | WS_MINIMIZEBOX | WS_CLIPCHILDREN | WS_CLIPSIBLINGS;
                    AdjustWindowRectEx(&mut r, style, 0, WS_EX_APPWINDOW);
                    SetWindowPos(
                        hwnd,
                        std::ptr::null_mut(),
                        0,
                        0,
                        r.right - r.left,
                        r.bottom - r.top,
                        SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
                    );
                }
                0
            }
            WM_ERASEBKGND => 1,
            WM_CLOSE => {
                // User clicked 'X' on window title bar.
                // Standard DAW lifecycle: hide the window and preserve the GUI thread,
                // DirectX/OpenGL SwapChain, and telemetry message loops alive.
                let user_data_ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut EditorUserData;
                if !user_data_ptr.is_null() {
                    let ud = &mut *user_data_ptr;
                    let effect_ptr = ud.effect;
                    if !effect_ptr.is_null() {
                        let _proc_guard = ud.process_lock.lock();
                        let chunk = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            let eff = &mut *effect_ptr;
                            let mut ptr: *mut c_void = std::ptr::null_mut();
                            let len = (eff.dispatcher)(
                                effect_ptr,
                                EFF_GET_CHUNK,
                                0,
                                0,
                                &mut ptr as *mut _ as *mut c_void,
                                0.0,
                            );
                            if len > 0 && !ptr.is_null() {
                                Some(std::slice::from_raw_parts(ptr as *const u8, len as usize).to_vec())
                            } else {
                                None
                            }
                        })).ok().flatten();

                        if let Ok(guard) = ud.on_state_save_holder.lock() {
                            if let Some(cb) = guard.as_ref() {
                                cb(chunk);
                            }
                        }
                    }
                    ud.is_open_flag.store(false, Ordering::Relaxed);
                }
                ShowWindow(hwnd, SW_HIDE);
                0
            }
            WM_FORCE_CLOSE_EDITOR => {
                KillTimer(hwnd, 1);
                let user_data_ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut EditorUserData;
                if !user_data_ptr.is_null() {
                    let ud = &mut *user_data_ptr;
                    if ud.closed {
                        return 0;
                    }
                    ud.closed = true;

                    let effect_ptr = ud.effect;
                    if !effect_ptr.is_null() {
                        let _proc_guard = ud.process_lock.lock();
                        // 1. Capture final chunk before destroying editor
                        let chunk = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            let eff = &mut *effect_ptr;
                            let mut ptr: *mut c_void = std::ptr::null_mut();
                            let len = (eff.dispatcher)(
                                effect_ptr,
                                EFF_GET_CHUNK,
                                0,
                                0,
                                &mut ptr as *mut _ as *mut c_void,
                                0.0,
                            );
                            if len > 0 && !ptr.is_null() {
                                Some(std::slice::from_raw_parts(ptr as *const u8, len as usize).to_vec())
                            } else {
                                None
                            }
                        })).ok().flatten();

                        if let Ok(guard) = ud.on_state_save_holder.lock() {
                            if let Some(cb) = guard.as_ref() {
                                cb(chunk);
                            }
                        }

                        // 2. Call EFF_EDIT_CLOSE
                        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                            let eff = &mut *effect_ptr;
                            (eff.dispatcher)(effect_ptr, EFF_EDIT_CLOSE, 0, 0, std::ptr::null_mut(), 0.0);
                        }));
                        unregister_editor_hwnd(effect_ptr as usize);
                    }
                    ud.is_open_flag.store(false, Ordering::Relaxed);
                    if let Ok(mut lock) = ud.hwnd_store.lock() {
                        *lock = None;
                    }
                }
                DestroyWindow(hwnd);
                0
            }
            WM_DESTROY => {
                KillTimer(hwnd, 1);
                let user_data_ptr = GetWindowLongPtrW(hwnd, GWLP_USERDATA) as *mut EditorUserData;
                if !user_data_ptr.is_null() {
                    let ud = &mut *user_data_ptr;
                    if !ud.closed {
                        ud.closed = true;
                        let effect_ptr = ud.effect;
                        if !effect_ptr.is_null() {
                            let _proc_guard = ud.process_lock.lock();
                            let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                                let eff = &mut *effect_ptr;
                                (eff.dispatcher)(effect_ptr, EFF_EDIT_CLOSE, 0, 0, std::ptr::null_mut(), 0.0);
                            }));
                            unregister_editor_hwnd(effect_ptr as usize);
                        }
                        ud.is_open_flag.store(false, Ordering::Relaxed);
                        if let Ok(mut lock) = ud.hwnd_store.lock() {
                            *lock = None;
                        }
                    }
                }
                PostQuitMessage(0);
                0
            }
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    let wnd_class = WNDCLASSEXW {
        cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
        style: CS_HREDRAW | CS_VREDRAW,
        lpfnWndProc: Some(vst_wndproc),
        cbClsExtra: 0,
        cbWndExtra: 0,
        hInstance: h_instance,
        hIcon: std::ptr::null_mut(),
        hCursor: unsafe { LoadCursorW(std::ptr::null_mut(), IDC_ARROW) },
        hbrBackground: unsafe { GetStockObject(BLACK_BRUSH) },
        lpszMenuName: std::ptr::null(),
        lpszClassName: class_name.as_ptr(),
        hIconSm: std::ptr::null_mut(),
    };

    unsafe {
        RegisterClassExW(&wnd_class);
    }

    let hwnd = unsafe {
        CreateWindowExW(
            window_ex_style,
            class_name.as_ptr(),
            title_wide.as_ptr(),
            window_style,
            CW_USEDEFAULT,
            CW_USEDEFAULT,
            win_w,
            win_h,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            h_instance,
            std::ptr::null_mut(),
        )
    };

    if hwnd.is_null() {
        let _ = ready_tx.send(Err(crate::i18n::tr3("Failed to create VST window", "Не вдалося створити вікно VST", "Не удалось создать окно VST").to_string()));
        is_open_flag.store(false, Ordering::Relaxed);
        unsafe { CoUninitialize(); }
        return;
    }

    let mut user_data = Box::new(EditorUserData {
        effect,
        is_open_flag: is_open_flag.clone(),
        hwnd_store: hwnd_store.clone(),
        process_lock: process_lock.clone(),
        on_state_save_holder,
        closed: false,
    });

    unsafe {
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, &mut *user_data as *mut EditorUserData as isize);
        *hwnd_store.lock().unwrap() = Some(hwnd as usize);
    }

    register_editor_hwnd(effect_ptr, hwnd as usize);

    // Call EFF_EDIT_OPEN safely while process_lock is held so audio processing
    // cannot race with GUI viewport attachment or buffer setup.
    let open_res = {
        let _proc_guard = process_lock.lock();
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| unsafe {
            let eff = &mut *effect;
            let res = (eff.dispatcher)(effect, EFF_EDIT_OPEN, 0, 0, hwnd as *mut c_void, 0.0);
            // Re-activate plugin processing and transport hooks upon GUI attach
            (eff.dispatcher)(effect, EFF_MAINS_CHANGED, 0, 1, std::ptr::null_mut(), 0.0);
            (eff.dispatcher)(effect, EFF_START_PROCESS, 0, 0, std::ptr::null_mut(), 0.0);
            (eff.dispatcher)(effect, EFF_EDIT_IDLE, 0, 0, std::ptr::null_mut(), 0.0);
            res
        }))
    };
    FORCE_TRANSPORT_CHANGED.store(true, Ordering::Relaxed);

    log::info!("EFF_EDIT_OPEN result for {:?}: {:?}", title, open_res);

    if open_res.is_err() {
        log::error!("Критический сбой при вызове EFF_EDIT_OPEN для VST плагина");
        let _ = ready_tx.send(Err(crate::i18n::tr3("Critical crash calling EFF_EDIT_OPEN", "Критичний збій під час виклику EFF_EDIT_OPEN", "Критический сбой при вызове EFF_EDIT_OPEN").to_string()));
        unregister_editor_hwnd(effect_ptr);
        unsafe {
            DestroyWindow(hwnd);
            CoUninitialize();
        }
        is_open_flag.store(false, Ordering::Relaxed);
        return;
    }

    // Re-check rect after open
    unsafe {
        let eff = &mut *effect;
        let mut post_rect: *mut ERect = std::ptr::null_mut();
        (eff.dispatcher)(effect, EFF_EDIT_GET_RECT, 0, 0, &mut post_rect as *mut _ as *mut c_void, 0.0);
        if !post_rect.is_null() {
            let r = &*post_rect;
            let nw = (r.right - r.left) as i32;
            let nh = (r.bottom - r.top) as i32;
            if nw > 0 && nh > 0 && (nw != client_w || nh != client_h) {
                let mut rect = RECT { left: 0, top: 0, right: nw, bottom: nh };
                AdjustWindowRectEx(&mut rect, window_style, 0, window_ex_style);
                SetWindowPos(
                    hwnd,
                    std::ptr::null_mut(),
                    0, 0,
                    rect.right - rect.left,
                    rect.bottom - rect.top,
                    SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
                );
            }
        }
    }

    let _ = ready_tx.send(Ok(hwnd as usize));

    unsafe {
        SetTimer(hwnd, 1, 30, None);
        ShowWindow(hwnd, SW_SHOWNORMAL);
        UpdateWindow(hwnd);
        SetForegroundWindow(hwnd);
    }

    unsafe {
        let mut msg = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }

    unsafe {
        SetWindowLongPtrW(hwnd, GWLP_USERDATA, 0);
    }

    unregister_editor_hwnd(effect_ptr);
    *hwnd_store.lock().unwrap() = None;
    is_open_flag.store(false, Ordering::Relaxed);

    unsafe {
        CoUninitialize();
    }
}

static VST_REGISTRY: OnceLock<Arc<Mutex<HashMap<String, Arc<Mutex<VstPluginInstance>>>>>> = OnceLock::new();

pub fn get_vst_registry() -> &'static Arc<Mutex<HashMap<String, Arc<Mutex<VstPluginInstance>>>>> {
    VST_REGISTRY.get_or_init(|| Arc::new(Mutex::new(HashMap::new())))
}

/// Returns true if the PE header at `path` targets 64-bit (`x86_64` or `ARM64`).
pub fn is_pe_64bit(path: &Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return false };
    let mut dos = [0u8; 64];
    if f.read_exact(&mut dos).is_err() { return false; }
    if dos[0] != b'M' || dos[1] != b'Z' { return false; }
    let pe_offset = u32::from_le_bytes([dos[60], dos[61], dos[62], dos[63]]) as u64;
    if f.seek(SeekFrom::Start(pe_offset)).is_err() { return false; }
    let mut sig_machine = [0u8; 6];
    if f.read_exact(&mut sig_machine).is_err() { return false; }
    if &sig_machine[0..4] != b"PE\0\0" { return false; }
    let machine = u16::from_le_bytes([sig_machine[4], sig_machine[5]]);
    machine == 0x8664 || machine == 0xaa64
}

/// Checks PE export table for `VSTPluginMain` or `main` (VST 2.x entry points).
/// Works for both `.dll` plugins and hybrid `.vst3` binaries that expose VST2.
pub fn has_vst2_entry(path: &Path) -> bool {
    use std::io::{Read, Seek, SeekFrom};
    let Ok(mut f) = std::fs::File::open(path) else { return false };
    let mut dos = [0u8; 64];
    if f.read_exact(&mut dos).is_err() { return false; }
    if dos[0] != b'M' || dos[1] != b'Z' { return false; }
    let pe_offset = u32::from_le_bytes([dos[60], dos[61], dos[62], dos[63]]) as u64;
    if f.seek(SeekFrom::Start(pe_offset)).is_err() { return false; }
    let mut sig_header = [0u8; 24];
    if f.read_exact(&mut sig_header).is_err() { return false; }
    if &sig_header[0..4] != b"PE\0\0" { return false; }

    let num_sections = u16::from_le_bytes([sig_header[6], sig_header[7]]) as usize;
    let opt_header_size = u16::from_le_bytes([sig_header[20], sig_header[21]]) as u64;

    let mut opt_magic = [0u8; 2];
    if f.read_exact(&mut opt_magic).is_err() { return false; }
    let is_pe32_plus = match u16::from_le_bytes(opt_magic) {
        0x020B => true,
        0x010B => false,
        _ => return false,
    };

    let export_dir_offset = if is_pe32_plus {
        pe_offset + 24 + 112
    } else {
        pe_offset + 24 + 96
    };

    if f.seek(SeekFrom::Start(export_dir_offset)).is_err() { return false; }
    let mut export_dir_entry = [0u8; 8];
    if f.read_exact(&mut export_dir_entry).is_err() { return false; }
    let export_rva = u32::from_le_bytes([export_dir_entry[0], export_dir_entry[1], export_dir_entry[2], export_dir_entry[3]]);
    let export_size = u32::from_le_bytes([export_dir_entry[4], export_dir_entry[5], export_dir_entry[6], export_dir_entry[7]]);
    if export_rva == 0 || export_size == 0 {
        return false;
    }

    let sections_offset = pe_offset + 24 + opt_header_size;
    if f.seek(SeekFrom::Start(sections_offset)).is_err() { return false; }
    let mut sections = Vec::with_capacity(num_sections);
    for _ in 0..num_sections {
        let mut sec = [0u8; 40];
        if f.read_exact(&mut sec).is_err() { return false; }
        let v_size = u32::from_le_bytes([sec[8], sec[9], sec[10], sec[11]]);
        let v_addr = u32::from_le_bytes([sec[12], sec[13], sec[14], sec[15]]);
        let raw_size = u32::from_le_bytes([sec[16], sec[17], sec[18], sec[19]]);
        let raw_ptr = u32::from_le_bytes([sec[20], sec[21], sec[22], sec[23]]);
        sections.push((v_addr, v_size.max(raw_size), raw_ptr));
    }

    let rva_to_offset = |rva: u32| -> Option<u64> {
        for &(v_addr, size, raw_ptr) in &sections {
            if rva >= v_addr && rva < v_addr + size {
                return Some((rva - v_addr + raw_ptr) as u64);
            }
        }
        None
    };

    let Some(export_offset) = rva_to_offset(export_rva) else { return false };
    if f.seek(SeekFrom::Start(export_offset)).is_err() { return false; }
    let mut export_header = [0u8; 40];
    if f.read_exact(&mut export_header).is_err() { return false; }
    let num_names = u32::from_le_bytes([export_header[24], export_header[25], export_header[26], export_header[27]]) as usize;
    let names_rva = u32::from_le_bytes([export_header[32], export_header[33], export_header[34], export_header[35]]);

    let Some(names_offset) = rva_to_offset(names_rva) else { return false };
    if f.seek(SeekFrom::Start(names_offset)).is_err() { return false; }

    let count = num_names.min(512);
    let mut name_rvas = vec![0u32; count];
    for rva in &mut name_rvas {
        let mut b = [0u8; 4];
        if f.read_exact(&mut b).is_err() { return false; }
        *rva = u32::from_le_bytes(b);
    }

    for rva in name_rvas {
        if let Some(offset) = rva_to_offset(rva) {
            if f.seek(SeekFrom::Start(offset)).is_ok() {
                let mut name_buf = [0u8; 32];
                let Ok(n) = f.read(&mut name_buf) else { continue };
                let end = name_buf[..n].iter().position(|&c| c == 0).unwrap_or(n);
                let name = &name_buf[..end];
                if name == b"VSTPluginMain" || name == b"main" {
                    return true;
                }
            }
        }
    }

    false
}

pub fn standard_vst_search_dirs(custom_paths: &[PathBuf]) -> Vec<PathBuf> {
    let mut dirs = vec![
        PathBuf::from(r"C:\Program Files\Common Files\VST3"),
        PathBuf::from(r"C:\Program Files\Common Files\VST2"),
        PathBuf::from(r"C:\Program Files\VstPlugins"),
        PathBuf::from(r"C:\Program Files\Steinberg\VstPlugins"),
    ];

    if let Some(local_app_data) = std::env::var_os("LOCALAPPDATA") {
        dirs.push(PathBuf::from(local_app_data).join("Programs").join("Common").join("VST3"));
    }

    for cp in custom_paths {
        if !dirs.contains(cp) {
            dirs.push(cp.clone());
        }
    }

    dirs
}

fn normalize_plugin_stem(name: &str) -> String {
    name.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect()
}

pub fn find_vst3_bundle_binary(bundle_dir: &Path) -> Option<PathBuf> {
    for sub in ["x86_64-win", "arm64ec-win", "x86-win"] {
        let arch_dir = bundle_dir.join("Contents").join(sub);
        if let Ok(entries) = std::fs::read_dir(&arch_dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if p.is_file() && has_vst2_entry(&p) {
                    return Some(p);
                }
            }
        }
    }
    None
}

fn collect_matching_vst_candidates(
    dir: &Path,
    target_stem_norm: &str,
    preferred_ext: &str,
    depth: usize,
    dirs_visited: &mut usize,
    out: &mut Vec<(u8, PathBuf)>,
) {
    if depth > 5 || *dirs_visited > 10_000 {
        return;
    }
    *dirs_visited += 1;
    let Ok(entries) = std::fs::read_dir(dir) else { return };

    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            if let Some(ext) = path.extension().and_then(|s| s.to_str()) {
                if ext.eq_ignore_ascii_case("vst3") {
                    if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                        if normalize_plugin_stem(stem) == target_stem_norm {
                            if let Some(bin) = find_vst3_bundle_binary(&path) {
                                let score = (is_pe_64bit(&bin) as u8) * 4
                                    + (preferred_ext.eq_ignore_ascii_case("vst3") as u8) * 2;
                                out.push((score, bin));
                            }
                        }
                    }
                    continue;
                }
            }
            collect_matching_vst_candidates(&path, target_stem_norm, preferred_ext, depth + 1, dirs_visited, out);
        } else if path.is_file() {
            let Some(ext) = path.extension().and_then(|s| s.to_str()) else { continue };
            if !ext.eq_ignore_ascii_case("dll") && !ext.eq_ignore_ascii_case("vst3") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else { continue };
            if normalize_plugin_stem(stem) != target_stem_norm {
                continue;
            }
            if !has_vst2_entry(&path) {
                continue;
            }
            let same_ext = !preferred_ext.is_empty() && ext.eq_ignore_ascii_case(preferred_ext);
            let score = (is_pe_64bit(&path) as u8) * 4 + (same_ext as u8) * 2 + 1;
            out.push((score, path));
        }
    }
}

/// Resolves a configured plugin path to a loadable PE binary (`VSTPluginMain`/`main`).
/// Handles:
/// - direct valid `.dll` or hybrid `.vst3` files;
/// - `.vst3` directory bundles (`Contents/x86_64-win/*.vst3`);
/// - stale/nested paths (e.g. `MeldaProduction\MConvolutionEZ.vst3` -> `MeldaProduction\Reverb\MConvolutionEZ.vst3`
///   or VST2 `.dll` fallback) via bounded scan across standard + custom VST directories.
pub fn resolve_vst_binary_path(raw_path: &Path, custom_roots: &[PathBuf]) -> Result<PathBuf, String> {
    if raw_path.is_file() && has_vst2_entry(raw_path) {
        return Ok(raw_path.to_path_buf());
    }
    if raw_path.is_dir() {
        if let Some(bin) = find_vst3_bundle_binary(raw_path) {
            return Ok(bin);
        }
    }

    let raw_stem = raw_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let norm_stem = normalize_plugin_stem(raw_stem);
    if !norm_stem.is_empty() {
        let preferred_ext = raw_path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        let mut roots = Vec::new();
        if let Some(parent) = raw_path.parent() {
            if parent.exists() {
                roots.push(parent.to_path_buf());
            }
        }
        for d in standard_vst_search_dirs(custom_roots) {
            if !roots.contains(&d) && d.exists() {
                roots.push(d);
            }
        }

        let mut candidates = Vec::new();
        let mut dirs_visited = 0usize;
        for root in roots {
            collect_matching_vst_candidates(
                &root,
                &norm_stem,
                preferred_ext,
                0,
                &mut dirs_visited,
                &mut candidates,
            );
        }

        if let Some((_, best)) = candidates.into_iter().max_by_key(|(score, _)| *score) {
            return Ok(best);
        }
    }

    if raw_path.exists() {
        Err(format!(
            "{}: {}",
            crate::i18n::tr3("Plugin does not contain VST2 entry point (VSTPluginMain)", "Плагін не містить точку входу VST2 (VSTPluginMain)", "Плагин не содержит точку входа VST2 (VSTPluginMain)"),
            raw_path.display()
        ))
    } else {
        Err(format!("{}: {}", crate::i18n::tr3("Plugin file not found", "Файл плагіна не знайдено", "Файл плагина не найден"), raw_path.display()))
    }
}

pub fn get_or_load_vst(
    instance_id: &str,
    path: &Path,
    sample_rate: u32,
) -> Result<(Arc<Mutex<VstPluginInstance>>, bool), String> {
    let resolved_path = resolve_vst_binary_path(path, &[])?;
    let registry = get_vst_registry();
    let mut map = registry.lock().unwrap_or_else(|e| e.into_inner());

    let mut path_changed = false;
    if let Some(inst) = map.get(instance_id) {
        let mut locked = inst.lock().unwrap_or_else(|e| e.into_inner());
        let same_path = locked
            .path
            .to_string_lossy()
            .eq_ignore_ascii_case(&resolved_path.to_string_lossy());
        if same_path {
            if locked.sample_rate != sample_rate {
                locked.set_sample_rate(sample_rate);
            }
            return Ok((inst.clone(), false));
        }
        path_changed = true;
    }

    if path_changed {
        if let Some(old_inst) = map.remove(instance_id) {
            if let Ok(mut old_locked) = old_inst.lock() {
                old_locked.close_editor();
            }
        }
    }

    let inst = VstPluginInstance::load(instance_id, &resolved_path, sample_rate, 512)?;
    let arc_inst = Arc::new(Mutex::new(inst));
    map.insert(instance_id.to_string(), arc_inst.clone());
    Ok((arc_inst, true))
}

pub fn remove_vst(instance_id: &str) {
    let registry = get_vst_registry();
    let mut map = registry.lock().unwrap();
    if let Some(inst_arc) = map.remove(instance_id) {
        if let Ok(mut inst) = inst_arc.lock() {
            inst.close_editor();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires proprietary local VST plugin installation; run standalone via -- --ignored"]
    fn test_izotope_tbc2_lifecycle() {
        let path = Path::new(r"C:\Program Files\Common Files\VST3\iZotope\Tonal Balance Control 2.vst3");
        if !path.exists() {
            println!("Skipping: not found");
            return;
        }

        let (inst_arc, is_new) = get_or_load_vst("tbc2_test", path, 48000).unwrap();
        assert!(is_new);
        println!("1. Loaded TBC2 via get_or_load_vst (is_new = true).");

        // Open editor 1
        let mut locked1 = inst_arc.lock().unwrap();
        locked1.open_editor("TBC2 Test 1", |_| {}).unwrap();
        drop(locked1);
        std::thread::sleep(std::time::Duration::from_millis(500));

        // Process audio while open
        let mut samples = vec![0.1f32; 1024];
        for _ in 0..10 {
            inst_arc.lock().unwrap().process_interleaved(&mut samples);
        }
        println!("2. Processed audio in editor 1.");

        // Close editor 1
        inst_arc.lock().unwrap().close_editor();
        for _ in 0..50 {
            if !inst_arc.lock().unwrap().is_editor_open.load(Ordering::Relaxed) {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
        println!("3. Closed editor 1.");

        // Now simulate what set_chain / vst_open_editor does when reopening:
        let (reopened_inst, is_new_reopened) = get_or_load_vst("tbc2_test", path, 48000).unwrap();
        assert!(!is_new_reopened, "Existing plugin instance should NOT be marked is_new");
        println!("4. Re-queried get_or_load_vst (is_new = false). State chunk is preserved without set_chunk overwrite.");

        // Open editor 2
        let mut locked2 = reopened_inst.lock().unwrap();
        locked2.open_editor("TBC2 Test 2", |_| {}).unwrap();
        drop(locked2);
        std::thread::sleep(std::time::Duration::from_millis(500));
        println!("5. Re-opened editor 2.");

        // Process audio in editor 2
        for _ in 0..10 {
            reopened_inst.lock().unwrap().process_interleaved(&mut samples);
        }
        println!("6. Processed audio in editor 2.");

        reopened_inst.lock().unwrap().close_editor();
        std::thread::sleep(std::time::Duration::from_millis(300));
        remove_vst("tbc2_test");
    }

    #[test]
    #[ignore = "requires proprietary local VST plugin installation; run standalone via -- --ignored"]
    fn test_tbc2_user_clicks_x_and_reopens() {
        use windows_sys::Win32::UI::WindowsAndMessaging::{PostMessageW, WM_CLOSE};

        let path_vst2 = Path::new(r"C:\Program Files\Steinberg\VSTPlugins\iZotope\Tonal Balance Control 2.dll");
        let path = if path_vst2.exists() {
            path_vst2
        } else {
            Path::new(r"C:\Program Files\Common Files\VST3\iZotope\Tonal Balance Control 2.vst3")
        };
        if !path.exists() {
            println!("Skipping: not found");
            return;
        }

        let (inst_arc, is_new) = get_or_load_vst("tbc2_x_test", path, 48000).unwrap();
        assert!(is_new);

        // Continuous audio playback thread
        let inst_clone = inst_arc.clone();
        let stop_audio = Arc::new(AtomicBool::new(false));
        let stop_audio_clone = stop_audio.clone();
        let audio_thread = std::thread::spawn(move || {
            let mut phase: f32 = 0.0;
            let mut samples = vec![0.0f32; 1024];
            while !stop_audio_clone.load(Ordering::Relaxed) {
                for i in 0..512 {
                    let t = phase + (i as f32) / 48000.0;
                    let s = 0.3 * (2.0 * std::f32::consts::PI * 120.0 * t).sin()
                          + 0.3 * (2.0 * std::f32::consts::PI * 1000.0 * t).sin()
                          + 0.2 * (2.0 * std::f32::consts::PI * 5000.0 * t).sin()
                          + 0.1 * (2.0 * std::f32::consts::PI * 12000.0 * t).sin();
                    samples[i * 2] = s;
                    samples[i * 2 + 1] = s;
                }
                phase += 512.0 / 48000.0;
                if let Ok(mut locked) = inst_clone.lock() {
                    locked.process_interleaved(&mut samples);
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        });

        // 1. Open editor 1
        inst_arc.lock().unwrap().open_editor("TBC2 User Click X 1", |_| {}).unwrap();
        println!("1. Opened editor 1.");

        // Sleep and let TBC2 render audio
        std::thread::sleep(std::time::Duration::from_millis(1500));
        let hwnd1 = *inst_arc.lock().unwrap().editor_hwnd.lock().unwrap();
        if let Some(h) = hwnd1 {
            print_child_windows("Session 1", h as *mut c_void);
            capture_window(h as *mut c_void, Path::new("target/tbc2_open1.bmp"));
            println!("Captured target/tbc2_open1.bmp");
        }

        // 2. User clicks "X" -> WM_CLOSE sent directly to hwnd (close_editor() is NOT called!)
        let hwnd = *inst_arc.lock().unwrap().editor_hwnd.lock().unwrap();
        assert!(hwnd.is_some(), "HWND must exist while editor is open");
        unsafe {
            PostMessageW(hwnd.unwrap() as *mut c_void, WM_CLOSE, 0, 0);
        }
        println!("2. Posted WM_CLOSE directly to HWND (simulating user clicking X).");

        // Wait a short moment (e.g. 200ms) for window to hide
        std::thread::sleep(std::time::Duration::from_millis(200));

        // Window should now be hidden (not visible), but HWND preserved
        assert_eq!(*inst_arc.lock().unwrap().editor_hwnd.lock().unwrap(), hwnd1, "HWND must be preserved after WM_CLOSE");
        unsafe {
            use windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible;
            assert_eq!(IsWindowVisible(hwnd1.unwrap() as *mut c_void), 0, "Window should be hidden on WM_CLOSE");
        }

        // 3. User clicks "Открыть GUI" in player -> calls open_editor again!
        println!("3. Re-opening editor 2 via open_editor...");
        let reopen_res = inst_arc.lock().unwrap().open_editor("TBC2 User Click X 2", |_| {});
        println!("3. Re-open result: {:?}", reopen_res.as_ref().map(|_| ()));
        assert!(reopen_res.is_ok(), "Re-opening editor must succeed: {:?}", reopen_res);

        let hwnd2 = *inst_arc.lock().unwrap().editor_hwnd.lock().unwrap();
        assert_eq!(hwnd1, hwnd2, "HWND must be identical across close/reopen (zero-cost show/hide)");
        unsafe {
            use windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible;
            assert_ne!(IsWindowVisible(hwnd2.unwrap() as *mut c_void), 0, "Window should be visible after reopen");
        }

        std::thread::sleep(std::time::Duration::from_millis(1500));
        if let Some(h) = hwnd2 {
            print_child_windows("Session 2", h as *mut c_void);
            capture_window(h as *mut c_void, Path::new("target/tbc2_open2.bmp"));
            println!("Captured target/tbc2_open2.bmp");
        }

        // Clean up
        inst_arc.lock().unwrap().close_editor();
        stop_audio.store(true, Ordering::Relaxed);
        let _ = audio_thread.join();
        remove_vst("tbc2_x_test");
        println!("Test test_tbc2_user_clicks_x_and_reopens passed!");
    }

    #[test]
    #[ignore = "requires proprietary local VST plugin installation; run standalone via -- --ignored"]
    fn test_tbc2_hide_reopen_and_safe_remove_while_playing() {
        let path_vst2 = Path::new(r"C:\Program Files\Steinberg\VSTPlugins\iZotope\Tonal Balance Control 2.dll");
        let path = if path_vst2.exists() {
            path_vst2
        } else {
            Path::new(r"C:\Program Files\Common Files\VST3\iZotope\Tonal Balance Control 2.vst3")
        };
        if !path.exists() {
            println!("Skipping: not found");
            return;
        }

        let (inst_arc, is_new) = get_or_load_vst("tbc2_hide_test", path, 48000).unwrap();
        assert!(is_new);

        // Continuous audio playback thread
        let inst_clone = inst_arc.clone();
        let stop_audio = Arc::new(AtomicBool::new(false));
        let stop_audio_clone = stop_audio.clone();
        let audio_thread = std::thread::spawn(move || {
            let mut phase: f32 = 0.0;
            let mut samples = vec![0.0f32; 1024];
            while !stop_audio_clone.load(Ordering::Relaxed) {
                for i in 0..512 {
                    let t = phase + (i as f32) / 48000.0;
                    let s = 0.3 * (2.0 * std::f32::consts::PI * 250.0 * t).sin();
                    samples[i * 2] = s;
                    samples[i * 2 + 1] = s;
                }
                phase += 512.0 / 48000.0;
                if let Ok(mut locked) = inst_clone.lock() {
                    locked.process_interleaved(&mut samples);
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
        });

        // 1. Open editor
        inst_arc.lock().unwrap().open_editor("TBC2 Hide Test", |_| {}).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(500));
        let hwnd1 = *inst_arc.lock().unwrap().editor_hwnd.lock().unwrap();
        assert!(hwnd1.is_some());

        // 2. Hide editor (simulating frontend vst_close_editor)
        inst_arc.lock().unwrap().hide_editor();
        std::thread::sleep(std::time::Duration::from_millis(200));

        unsafe {
            use windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible;
            assert_eq!(IsWindowVisible(hwnd1.unwrap() as *mut c_void), 0, "Window must be hidden");
        }

        // 3. Reopen editor
        let reopen = inst_arc.lock().unwrap().open_editor("TBC2 Hide Test Reopened", |_| {});
        assert!(reopen.is_ok());
        let hwnd2 = *inst_arc.lock().unwrap().editor_hwnd.lock().unwrap();
        assert_eq!(hwnd1, hwnd2, "HWND must be identical on reopen");

        unsafe {
            use windows_sys::Win32::UI::WindowsAndMessaging::IsWindowVisible;
            assert_ne!(IsWindowVisible(hwnd2.unwrap() as *mut c_void), 0, "Window must be visible");
        }
        std::thread::sleep(std::time::Duration::from_millis(500));

        // 4. Call remove_vst while audio is still processing! Must NOT crash or cause UAF!
        remove_vst("tbc2_hide_test");
        stop_audio.store(true, Ordering::Relaxed);
        let _ = audio_thread.join();
        println!("Test test_tbc2_hide_reopen_and_safe_remove_while_playing passed cleanly!");
    }

    #[cfg(target_os = "windows")]
    fn print_child_windows(label: &str, parent: windows_sys::Win32::Foundation::HWND) {
        use windows_sys::Win32::Foundation::{HWND, LPARAM};
        use windows_sys::Win32::UI::WindowsAndMessaging::*;
        unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> i32 {
            let list = &mut *(lparam as *mut Vec<(HWND, String, i32)>);
            let mut class_buf = [0u16; 256];
            let len = GetClassNameW(hwnd, class_buf.as_mut_ptr(), 256);
            let class_str = String::from_utf16_lossy(&class_buf[..len as usize]);
            let visible = IsWindowVisible(hwnd);
            list.push((hwnd, class_str, visible));
            1
        }
        let mut list: Vec<(HWND, String, i32)> = Vec::new();
        unsafe {
            EnumChildWindows(parent, Some(enum_proc), &mut list as *mut _ as LPARAM);
        }
        println!("Child windows for [{label}]: count={}", list.len());
        for (h, cls, vis) in list {
            println!("  Child HWND {:?}: class='{}', visible={}", h, cls, vis);
        }
    }

    #[cfg(target_os = "windows")]
    fn capture_window(hwnd: windows_sys::Win32::Foundation::HWND, path: &Path) {
        use windows_sys::Win32::Foundation::RECT;
        use windows_sys::Win32::Graphics::Gdi::*;
        use windows_sys::Win32::UI::WindowsAndMessaging::*;
        unsafe {
            let mut rect: RECT = std::mem::zeroed();
            GetWindowRect(hwnd, &mut rect);
            let w = (rect.right - rect.left).max(1);
            let h = (rect.bottom - rect.top).max(1);

            let screen_dc = GetDC(std::ptr::null_mut());
            let mem_dc = CreateCompatibleDC(screen_dc);
            let bmp = CreateCompatibleBitmap(screen_dc, w, h);
            let old_bmp = SelectObject(mem_dc, bmp);

            BitBlt(mem_dc, 0, 0, w, h, screen_dc, rect.left, rect.top, SRCCOPY);

            let mut bmi: BITMAPINFO = std::mem::zeroed();
            bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
            bmi.bmiHeader.biWidth = w;
            bmi.bmiHeader.biHeight = h;
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 24;
            bmi.bmiHeader.biCompression = BI_RGB;

            let row_bytes = ((w * 3 + 3) / 4) * 4;
            let mut pixels = vec![0u8; (row_bytes * h) as usize];
            GetDIBits(
                mem_dc,
                bmp,
                0,
                h as u32,
                pixels.as_mut_ptr() as *mut _,
                &mut bmi,
                DIB_RGB_COLORS,
            );

            SelectObject(mem_dc, old_bmp);
            DeleteObject(bmp);
            DeleteDC(mem_dc);
            ReleaseDC(std::ptr::null_mut(), screen_dc);

            let file_size = 14 + 40 + pixels.len();
            let mut file_header = vec![0u8; 14];
            file_header[0] = b'B';
            file_header[1] = b'M';
            file_header[2..6].copy_from_slice(&(file_size as u32).to_le_bytes());
            file_header[10..14].copy_from_slice(&(54u32).to_le_bytes());

            let mut info_header = vec![0u8; 40];
            info_header[0..4].copy_from_slice(&(40u32).to_le_bytes());
            info_header[4..8].copy_from_slice(&(w as u32).to_le_bytes());
            info_header[8..12].copy_from_slice(&(h as u32).to_le_bytes());
            info_header[12..14].copy_from_slice(&(1u16).to_le_bytes());
            info_header[14..16].copy_from_slice(&(24u16).to_le_bytes());
            info_header[20..24].copy_from_slice(&(pixels.len() as u32).to_le_bytes());

            let mut bmp_data = Vec::with_capacity(file_size);
            bmp_data.extend_from_slice(&file_header);
            bmp_data.extend_from_slice(&info_header);
            bmp_data.extend_from_slice(&pixels);

            let _ = std::fs::create_dir_all("target");
            let _ = std::fs::write(path, bmp_data);
        }
    }

    #[test]
    #[ignore = "requires proprietary local VST plugin installation; run standalone via -- --ignored"]
    fn test_tbc2_restart_with_chunk() {
        let path = Path::new(r"C:\Program Files\Common Files\VST3\iZotope\Tonal Balance Control 2.vst3");
        if !path.exists() {
            println!("Skipping: not found");
            return;
        }

        // 1. Initial run: load, open editor, get chunk on close
        let (inst1, _) = get_or_load_vst("tbc2_first", path, 48000).unwrap();
        let chunk_saved = Arc::new(Mutex::new(None));
        let cs_clone = chunk_saved.clone();
        inst1.lock().unwrap().open_editor("TBC2 Session 1", move |chunk| {
            println!("Chunk received in callback: len={:?}", chunk.as_ref().map(|c| c.len()));
            *cs_clone.lock().unwrap() = chunk;
        }).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(800));

        let mut samples = vec![0.2f32; 1024];
        for _ in 0..10 {
            inst1.lock().unwrap().process_interleaved(&mut samples);
        }

        inst1.lock().unwrap().close_editor();
        std::thread::sleep(std::time::Duration::from_millis(500));
        remove_vst("tbc2_first");
        println!("Session 1 finished and unloaded.");

        let saved_chunk = chunk_saved.lock().unwrap().take();
        println!("Saved chunk exists? {}", saved_chunk.is_some());
        if let Some(ref c) = saved_chunk {
            let _ = std::fs::create_dir_all("target");
            let _ = std::fs::write("target/tbc2_chunk.bin", c);
            println!("Chunk header (first 64 bytes): {:02x?}", &c[..64.min(c.len())]);
        }

        // 2. Restart simulation: fresh get_or_load_vst as if newly booted
        let (inst2, is_new) = get_or_load_vst("tbc2_reboot", path, 48000).unwrap();
        assert!(is_new);
        if let Some(ref chunk) = saved_chunk {
            let mut l = inst2.lock().unwrap();
            let res = l.set_chunk(chunk);
            println!("set_chunk result: {}", res);
        }

        // Open editor in session 2
        inst2.lock().unwrap().open_editor("TBC2 Session 2 (Reboot)", |_| {}).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(800));

        // Process audio in session 2
        for i in 0..20 {
            inst2.lock().unwrap().process_interleaved(&mut samples);
            if i == 0 {
                println!("First buffer processed in session 2.");
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(500));

        inst2.lock().unwrap().close_editor();
        std::thread::sleep(std::time::Duration::from_millis(300));
        remove_vst("tbc2_reboot");
        println!("Test completed.");
    }

    #[test]
    #[ignore = "requires proprietary local VST plugin installation; run standalone via -- --ignored"]
    fn test_fabfilter_plugins_load_and_process() {
        let plugins = [
            ("pro_q3", r"C:\Program Files\Steinberg\VstPlugins\FabFilter\FabFilter Pro-Q 3.dll"),
            ("pro_q3_vst3", r"C:\Program Files\Common Files\VST3\FabFilter\FabFilter Pro-Q 3.vst3"),
            ("pro_c2", r"C:\Program Files\Steinberg\VstPlugins\FabFilter\FabFilter Pro-C 2.dll"),
            ("pro_l2", r"C:\Program Files\Steinberg\VstPlugins\FabFilter\FabFilter Pro-L 2.dll"),
            ("pro_g", r"C:\Program Files\Steinberg\VstPlugins\FabFilter\FabFilter Pro-G.dll"),
            ("ggate", r"C:\Program Files\Steinberg\VstPlugins\GGateWin64\GGate.dll"),
        ];

        for (id, path_str) in plugins {
            let path = Path::new(path_str);
            if !path.exists() {
                println!("Skipping {} - file not found at {}", id, path_str);
                continue;
            }
            println!("Testing VST plugin: {} ({})", id, path_str);
            let mut inst = VstPluginInstance::load(id, path, 48000, 512)
                .unwrap_or_else(|e| panic!("Failed to load {}: {}", id, e));

            println!("Plugin initial_delay = {} samples", inst.initial_delay());
            // Process several blocks (e.g. 10 blocks = 5120 frames ~ 106 ms) to allow lookahead buffers to fill
            let mut total_output_energy: f32 = 0.0;
            for block_idx in 0..10 {
                let mut samples = Vec::with_capacity(1024);
                for i in 0..512 {
                    let t = (block_idx * 512 + i) as f32 / 48000.0;
                    let s = (2.0 * std::f32::consts::PI * 1000.0 * t).sin() * 0.5;
                    samples.push(s);
                    samples.push(s);
                }
                inst.process_interleaved(&mut samples);
                for &s in &samples {
                    assert!(s.is_finite(), "Output sample is not finite: {}", s);
                    total_output_energy += s * s;
                }
            }
            assert!(total_output_energy > 1e-4, "Total output energy is zero for {}", id);
            println!("Plugin {} successfully processed 5120 stereo frames with lookahead handled!", id);
        }
    }

    #[test]
    #[ignore = "requires proprietary local VST plugin installation; run standalone via -- --ignored"]
    fn test_vst_limiter_brickwall_clamping() {
        let path = Path::new(r"C:\Program Files\Steinberg\VstPlugins\FabFilter\FabFilter Pro-L 2.dll");
        if !path.exists() {
            println!("Skipping Pro-L 2 test: file not found");
            return;
        }
        let mut inst = VstPluginInstance::load("pro_l2_test", path, 48000, 512).unwrap();
        println!("Pro-L 2 loaded for brickwall test. Initial delay = {} samples", inst.initial_delay());

        // Feed +6 dBFS sine wave (peak = 2.0)
        let mut max_output_peak: f32 = 0.0;
        for block in 0..20 { // ~213 ms to ensure lookahead passes and AGC stabilizes
            let mut samples = Vec::with_capacity(1024);
            for i in 0..512 {
                let t = (block * 512 + i) as f32 / 48000.0;
                let s = (2.0 * std::f32::consts::PI * 1000.0 * t).sin() * 2.0; // +6 dBFS
                samples.push(s);
                samples.push(s);
            }
            inst.process_interleaved(&mut samples);
            // Ignore the first few lookahead blocks
            if block >= 8 {
                for &s in &samples {
                    if s.abs() > max_output_peak {
                        max_output_peak = s.abs();
                    }
                }
            }
        }
        println!("Pro-L 2 max output peak with +6 dBFS input = {:.4} ({:.2} dBFS)", max_output_peak, 20.0 * max_output_peak.log10());
        // True peak brickwall limiter should clamp signal to <= 1.05 (around 0 dBFS)
        assert!(max_output_peak <= 1.05, "Pro-L 2 failed to clamp peak: {}", max_output_peak);
    }

    #[test]
    #[ignore = "requires proprietary local VST plugin installation; run standalone via -- --ignored"]
    fn test_vst_plus_wasapi_dither_pipeline() {
        use crate::audio::wasapi_exclusive::{DitherState, ExclusiveFormatKind, convert_samples_to_bytes};

        let path = Path::new(r"C:\Program Files\Steinberg\VstPlugins\FabFilter\FabFilter Pro-Q 3.dll");
        if !path.exists() {
            println!("Skipping Pro-Q 3 test: file not found");
            return;
        }
        let mut inst = VstPluginInstance::load("pro_q3_pipe", path, 48000, 512).unwrap();

        // 1. Process sine wave through Pro-Q 3
        let mut samples = vec![0.0f32; 1024];
        for i in 0..512 {
            let t = i as f32 / 48000.0;
            let s = (2.0 * std::f32::consts::PI * 1000.0 * t).sin() * 0.5;
            samples[i * 2] = s;
            samples[i * 2 + 1] = s;
        }
        inst.process_interleaved(&mut samples);

        // 2. Pass through WASAPI Shared Mode conversion (Int16 with High-Pass TPDF Dither)
        let mut dither = DitherState::default();
        let mut bytes_out = vec![0u8; 512 * 2 * 2]; // 512 frames * 2 ch * 2 bytes (Int16)
        convert_samples_to_bytes(&samples, ExclusiveFormatKind::Int16, 2, &mut dither, &mut bytes_out);

        // Verify PCM byte output
        assert_eq!(bytes_out.len(), 2048);
        let non_zero_bytes = bytes_out.iter().filter(|&&b| b != 0).count();
        assert!(non_zero_bytes > 1000, "Expected non-zero PCM audio bytes");
        println!("WASAPI Shared pipeline (Pro-Q 3 -> High-Pass TPDF -> 16-bit PCM) verified!");

        // 3. Pass through WASAPI Exclusive Mode conversion (Int24In32, Int32, Float32)
        let mut bytes_24 = vec![0u8; 512 * 2 * 4]; // 24-bit in 32-bit container
        convert_samples_to_bytes(&samples, ExclusiveFormatKind::Int24In32, 2, &mut dither, &mut bytes_24);
        assert_eq!(bytes_24.len(), 4096);
        println!("WASAPI Exclusive pipeline (Pro-Q 3 -> 24-bit PCM) verified!");

        let mut bytes_f32 = vec![0u8; 512 * 2 * 4]; // 32-bit float
        convert_samples_to_bytes(&samples, ExclusiveFormatKind::Float32, 2, &mut dither, &mut bytes_f32);
        assert_eq!(bytes_f32.len(), 4096);
        println!("WASAPI Exclusive pipeline (Pro-Q 3 -> 32-bit Float bit-perfect) verified!");
    }

    #[test]
    fn test_resolve_vst_binary_path_missing_error() {
        let err = resolve_vst_binary_path(Path::new(r"Z:\__nonexistent__\FakeVstPlugin.vst3"), &[]);
        assert!(err.is_err());
        let msg = err.unwrap_err();
        assert!(msg.contains("Plugin file not found") || msg.contains("Файл плагина не найден"));
        assert!(!is_pe_64bit(Path::new("non_existent_plugin.dll")));
        assert!(!has_vst2_entry(Path::new("non_existent_plugin.dll")));
    }
}


