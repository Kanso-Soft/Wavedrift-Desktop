//! Windows taskbar Thumbnail Toolbar (ITaskbarList3 thumb buttons).
//!
//! Threading contract — deliberately strict, because everything here is
//! apartment-bound COM plus a window subclass:
//!
//! * The `ITaskbarList3` instance is created, used and released **only** on
//!   the process main (STA) thread. `init` and `update_playing_state` are
//!   safe to call from any thread: they marshal the work onto the main
//!   thread through `AppHandle::run_on_main_thread` instead of touching the
//!   interface pointer directly (calling a raw vtable from a thread that
//!   never ran `CoInitializeEx` is undefined behaviour, not merely rude).
//! * `STATE` is therefore only ever locked from the main thread, and only
//!   inside the message branches that actually need it — never on the hot
//!   path of every single window message.
//! * The window procedure must not block: thumb-button clicks are handed to
//!   the async runtime, so a busy SQLite pool can never freeze the UI.
#[cfg(windows)]
pub mod win {
    use std::ffi::c_void;
    use std::ptr;
    use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
    use std::sync::Mutex;
    use tauri::{AppHandle, Manager};
    use windows_sys::core::{GUID, HRESULT};
    use windows_sys::Win32::Foundation::{BOOL, HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{
        CreateBitmap, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, BITMAPINFO,
        BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    };
    use windows_sys::Win32::System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, MOD_NOREPEAT, VK_MEDIA_NEXT_TRACK, VK_MEDIA_PREV_TRACK,
        VK_MEDIA_STOP, VK_MEDIA_PLAY_PAUSE,
    };
    use windows_sys::Win32::UI::Shell::{
        DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass, THBF_ENABLED, THBN_CLICKED,
        THB_FLAGS, THB_ICON, THB_TOOLTIP, THUMBBUTTON,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateIconIndirect, DestroyIcon, RegisterWindowMessageW, HICON, ICONINFO, WM_COMMAND,
        WM_DESTROY, WM_HOTKEY,
    };

    use crate::app::state::AppState;
    use crate::commands::player;

    const CLSID_TASKBAR_LIST: GUID = GUID::from_u128(0x56fdf344_fd6d_11d0_958a_006097c9a090);
    const IID_ITASKBAR_LIST3: GUID = GUID::from_u128(0xea1afb91_9e28_4b86_90e9_9e9f8a5eefaf);

    pub const THUMB_BTN_PREV: u32 = 1001;
    pub const THUMB_BTN_PLAY_PAUSE: u32 = 1002;
    pub const THUMB_BTN_NEXT: u32 = 1003;

    pub const HOTKEY_PREV: i32 = 9001;
    pub const HOTKEY_PLAY_PAUSE: i32 = 9002;
    pub const HOTKEY_NEXT: i32 = 9003;
    pub const HOTKEY_STOP: i32 = 9004;

    const SUBCLASS_ID: usize = 9482;

