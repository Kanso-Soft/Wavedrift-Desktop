//! Windows Taskbar integration, per-window AppUserModelID decoupling, and icon management.
//!
//! Windows Shell (Explorer) groups taskbar buttons by Application User Model ID (AppUserModelID).
//! By default, all windows in a process share the same executable-based AppUserModelID, which
//! causes Windows to group Wavedrift Studio (audio player) and Wavedrift Cinema (video player)
//! into a single combined taskbar button showing the Studio audio-wave icon (`icon.ico`).
//!
//! To keep Studio and Cinema completely decoupled on the Windows taskbar:
//! 1. The process and the Studio window are assigned AppUserModelID `"Wavedrift.Studio"`.
//! 2. Every Cinema window (primary "video" and multi-window "video-*") is assigned `"Wavedrift.Cinema"`.
//! 3. Whenever a Cinema window is opened or reused, its window icon is updated to `cinema.ico`
//!    and its HWND property store is verified, ensuring Explorer never confuses it with Studio.

use tauri::{Manager, WebviewWindow};

pub const APP_ID_STUDIO: &str = "Wavedrift.Studio";
pub const APP_ID_CINEMA: &str = "Wavedrift.Cinema";

/// Multi-resolution ICO bytes for Cinema window (`icons/cinema.ico`).
pub const CINEMA_ICO_BYTES: &[u8] = include_bytes!("../../icons/cinema.ico");

/// Fallback tray PNG bytes for Cinema (`icons/cinema-tray-64.png`).
pub const CINEMA_TRAY_BYTES: &[u8] = include_bytes!("../../icons/cinema-tray-64.png");

/// Returns the best available Cinema window icon.
///
/// Decodes `cinema.ico` to RGBA (preferring full-resolution multi-layer icon data).
/// Falls back to the 64x64 tray PNG if ICO decoding fails.
pub fn get_cinema_window_icon() -> Option<tauri::image::Image<'static>> {
    if let Ok(dyn_img) = image::load_from_memory(CINEMA_ICO_BYTES) {
        let rgba = dyn_img.into_rgba8();
        let (w, h) = rgba.dimensions();
        return Some(tauri::image::Image::new_owned(rgba.into_raw(), w, h));
    }
    if let Ok(dyn_img) = image::load_from_memory(CINEMA_TRAY_BYTES) {
        let rgba = dyn_img.into_rgba8();
        let (w, h) = rgba.dimensions();
        return Some(tauri::image::Image::new_owned(rgba.into_raw(), w, h));
    }
    None
}

/// Sets the process-wide explicit AppUserModelID.
///
/// Must be called during app setup before any UI or taskbar buttons are registered.
pub fn init_process_app_id() {
    #[cfg(windows)]
    {
        let wide: Vec<u16> = format!("{APP_ID_STUDIO}\0").encode_utf16().collect();
        unsafe {
            let hr = windows_sys::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID(wide.as_ptr());
            if hr < 0 {
                log::warn!("SetCurrentProcessExplicitAppUserModelID failed: 0x{:08X}", hr as u32);
            } else {
                log::info!("Process AppUserModelID set to '{APP_ID_STUDIO}'");
            }
        }
    }
}

/// Applies Studio styling, default window icon, and Studio AppUserModelID.
pub fn configure_studio_window(window: &WebviewWindow) {
    if let Some(icon) = window.app_handle().default_window_icon().cloned() {
        let _ = window.set_icon(icon);
    }
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            let hwnd_raw = hwnd.0 as windows_sys::Win32::Foundation::HWND;
            if let Err(e) = set_window_app_id(hwnd_raw, APP_ID_STUDIO) {
                log::warn!("Failed to set Studio window AppUserModelID: {e}");
            }
        }
    }
}

/// Applies Cinema styling, Cinema multi-res icon, and Cinema AppUserModelID.
pub fn configure_cinema_window(window: &WebviewWindow) {
    if let Some(icon) = get_cinema_window_icon() {
        let _ = window.set_icon(icon);
    }
    #[cfg(windows)]
    {
        if let Ok(hwnd) = window.hwnd() {
            let hwnd_raw = hwnd.0 as windows_sys::Win32::Foundation::HWND;
            if let Err(e) = set_window_app_id(hwnd_raw, APP_ID_CINEMA) {
                log::warn!("Failed to set Cinema window AppUserModelID: {e}");
            }
        }
    }
}

