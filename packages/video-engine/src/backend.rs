//! Contract between the platform-independent camera worker and a native
//! capture API.
//!
//! A backend only enumerates cameras and opens captures. Stable device IDs,
//! mode selection, start/stop, disconnection and error reporting live in the
//! worker, so every platform behaves the same from the UI's point of view.

use crate::format::{is_complete_jpeg, Mode};
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Condvar, Mutex, MutexGuard, OnceLock, Weak,
    },
    time::{Duration, Instant},
};

/// How long the JPEG frames stay wanted after the last read: past it, a
/// capture that can skip them (the screen preview) stops encoding.
pub const JPEG_IDLE: Duration = Duration::from_secs(1);

/// A clock in milliseconds that starts far from 0, so 0 means "never" and
/// any small value is long past.
fn now_ms() -> u64 {
    static START: OnceLock<Instant> = OnceLock::new();
    let start = *START.get_or_init(Instant::now);
    u64::try_from(start.elapsed().as_millis())
        .unwrap_or(u64::MAX)
        .saturating_add(3_600_000)
}

type Wake = Box<dyn Fn() + Send + Sync>;

pub struct BackendDevice<D> {
    pub device: D,
    pub name: String,
    /// Every size/format the camera offers; the worker picks one with
    /// [`crate::format::choose`].
    pub modes: Vec<Mode>,
}

/// Owned by the camera worker thread for its whole life: implementations
/// may rely on thread affinity (e.g. COM on Windows) and need not be `Send`.
pub trait Backend {
    /// Equality must reflect the native device identity (PipeWire node
    /// name, symbolic link...), never display names or enumeration order.
    type Device: PartialEq;
    /// An open, running capture. Dropping it must stop and release the camera.
    type Stream;

    fn devices(&mut self) -> Result<Vec<BackendDevice<Self::Device>>, String>;

    /// Starts capturing `device` in `mode`. Frames must be delivered as
    /// complete JPEG images through `sink`, from any thread. With `raw`, the
    /// capture also publishes I420 frames of that size
    /// ([`FrameSink::publish_raw`]) for the call encoder.
    fn open(
        &mut self,
        device: &Self::Device,
        mode: &Mode,
        sink: FrameSink,
        raw: Option<RawSize>,
    ) -> Result<Self::Stream, String>;
}

/// Size of the raw frames a capture publishes besides its JPEGs. Even
/// dimensions, as I420 needs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct RawSize {
    pub width: u32,
    pub height: u32,
}

impl RawSize {
    /// `width` × `height` scaled down to at most `max_height` rows, keeping
    /// the aspect ratio. Never scales up.
    pub fn fit(width: u32, height: u32, max_height: u32) -> Self {
        let even = |value: u32| (value & !1).max(2);
        let rows = even(height.min(max_height));
        let columns =
            (u64::from(width) * u64::from(rows) + u64::from(height) / 2) / u64::from(height.max(1));
        Self {
            width: even(u32::try_from(columns).unwrap_or(u32::MAX)),
            height: rows,
        }
    }
}

/// Where a capture delivers frames and fatal errors. Cheap to clone and
/// usable from real-time/streaming threads; stale sinks of a stopped
/// capture are ignored.
#[derive(Clone)]
pub struct FrameSink {
    pub(crate) frames: Weak<Frames>,
    pub(crate) generation: u64,
}

impl FrameSink {
    /// Publishes one JPEG frame. Truncated images are dropped, since drawing
    /// them shows garbage.
    pub fn publish(&self, jpeg: &[u8]) {
        if !is_complete_jpeg(jpeg) {
            return;
        }
        if let Some(frames) = self.frames.upgrade() {
            frames.publish(self.generation, jpeg.to_vec());
        }
    }

    /// Publishes one uncompressed frame as tightly packed I420 planes (Y,
    /// then U, then V) of even dimensions, for consumers that encode it
    /// again (the native call engine), alongside the JPEG for previews.
    pub fn publish_raw(&self, width: u32, height: u32, i420: Vec<u8>) {
        let (w, h) = (width as usize, height as usize);
        if w == 0 || h == 0 || w % 2 != 0 || h % 2 != 0 || i420.len() != w * h * 3 / 2 {
            return;
        }
        if let Some(frames) = self.frames.upgrade() {
            frames.publish_raw(
                self.generation,
                RawFrame {
                    width,
                    height,
                    i420,
                },
            );
        }
    }

