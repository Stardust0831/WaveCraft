#[cfg(windows)]
use crate::security::strip_matching_outer_quotes;
use crate::{err_resp, ApiError};
use axum::http::StatusCode;
use axum::response::IntoResponse;
use axum::Json;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};

static DIALOG_OPEN_LOCK: AtomicBool = AtomicBool::new(false);

struct DialogLockGuard;
impl Drop for DialogLockGuard {
    fn drop(&mut self) {
        DIALOG_OPEN_LOCK.store(false, Ordering::SeqCst);
    }
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn open_native_file_dialog_win32() -> Option<String> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    #[repr(C)]
    #[allow(non_snake_case)]
    struct OpenFileNameW {
        lStructSize: u32,
        hwndOwner: isize,
        hInstance: isize,
        lpstrFilter: *const u16,
        lpstrCustomFilter: *mut u16,
        nMaxCustFilter: u32,
        nFilterIndex: u32,
        lpstrFile: *mut u16,
        nMaxFile: u32,
        lpstrFileTitle: *mut u16,
        nMaxFileTitle: u32,
        lpstrInitialDir: *const u16,
        lpstrTitle: *const u16,
        Flags: u32,
        nFileOffset: u16,
        nFileExtension: u16,
        lpstrDefExt: *const u16,
        lCustData: isize,
        lpfnHook: isize,
        lpTemplateName: *const u16,
        pvReserved: *mut core::ffi::c_void,
        dwReserved: u32,
        FlagsEx: u32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetForegroundWindow() -> isize;
    }
    #[link(name = "comdlg32")]
    unsafe extern "system" {
        fn GetOpenFileNameW(lpofn: *mut OpenFileNameW) -> i32;
    }

    let mut file_buf = vec![0u16; 32768];
    let filter_str = "Quantum Chemistry Files (*.fchk;*.fch;*.wfn;*.wfx;*.mwfn;*.molden;*.gbw;*.json;*.chk;*.pdb;*.xyz;*.cub;*.cube;*.out;*.log;*.gjf;*.com)\0*.fchk;*.fch;*.wfn;*.wfx;*.mwfn;*.molden;*.gbw;*.json;*.chk;*.pdb;*.xyz;*.cub;*.cube;*.out;*.log;*.gjf;*.com\0All Files (*.*)\0*.*\0\0";
    let filter_w: Vec<u16> = filter_str.encode_utf16().collect();
    let title_w: Vec<u16> = "WaveCraft - 选择量子化学计算与波函数文件 (零拷贝直读)\0"
        .encode_utf16()
        .collect();
    let hwnd = unsafe { GetForegroundWindow() };

    const OFN_PATHMUSTEXIST: u32 = 0x0000_0800;
    const OFN_FILEMUSTEXIST: u32 = 0x0000_1000;
    const OFN_NOCHANGEDIR: u32 = 0x0000_0008;
    const OFN_EXPLORER: u32 = 0x0008_0000;

    let mut ofn = OpenFileNameW {
        lStructSize: std::mem::size_of::<OpenFileNameW>() as u32,
        hwndOwner: hwnd,
        hInstance: 0,
        lpstrFilter: filter_w.as_ptr(),
        lpstrCustomFilter: std::ptr::null_mut(),
        nMaxCustFilter: 0,
        nFilterIndex: 1,
        lpstrFile: file_buf.as_mut_ptr(),
        nMaxFile: file_buf.len() as u32,
        lpstrFileTitle: std::ptr::null_mut(),
        nMaxFileTitle: 0,
        lpstrInitialDir: std::ptr::null(),
        lpstrTitle: title_w.as_ptr(),
        Flags: OFN_PATHMUSTEXIST | OFN_FILEMUSTEXIST | OFN_NOCHANGEDIR | OFN_EXPLORER,
        nFileOffset: 0,
        nFileExtension: 0,
        lpstrDefExt: std::ptr::null(),
        lCustData: 0,
        lpfnHook: 0,
        lpTemplateName: std::ptr::null(),
        pvReserved: std::ptr::null_mut(),
        dwReserved: 0,
        FlagsEx: 0,
    };

