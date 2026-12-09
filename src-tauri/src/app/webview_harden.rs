//! Post-creation WebView2 hardening applied to every webview this app
//! creates: the Studio "main" window, the primary Cinema "video" window,
//! dynamic multi-window "video-N" instances, and the watchdog-recreated
//! main window (see `app::tray::restart_webview_window`).
//!
//! Two independent things happen here, both reached only through the raw
//! WebView2 COM objects Tauri exposes via `WebviewWindow::with_webview` —
//! Tauri's public `WebviewWindowBuilder` has no method for either of these,
//! and two of our four window-creation sites (the `main`/`video` windows
//! declared in `tauri.conf.json`) never go through a builder we control at
//! all, so build-time configuration isn't an option regardless:
//!
//! 1. The native right-click context menu (Inspect Element, View page
//!    source, Reload, ...) is turned off via
//!    `ICoreWebView2Settings::SetAreDefaultContextMenusEnabled(false)`.
//!    This is the exact call wry's own `with_default_context_menus(false)`
//!    builder extension makes at build time — we just make it ourselves,
//!    after the fact, since Tauri doesn't expose that extension method.
//!
//! 2. A narrow set of browser-chrome accelerator keys — the devtools
//!    variants other than F12, view-source, and Ctrl+R reload — are
//!    suppressed via the `AcceleratorKeyPressed` COM event on
//!    `ICoreWebView2Controller`: Ctrl+Shift+I / Ctrl+Shift+J /
//!    Ctrl+Shift+C / Ctrl+U / Ctrl+R. F5 itself (and Ctrl+F5 / Shift+F5,
//!    which key off VK_F5, not 'R') is deliberately left alone, same as
//!    F12 — the user wants a dedicated, hard-to-fat-finger reload key kept
//!    for debugging, while Ctrl+R (easy to hit by muscle memory, and an
//!    accidental reload wipes in-memory player/queue state) is suppressed.
//!    This is deliberately NOT `with_browser_accelerator_keys(false)`
//!    (wry's other extension method): that toggle is all-or-nothing per
//!    WebView2's own `SetAreBrowserAcceleratorKeysEnabled`, and would take
//!    F12 down with everything else. F12 is never touched by this module.
//!
//!    Suppression uses `ICoreWebView2AcceleratorKeyPressedEventArgs2::
//!    SetIsBrowserAcceleratorKeyEnabled(false)` rather than the base
//!    interface's `SetHandled(true)` — `Handled` consumes the key entirely
//!    (the web page never sees it), which would silently break this app's
//!    OWN use of Ctrl+Shift+C in the Cinema window (copy screenshot, see
//!    `src/video/VideoPlayerApp.tsx`). `SetIsBrowserAcceleratorKeyEnabled`
//!    only turns off WebView2's default handling and still delivers the
//!    keydown to the page, so app-level shortcuts on the same physical key
//!    combo keep working. We fall back to `SetHandled(true)` only if the
//!    args2 cast fails (pre-1.0.1587 WebView2 runtime).
//!
//! The registered closure is intentionally kept free of anything that
//! could panic (no `unwrap`/`expect`/lock-`.unwrap()`/indexing) and free of
//! any re-entrant call back into WebView2 (no message pumping, no
//! `emit`) — it runs directly on the UI thread inside WebView2's own
//! key-message handling, and this crate builds with `panic = "abort"` in
//! release, so a panic here would take the whole process down. It also
//! captures no strong reference back to the controller/webview/window
//! (the `sender` argument is ignored, never stashed) so it can't create a
//! refcount cycle that outlives `WebviewWindow` — the handler and its
//! registration are torn down together with the controller when wry's
//! `InnerWebView::drop` calls `controller.Close()`.

#[cfg(windows)]
use webview2_com::AcceleratorKeyPressedEventHandler;
#[cfg(windows)]
use webview2_com::Microsoft::Web::WebView2::Win32::{
    ICoreWebView2AcceleratorKeyPressedEventArgs, ICoreWebView2AcceleratorKeyPressedEventArgs2,
    ICoreWebView2Controller,
};
#[cfg(windows)]
use windows_core::Interface;
#[cfg(windows)]
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_SHIFT};

// Virtual-key codes (see winuser.h). Letters are their own ASCII codes.
#[cfg(windows)]
const VK_C: u32 = 0x43;
#[cfg(windows)]
const VK_F: u32 = 0x46;
#[cfg(windows)]
const VK_I: u32 = 0x49;
#[cfg(windows)]
const VK_J: u32 = 0x4A;
#[cfg(windows)]
const VK_R: u32 = 0x52;
#[cfg(windows)]
const VK_U: u32 = 0x55;
#[cfg(windows)]
const VK_F3: u32 = 0x72;
/// Never suppressed — checked first, unconditionally, before anything else.
#[cfg(windows)]
const VK_F12: u32 = 0x7B;

