use super::{preview, window::target, Frame, Source};
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use std::{
    os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle},
    sync::{atomic::{AtomicBool, Ordering}, mpsc::{self, Receiver}, Arc},
    time::{Duration, Instant},
};
use windows::{
    core::{factory, Interface, Result},
    Foundation::TypedEventHandler,
    Graphics::{
        Capture::*,
        DirectX::{Direct3D11::IDirect3DDevice, DirectXPixelFormat},
        SizeInt32,
    },
    Win32::{
        Foundation::{E_ABORT, E_FAIL, HANDLE, HWND, WAIT_OBJECT_0},
        Graphics::{
            Direct3D::D3D_DRIVER_TYPE_HARDWARE,
            Direct3D11::*,
            Dxgi::{Common::*, *},
        },
        System::{
            Threading::{CreateEventW, WaitForSingleObject},
            WinRT::{
                Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess},
                Graphics::Capture::IGraphicsCaptureItemInterop,
                RoInitialize, RoUninitialize, RO_INIT_MULTITHREADED,
            },
        },
        UI::WindowsAndMessaging::{GetWindowThreadProcessId, IsIconic, IsWindowVisible},
    },
};

const FORMAT: DirectXPixelFormat = DirectXPixelFormat::B8G8R8A8UIntNormalized;
const SLOTS: usize = 3;

pub struct Slot {
    pub size: SizeInt32,
    pub handle: OwnedHandle,
    texture: ID3D11Texture2D,
}

impl Slot {
    unsafe fn allocate(device: &ID3D11Device, size: SizeInt32) -> Result<Self> {
        let mut texture = None;
        let desc = D3D11_TEXTURE2D_DESC {
            Width: size.Width as u32,
            Height: size.Height as u32,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
            BindFlags: (D3D11_BIND_RENDER_TARGET | D3D11_BIND_SHADER_RESOURCE).0 as u32,
            MiscFlags: (D3D11_RESOURCE_MISC_SHARED_NTHANDLE | D3D11_RESOURCE_MISC_SHARED).0 as u32,
            ..Default::default()
        };
        device.CreateTexture2D(&desc, None, Some(&mut texture))?;
        let texture = texture.ok_or(E_FAIL)?;
        let resource: IDXGIResource1 = texture.cast()?;
        let handle = resource.CreateSharedHandle(
            None,
            DXGI_SHARED_RESOURCE_READ.0 | DXGI_SHARED_RESOURCE_WRITE.0,
            None,
        )?;
        Ok(Self {
            size,
            handle: OwnedHandle::from_raw_handle(handle.0),
            texture,
        })
    }
}

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { RoUninitialize() };
    }
}

fn check(size: SizeInt32) -> Result<()> {
    if size.Width <= 0
        || size.Height <= 0
        || i64::from(size.Width) * i64::from(size.Height) > 16_777_216
    {
        return Err(E_ABORT.into());
    }
    Ok(())
}