    let ok = unsafe { GetOpenFileNameW(&mut ofn) };
    if ok != 0 {
        let len = file_buf.iter().position(|&c| c == 0).unwrap_or(file_buf.len());
        let path = OsString::from_wide(&file_buf[..len])
            .to_string_lossy()
            .into_owned();
        if !path.is_empty() {
            return Some(path);
        }
    }
    None
}

pub(crate) async fn dialog_open_file_handler(
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    if DIALOG_OPEN_LOCK
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "已有文件选择窗口打开中，请先完成选择或关闭窗口",
        ));
    }

    tokio::task::spawn_blocking(move || {
        let _guard = DialogLockGuard;
        #[cfg(windows)]
        {
            if let Some(selected) = open_native_file_dialog_win32() {
                let clean = strip_matching_outer_quotes(&selected);
                let clean = clean.strip_prefix(r"\\?\").unwrap_or(clean);
                if !clean.is_empty() && Path::new(clean).exists() {
                    return Ok(Json(serde_json::json!({
                        "file_path": clean,
                        "cancelled": false,
                    })));
                }
            }
            Ok(Json(serde_json::json!({
                "file_path": null,
                "cancelled": true,
            })))
        }
        #[cfg(target_os = "macos")]
        {
            let script = r#"POSIX path of (choose file with prompt "WaveCraft - Select quantum chemistry wavefunction file")"#;
            if let Ok(out) = std::process::Command::new("osascript")
                .args(["-e", script])
                .output()
            {
                let clean = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !clean.is_empty() && Path::new(&clean).exists() {
                    return Ok(Json(serde_json::json!({
                        "file_path": clean,
                        "cancelled": false,
                    })));
                }
            }
            Ok(Json(serde_json::json!({
                "file_path": null,
                "cancelled": true,
            })))
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let output = std::process::Command::new("zenity")
                .args([
                    "--file-selection",
                    "--title=WaveCraft - Select wavefunction file",
                ])
                .output()
                .or_else(|_| {
                    std::process::Command::new("kdialog")
                        .args(["--getopenfilename", "."])
                        .output()
                });
            if let Ok(out) = output {
                let clean = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !clean.is_empty() && Path::new(&clean).exists() {
                    return Ok(Json(serde_json::json!({
                        "file_path": clean,
                        "cancelled": false,
                    })));
                }
            }
            Ok(Json(serde_json::json!({
                "file_path": null,
                "cancelled": true,
            })))
        }
    })
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("调用文件对话框失败: {e}")))?
}

