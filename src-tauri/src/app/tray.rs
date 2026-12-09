use std::sync::atomic::Ordering;
use std::sync::{Mutex, OnceLock};

use tauri::menu::{CheckMenuItem, CheckMenuItemBuilder, MenuBuilder, MenuItem, MenuItemBuilder};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, Wry};

use super::state::AppState;
use crate::i18n::tr3;

const ID_SHOW: &str = "tray_show";
const ID_OPEN_CINEMA: &str = "tray_open_cinema";
const ID_RESTART_UI: &str = "tray_restart_ui";
const ID_MINIMIZE_TO_TRAY: &str = "tray_minimize_to_tray";
const ID_QUIT: &str = "tray_quit";

const CINEMA_TRAY_ID: &str = "cinema_tray";
const ID_CINEMA_SHOW: &str = "cinema_tray_show";
const ID_CINEMA_NEW: &str = "cinema_tray_new";
const ID_CINEMA_CLOSE: &str = "cinema_tray_close";

static CINEMA_TRAY: OnceLock<tauri::tray::TrayIcon> = OnceLock::new();

struct TrayMenuHandles {
    show_item: MenuItem<Wry>,
    cinema_item: MenuItem<Wry>,
    restart_item: MenuItem<Wry>,
    minimize_item: CheckMenuItem<Wry>,
    quit_item: MenuItem<Wry>,
    cinema_show_item: MenuItem<Wry>,
    cinema_new_item: MenuItem<Wry>,
    cinema_close_item: MenuItem<Wry>,
}

static TRAY_MENUS: OnceLock<Mutex<TrayMenuHandles>> = OnceLock::new();

pub fn update_language() {
    let Some(lock) = TRAY_MENUS.get() else { return };
    if let Ok(h) = lock.lock() {
        let _ = h.show_item.set_text(tr3("Show / Hide", "Показати / приховати", "Показать / скрыть"));
        let _ = h.cinema_item.set_text(tr3("🎬 Cinema Video Player (Beta)", "🎬 Відеоплеєр Cinema (Beta)", "🎬 Видеоплеер Cinema (Beta)"));
        let _ = h.restart_item.set_text(tr3("Restart Interface", "Перезапустити інтерфейс", "Перезапустить интерфейс"));
        let _ = h.minimize_item.set_text(tr3("Minimize to tray on close", "Згортати в трей під час закриття", "Сворачивать в трей при закрытии"));
        let _ = h.quit_item.set_text(tr3("Quit", "Вихід", "Выход"));
        let _ = h.cinema_show_item.set_text(tr3("Show / Hide Cinema", "Показати / приховати Cinema", "Показать / скрыть Cinema"));
        let _ = h.cinema_new_item.set_text(tr3("🎬 New Window (Ctrl+N)", "🎬 Нове вікно (Ctrl+N)", "🎬 Новое окно (Ctrl+N)"));
        let _ = h.cinema_close_item.set_text(tr3("Close All Cinema Windows", "Закрити всі вікна Cinema", "Закрыть все окна Cinema"));
    }
}

static IS_RESTARTING_UI: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
static TRIM_GENERATION: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn is_restarting_ui() -> bool {
    IS_RESTARTING_UI.load(Ordering::SeqCst)
}

/// Shows or hides Cinema's separate tray icon at runtime — the tray icon
/// itself is created once in `setup()` (Tauri has no "add a tray icon
/// later" API worth reaching for here) and just toggled visible/hidden,
/// which is cheap and instant, unlike tearing down and rebuilding it.
pub fn set_cinema_tray_visible(visible: bool) {
    if let Some(tray) = CINEMA_TRAY.get() {
        let _ = tray.set_visible(visible);
    }
}

pub fn cancel_scheduled_trim() {
    TRIM_GENERATION.fetch_add(1, Ordering::SeqCst);
}

pub const CINEMA_ICON_BYTES: &[u8] = include_bytes!("../../icons/cinema-tray-64.png");