    /// Whether someone read the JPEG frames in the last [`JPEG_IDLE`]: a
    /// capture can skip encoding them while nobody does.
    pub fn wants_jpeg(&self) -> bool {
        self.frames
            .upgrade()
            .is_some_and(|frames| frames.wants_jpeg())
    }

    /// Runs `wake` when a reader comes back after [`JPEG_IDLE`] without
    /// reads, so a capture that skipped frames can send the last one at once
    /// (a still screen sends no new frame). Replaced on the next capture.
    pub fn on_wanted(&self, wake: impl Fn() + Send + Sync + 'static) {
        if let Some(frames) = self.frames.upgrade() {
            let mut slot = frames
                .wake
                .lock()
                .unwrap_or_else(|error| error.into_inner());
            if frames.lock().generation == self.generation {
                *slot = Some(Box::new(wake));
            }
        }
    }

    /// Reports that the capture stopped working; the worker releases it and
    /// the UI shows `error`.
    pub fn fail(&self, error: impl Into<String>) {
        if let Some(frames) = self.frames.upgrade() {
            frames.fail(self.generation, error.into());
        }
    }
}

/// An uncompressed frame: tightly packed I420 planes, even dimensions.
#[derive(Debug)]
pub struct RawFrame {
    pub width: u32,
    pub height: u32,
    pub i420: Vec<u8>,
}

#[derive(Default)]
struct State {
    /// Increments on every start, so frames of an old capture are ignored.
    generation: u64,
    sequence: u64,
    delivered: u64,
    latest: Option<Arc<Vec<u8>>>,
    /// The raw frames have their own reader, so their own counters.
    raw_sequence: u64,
    raw_delivered: u64,
    raw: Option<Arc<RawFrame>>,
    error: Option<String>,
    running: bool,
}

/// Latest frame, shared by the backend's threads and the readers. Frames
/// never go through the worker queue, so commands do not add latency.
#[derive(Default)]
pub(crate) struct Frames {
    state: Mutex<State>,
    changed: Condvar,
    /// When the JPEG frames were last read ([`now_ms`]); 0 for never.
    pulled: AtomicU64,
    /// See [`FrameSink::on_wanted`].
    wake: Mutex<Option<Wake>>,
}

