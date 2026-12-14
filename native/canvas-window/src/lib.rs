//! Desktop-only window transport. The N-API module is loaded in Electron main, never in a page.
mod capture;
mod preview;
mod window;

use napi::{
    bindgen_prelude::Buffer,
    threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode},
    Env, JsFunction,
};
use napi_derive::napi;
use std::{
    os::windows::io::AsRawHandle,
    sync::{atomic::{AtomicBool, Ordering}, mpsc::{self, Sender}, Arc},
};
use window::{Target, TaskWindow};

enum Source {
    Window(Target),
    Blender(preview::Preview),
}

// A leased texture remains valid even if the source closes before JS consumes the frame.
#[napi]
pub struct Frame {
    offscreen: bool,
    slot: Option<capture::Slot>,
    recycle: Sender<Option<capture::Slot>>,
}

#[napi]
impl Frame {
    #[napi(getter)]
    pub fn offscreen(&self) -> bool {
        self.offscreen
    }
    #[napi(getter)]
    pub fn width(&self) -> u32 {
        self.slot.as_ref().map_or(0, |s| s.size.Width as u32)
    }
    #[napi(getter)]
    pub fn height(&self) -> u32 {
        self.slot.as_ref().map_or(0, |s| s.size.Height as u32)
    }
    #[napi(getter)]
    pub fn handle(&self) -> Option<Buffer> {
        self.slot.as_ref().map(|s| {
            (s.handle.as_raw_handle() as usize)
                .to_ne_bytes()
                .to_vec()
                .into()
        })
    }
    #[napi]
    pub fn release(&mut self) {
        if let Some(slot) = self.slot.take() {
            let _ = self.recycle.send(Some(slot));
        }
    }
}

#[napi]
pub struct Stream {
    compact: Arc<AtomicBool>,
    stop: Option<Sender<()>>,
}

#[napi]
impl Stream {
    #[napi]
    pub fn set_compact(&self, value: bool) {
        self.compact.store(value, Ordering::Relaxed);
    }

    #[napi]
    pub fn stop(&mut self) {
        if let Some(tx) = self.stop.take() {
            let _ = tx.send(());
        }
    }
}

impl Drop for Stream {
    fn drop(&mut self) {
        self.stop();
    }
}

#[napi]
pub fn start(env: Env, source: Target, callback: JsFunction) -> napi::Result<Stream> {
    spawn(env, callback, move || Some(Source::Window(source)))
}

// The ownership snapshot and window search run on the capture thread, not Electron main.
#[napi]
pub fn start_task(env: Env, request: TaskWindow, callback: JsFunction) -> napi::Result<Stream> {
    spawn(env, callback, move || window::owned(request))
}

fn spawn(env: Env, callback: JsFunction, select: impl FnOnce() -> Option<Source> + Send + 'static) -> napi::Result<Stream> {
    // At most three leases plus the terminal notification, irrespective of render speed.
    let mut output: ThreadsafeFunction<Option<Frame>> =
        callback.create_threadsafe_function(0, |ctx| Ok(vec![ctx.value]))?;
    output.unref(&env)?;
    let (stop, stopped) = mpsc::channel();
    let compact = Arc::new(AtomicBool::new(false));
    let rate = compact.clone();
    std::thread::Builder::new()
        .name("pi-window".into())
        .spawn(move || {
            let result = match select() {
                Some(source) if stopped.try_recv().is_err() => capture::run(source, stopped, rate, &output),
                _ => Ok(()),
            };
            output.call(
                result
                    .map(|_| None)
                    .map_err(|e| napi::Error::from_reason(e.to_string())),
                ThreadsafeFunctionCallMode::NonBlocking,
            );
        })
        .map_err(|e| napi::Error::from_reason(e.to_string()))?;
    Ok(Stream { compact, stop: Some(stop) })
}