pub fn get_cinema_icon() -> Option<tauri::image::Image<'static>> {
    let cinema_icon_rgba = image::load_from_memory(CINEMA_ICON_BYTES).ok()?.into_rgba8();
    let (cinema_icon_w, cinema_icon_h) = cinema_icon_rgba.dimensions();
    Some(tauri::image::Image::new_owned(cinema_icon_rgba.into_raw(), cinema_icon_w, cinema_icon_h))
}

pub fn schedule_debounced_trim(app: &AppHandle) {
    // `try_state` — this runs from window-event handlers that can fire
    // during app teardown, after `AppState` may already be unmanaged;
    // `state()` panics in that case instead of just skipping the trim.
    let Some(state) = app.try_state::<AppState>() else { return };
    let studio_trim = state.trim_ram_in_tray.load(Ordering::Relaxed);
    let cinema_trim = state.cinema_trim_ram_in_tray.load(Ordering::Relaxed);

    // If neither Studio nor Cinema has RAM trim enabled, do nothing
    if !studio_trim && !cinema_trim {
        return;
    }
    let gen = TRIM_GENERATION.fetch_add(1, Ordering::SeqCst) + 1;
    let app_handle = app.clone();

    std::thread::spawn(move || {
        // Debounce 600ms to ignore rapid minimize / unminimize clicks
        std::thread::sleep(std::time::Duration::from_millis(600));
        if TRIM_GENERATION.load(Ordering::SeqCst) != gen {
            return;
        }

        let main_window = app_handle.get_webview_window(super::events::MAIN_WINDOW);
        let cinema_windows = get_all_cinema_windows(&app_handle);

        // Safety Invariant 1: NEVER trim if any window is open and active on screen!
        let main_is_active = main_window
            .as_ref()
            .map_or(false, |w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false));

        let cinema_is_active = cinema_windows
            .iter()
            .any(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false));

        if main_is_active || cinema_is_active {
            return;
        }

        // Safety Invariant 2: At least one background subsystem must have authorized trimming.
        let main_authorizes = main_window.is_some() && studio_trim;
        let cinema_authorizes = !cinema_windows.is_empty() && cinema_trim;

        if !main_authorizes && !cinema_authorizes {
            return;
        }

        // All windows are safely in background / tray and trim is authorized.
        trim_webview2_memory_only();
    });
}