    #[repr(C)]
    #[allow(non_snake_case)]
    pub struct ITaskbarList3Vtbl {
        pub QueryInterface: unsafe extern "system" fn(this: *mut c_void, riid: *const GUID, ppvObject: *mut *mut c_void) -> HRESULT,
        pub AddRef: unsafe extern "system" fn(this: *mut c_void) -> u32,
        pub Release: unsafe extern "system" fn(this: *mut c_void) -> u32,
        pub HrInit: unsafe extern "system" fn(this: *mut c_void) -> HRESULT,
        pub AddTab: unsafe extern "system" fn(this: *mut c_void, hwnd: HWND) -> HRESULT,
        pub DeleteTab: unsafe extern "system" fn(this: *mut c_void, hwnd: HWND) -> HRESULT,
        pub ActivateTab: unsafe extern "system" fn(this: *mut c_void, hwnd: HWND) -> HRESULT,
        pub SetActiveAlt: unsafe extern "system" fn(this: *mut c_void, hwnd: HWND) -> HRESULT,
        pub MarkFullscreenWindow: unsafe extern "system" fn(this: *mut c_void, hwnd: HWND, fFullscreen: BOOL) -> HRESULT,
        pub SetProgressValue: unsafe extern "system" fn(this: *mut c_void, hwnd: HWND, ullCompleted: u64, ullTotal: u64) -> HRESULT,
        pub SetProgressState: unsafe extern "system" fn(this: *mut c_void, hwnd: HWND, tbpFlags: i32) -> HRESULT,
        pub RegisterTab: unsafe extern "system" fn(this: *mut c_void, hwndTab: HWND, hwndMDI: HWND) -> HRESULT,
        pub UnregisterTab: unsafe extern "system" fn(this: *mut c_void, hwndTab: HWND) -> HRESULT,
        pub SetTabOrder: unsafe extern "system" fn(this: *mut c_void, hwndTab: HWND, hwndInsertBefore: HWND) -> HRESULT,
        pub SetTabActive: unsafe extern "system" fn(this: *mut c_void, hwndTab: HWND, hwndMDI: HWND, tbatFlags: u32) -> HRESULT,
        pub ThumbBarAddButtons: unsafe extern "system" fn(this: *mut c_void, hwnd: HWND, cButtons: u32, pButton: *const THUMBBUTTON) -> HRESULT,
        pub ThumbBarUpdateButtons: unsafe extern "system" fn(this: *mut c_void, hwnd: HWND, cButtons: u32, pButton: *const THUMBBUTTON) -> HRESULT,
        pub ThumbBarSetImageList: unsafe extern "system" fn(this: *mut c_void, hwnd: HWND, himl: *mut c_void) -> HRESULT,
        pub SetOverlayIcon: unsafe extern "system" fn(this: *mut c_void, hwnd: HWND, hIcon: HICON, pszDescription: *const u16) -> HRESULT,
        pub SetThumbnailTooltip: unsafe extern "system" fn(this: *mut c_void, hwnd: HWND, pszTip: *const u16) -> HRESULT,
        pub SetThumbnailClip: unsafe extern "system" fn(this: *mut c_void, hwnd: HWND, prcClip: *const RECT) -> HRESULT,
    }

    struct Icons {
        prev: HICON,
        play: HICON,
        pause: HICON,
        next: HICON,
    }

    impl Icons {
        fn all_present(&self) -> bool {
            !self.prev.is_null() && !self.play.is_null() && !self.pause.is_null() && !self.next.is_null()
        }
    }

    struct ThumbBarState {
        taskbar: *mut *const ITaskbarList3Vtbl,
        hwnd: HWND,
        icons: Option<Icons>,
        buttons_added: bool,
    }

    unsafe impl Send for ThumbBarState {}
    unsafe impl Sync for ThumbBarState {}

    impl Drop for ThumbBarState {
        fn drop(&mut self) {
            unsafe {
                if let Some(icons) = self.icons.take() {
                    if !icons.prev.is_null() { DestroyIcon(icons.prev); }
                    if !icons.play.is_null() { DestroyIcon(icons.play); }
                    if !icons.pause.is_null() { DestroyIcon(icons.pause); }
                    if !icons.next.is_null() { DestroyIcon(icons.next); }
                }
                if !self.taskbar.is_null() {
                    ((**self.taskbar).Release)(self.taskbar as *mut c_void);
                    self.taskbar = ptr::null_mut();
                }
            }
        }
    }

    static STATE: Mutex<Option<ThumbBarState>> = Mutex::new(None);
    static APP_HANDLE: Mutex<Option<AppHandle>> = Mutex::new(None);
    static IS_PLAYING: AtomicBool = AtomicBool::new(false);
    static TASKBAR_CREATED_MSG: AtomicU32 = AtomicU32::new(0);
    static SUBCLASS_INSTALLED: AtomicBool = AtomicBool::new(false);