#[cfg(windows)]
pub fn set_window_app_id(hwnd: windows_sys::Win32::Foundation::HWND, app_id: &str) -> Result<(), String> {
    use std::ffi::c_void;
    use std::ptr;
    use windows_sys::core::{GUID, HRESULT};
    use windows_sys::Win32::System::Com::{CoInitializeEx, CoTaskMemAlloc, COINIT_APARTMENTTHREADED};
    use windows_sys::Win32::System::Com::StructuredStorage::{PropVariantClear, PROPVARIANT};
    use windows_sys::Win32::UI::Shell::PropertiesSystem::{SHGetPropertyStoreForWindow, PROPERTYKEY};

    #[repr(C)]
    #[allow(non_snake_case)]
    struct IPropertyStoreVtbl {
        QueryInterface: unsafe extern "system" fn(this: *mut c_void, riid: *const GUID, ppvObject: *mut *mut c_void) -> HRESULT,
        AddRef: unsafe extern "system" fn(this: *mut c_void) -> u32,
        Release: unsafe extern "system" fn(this: *mut c_void) -> u32,
        GetCount: unsafe extern "system" fn(this: *mut c_void, cProps: *mut u32) -> HRESULT,
        GetAt: unsafe extern "system" fn(this: *mut c_void, iProp: u32, pkey: *mut PROPERTYKEY) -> HRESULT,
        GetValue: unsafe extern "system" fn(this: *mut c_void, key: *const PROPERTYKEY, pv: *mut PROPVARIANT) -> HRESULT,
        SetValue: unsafe extern "system" fn(this: *mut c_void, key: *const PROPERTYKEY, propvar: *const PROPVARIANT) -> HRESULT,
        Commit: unsafe extern "system" fn(this: *mut c_void) -> HRESULT,
    }

    const IID_IPROPERTY_STORE: GUID = GUID {
        data1: 0x886D8EEB,
        data2: 0x8CF2,
        data3: 0x4446,
        data4: [0x8D, 0x02, 0xCD, 0xBA, 0x1D, 0xBD, 0xCF, 0x99],
    };

    const PKEY_APP_USER_MODEL_ID: PROPERTYKEY = PROPERTYKEY {
        fmtid: GUID {
            data1: 0x9F4C2855,
            data2: 0x9F79,
            data3: 0x4B39,
            data4: [0xA8, 0xD0, 0xE1, 0xD4, 0x2D, 0xE1, 0xD5, 0xF3],
        },
        pid: 5,
    };

    if hwnd.is_null() {
        return Err("HWND is null".to_string());
    }

    unsafe {
        // Ensure COM is initialized on the calling thread (harmless if already initialized)
        let _ = CoInitializeEx(ptr::null_mut(), COINIT_APARTMENTTHREADED as u32);

        let mut store_ptr: *mut *const IPropertyStoreVtbl = ptr::null_mut();
        let hr = SHGetPropertyStoreForWindow(
            hwnd,
            &IID_IPROPERTY_STORE,
            &mut store_ptr as *mut _ as *mut *mut c_void,
        );
        if hr < 0 || store_ptr.is_null() {
            return Err(format!("SHGetPropertyStoreForWindow failed: hr = 0x{:08X}", hr as u32));
        }

        let wide: Vec<u16> = app_id.encode_utf16().chain(std::iter::once(0)).collect();
        let byte_len = wide.len() * std::mem::size_of::<u16>();
        let mem = CoTaskMemAlloc(byte_len);
        if mem.is_null() {
            ((**store_ptr).Release)(store_ptr as *mut c_void);
            return Err("CoTaskMemAlloc failed".to_string());
        }
        ptr::copy_nonoverlapping(wide.as_ptr(), mem as *mut u16, wide.len());

        let mut propvar: PROPVARIANT = std::mem::zeroed();
        propvar.Anonymous.Anonymous.vt = 31; // VT_LPWSTR
        propvar.Anonymous.Anonymous.Anonymous.pwszVal = mem as *mut u16;

        let set_res = ((**store_ptr).SetValue)(store_ptr as *mut c_void, &PKEY_APP_USER_MODEL_ID, &propvar);
        let commit_res = ((**store_ptr).Commit)(store_ptr as *mut c_void);

        let _ = PropVariantClear(&mut propvar);
        ((**store_ptr).Release)(store_ptr as *mut c_void);

        if set_res < 0 {
            return Err(format!("IPropertyStore::SetValue failed: hr = 0x{:08X}", set_res as u32));
        }
        if commit_res < 0 {
            return Err(format!("IPropertyStore::Commit failed: hr = 0x{:08X}", commit_res as u32));
        }

        log::info!("Successfully set AppUserModelID '{app_id}' for HWND {:p}", hwnd);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_app_id_constants() {
        assert_eq!(APP_ID_STUDIO, "Wavedrift.Studio");
        assert_eq!(APP_ID_CINEMA, "Wavedrift.Cinema");
    }

    #[test]
    fn test_cinema_window_icon_loads() {
        let icon = get_cinema_window_icon();
        assert!(icon.is_some(), "cinema window icon should load successfully");
        let img = icon.unwrap();
        assert!(img.width() >= 64, "width should be at least 64px, got {}", img.width());
        assert!(img.height() >= 64, "height should be at least 64px, got {}", img.height());
    }
}
