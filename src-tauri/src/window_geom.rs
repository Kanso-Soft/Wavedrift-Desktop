//! Window geometry: persisted across restarts, read/written directly via
//! `GetWindowPlacement`/`SetWindowPlacement` instead of Tauri-level window APIs.
//!
//! Provides atomic geometry restore across minimize/maximize/tray transitions,
//! preventing window sliding and clamping coordinates to monitor work area.

use serde::{Deserialize, Serialize};
use std::mem::size_of;

#[cfg(windows)]
use windows_sys::Win32::Foundation::{HWND, RECT};
#[cfg(windows)]
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromRect, MONITORINFO, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTOPRIMARY,
};
#[cfg(windows)]
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetWindowPlacement, IsWindowVisible, SetWindowPlacement, SW_SHOWMAXIMIZED, SW_SHOWMINIMIZED,
    SW_SHOWNORMAL, WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED,
};

// Kept in sync with tauri.conf.json's window minWidth/minHeight/width/height.
const MIN_W: i32 = 1280;
const MIN_H: i32 = 720;
const DEFAULT_GEOMETRY: WindowGeometry = WindowGeometry { x: 0, y: 0, width: 1280, height: 800, maximized: false };

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq)]
pub struct WindowGeometry {
    /// Outer rect of the *restored* ("normal") window, physical px, screen coordinates.
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub maximized: bool,
}

/// Pure — no Win32, no window handle, unit-testable without a display.
/// `work` is `(x, y, width, height)` of the target monitor's work area.
pub fn sanitize(g: WindowGeometry, work: (i32, i32, i32, i32)) -> WindowGeometry {
    let (wx, wy, ww, wh) = work;
    let (mut w, mut h) = (g.width, g.height);
    if w <= 0 || h <= 0 {
        w = DEFAULT_GEOMETRY.width;
        h = DEFAULT_GEOMETRY.height;
    }
    // Never wider/taller than the work area; never below the configured
    // minimum unless the work area itself is smaller than that minimum.
    w = w.min(ww).max(MIN_W.min(ww));
    h = h.min(wh).max(MIN_H.min(wh));
    let x = g.x.clamp(wx, wx + (ww - w).max(0));
    let y = g.y.clamp(wy, wy + (wh - h).max(0));
    WindowGeometry { x, y, width: w, height: h, maximized: g.maximized }
}

#[cfg(windows)]
fn hwnd_of(win: &tauri::WebviewWindow) -> Option<HWND> {
    win.hwnd().ok().map(|h| h.0 as HWND)
}

#[cfg(windows)]
fn work_area_for(r: RECT) -> Option<(i32, i32, i32, i32)> {
    unsafe {
        let mut hm = MonitorFromRect(&r, MONITOR_DEFAULTTONEAREST);
        if hm.is_null() {
            let zero_rect: RECT = std::mem::zeroed();
            hm = MonitorFromRect(&zero_rect, MONITOR_DEFAULTTOPRIMARY);
        }
        if hm.is_null() {
            return None;
        }
        let mut mi: MONITORINFO = std::mem::zeroed();
        mi.cbSize = size_of::<MONITORINFO>() as u32;
        if GetMonitorInfoW(hm, &mut mi) == 0 {
            return None;
        }
        let w = mi.rcWork;
        Some((w.left, w.top, w.right - w.left, w.bottom - w.top))
    }
}

#[cfg(windows)]
fn workspace_origin() -> (i32, i32) {
    let zero_rect: RECT = unsafe { std::mem::zeroed() };
    work_area_for(zero_rect).map(|(x, y, _, _)| (x, y)).unwrap_or((0, 0))
}

#[cfg(windows)]
pub fn read(win: &tauri::WebviewWindow) -> Option<WindowGeometry> {
    let hwnd = hwnd_of(win)?;
    let mut wp: WINDOWPLACEMENT = unsafe { std::mem::zeroed() };
    wp.length = size_of::<WINDOWPLACEMENT>() as u32;
    if unsafe { GetWindowPlacement(hwnd, &mut wp) } == 0 {
        return None;
    }
    let (ox, oy) = workspace_origin();
    let r = wp.rcNormalPosition;
    Some(WindowGeometry {
        x: r.left + ox,
        y: r.top + oy,
        width: r.right - r.left,
        height: r.bottom - r.top,
        maximized: wp.showCmd == SW_SHOWMAXIMIZED as u32
            || (wp.showCmd == SW_SHOWMINIMIZED as u32 && wp.flags & WPF_RESTORETOMAXIMIZED as u32 != 0),
    })
}

