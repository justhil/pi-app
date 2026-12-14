use napi_derive::napi;
use std::{
    collections::HashMap,
    mem::size_of,
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
};
use windows::{
    core::{BOOL, PWSTR},
    Win32::{
        Foundation::{FILETIME, HANDLE, HWND, LPARAM},
        Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED},
        System::{
            Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS},
            Threading::{GetProcessTimes, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION},
        },
        UI::WindowsAndMessaging::{
            EnumWindows, GetShellWindow, GetWindow, GetWindowLongW, GetWindowTextW,
            GetWindowThreadProcessId, IsIconic, IsWindowVisible, GWL_EXSTYLE, GW_OWNER, WS_EX_TOOLWINDOW,
        },
    },
};

#[napi(object)]
#[derive(PartialEq)]
pub struct Target {
    pub window: u32,
    pub pid: u32,
    pub title: String,
    pub app: String,
    pub created: String,
}

#[napi(object)]
pub struct TaskWindow {
    pub worker: u32,
    pub since: f64,
    pub app: String,
}

pub(super) fn process(pid: u32) -> Option<(OwnedHandle, u64)> {
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let guard = OwnedHandle::from_raw_handle(handle.0);
        let mut created = FILETIME::default();
        let mut exit = FILETIME::default();
        GetProcessTimes(handle, &mut created, &mut exit, &mut FILETIME::default(), &mut FILETIME::default()).ok()?;
        if exit.dwHighDateTime != 0 || exit.dwLowDateTime != 0 { return None; }
        Some((guard, (u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime)))
    }
}

// Only ordinary visible top-level application windows. Never a monitor, shell or our own UI.
pub(super) fn target(hwnd: HWND) -> Option<Target> {
    unsafe {
        if !IsWindowVisible(hwnd).as_bool() || IsIconic(hwnd).as_bool() || hwnd == GetShellWindow()
            || GetWindow(hwnd, GW_OWNER).is_ok() || GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0 {
            return None;
        }
        let mut cloaked = 0u32;
        DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, (&mut cloaked as *mut u32).cast(), size_of::<u32>() as u32).ok()?;
        if cloaked != 0 { return None; }
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid == 0 || pid == std::process::id() { return None; }
        let (handle, created) = process(pid)?;
        let mut path = [0u16; 1024];
        let mut len = path.len() as u32;
        QueryFullProcessImageNameW(HANDLE(handle.as_raw_handle()), PROCESS_NAME_WIN32, PWSTR(path.as_mut_ptr()), &mut len).ok()?;
        let app = String::from_utf16_lossy(&path[..len as usize]).rsplit('\\').next()?.to_owned();
        let mut title = [0u16; 512];
        let n = GetWindowTextW(hwnd, &mut title);
        (n > 0).then(|| Target {
            window: hwnd.0 as u32, pid, app, created: created.to_string(),
            title: String::from_utf16_lossy(&title[..n as usize]),
        })
    }
}

fn enumerate(pid: Option<u32>) -> windows::core::Result<Vec<Target>> {
    struct List { pid: Option<u32>, items: Vec<Target> }
    unsafe extern "system" fn collect(hwnd: HWND, data: LPARAM) -> BOOL {
        // EnumWindows is synchronous. Do not even read unrelated titles during task selection.
        let list = &mut *(data.0 as *mut List);
        let mut pid = 0;
        GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if list.pid.is_none_or(|wanted| wanted == pid) {
            if let Some(item) = target(hwnd) { list.items.push(item); }
        }
        BOOL(1)
    }
    let mut list = List { pid, items: Vec::new() };
    unsafe { EnumWindows(Some(collect), LPARAM(&mut list as *mut List as isize))? };
    Ok(list.items)
}

#[napi]
pub fn windows() -> napi::Result<Vec<Target>> {
    enumerate(None).map_err(|e| napi::Error::from_reason(e.to_string()))
}

// A familiar executable name does not prove provenance. Require an unbroken, live
// chain to this exact Worker and reject helpers that predate the desktop prompt.
fn descendant(pid: u32, worker: u32, since: u64, parents: &HashMap<u32, u32>) -> Option<u64> {
    let mut current = pid;
    let mut child = u64::MAX;
    let mut born = None;
    for _ in 0..32 {
        let (_, created) = process(current)?;
        if created > child { return None; } // recycled parent PID
        if current == worker { return born; }
        if created < since { return None; }
        born.get_or_insert(created);
        child = created;
        current = *parents.get(&current)?;
    }
    None
}

pub(super) fn owned(request: TaskWindow) -> Option<super::Source> {
    let since = ((request.since as u64).checked_add(11644473600000)?).checked_mul(10000)?;
    let mut parents = HashMap::new();
    let mut candidates = Vec::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let _guard = OwnedHandle::from_raw_handle(snapshot.0);
        let mut entry = PROCESSENTRY32W { dwSize: size_of::<PROCESSENTRY32W>() as u32, ..Default::default() };
        Process32FirstW(snapshot, &mut entry).ok()?;
        loop {
            parents.insert(entry.th32ProcessID, entry.th32ParentProcessID);
            let n = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(entry.szExeFile.len());
            if String::from_utf16_lossy(&entry.szExeFile[..n]).eq_ignore_ascii_case(&request.app) {
                candidates.push(entry.th32ProcessID);
            }
            if Process32NextW(snapshot, &mut entry).is_err() { break; }
        }
    }
    let mut result = None;
    for pid in candidates {
        let Some(created) = descendant(pid, request.worker, since, &parents) else { continue };
        if request.app.eq_ignore_ascii_case("blender.exe") {
            if let Some(preview) = super::preview::Preview::open(pid, created) {
                if result.is_some() { return None; }
                result = Some(super::Source::Blender(preview));
                continue;
            }
        }
        for item in enumerate(Some(pid)).ok()? {
            if result.is_some() || item.pid != pid || item.created != created.to_string()
                || !item.app.eq_ignore_ascii_case(&request.app) { return None; }
            result = Some(super::Source::Window(item));
        }
    }
    result
}