pub fn run(
    source: Source,
    stopped: Receiver<()>,
    compact: Arc<AtomicBool>,
    output: &ThreadsafeFunction<Option<Frame>>,
) -> Result<()> {
    unsafe { RoInitialize(RO_INIT_MULTITHREADED)? };
    let _apartment = Apartment;
    let (mut device, mut context) = (None, None);
    unsafe {
        D3D11CreateDevice(
            None,
            D3D_DRIVER_TYPE_HARDWARE,
            Default::default(),
            D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            None,
            D3D11_SDK_VERSION,
            Some(&mut device),
            None,
            Some(&mut context),
        )?;
    }
    let device = device.ok_or(E_FAIL)?;
    let context = context.ok_or(E_FAIL)?;
    let dxgi: IDXGIDevice2 = device.cast()?;
    let ready = unsafe { OwnedHandle::from_raw_handle(CreateEventW(None, false, false, None)?.0) };
    let (recycle, slots) = mpsc::channel::<Option<Slot>>();
    for _ in 0..SLOTS {
        recycle.send(None).map_err(|_| E_FAIL)?;
    }
    let publish = |slot: Slot, offscreen: bool| -> Result<bool> {
        // Fence on the capture thread, never on Electron main.
        unsafe {
            let event = HANDLE(ready.as_raw_handle());
            dxgi.EnqueueSetEvent(event)?;
            if WaitForSingleObject(event, 1000) != WAIT_OBJECT_0 {
                return Err(E_FAIL.into());
            }
        }
        let lease = Frame { offscreen, slot: Some(slot), recycle: recycle.clone() };
        Ok(output.call(Ok(Some(lease)), ThreadsafeFunctionCallMode::NonBlocking) == napi::Status::Ok)
    };
    let mut deadline = Instant::now();
    let mut throttle = |full_ms| {
        if deadline > Instant::now() && stopped.recv_timeout(deadline.saturating_duration_since(Instant::now())).is_ok() {
            return false;
        }
        deadline = Instant::now() + Duration::from_millis(if compact.load(Ordering::Relaxed) { 80 } else { full_ms });
        true
    };
    let source = match source {
        Source::Blender(mut preview) => {
            let size = preview::SIZE;
            while stopped.try_recv().is_err() {
                let Ok(slot) = slots.recv_timeout(Duration::from_millis(50)) else { continue };
                if !throttle(16) { break; }
                let Some(data) = preview.next(&stopped)? else { break };
                let slot = match slot {
                    Some(slot) => slot,
                    None => unsafe { Slot::allocate(&device, size)? },
                };
                unsafe { context.UpdateSubresource(&slot.texture, 0, None, data, size.Width as u32 * 4, 0) };
                if !publish(slot, true)? { break; }
            }
            return Ok(());
        }
        Source::Window(target) => target,
    };
    let hwnd = HWND(source.window as usize as _);
    let interop: IGraphicsCaptureItemInterop = factory::<GraphicsCaptureItem, _>()?;
    let item: GraphicsCaptureItem = unsafe { interop.CreateForWindow(hwnd)? };
    // Re-check after acquiring the item: never start capturing a reused HWND.
    if target(hwnd).as_ref() != Some(&source) {
        return Err(E_ABORT.into());
    }
    let mut size = item.Size()?;
    check(size)?;
    let direct: IDirect3DDevice = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&dxgi)? }.cast()?;
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(&direct, FORMAT, 2, size)?;
    let session = pool.CreateCaptureSession(&item)?;
    let (wake, events) = mpsc::sync_channel(1);
    let (close, closed) = mpsc::channel();
    let close_id = item.Closed(&TypedEventHandler::new(move |_, _| {
        let _ = close.send(());
        Ok(())
    }))?;
    let frame_id = pool.FrameArrived(&TypedEventHandler::new(move |_, _| {
        let _ = wake.try_send(());
        Ok(())
    }))?;
    session.StartCapture()?;
    let result = (|| -> Result<()> {
        // Some WGC sessions stop producing frames without raising Closed on process exit.
        // Check this window only, on the capture thread, including when no frames arrive.
        let mut next_check = Instant::now();
        while stopped.try_recv().is_err() && closed.try_recv().is_err() {
            if Instant::now() >= next_check {
                let mut pid = 0;
                unsafe {
                    GetWindowThreadProcessId(hwnd, Some(&mut pid));
                    if pid != source.pid
                        || !IsWindowVisible(hwnd).as_bool()
                        || IsIconic(hwnd).as_bool()
                    {
                        break;
                    }
                }
                next_check = Instant::now() + Duration::from_millis(200);
            }
            if events.recv_timeout(Duration::from_millis(50)).is_err() {
                continue;
            }
            // Wait before draining, not after: never drop the final frame of a static window.
            if !throttle(0) { break; }
            let Ok(mut frame) = pool.TryGetNextFrame() else {
                continue;
            };
            if let Ok(latest) = pool.TryGetNextFrame() {
                frame = latest;
            }
            let content = frame.ContentSize()?;
            if content != size {
                check(content)?;
                frame.Close()?;
                pool.Recreate(&direct, FORMAT, 2, content)?;
                size = content;
                continue;
            }
            let Ok(available) = slots.try_recv() else {
                continue;
            };
            // Recycle only after Electron's last GPU reference, not after IPC delivery.
            let slot = match available {
                Some(slot) if slot.size == size => slot,
                _ => unsafe { Slot::allocate(&device, size)? },
            };
            unsafe {
                let surface: IDirect3DDxgiInterfaceAccess = frame.Surface()?.cast()?;
                let texture: ID3D11Texture2D = surface.GetInterface()?;
                let mut desc = D3D11_TEXTURE2D_DESC::default();
                texture.GetDesc(&mut desc);
                if desc.Width != size.Width as u32
                    || desc.Height != size.Height as u32
                    || desc.Format != DXGI_FORMAT_B8G8R8A8_UNORM
                {
                    return Err(E_FAIL.into());
                }
                context.CopyResource(&slot.texture, &texture);
            }
            frame.Close()?;
            if !publish(slot, false)? { break; }
        }
        Ok(())
    })();
    let _ = pool.RemoveFrameArrived(frame_id);
    let _ = item.RemoveClosed(close_id);
    let _ = session.Close();
    let _ = pool.Close();
    result
}