/// Applies both hardening steps to `window`. Safe to call for every window
/// this app creates. Call it BEFORE `show()`/`set_focus()` on that same
/// window handle — `with_webview` dispatches through the same main-thread
/// event queue Tauri uses for `show()`, so ordering it first guarantees the
/// webview is never shown to the user with native menus/accelerators still
/// live, even though (when called from a background builder thread) this
/// function itself returns before the closure has actually run.
///
/// No-op on non-Windows targets.
pub fn harden(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        let label = window.label().to_string();
        let label_for_err = label.clone();
        let result = window.with_webview(move |webview| {
            let controller = webview.controller();
            apply(&controller, &label);
        });
        if let Err(e) = result {
            log::warn!("webview_harden[{label_for_err}]: with_webview dispatch failed: {e}");
        }
    }
    #[cfg(not(windows))]
    {
        let _ = window;
    }
}

#[cfg(windows)]
fn apply(controller: &ICoreWebView2Controller, label: &str) {
    unsafe {
        match controller.CoreWebView2().and_then(|core| core.Settings()) {
            Ok(settings) => {
                if let Err(e) = settings.SetAreDefaultContextMenusEnabled(false) {
                    log::warn!("webview_harden[{label}]: SetAreDefaultContextMenusEnabled failed: {e}");
                }
            }
            Err(e) => log::warn!("webview_harden[{label}]: could not reach Settings: {e}"),
        }

        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(
            move |_sender: Option<ICoreWebView2Controller>,
                  args: Option<ICoreWebView2AcceleratorKeyPressedEventArgs>| {
                if let Some(args) = args {
                    suppress_if_targeted(&args);
                }
                Ok(())
            },
        ));

        let mut token: i64 = 0;
        if let Err(e) = controller.add_AcceleratorKeyPressed(&handler, &mut token) {
            log::warn!("webview_harden[{label}]: add_AcceleratorKeyPressed failed: {e}");
        } else {
            log::info!("webview_harden[{label}]: context menu disabled, accelerator-key guard installed");
        }
    }
}

/// Runs directly on WebView2's UI-thread key handling — must stay
/// panic-free and must not re-enter WebView2 (no pumping, no `emit`).
#[cfg(windows)]
fn suppress_if_targeted(args: &ICoreWebView2AcceleratorKeyPressedEventArgs) {
    let mut vk: u32 = 0;
    if unsafe { args.VirtualKey(&mut vk) }.is_err() {
        return;
    }

    // Hard guard: F12 (devtools) is never suppressed, regardless of the
    // match table below or any modifier state.
    if vk == VK_F12 || !should_suppress(vk) {
        return;
    }

    // Prefer disabling just the browser's own default action for this key
    // — the keydown still reaches the page, so it can't collide with any
    // app-level shortcut bound to the same combo. Only fall back to fully
    // consuming the event (which WOULD hide it from the page) on a WebView2
    // runtime old enough not to support args2.
    match args.cast::<ICoreWebView2AcceleratorKeyPressedEventArgs2>() {
        Ok(args2) => {
            let _ = unsafe { args2.SetIsBrowserAcceleratorKeyEnabled(false) };
        }
        Err(_) => {
            let _ = unsafe { args.SetHandled(true) };
        }
    }
}

#[cfg(windows)]
fn should_suppress(vk: u32) -> bool {
    let ctrl = key_down(VK_CONTROL as i32);
    let shift = key_down(VK_SHIFT as i32);

    match vk {
        // Ctrl+Shift+I / J / C — DevTools (Elements/Console/inspect-element
        // picker). Gated on Shift too: plain Ctrl+C is copy, plain Ctrl+I is
        // an app hotkey (src/video/videoSettings.ts) — only the Shift
        // combination is devtools-flavored and safe to touch.
        VK_I | VK_J | VK_C => ctrl && shift,
        // Ctrl+U — View page source.
        VK_U => ctrl,
        // Ctrl+R — Reload. Suppressed deliberately: easy to trigger by
        // muscle memory and an accidental reload wipes in-memory
        // player/queue state. F5 itself (and Ctrl+F5 / Shift+F5, which are
        // keyed on VK_F5, not VK_R) is intentionally left alone — same as
        // F12, it's the user's deliberate "I mean to reload" key for
        // debugging.
        VK_R => ctrl,
        // Ctrl+F — Find on page. F3 — Find next.
        // Suppressed deliberately: completely disables the Chromium/WebView2
        // native "Find on page" floating bar overlay ([ | ∧ ∨ ≡ ✕ ]).
        VK_F => ctrl,
        VK_F3 => true,
        _ => false,
    }
}

#[cfg(windows)]
fn key_down(vk: i32) -> bool {
    (unsafe { GetKeyState(vk) } as u16 & 0x8000) != 0
}