#[cfg(not(windows))]
pub fn read(_win: &tauri::WebviewWindow) -> Option<WindowGeometry> {
    None
}

#[cfg(windows)]
pub fn apply_and_show(win: &tauri::WebviewWindow, g: WindowGeometry) {
    let Some(hwnd) = hwnd_of(win) else { return };
    const SANE: i32 = 200_000;
    let gx = g.x.clamp(-SANE, SANE);
    let gy = g.y.clamp(-SANE, SANE);
    let gw = g.width.clamp(0, SANE);
    let gh = g.height.clamp(0, SANE);
    let want = RECT { left: gx, top: gy, right: gx.saturating_add(gw.max(1)), bottom: gy.saturating_add(gh.max(1)) };
    let Some(work) = work_area_for(want) else { return };
    let g = sanitize(WindowGeometry { x: gx, y: gy, width: gw, height: gh, maximized: g.maximized }, work);
    let (ox, oy) = workspace_origin();
    let wp = WINDOWPLACEMENT {
        length: size_of::<WINDOWPLACEMENT>() as u32,
        flags: 0,
        showCmd: if g.maximized { SW_SHOWMAXIMIZED as u32 } else { SW_SHOWNORMAL as u32 },
        ptMinPosition: unsafe { std::mem::zeroed() },
        ptMaxPosition: unsafe { std::mem::zeroed() },
        rcNormalPosition: RECT {
            left: g.x.saturating_sub(ox),
            top: g.y.saturating_sub(oy),
            right: g.x.saturating_sub(ox).saturating_add(g.width),
            bottom: g.y.saturating_sub(oy).saturating_add(g.height),
        },
    };
    unsafe {
        let _ = SetWindowPlacement(hwnd, &wp);
    }
}

#[cfg(not(windows))]
pub fn apply_and_show(_win: &tauri::WebviewWindow, _g: WindowGeometry) {}

#[cfg(windows)]
pub fn is_hidden(win: &tauri::WebviewWindow) -> bool {
    let Some(hwnd) = hwnd_of(win) else { return false };
    // GetWindowPlacement never reports SW_HIDE for hidden windows (it retains
    // the last shown state); IsWindowVisible checks the actual WS_VISIBLE flag.
    unsafe { IsWindowVisible(hwnd) == 0 }
}

#[cfg(not(windows))]
pub fn is_hidden(_win: &tauri::WebviewWindow) -> bool {
    false
}

fn parse_dim_str(s: &str) -> Option<(i32, i32)> {
    let s = s.trim();
    let idx = s.find(['x', 'X', '×'])?;
    let sep_len = s[idx..].chars().next()?.len_utf8();
    let w_str = &s[..idx];
    let h_str = &s[idx + sep_len..];
    let w = w_str.trim().parse::<i32>().ok()?;
    let h = h_str.trim().parse::<i32>().ok()?;
    if w > 0 && h > 0 {
        Some((w, h))
    } else {
        None
    }
}

pub fn parse_geometry_from_args<I, S>(args: I) -> Option<WindowGeometry>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let args: Vec<String> = args.into_iter().map(|s| s.as_ref().to_string()).collect();
    let mut width = None;
    let mut height = None;

    let mut i = 0;
    while i < args.len() {
        let arg = &args[i];
        if arg == "--size" || arg == "-s" || arg == "--window-size" {
            if i + 1 < args.len() {
                if let Some((w, h)) = parse_dim_str(&args[i + 1]) {
                    return Some(WindowGeometry { x: 0, y: 0, width: w, height: h, maximized: false });
                }
                i += 1;
            }
        } else if let Some(val) = arg
            .strip_prefix("--size=")
            .or_else(|| arg.strip_prefix("--window-size="))
            .or_else(|| arg.strip_prefix("-s="))
        {
            if let Some((w, h)) = parse_dim_str(val) {
                return Some(WindowGeometry { x: 0, y: 0, width: w, height: h, maximized: false });
            }
        } else if arg == "--width" || arg == "-w" {
            if i + 1 < args.len() {
                width = args[i + 1].parse::<i32>().ok();
                i += 1;
            }
        } else if let Some(val) = arg.strip_prefix("--width=") {
            width = val.parse::<i32>().ok();
        } else if arg == "--height" || arg == "-h" {
            if i + 1 < args.len() {
                height = args[i + 1].parse::<i32>().ok();
                i += 1;
            }
        } else if let Some(val) = arg.strip_prefix("--height=") {
            height = val.parse::<i32>().ok();
        } else if let Some((w, h)) = parse_dim_str(arg) {
            return Some(WindowGeometry { x: 0, y: 0, width: w, height: h, maximized: false });
        }
        i += 1;
    }

    if let (Some(w), Some(h)) = (width, height) {
        if w > 0 && h > 0 {
            return Some(WindowGeometry { x: 0, y: 0, width: w, height: h, maximized: false });
        }
    }

    None
}