#[cfg(windows)]
pub fn trim_webview2_memory_only() {
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcessId, OpenProcess, SetProcessWorkingSetSize, PROCESS_SET_QUOTA, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows_sys::Win32::Foundation::CloseHandle;

    let current_pid = unsafe { GetCurrentProcessId() };
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == -1isize as _ || snapshot.is_null() {
        return;
    }

    let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;

    // WebView2's renderer/GPU worker processes are children of the
    // msedgewebview2.exe *browser* process, not direct children of this
    // process — so matching only `ppid == current_pid` would miss them.
    // Walk the full pid/ppid tree (over EVERY process, not just
    // webview2-named ones, since a name-only filter can't tell "this
    // process's ancestor chain leads back to us" from "some unrelated
    // msedgewebview2.exe elsewhere on the system" without it) and collect
    // every actual descendant of this process, matching by name only
    // within that descendant set.
    let mut all_pairs: Vec<(u32, u32, bool)> = Vec::new(); // (pid, ppid, is_webview2)
    if unsafe { Process32FirstW(snapshot, &mut entry) } != 0 {
        loop {
            let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
            all_pairs.push((entry.th32ProcessID, entry.th32ParentProcessID, name.to_lowercase().contains("msedgewebview2.exe")));
            if unsafe { Process32NextW(snapshot, &mut entry) } == 0 {
                break;
            }
        }
    }
    unsafe { CloseHandle(snapshot) };

    let mut descendant_pids: Vec<u32> = all_pairs.iter().filter(|(_, ppid, _)| *ppid == current_pid).map(|(pid, _, _)| *pid).collect();
    let mut i = 0;
    while i < descendant_pids.len() {
        let parent = descendant_pids[i];
        for &(pid, ppid, _) in &all_pairs {
            if ppid == parent && !descendant_pids.contains(&pid) {
                descendant_pids.push(pid);
            }
        }
        i += 1;
    }

    let all_target_pids: Vec<u32> = all_pairs
        .into_iter()
        .filter(|(pid, _, is_webview2)| *is_webview2 && descendant_pids.contains(pid))
        .map(|(pid, _, _)| pid)
        .collect();

    if all_target_pids.is_empty() {
        return;
    }

    // Safety: only target processes that are children or grandchildren of wavedrift.exe
    // NEVER target current_pid (wavedrift.exe host) so the audio engine remains 100% in RAM!
    let mut trimmed_count = 0;
    for pid in all_target_pids {
        if pid == current_pid {
            continue;
        }
        unsafe {
            let h = OpenProcess(PROCESS_SET_QUOTA | PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if !h.is_null() && h != -1isize as _ {
                SetProcessWorkingSetSize(h, usize::MAX, usize::MAX);
                CloseHandle(h);
                trimmed_count += 1;
            }
        }
    }
    log::info!("Trimmed Working Set for {} WebView2 worker processes (audio host untouched)", trimmed_count);
}

#[cfg(not(windows))]
pub fn trim_webview2_memory_only() {}

#[cfg(windows)]
pub fn has_live_webview_process() -> bool {
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS,
    };
    use windows_sys::Win32::System::Threading::GetCurrentProcessId;
    use windows_sys::Win32::Foundation::CloseHandle;

    let current_pid = unsafe { GetCurrentProcessId() };
    let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
    if snapshot == -1isize as _ || snapshot.is_null() {
        return true; // Fail open
    }

    let mut entry: PROCESSENTRY32W = unsafe { std::mem::zeroed() };
    entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;

    let mut direct_child_pids = Vec::new();
    let mut all_processes: Vec<(u32, u32)> = Vec::new();

    if unsafe { Process32FirstW(snapshot, &mut entry) } != 0 {
        loop {
            let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
            let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
            if name.to_lowercase().contains("msedgewebview2.exe") {
                if entry.th32ParentProcessID == current_pid {
                    direct_child_pids.push(entry.th32ProcessID);
                }
                all_processes.push((entry.th32ProcessID, entry.th32ParentProcessID));
            }
            if unsafe { Process32NextW(snapshot, &mut entry) } == 0 {
                break;
            }
        }
    }
    unsafe { CloseHandle(snapshot) };

    if direct_child_pids.is_empty() {
        return false;
    }

    // A healthy WebView2 instance always runs worker child processes (renderer and/or GPU)
    // under the main browser coordinator process. If none exist, the renderer has crashed.
    let has_subprocesses = all_processes.iter().any(|(_, parent_pid)| {
        direct_child_pids.contains(parent_pid)
    });

    has_subprocesses
}

#[cfg(not(windows))]
pub fn has_live_webview_process() -> bool {
    true
}

pub fn is_webview_healthy(window: &tauri::WebviewWindow) -> bool {
    if !has_live_webview_process() {
        return false;
    }
    window.eval("void 0").is_ok()
}