#[cfg(windows)]
#[allow(unsafe_code)]
fn open_native_folder_dialog_win32() -> Option<String> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;

    #[repr(C)]
    #[allow(non_snake_case)]
    struct BrowseInfoW {
        hwndOwner: isize,
        pidlRoot: *const core::ffi::c_void,
        pszDisplayName: *mut u16,
        lpszTitle: *const u16,
        ulFlags: u32,
        lpfn: *const core::ffi::c_void,
        lParam: isize,
        iImage: i32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetForegroundWindow() -> isize;
    }
    #[link(name = "ole32")]
    unsafe extern "system" {
        fn CoInitializeEx(pv_reserved: *mut core::ffi::c_void, dw_co_init: u32) -> i32;
        fn CoTaskMemFree(pv: *mut core::ffi::c_void);
    }
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHBrowseForFolderW(lpbi: *mut BrowseInfoW) -> *mut core::ffi::c_void;
        fn SHGetPathFromIDListW(pidl: *const core::ffi::c_void, psz_path: *mut u16) -> i32;
    }

    const COINIT_APARTMENTTHREADED: u32 = 0x2;
    const BIF_RETURNONLYFSDIRS: u32 = 0x0001;
    const BIF_EDITBOX: u32 = 0x0010;
    const BIF_NEWDIALOGSTYLE: u32 = 0x0040;

    unsafe {
        let _ = CoInitializeEx(std::ptr::null_mut(), COINIT_APARTMENTTHREADED);
    }

    let mut display_buf = vec![0u16; 512];
    let title_w: Vec<u16> = "WaveCraft - 选择目标文件夹\0".encode_utf16().collect();
    let hwnd = unsafe { GetForegroundWindow() };

    let mut bi = BrowseInfoW {
        hwndOwner: hwnd,
        pidlRoot: std::ptr::null(),
        pszDisplayName: display_buf.as_mut_ptr(),
        lpszTitle: title_w.as_ptr(),
        ulFlags: BIF_RETURNONLYFSDIRS | BIF_EDITBOX | BIF_NEWDIALOGSTYLE,
        lpfn: std::ptr::null(),
        lParam: 0,
        iImage: 0,
    };

    let pidl = unsafe { SHBrowseForFolderW(&mut bi) };
    if pidl.is_null() {
        return None;
    }

    let mut path_buf = vec![0u16; 1024];
    let ok = unsafe { SHGetPathFromIDListW(pidl, path_buf.as_mut_ptr()) };
    unsafe { CoTaskMemFree(pidl) };
    if ok != 0 {
        let len = path_buf.iter().position(|&c| c == 0).unwrap_or(path_buf.len());
        let path = OsString::from_wide(&path_buf[..len])
            .to_string_lossy()
            .into_owned();
        if !path.is_empty() {
            return Some(path);
        }
    }
    None
}

pub(crate) async fn dialog_open_folder_handler(
) -> Result<impl IntoResponse, (StatusCode, Json<ApiError>)> {
    if DIALOG_OPEN_LOCK
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(err_resp(
            StatusCode::CONFLICT,
            "已有系统选择窗口打开中，请先完成选择或关闭窗口",
        ));
    }

    tokio::task::spawn_blocking(move || {
        let _guard = DialogLockGuard;
        #[cfg(windows)]
        {
            if let Some(selected) = open_native_folder_dialog_win32() {
                let clean = strip_matching_outer_quotes(&selected);
                let clean = clean.strip_prefix(r"\\?\").unwrap_or(clean);
                if !clean.is_empty() && Path::new(clean).is_dir() {
                    return Ok(Json(serde_json::json!({
                        "dir_path": clean,
                        "cancelled": false,
                    })));
                }
            }
            Ok(Json(serde_json::json!({
                "dir_path": null,
                "cancelled": true,
            })))
        }
        #[cfg(target_os = "macos")]
        {
            let script = r#"POSIX path of (choose folder with prompt "WaveCraft - Select folder")"#;
            if let Ok(out) = std::process::Command::new("osascript")
                .args(["-e", script])
                .output()
            {
                let clean = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !clean.is_empty() && Path::new(&clean).is_dir() {
                    return Ok(Json(serde_json::json!({
                        "dir_path": clean,
                        "cancelled": false,
                    })));
                }
            }
            Ok(Json(serde_json::json!({
                "dir_path": null,
                "cancelled": true,
            })))
        }
        #[cfg(all(unix, not(target_os = "macos")))]
        {
            let output = std::process::Command::new("zenity")
                .args([
                    "--file-selection",
                    "--directory",
                    "--title=WaveCraft - Select folder",
                ])
                .output()
                .or_else(|_| {
                    std::process::Command::new("kdialog")
                        .args(["--getexistingdirectory", "."])
                        .output()
                });
            if let Ok(out) = output {
                let clean = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !clean.is_empty() && Path::new(&clean).is_dir() {
                    return Ok(Json(serde_json::json!({
                        "dir_path": clean,
                        "cancelled": false,
                    })));
                }
            }
            Ok(Json(serde_json::json!({
                "dir_path": null,
                "cancelled": true,
            })))
        }
    })
    .await
    .map_err(|e| err_resp(StatusCode::INTERNAL_SERVER_ERROR, format!("调用文件夹对话框失败: {e}")))?
}