pub fn cli_geometry_override() -> Option<WindowGeometry> {
    parse_geometry_from_args(std::env::args().skip(1))
}

fn geometry_path() -> Option<std::path::PathBuf> {
    let base = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("APPDATA"))?;
    Some(std::path::PathBuf::from(base).join("wavedrift").join("window_geometry.json"))
}

pub fn load() -> Option<WindowGeometry> {
    if let Some(cli_geom) = cli_geometry_override() {
        return Some(cli_geom);
    }
    if let Some(path) = geometry_path() {
        if path.exists() {
            if let Ok(content) = std::fs::read_to_string(&path) {
                if let Ok(g) = serde_json::from_str(&content) {
                    return Some(g);
                }
            }
        }
    }
    // Fallback to legacy "Wavedrift" folder
    let base = std::env::var_os("LOCALAPPDATA").or_else(|| std::env::var_os("APPDATA"))?;
    let old_path = std::path::PathBuf::from(base).join("Wavedrift").join("window_geometry.json");
    let content = std::fs::read_to_string(old_path).ok()?;
    serde_json::from_str(&content).ok()
}

pub fn save(g: WindowGeometry) {
    // Do not overwrite persistent geometry if started with a temporary CLI override
    if cli_geometry_override().is_some() {
        return;
    }
    let Some(path) = geometry_path() else { return };
    if let Some(dir) = path.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    if let Ok(content) = serde_json::to_string(&g) {
        let tmp = path.with_extension("tmp");
        if std::fs::write(&tmp, content).is_ok() {
            let _ = std::fs::rename(tmp, path);
        }
    }
}

pub fn default_geometry() -> WindowGeometry {
    DEFAULT_GEOMETRY
}

pub fn save_current(win: &tauri::WebviewWindow) {
    if let Some(g) = read(win) {
        save(g);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const WORK: (i32, i32, i32, i32) = (0, 0, 1920, 1040);

    #[test]
    fn oversized_and_offscreen_clamped_into_work_area() {
        let g = WindowGeometry { x: -8, y: -8, width: 3800, height: 2900, maximized: true };
        let s = sanitize(g, WORK);
        assert_eq!(s, WindowGeometry { x: 0, y: 0, width: 1920, height: 1040, maximized: true });
    }

    #[test]
    fn oversized_not_maximized_clamped_too() {
        let g = WindowGeometry { x: -1728, y: 289, width: 3800, height: 2400, maximized: false };
        let s = sanitize(g, WORK);
        assert!(s.width <= WORK.2 && s.height <= WORK.3);
        assert!(s.x >= WORK.0 && s.x + s.width <= WORK.0 + WORK.2);
        assert!(s.y >= WORK.1 && s.y + s.height <= WORK.1 + WORK.3);
    }

    #[test]
    fn undersized_clamped_to_minimum() {
        let g = WindowGeometry { x: 100, y: 100, width: 640, height: 400, maximized: false };
        let s = sanitize(g, WORK);
        assert_eq!(s.width, 1280);
        assert_eq!(s.height, 720);
    }

    #[test]
    fn test_parse_geometry_from_args() {
        let expected = WindowGeometry { x: 0, y: 0, width: 1422, height: 944, maximized: false };

        assert_eq!(parse_geometry_from_args(["--size", "1422x944"]), Some(expected));
        assert_eq!(parse_geometry_from_args(["--size=1422x944"]), Some(expected));
        assert_eq!(parse_geometry_from_args(["--size", "1422×944"]), Some(expected));
        assert_eq!(parse_geometry_from_args(["--window-size", "1422x944"]), Some(expected));
        assert_eq!(parse_geometry_from_args(["-s", "1422x944"]), Some(expected));
        assert_eq!(parse_geometry_from_args(["--width", "1422", "--height", "944"]), Some(expected));
        assert_eq!(parse_geometry_from_args(["--width=1422", "--height=944"]), Some(expected));
        assert_eq!(parse_geometry_from_args(["1422x944"]), Some(expected));
        assert_eq!(parse_geometry_from_args(["1422×944"]), Some(expected));
        assert_eq!(parse_geometry_from_args(["--foo", "bar"]), None);
        assert_eq!(parse_geometry_from_args(["--size", "invalid"]), None);
    }
}