pub fn restart_webview_window(app_handle: &AppHandle) {
    if IS_RESTARTING_UI.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return;
    }

    let remembered_url = app_handle
        .get_webview_window(super::events::MAIN_WINDOW)
        .and_then(|w| w.url().ok())
        .map(tauri::WebviewUrl::External);

    if let Some(old_win) = app_handle.get_webview_window(super::events::MAIN_WINDOW) {
        crate::window_geom::save_current(&old_win);
        let _ = old_win.destroy();
    }

    let app = app_handle.clone();
    std::thread::spawn(move || {
        struct ResetGuard;
        impl Drop for ResetGuard {
            fn drop(&mut self) {
                IS_RESTARTING_UI.store(false, Ordering::SeqCst);
            }
        }
        let _guard = ResetGuard;

        let wait_start = std::time::Instant::now();
        while app.get_webview_window(super::events::MAIN_WINDOW).is_some() && wait_start.elapsed() < std::time::Duration::from_secs(2) {
            std::thread::sleep(std::time::Duration::from_millis(25));
        }

        std::thread::sleep(std::time::Duration::from_millis(50));

        let geometry = crate::window_geom::load().unwrap_or_else(crate::window_geom::default_geometry);

        let target_url = remembered_url.unwrap_or_else(|| {
            #[cfg(any(dev, debug_assertions))]
            if let Some(ref dev_url) = app.config().build.dev_url {
                return tauri::WebviewUrl::External(dev_url.clone());
            }
            tauri::WebviewUrl::default()
        });

        let builder = tauri::WebviewWindowBuilder::new(
            &app,
            super::events::MAIN_WINDOW,
            target_url,
        )
        .title("Wavedrift")
        .inner_size(geometry.width as f64, geometry.height as f64)
        .min_inner_size(1280.0, 720.0)
        .resizable(true)
        .decorations(false)
        .shadow(true)
        .visible(false);

        match builder.build() {
            Ok(new_win) => {
                super::webview_harden::harden(&new_win);
                super::taskbar::configure_studio_window(&new_win);
                crate::window_geom::apply_and_show(&new_win, geometry);
                let _ = new_win.show();
                let _ = new_win.set_focus();
                #[cfg(windows)]
                if let Ok(hwnd) = new_win.hwnd() {
                    super::thumbbar::init(&app, hwnd.0 as windows_sys::Win32::Foundation::HWND);
                }
                log::info!("Wavedrift GUI successfully recreated and restored.");
            }
            Err(e) => {
                log::error!("Failed to recreate WebviewWindow: {}", e);
            }
        }
    });
}

pub fn show_window(app: &AppHandle) {
    let window_opt = app.get_webview_window(super::events::MAIN_WINDOW);

    if window_opt.as_ref().map_or(true, |w| !is_webview_healthy(w)) {
        log::warn!("Main window is missing or WebView2 is unhealthy — recreating GUI...");
        restart_webview_window(app);
        return;
    }

    let window = window_opt.unwrap();
    cancel_scheduled_trim();
    if crate::window_geom::is_hidden(&window) {
        let geometry = crate::window_geom::load().unwrap_or_else(crate::window_geom::default_geometry);
        crate::window_geom::apply_and_show(&window, geometry);
    } else {
        let _ = window.unminimize();
    }
    let _ = window.show();
    let _ = window.set_focus();
    let _ = super::events::emit(app, super::events::WINDOW_VISIBILITY, true);
    let state = app.state::<AppState>();
    let snap = state.player.snapshot();
    let _ = super::events::emit(
        app,
        super::events::PLAYER_PROGRESS,
        super::events::ProgressPayload { position_ms: snap.position_ms, duration_ms: snap.duration_ms },
    );
}

pub fn toggle_window_visibility(app: &AppHandle) {
    let window_opt = app.get_webview_window(super::events::MAIN_WINDOW);
    if window_opt.as_ref().map_or(true, |w| !is_webview_healthy(w)) {
        show_window(app);
        return;
    }

    let w = window_opt.unwrap();
    let visible = w.is_visible().unwrap_or(true);
    if visible && !crate::window_geom::is_hidden(&w) {
        crate::window_geom::save_current(&w);
        let _ = super::events::emit(app, super::events::WINDOW_VISIBILITY, false);
        schedule_debounced_trim(app);
        let _ = w.hide();
    } else {
        show_window(app);
    }
}