    fn on_main<F: FnOnce() + Send + 'static>(f: F) -> bool {
        let handle = { APP_HANDLE.lock().unwrap_or_else(|e| e.into_inner()).clone() };
        match handle {
            Some(h) => match h.run_on_main_thread(f) {
                Ok(()) => true,
                Err(e) => {
                    log::debug!("thumbbar: run_on_main_thread failed: {e}");
                    false
                }
            },
            None => false,
        }
    }

    pub fn init(app: &AppHandle, hwnd: HWND) {
        *APP_HANDLE.lock().unwrap_or_else(|e| e.into_inner()) = Some(app.clone());
        let hwnd_raw = hwnd as usize;
        let app_clone = app.clone();
        let _ = app.run_on_main_thread(move || {
            init_on_main(&app_clone, hwnd_raw as HWND);
        });
    }

    fn init_on_main(_app: &AppHandle, hwnd: HWND) {
        unsafe {
            let msg_name: Vec<u16> = "TaskbarButtonCreated\0".encode_utf16().collect();
            let msg = RegisterWindowMessageW(msg_name.as_ptr());
            TASKBAR_CREATED_MSG.store(msg, Ordering::Relaxed);

            let mut taskbar_ptr: *mut c_void = ptr::null_mut();
            let hr = CoCreateInstance(
                &CLSID_TASKBAR_LIST,
                ptr::null_mut(),
                CLSCTX_INPROC_SERVER,
                &IID_ITASKBAR_LIST3,
                &mut taskbar_ptr,
            );
            if hr != 0 || taskbar_ptr.is_null() {
                log::warn!("ITaskbarList3 CoCreateInstance failed with hr = {:#x}", hr);
                return;
            }

            let taskbar = taskbar_ptr as *mut *const ITaskbarList3Vtbl;
            let hr_init = ((**taskbar).HrInit)(taskbar as *mut c_void);
            if hr_init != 0 {
                log::warn!("ITaskbarList3::HrInit failed with hr = {:#x}", hr_init);
                ((**taskbar).Release)(taskbar as *mut c_void);
                return;
            }

            let icons = Icons {
                prev: create_prev_icon().unwrap_or(ptr::null_mut()),
                play: create_play_icon().unwrap_or(ptr::null_mut()),
                pause: create_pause_icon().unwrap_or(ptr::null_mut()),
                next: create_next_icon().unwrap_or(ptr::null_mut()),
            };

            if !icons.all_present() {
                log::warn!("Failed to generate one or more thumbbar icons");
                if !icons.prev.is_null() { DestroyIcon(icons.prev); }
                if !icons.play.is_null() { DestroyIcon(icons.play); }
                if !icons.pause.is_null() { DestroyIcon(icons.pause); }
                if !icons.next.is_null() { DestroyIcon(icons.next); }
                ((**taskbar).Release)(taskbar as *mut c_void);
                return;
            }

            let mut state = ThumbBarState {
                taskbar,
                hwnd,
                icons: Some(icons),
                buttons_added: false,
            };

            add_or_update_buttons(&mut state, IS_PLAYING.load(Ordering::Relaxed));

            *STATE.lock().unwrap_or_else(|e| e.into_inner()) = Some(state);

            if !SUBCLASS_INSTALLED.swap(true, Ordering::SeqCst) {
                let ok = SetWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID, 0);
                if ok == 0 {
                    log::warn!("SetWindowSubclass failed for Taskbar Thumbbar");
                    SUBCLASS_INSTALLED.store(false, Ordering::SeqCst);
                } else {
                    // Register global Win32 media hotkeys (100% safe with RAM trim and tray — not a hook)
                    let _ = RegisterHotKey(hwnd, HOTKEY_PREV, MOD_NOREPEAT, VK_MEDIA_PREV_TRACK as u32);
                    let _ = RegisterHotKey(hwnd, HOTKEY_PLAY_PAUSE, MOD_NOREPEAT, VK_MEDIA_PLAY_PAUSE as u32);
                    let _ = RegisterHotKey(hwnd, HOTKEY_NEXT, MOD_NOREPEAT, VK_MEDIA_NEXT_TRACK as u32);
                    let _ = RegisterHotKey(hwnd, HOTKEY_STOP, MOD_NOREPEAT, VK_MEDIA_STOP as u32);
                }
            }
        }
    }

    pub fn update_playing_state(playing: bool) {
        IS_PLAYING.store(playing, Ordering::Relaxed);
        on_main(move || {
            let mut lock = STATE.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(st) = lock.as_mut() {
                if st.buttons_added {
                    unsafe {
                        update_play_pause_button(st, playing);
                    }
                }
            }
        });
    }

    pub fn update_language() {
        let playing = IS_PLAYING.load(Ordering::Relaxed);
        on_main(move || {
            let mut lock = STATE.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(st) = lock.as_mut() {
                if st.buttons_added {
                    unsafe {
                        add_or_update_buttons(st, playing);
                    }
                }
            }
        });
    }

    unsafe fn add_or_update_buttons(st: &mut ThumbBarState, playing: bool) {
        let Some(icons) = st.icons.as_ref() else { return };
        if st.taskbar.is_null() || st.hwnd.is_null() { return; }

        let play_pause_icon = if playing { icons.pause } else { icons.play };
        let play_pause_tip = if playing {
            crate::i18n::tr3("Pause", "Пауза", "Пауза")
        } else {
            crate::i18n::tr3("Play", "Відтворити", "Воспроизведение")
        };

        let mut btn_prev: THUMBBUTTON = std::mem::zeroed();
        btn_prev.dwMask = THB_ICON | THB_TOOLTIP | THB_FLAGS;
        btn_prev.iId = THUMB_BTN_PREV;
        btn_prev.hIcon = icons.prev;
        btn_prev.dwFlags = THBF_ENABLED;
        btn_prev.szTip = str_to_u16_array(crate::i18n::tr3("Previous track", "Попередній трек", "Предыдущий трек"));

        let mut btn_play: THUMBBUTTON = std::mem::zeroed();
        btn_play.dwMask = THB_ICON | THB_TOOLTIP | THB_FLAGS;
        btn_play.iId = THUMB_BTN_PLAY_PAUSE;
        btn_play.hIcon = play_pause_icon;
        btn_play.dwFlags = THBF_ENABLED;
        btn_play.szTip = str_to_u16_array(play_pause_tip);

        let mut btn_next: THUMBBUTTON = std::mem::zeroed();
        btn_next.dwMask = THB_ICON | THB_TOOLTIP | THB_FLAGS;
        btn_next.iId = THUMB_BTN_NEXT;
        btn_next.hIcon = icons.next;
        btn_next.dwFlags = THBF_ENABLED;
        btn_next.szTip = str_to_u16_array(crate::i18n::tr3("Next track", "Наступний трек", "Следующий трек"));

        let buttons = [btn_prev, btn_play, btn_next];

        if !st.buttons_added {
            let hr = ((**st.taskbar).ThumbBarAddButtons)(st.taskbar as *mut c_void, st.hwnd, 3, buttons.as_ptr());
            if hr == 0 {
                st.buttons_added = true;
                log::info!("ThumbBarAddButtons succeeded");
            } else {
                log::debug!("ThumbBarAddButtons returned {:#x}", hr);
            }
        } else {
            let hr = ((**st.taskbar).ThumbBarUpdateButtons)(st.taskbar as *mut c_void, st.hwnd, 3, buttons.as_ptr());
            if hr != 0 {
                log::debug!("ThumbBarUpdateButtons returned {:#x}", hr);
            }
        }
    }

    unsafe fn update_play_pause_button(st: &ThumbBarState, playing: bool) {
        let Some(icons) = st.icons.as_ref() else { return };
        if st.taskbar.is_null() || st.hwnd.is_null() { return; }

        let icon = if playing { icons.pause } else { icons.play };
        let tip = if playing {
            crate::i18n::tr3("Pause", "Пауза", "Пауза")
        } else {
            crate::i18n::tr3("Play", "Відтворити", "Воспроизведение")
        };

        let mut btn: THUMBBUTTON = std::mem::zeroed();
        btn.dwMask = THB_ICON | THB_TOOLTIP | THB_FLAGS;
        btn.iId = THUMB_BTN_PLAY_PAUSE;
        btn.hIcon = icon;
        btn.dwFlags = THBF_ENABLED;
        btn.szTip = str_to_u16_array(tip);

        let hr = ((**st.taskbar).ThumbBarUpdateButtons)(st.taskbar as *mut c_void, st.hwnd, 1, &btn);
        if hr != 0 {
            log::debug!("ThumbBarUpdateButtons for play/pause returned {:#x}", hr);
        }
    }

    unsafe extern "system" fn subclass_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _uidsubclass: usize,
        _dwrefdata: usize,
    ) -> LRESULT {
        let created_msg = TASKBAR_CREATED_MSG.load(Ordering::Relaxed);
        if created_msg != 0 && msg == created_msg {
            let mut lock = STATE.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(st) = lock.as_mut() {
                st.buttons_added = false;
                add_or_update_buttons(st, IS_PLAYING.load(Ordering::Relaxed));
            }
            return 0;
        }

        if msg == WM_COMMAND {
            let notify_code = ((wparam >> 16) & 0xFFFF) as u32;
            let id = (wparam & 0xFFFF) as u32;

            if notify_code == THBN_CLICKED {
                if let Some(app) = APP_HANDLE.lock().unwrap_or_else(|e| e.into_inner()).clone() {
                    tauri::async_runtime::spawn(async move {
                        let state = app.state::<AppState>();
                        match id {
                            THUMB_BTN_PREV => {
                                log::info!("ThumbBar: Prev track clicked");
                                let _ = player::player_prev(state);
                            }
                            THUMB_BTN_PLAY_PAUSE => {
                                log::info!("ThumbBar: Play/Pause clicked");
                                player::player_toggle_pause(state);
                            }
                            THUMB_BTN_NEXT => {
                                log::info!("ThumbBar: Next track clicked");
                                let _ = player::player_next(state);
                            }
                            _ => {}
                        }
                    });
                }
                return 0;
            }
        } else if msg == WM_HOTKEY {
            let id = wparam as i32;
            if let Some(app) = APP_HANDLE.lock().unwrap_or_else(|e| e.into_inner()).clone() {
                tauri::async_runtime::spawn(async move {
                    let state = app.state::<AppState>();
                    match id {
                        HOTKEY_PREV => {
                            log::info!("Global HotKey: Prev track");
                            let _ = player::player_prev(state);
                        }
                        HOTKEY_PLAY_PAUSE => {
                            log::info!("Global HotKey: Play/Pause");
                            player::player_toggle_pause(state);
                        }
                        HOTKEY_NEXT => {
                            log::info!("Global HotKey: Next track");
                            let _ = player::player_next(state);
                        }
                        HOTKEY_STOP => {
                            log::info!("Global HotKey: Stop");
                            player::player_stop(state);
                        }
                        _ => {}
                    }
                });
            }
            return 0;
        } else if msg == WM_DESTROY {
            unsafe {
                let _ = UnregisterHotKey(hwnd, HOTKEY_PREV);
                let _ = UnregisterHotKey(hwnd, HOTKEY_PLAY_PAUSE);
                let _ = UnregisterHotKey(hwnd, HOTKEY_NEXT);
                let _ = UnregisterHotKey(hwnd, HOTKEY_STOP);
            }
            SUBCLASS_INSTALLED.store(false, Ordering::SeqCst);
            let _ = RemoveWindowSubclass(hwnd, Some(subclass_proc), SUBCLASS_ID);
            let _ = STATE.lock().unwrap_or_else(|e| e.into_inner()).take();
        }

        DefSubclassProc(hwnd, msg, wparam, lparam)
    }

    fn str_to_u16_array(s: &str) -> [u16; 260] {
        let mut arr = [0u16; 260];
        for (i, c) in s.encode_utf16().take(259).enumerate() {
            arr[i] = c;
        }
        arr
    }

    fn point_in_triangle(p: (f32, f32), a: (f32, f32), b: (f32, f32), c: (f32, f32)) -> bool {
        let sign = |p1: (f32, f32), p2: (f32, f32), p3: (f32, f32)| {
            (p1.0 - p3.0) * (p2.1 - p3.1) - (p2.0 - p3.0) * (p1.1 - p3.1)
        };
        let d1 = sign(p, a, b);
        let d2 = sign(p, b, c);
        let d3 = sign(p, c, a);
        let has_neg = (d1 < -0.001) || (d2 < -0.001) || (d3 < -0.001);
        let has_pos = (d1 > 0.001) || (d2 > 0.001) || (d3 > 0.001);
        !(has_neg && has_pos)
    }

    fn point_in_rect(p: (f32, f32), min_x: f32, min_y: f32, max_x: f32, max_y: f32) -> bool {
        p.0 >= min_x && p.0 <= max_x && p.1 >= min_y && p.1 <= max_y
    }

    fn create_custom_icon<F>(width: u32, height: u32, is_inside: F) -> Option<HICON>
    where
        F: Fn(f32, f32) -> bool,
    {
        unsafe {
            let mut bmi: BITMAPINFO = std::mem::zeroed();
            bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
            bmi.bmiHeader.biWidth = width as i32;
            bmi.bmiHeader.biHeight = -(height as i32);
            bmi.bmiHeader.biPlanes = 1;
            bmi.bmiHeader.biBitCount = 32;
            bmi.bmiHeader.biCompression = BI_RGB as u32;

            let hdc = CreateCompatibleDC(ptr::null_mut());
            let mut bits_ptr: *mut c_void = ptr::null_mut();
            let hbm_color = CreateDIBSection(hdc, &bmi, DIB_RGB_COLORS, &mut bits_ptr, ptr::null_mut(), 0);
            if hbm_color.is_null() || bits_ptr.is_null() {
                if !hdc.is_null() {
                    DeleteDC(hdc);
                }
                return None;
            }

            let slice = std::slice::from_raw_parts_mut(bits_ptr as *mut u8, (width * height * 4) as usize);

            const SAMPLES: usize = 4;
            const TOTAL_SAMPLES: f32 = (SAMPLES * SAMPLES) as f32;
            let step = 1.0 / SAMPLES as f32;
            let half_step = step * 0.5;

            for y in 0..height {
                for x in 0..width {
                    let mut hits = 0;
                    for sy in 0..SAMPLES {
                        for sx in 0..SAMPLES {
                            let px = x as f32 + (sx as f32) * step + half_step;
                            let py = y as f32 + (sy as f32) * step + half_step;
                            if is_inside(px, py) {
                                hits += 1;
                            }
                        }
                    }

                    let alpha = ((hits as f32 / TOTAL_SAMPLES) * 255.0).round() as u8;
                    let idx = ((y * width + x) * 4) as usize;
                    if alpha > 0 {
                        let val = ((240u32 * alpha as u32) / 255) as u8;
                        slice[idx + 0] = val;
                        slice[idx + 1] = val;
                        slice[idx + 2] = val;
                        slice[idx + 3] = alpha;
                    } else {
                        slice[idx + 0] = 0;
                        slice[idx + 1] = 0;
                        slice[idx + 2] = 0;
                        slice[idx + 3] = 0;
                    }
                }
            }

            let hbm_mask = CreateBitmap(width as i32, height as i32, 1, 1, ptr::null());
            let icon_info = ICONINFO {
                fIcon: 1,
                xHotspot: 0,
                yHotspot: 0,
                hbmMask: hbm_mask,
                hbmColor: hbm_color,
            };
            let hicon = CreateIconIndirect(&icon_info);

            DeleteObject(hbm_color);
            if !hbm_mask.is_null() {
                DeleteObject(hbm_mask);
            }
            if !hdc.is_null() {
                DeleteDC(hdc);
            }

            if !hicon.is_null() {
                Some(hicon)
            } else {
                None
            }
        }
    }

    fn create_prev_icon() -> Option<HICON> {
        create_custom_icon(24, 24, |x, y| {
            point_in_rect((x, y), 5.0, 5.0, 7.5, 19.0)
                || point_in_triangle((x, y), (8.0, 12.0), (18.5, 5.0), (18.5, 19.0))
        })
    }

    fn create_play_icon() -> Option<HICON> {
        create_custom_icon(24, 24, |x, y| {
            point_in_triangle((x, y), (7.5, 5.0), (7.5, 19.0), (18.5, 12.0))
        })
    }

    fn create_pause_icon() -> Option<HICON> {
        create_custom_icon(24, 24, |x, y| {
            point_in_rect((x, y), 6.5, 5.0, 10.0, 19.0)
                || point_in_rect((x, y), 14.0, 5.0, 17.5, 19.0)
        })
    }

    fn create_next_icon() -> Option<HICON> {
        create_custom_icon(24, 24, |x, y| {
            point_in_triangle((x, y), (5.5, 5.0), (5.5, 19.0), (16.0, 12.0))
                || point_in_rect((x, y), 16.5, 5.0, 19.0, 19.0)
        })
    }
}

#[cfg(not(windows))]
pub mod win {
    use tauri::AppHandle;
    pub fn init(_app: &AppHandle, _hwnd: *mut std::ffi::c_void) {}
    pub fn update_language() {}
    pub fn update_playing_state(_playing: bool) {}
}

pub use win::{init, update_language, update_playing_state};