impl Frames {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(|error| error.into_inner())
    }

    /// How many JPEG frames the current capture published.
    #[cfg(all(test, target_os = "linux"))]
    pub(crate) fn published(&self) -> u64 {
        self.lock().sequence
    }

    fn wants_jpeg(&self) -> bool {
        let pulled = self.pulled.load(Ordering::Relaxed);
        pulled != 0 && now_ms().saturating_sub(pulled) <= JPEG_IDLE.as_millis() as u64
    }

    fn forget_wake(&self) {
        *self.wake.lock().unwrap_or_else(|error| error.into_inner()) = None;
    }

    /// Starts a new capture generation and returns its sink.
    pub(crate) fn begin(self: &Arc<Self>) -> FrameSink {
        self.forget_wake();
        let mut state = self.lock();
        state.generation += 1;
        state.sequence = 0;
        state.delivered = 0;
        state.latest = None;
        state.raw_sequence = 0;
        state.raw_delivered = 0;
        state.raw = None;
        state.error = None;
        state.running = true;
        FrameSink {
            frames: Arc::downgrade(self),
            generation: state.generation,
        }
    }

    pub(crate) fn end(&self) {
        self.forget_wake();
        let mut state = self.lock();
        state.running = false;
        state.latest = None;
        state.raw = None;
        self.changed.notify_all();
    }

    /// The error of the running capture, if it failed.
    pub(crate) fn failed(&self) -> bool {
        let state = self.lock();
        state.running && state.error.is_some()
    }

    pub(crate) fn fail_current(&self, error: String) {
        let generation = self.lock().generation;
        self.fail(generation, error);
    }

    fn publish(&self, generation: u64, frame: Vec<u8>) {
        let mut state = self.lock();
        if state.generation != generation || !state.running || state.error.is_some() {
            return;
        }
        state.sequence += 1;
        state.latest = Some(Arc::new(frame));
        self.changed.notify_all();
    }

    fn publish_raw(&self, generation: u64, frame: RawFrame) {
        let mut state = self.lock();
        if state.generation != generation || !state.running || state.error.is_some() {
            return;
        }
        state.raw_sequence += 1;
        state.raw = Some(Arc::new(frame));
        self.changed.notify_all();
    }

    fn fail(&self, generation: u64, error: String) {
        let mut state = self.lock();
        if state.generation == generation && state.running && state.error.is_none() {
            state.error = Some(error);
            state.latest = None;
            state.raw = None;
            self.changed.notify_all();
        }
    }

    /// Waits up to `timeout` for a frame newer than the last one returned.
    pub(crate) fn next(&self, timeout: Duration) -> Result<Option<Arc<Vec<u8>>>, String> {
        let was_wanted = self.wants_jpeg();
        self.pulled.store(now_ms(), Ordering::Relaxed);
        if !was_wanted {
            if let Some(wake) = &*self.wake.lock().unwrap_or_else(|error| error.into_inner()) {
                wake();
            }
        }
        let state = self.lock();
        let (mut state, _) = self
            .changed
            .wait_timeout_while(state, timeout, |state| {
                state.running && state.error.is_none() && state.sequence == state.delivered
            })
            .unwrap_or_else(|error| error.into_inner());
        if let Some(error) = state.error.clone().filter(|_| state.running) {
            return Err(error);
        }
        if !state.running || state.sequence == state.delivered {
            return Ok(None);
        }
        state.delivered = state.sequence;
        // Handed over, not shared: the only reader can take the bytes without a copy.
        Ok(state.latest.take())
    }

    /// Like [`Self::next`], for the raw frames (when the backend makes them).
    pub(crate) fn next_raw(&self, timeout: Duration) -> Result<Option<Arc<RawFrame>>, String> {
        let state = self.lock();
        let (mut state, _) = self
            .changed
            .wait_timeout_while(state, timeout, |state| {
                state.running && state.error.is_none() && state.raw_sequence == state.raw_delivered
            })
            .unwrap_or_else(|error| error.into_inner());
        if let Some(error) = state.error.clone().filter(|_| state.running) {
            return Err(error);
        }
        if !state.running || state.raw_sequence == state.raw_delivered {
            return Ok(None);
        }
        state.raw_delivered = state.raw_sequence;
        Ok(state.raw.clone())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicUsize;

    const JPEG: [u8; 4] = [0xFF, 0xD8, 0xFF, 0xD9];

    #[test]
    fn hands_each_frame_over_once_without_keeping_a_copy() {
        let frames = Arc::new(Frames::default());
        let sink = frames.begin();
        sink.publish(&JPEG);
        let frame = frames.next(Duration::ZERO).unwrap().unwrap();
        assert!(Arc::try_unwrap(frame).is_ok());
        assert_eq!(frames.next(Duration::ZERO), Ok(None));
    }

    #[test]
    fn wakes_the_capture_when_a_reader_comes_back() {
        let frames = Arc::new(Frames::default());
        let sink = frames.begin();
        assert!(!sink.wants_jpeg());
        let woken = Arc::new(AtomicUsize::new(0));
        let count = woken.clone();
        sink.on_wanted(move || {
            count.fetch_add(1, Ordering::SeqCst);
        });
        let _ = frames.next(Duration::ZERO);
        assert!(sink.wants_jpeg());
        let _ = frames.next(Duration::ZERO);
        assert_eq!(woken.load(Ordering::SeqCst), 1);
        // Idle again: the next read wakes it once more.
        frames.pulled.store(1, Ordering::SeqCst);
        assert!(!sink.wants_jpeg());
        let _ = frames.next(Duration::ZERO);
        assert_eq!(woken.load(Ordering::SeqCst), 2);
        // A new capture never runs the old one's wake.
        let _ = frames.begin();
        frames.pulled.store(0, Ordering::SeqCst);
        let _ = frames.next(Duration::ZERO);
        assert_eq!(woken.load(Ordering::SeqCst), 2);
    }
}