/// Tray icon + menu, using only Tauri's high-level tray/menu APIs (no raw
/// Win32) — this project defers raw window-management code (see project
/// memory `project_audioplayer_window_webview_checklist`) until it can be
/// verified without live native-window testing.
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    let state = app.state::<AppState>();
    let minimize_to_tray = state.minimize_to_tray.load(Ordering::Relaxed);

    let show_item = MenuItemBuilder::with_id(ID_SHOW, tr3("Show / Hide", "Показати / приховати", "Показать / скрыть")).build(app)?;
    let cinema_item = MenuItemBuilder::with_id(ID_OPEN_CINEMA, tr3("🎬 Cinema Video Player (Beta)", "🎬 Відеоплеєр Cinema (Beta)", "🎬 Видеоплеер Cinema (Beta)")).build(app)?;
    let restart_item = MenuItemBuilder::with_id(ID_RESTART_UI, tr3("Restart Interface", "Перезапустити інтерфейс", "Перезапустить интерфейс")).build(app)?;
    let minimize_item = CheckMenuItemBuilder::with_id(ID_MINIMIZE_TO_TRAY, tr3("Minimize to tray on close", "Згортати в трей під час закриття", "Сворачивать в трей при закрытии"))
        .checked(minimize_to_tray)
        .build(app)?;
    let quit_item = MenuItemBuilder::with_id(ID_QUIT, tr3("Quit", "Вихід", "Выход")).build(app)?;
    let menu = MenuBuilder::new(app)
        .item(&show_item)
        .item(&cinema_item)
        .item(&restart_item)
        .separator()
        .item(&minimize_item)
        .separator()
        .item(&quit_item)
        .build()?;

    let minimize_item_clone = minimize_item.clone();

    // Reverted: the custom placeholder icon was meant for a SEPARATE
    // Cinema tray entry, not this (Studio's) tray icon — this one goes
    // back to the app's own default icon, unchanged from before.
    TrayIconBuilder::new()
        .icon(app.default_window_icon().cloned().ok_or_else(|| {
            tauri::Error::AssetNotFound("default window icon missing for tray".into())
        })?)
        .tooltip("Wavedrift")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                toggle_window_visibility(tray.app_handle());
            }
        })
        .on_menu_event(move |app, event| match event.id().0.as_str() {
            ID_SHOW => toggle_window_visibility(app),
            ID_OPEN_CINEMA => {
                let state = app.state::<AppState>();
                if state.cinema_enabled.load(Ordering::Relaxed) {
                    let _ = crate::commands::video::open_video_window_impl(app.clone(), None, false);
                } else {
                    // Beta feature is off — don't silently spin up a whole
                    // second WebView2 window the user disabled; just bring
                    // the main window forward where they can turn it on.
                    toggle_window_visibility(app);
                }
            }
            ID_RESTART_UI => {
                log::info!("Manual UI restart requested from tray menu");
                restart_webview_window(app);
            }
            ID_MINIMIZE_TO_TRAY => {
                let state = app.state::<AppState>();
                let now = !state.minimize_to_tray.load(Ordering::Relaxed);
                state.minimize_to_tray.store(now, Ordering::Relaxed);
                let _ = minimize_item_clone.set_checked(now);
                if let Ok(conn) = state.db.get() {
                    let _ = conn.execute(
                        "INSERT INTO ui_state (key, value) VALUES ('minimize_to_tray', ?1)
                         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                        [if now { "1" } else { "0" }],
                    );
                }
            }
            ID_QUIT => app.exit(0),
            _ => {}
        })
        .build(app)?;

    // Cinema's own, separate tray icon — opt-in (off by default; Studio's
    // tray above already has a menu item to open Cinema regardless of
    // this). Built once here and toggled visible/hidden at runtime via
    // `set_cinema_tray_visible` (see `commands::system::system_set_cinema_separate_tray`).
    let cinema_separate_tray = state.cinema_separate_tray.load(Ordering::Relaxed);

    let cinema_icon = get_cinema_icon()
        .ok_or_else(|| tauri::Error::AssetNotFound("failed to decode Cinema tray icon".into()))?;

    let cinema_show_item = MenuItemBuilder::with_id(ID_CINEMA_SHOW, tr3("Show / Hide Cinema", "Показати / приховати Cinema", "Показать / скрыть Cinema")).build(app)?;
    let cinema_new_item = MenuItemBuilder::with_id(ID_CINEMA_NEW, tr3("🎬 New Window (Ctrl+N)", "🎬 Нове вікно (Ctrl+N)", "🎬 Новое окно (Ctrl+N)")).build(app)?;
    let cinema_close_item = MenuItemBuilder::with_id(ID_CINEMA_CLOSE, tr3("Close All Cinema Windows", "Закрити всі вікна Cinema", "Закрыть все окна Cinema")).build(app)?;

    let _ = TRAY_MENUS.set(Mutex::new(TrayMenuHandles {
        show_item,
        cinema_item,
        restart_item,
        minimize_item,
        quit_item,
        cinema_show_item: cinema_show_item.clone(),
        cinema_new_item: cinema_new_item.clone(),
        cinema_close_item: cinema_close_item.clone(),
    }));
    let cinema_menu = MenuBuilder::new(app)
        .item(&cinema_show_item)
        .item(&cinema_new_item)
        .separator()
        .item(&cinema_close_item)
        .build()?;

    let cinema_tray = TrayIconBuilder::with_id(CINEMA_TRAY_ID)
        .icon(cinema_icon)
        .tooltip("Wavedrift Cinema")
        .menu(&cinema_menu)
        .show_menu_on_left_click(false)
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                toggle_cinema_window_visibility(tray.app_handle());
            }
        })
        .on_menu_event(|app, event| match event.id().0.as_str() {
            ID_CINEMA_SHOW => toggle_cinema_window_visibility(app),
            ID_CINEMA_NEW => {
                let _ = crate::commands::video::open_video_window_impl(app.clone(), None, true);
            }
            ID_CINEMA_CLOSE => {
                let windows = get_all_cinema_windows(app);
                for w in windows {
                    let _ = w.emit_to(w.label(), "video:pause", ());
                    let _ = w.close();
                }
            }
            _ => {}
        })
        .build(app)?;
    // No builder-level `.visible()` in this Tauri version — set it right
    // after construction instead (a tray icon is visible by default).
    let _ = cinema_tray.set_visible(cinema_separate_tray);
    let _ = CINEMA_TRAY.set(cinema_tray);

    Ok(())
}

