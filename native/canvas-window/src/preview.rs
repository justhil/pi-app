//! Pull a Blender-owned GPUOffScreen readback, never a screenshot or a tool-supplied handle.
//! Same-process-session, demand driven. Only the capture thread maps the read-only BGRA plane.
use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    sync::mpsc::Receiver,
    time::{Duration, Instant},
};
use windows::{
    core::{Result, HSTRING},
    Graphics::SizeInt32,
    Win32::{
        Foundation::{E_FAIL, HANDLE, WAIT_OBJECT_0, WAIT_TIMEOUT},
        System::{
            Memory::{MapViewOfFile, OpenFileMappingW, UnmapViewOfFile, FILE_MAP_READ, MEMORY_MAPPED_VIEW_ADDRESS},
            Threading::{OpenEventW, SetEvent, WaitForSingleObject, EVENT_MODIFY_STATE, SYNCHRONIZATION_SYNCHRONIZE},
        },
    },
};

pub const SIZE: SizeInt32 = SizeInt32 { Width: 960, Height: 540 };
const BYTES: usize = 4 + SIZE.Width as usize * SIZE.Height as usize * 4;

pub struct Preview {
    pid: u32,
    created: u64,
    request: OwnedHandle,
    ready: OwnedHandle,
    plane: MEMORY_MAPPED_VIEW_ADDRESS,
    check: Instant,
}

impl Preview {
    pub fn open(pid: u32, created: u64) -> Option<Self> {
        let name = format!(r"Local\pi-canvas-blender-v1-{pid}-{created}");
        unsafe {
            let file = OpenFileMappingW(FILE_MAP_READ.0, false, &HSTRING::from(&name)).ok()?;
            let _file = OwnedHandle::from_raw_handle(file.0);
            let event = |access, suffix: &str| {
                let id = HSTRING::from(format!("{name}-{suffix}"));
                Some(OwnedHandle::from_raw_handle(OpenEventW(access, false, &id).ok()?.0))
            };
            let request = event(EVENT_MODIFY_STATE, "request")?;
            let ready = event(SYNCHRONIZATION_SYNCHRONIZE, "ready")?;
            let plane = MapViewOfFile(file, FILE_MAP_READ, 0, 0, BYTES);
            if plane.Value.is_null() { return None; }
            let source = Self { pid, created, request, ready, plane, check: Instant::now() };
            source.opened().then_some(source)
        }
    }

    fn opened(&self) -> bool {
        unsafe { self.plane.Value.cast::<[u8; 4]>().read_volatile() == *b"PI01" }
    }

    // The producer may not write the next frame until the next request. UpdateSubresource
    // consumes the memory synchronously, before we send that request.
    pub fn next(&mut self, stopped: &Receiver<()>) -> Result<Option<*const std::ffi::c_void>> {
        unsafe { SetEvent(HANDLE(self.request.as_raw_handle()))? };
        while stopped.try_recv().is_err() && self.opened() {
            if Instant::now() >= self.check {
                if super::window::process(self.pid).map(|(_, time)| time) != Some(self.created) {
                    break;
                }
                self.check = Instant::now() + Duration::from_millis(200);
            }
            match unsafe { WaitForSingleObject(HANDLE(self.ready.as_raw_handle()), 50) } {
                WAIT_TIMEOUT => continue,
                WAIT_OBJECT_0 if self.opened() => return Ok(Some(unsafe { self.plane.Value.byte_add(4) })),
                WAIT_OBJECT_0 => break,
                _ => return Err(E_FAIL.into()),
            }
        }
        Ok(None)
    }
}

impl Drop for Preview {
    fn drop(&mut self) {
        unsafe { let _ = UnmapViewOfFile(self.plane); }
    }
}
