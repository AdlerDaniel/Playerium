//! Windows may attribute WebView2 audio to its child utility process.
//! Set metadata only for sessions in this window's WebView2 process tree.
use super::*;
use std::collections::HashSet;
use std::ptr::null;
use windows::{
    core::{Interface, HSTRING, PWSTR},
    Win32::{
        Foundation::CloseHandle,
        Media::Audio::*,
        System::{Com::*, Diagnostics::ToolHelp::*},
    },
};

fn process_ids() -> Result<HashSet<u32>> {
    let mut ids = HashSet::from([std::process::id()]);
    let mut children = Vec::new();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)?;
        let mut row = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snap, &mut row).is_ok() {
            loop {
                let end = row
                    .szExeFile
                    .iter()
                    .position(|v| *v == 0)
                    .unwrap_or(row.szExeFile.len());
                if String::from_utf16_lossy(&row.szExeFile[..end])
                    .eq_ignore_ascii_case("msedgewebview2.exe")
                {
                    children.push((row.th32ParentProcessID, row.th32ProcessID));
                }
                if Process32NextW(snap, &mut row).is_err() {
                    break;
                }
            }
        }
        CloseHandle(snap)?;
    }
    loop {
        let before = ids.len();
        for &(parent, child) in &children {
            if ids.contains(&parent) {
                ids.insert(child);
            }
        }
        if ids.len() == before {
            return Ok(ids);
        }
    }
}
fn take_string(ptr: PWSTR) -> String {
    if ptr.is_null() {
        return String::new();
    }
    unsafe {
        let value = ptr.to_string().unwrap_or_default();
        CoTaskMemFree(Some(ptr.0.cast()));
        value
    }
}
pub fn update(web: &Path) -> Result<Value> {
    let ids = process_ids()?;
    let icon = web.join("assets/icon.ico");
    if !icon.is_file() {
        return Err("Missing mixer icon".into());
    }
    let path = icon.to_string_lossy().to_string();
    let mut report = Vec::new();
    unsafe {
        CoInitializeEx(None, COINIT_MULTITHREADED).ok()?;
        struct Guard;
        impl Drop for Guard {
            fn drop(&mut self) {
                unsafe { CoUninitialize() }
            }
        }
        let _guard = Guard;
        let audio: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
        let devices = audio.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
        for i in 0..devices.GetCount()? {
            let Ok(device) = devices.Item(i) else {
                continue;
            };
            let Ok(manager) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else {
                continue;
            };
            let Ok(sessions) = manager.GetSessionEnumerator() else {
                continue;
            };
            for j in 0..sessions.GetCount()? {
                let Ok(session) = sessions.GetSession(j) else {
                    continue;
                };
                let Ok(details) = session.cast::<IAudioSessionControl2>() else {
                    continue;
                };
                let Ok(pid) = details.GetProcessId() else {
                    continue;
                };
                if !ids.contains(&pid) {
                    continue;
                }
                let name = take_string(session.GetDisplayName()?);
                let old = take_string(session.GetIconPath()?);
                if name != "Playerium" {
                    session.SetDisplayName(&HSTRING::from("Playerium"), null())?;
                }
                if old != path {
                    session.SetIconPath(&HSTRING::from(&path), null())?;
                }
                report.push(json!({"pid":pid,"previousName":name,"previousIcon":old,"name":take_string(session.GetDisplayName()?),"icon":take_string(session.GetIconPath()?)}));
            }
        }
    }
    Ok(json!(report))
}
