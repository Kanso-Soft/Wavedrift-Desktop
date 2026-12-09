use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

static SAFE_MODE_ACTIVE: AtomicBool = AtomicBool::new(false);
static SAFE_MODE_REASON: Mutex<Option<&'static str>> = Mutex::new(None);

/// Safe Mode is opt-in only, entered by holding Shift at launch — no
/// automatic "last session looked like it crashed" heuristic. That auto-
/// detection (a vectored exception handler writing a flag file on a fatal
/// Windows exception, checked here on the next launch) used to exist but
/// was removed: it fired even on ordinary quits shortly after changing DSP
/// settings, false-positiving into this dialog for users who never
/// actually crashed. Shift-at-launch is deliberate and unambiguous — no
/// heuristic needed.
pub fn init() {
    #[cfg(target_os = "windows")]
    {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_SHIFT};
        // Check if Shift key is held down on process launch
        let is_shift_down = (unsafe { GetAsyncKeyState(VK_SHIFT as i32) } as u16 & 0x8000) != 0;
        if is_shift_down {
            log::info!("Shift key held at startup — activating Safe Mode!");
            SAFE_MODE_ACTIVE.store(true, Ordering::SeqCst);
            if let Ok(mut r) = SAFE_MODE_REASON.lock() {
                *r = Some("shift_key");
            }
        }
    }
}

pub fn is_safe_mode_active() -> bool {
    SAFE_MODE_ACTIVE.load(Ordering::SeqCst)
}

pub fn safe_mode_reason() -> Option<&'static str> {
    SAFE_MODE_REASON.lock().ok().and_then(|g| *g)
}

pub fn reset_safe_mode() {
    SAFE_MODE_ACTIVE.store(false, Ordering::SeqCst);
    if let Ok(mut r) = SAFE_MODE_REASON.lock() {
        *r = None;
    }
}