pub fn get_all_cinema_windows(app: &AppHandle) -> Vec<tauri::WebviewWindow> {
    // `window_is_real` excludes a ghost label (`build()` claimed success
    // but the window never actually materialized — see its doc comment in
    // video.rs) from every consumer of this list: the trim safety
    // invariants, the tray's show/hide/minimize toggle, and "close all".
    app.webview_windows()
        .into_iter()
        .filter(|(k, w)| (k == super::events::VIDEO_WINDOW || k.starts_with("video-")) && crate::commands::video::window_is_real(w))
        .map(|(_, w)| w)
        .collect()
}

fn toggle_cinema_window_visibility(app: &AppHandle) {
    let Some(state) = app.try_state::<AppState>() else { return };
    if !state.cinema_enabled.load(Ordering::Relaxed) {
        return;
    }
    let windows = get_all_cinema_windows(app);
    if windows.is_empty() {
        let _ = crate::commands::video::open_video_window_impl(app.clone(), None, false);
        return;
    }

    // Check if at least one Cinema window is currently open and visible on screen
    let any_visible = windows.iter().any(|w| {
        w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false)
    });

    if any_visible {
        // Master Toggle: primary window hides to tray (it's pre-created at
        // startup and tray-managed, same as the main Studio window).
        // Secondary (multi-window) instances get MINIMIZED instead of
        // hidden — hiding them would strand them with no way back except
        // this exact toggle, since unlike the primary they aren't tracked
        // anywhere else; disabling the Cinema tray icon or Cinema itself
        // afterward would leave their WebView2 processes orphaned with no
        // UI left to reach them at all. Minimized windows stay reachable
        // from the taskbar regardless of what happens to the tray icon.
        for w in &windows {
            let _ = w.emit_to(w.label(), "video:pause", ());
            if w.label() == super::events::VIDEO_WINDOW {
                let _ = w.hide();
            } else {
                let _ = w.minimize();
            }
        }
        schedule_debounced_trim(app);
    } else {
        // Restore ALL Cinema windows to screen
        cancel_scheduled_trim();
        for w in &windows {
            super::taskbar::configure_cinema_window(w);
            let _ = w.unminimize();
            let _ = w.show();
        }
        if let Some(last) = windows.last() {
            let _ = last.set_focus();
        }
    }
}
