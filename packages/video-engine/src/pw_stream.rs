//! A PipeWire video stream read through the system's own libpipewire,
//! loaded at run time, that pushes frames into a GStreamer `appsrc`.
//!
//! `pipewiresrc` and libpipewire must come from the same PipeWire release.
//! The AppImage carries GStreamer (and `pipewiresrc`) from Ubuntu 22.04 but
//! runs on the system's libpipewire, and a newer one refuses the old
//! plugin's buffer parameters ("error alloc buffers", issue #183). Talking
//! to libpipewire directly removes the plugin from the picture: only the
//! `pw_*` functions exported since PipeWire 0.3 are used, through the
//! soname every release keeps (`libpipewire-0.3.so.0`), so whatever version
//! the system has is the one in use.
//!
//! Frames come in system memory (SHM or memfd) in a packed 32-bit RGB
//! format; DMA-BUF is not offered, as the GStreamer pipeline it feeds
//! works on system memory anyway.

use crate::backend::FrameSink;
use crate::screen::Throttle;
use crate::screencast::ENDED;
use gstreamer as gst;
use gstreamer_app as gst_app;
use libloading::Library;
use std::{
    ffi::{c_char, c_int, c_void, CStr},
    os::fd::{IntoRawFd, OwnedFd},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex, OnceLock,
    },
    time::Instant,
};

const LIBRARY: &str = "libpipewire-0.3.so.0";
const NO_LIBRARY: &str = "O PipeWire não está instalado neste sistema.";
const CONNECT_FAILED: &str = "Não foi possível conectar ao PipeWire.";

type Ptr = *mut c_void;

/// The entry points of libpipewire this module calls. All of them exist,
/// with these signatures, from PipeWire 0.3.0 to 1.x.
struct Api {
    init: unsafe extern "C" fn(*mut c_int, *mut c_void),
    get_library_version: unsafe extern "C" fn() -> *const c_char,
    thread_loop_new: unsafe extern "C" fn(*const c_char, *const c_void) -> Ptr,
    thread_loop_get_loop: unsafe extern "C" fn(Ptr) -> Ptr,
    thread_loop_start: unsafe extern "C" fn(Ptr) -> c_int,
    thread_loop_stop: unsafe extern "C" fn(Ptr),
    thread_loop_lock: unsafe extern "C" fn(Ptr),
    thread_loop_unlock: unsafe extern "C" fn(Ptr),
    thread_loop_destroy: unsafe extern "C" fn(Ptr),
    context_new: unsafe extern "C" fn(Ptr, Ptr, usize) -> Ptr,
    context_connect: unsafe extern "C" fn(Ptr, Ptr, usize) -> Ptr,
    context_connect_fd: unsafe extern "C" fn(Ptr, c_int, Ptr, usize) -> Ptr,
    context_destroy: unsafe extern "C" fn(Ptr),
    core_disconnect: unsafe extern "C" fn(Ptr) -> c_int,
    properties_new_string: unsafe extern "C" fn(*const c_char) -> Ptr,
    stream_new: unsafe extern "C" fn(Ptr, *const c_char, Ptr) -> Ptr,
    stream_add_listener: unsafe extern "C" fn(Ptr, *mut SpaHook, *const StreamEvents, Ptr),
    stream_connect: unsafe extern "C" fn(Ptr, u32, u32, u32, *mut *const u8, u32) -> c_int,
    stream_update_params: unsafe extern "C" fn(Ptr, *mut *const u8, u32) -> c_int,
    stream_dequeue_buffer: unsafe extern "C" fn(Ptr) -> *mut PwBuffer,
    stream_queue_buffer: unsafe extern "C" fn(Ptr, *mut PwBuffer) -> c_int,
    stream_disconnect: unsafe extern "C" fn(Ptr) -> c_int,
    stream_destroy: unsafe extern "C" fn(Ptr),
}

/// Loads libpipewire once. The library is never unloaded: it starts
/// threads and keeps global state.
fn api() -> Result<&'static Api, String> {
    static API: OnceLock<Result<Api, String>> = OnceLock::new();
    API.get_or_init(|| {
        let library = unsafe { Library::new(LIBRARY) }.map_err(|error| {
            eprintln!("disc-video: {LIBRARY}: {error}");
            NO_LIBRARY.to_string()
        })?;
        let api = unsafe { load(&library) }.map_err(|error| {
            eprintln!("disc-video: {LIBRARY}: {error}");
            NO_LIBRARY.to_string()
        })?;
        std::mem::forget(library);
        unsafe {
            (api.init)(std::ptr::null_mut(), std::ptr::null_mut());
            let version = CStr::from_ptr((api.get_library_version)());
            eprintln!("disc-video: libpipewire {}", version.to_string_lossy());
        }
        Ok(api)
    })
    .as_ref()
    .map_err(Clone::clone)
}

unsafe fn load(library: &Library) -> Result<Api, libloading::Error> {
    macro_rules! symbol {
        ($name:literal) => {
            *library.get(concat!($name, "\0").as_bytes())?
        };
    }
    Ok(Api {
        init: symbol!("pw_init"),
        get_library_version: symbol!("pw_get_library_version"),
        thread_loop_new: symbol!("pw_thread_loop_new"),
        thread_loop_get_loop: symbol!("pw_thread_loop_get_loop"),
        thread_loop_start: symbol!("pw_thread_loop_start"),
        thread_loop_stop: symbol!("pw_thread_loop_stop"),
        thread_loop_lock: symbol!("pw_thread_loop_lock"),
        thread_loop_unlock: symbol!("pw_thread_loop_unlock"),
        thread_loop_destroy: symbol!("pw_thread_loop_destroy"),
        context_new: symbol!("pw_context_new"),
        context_connect: symbol!("pw_context_connect"),
        context_connect_fd: symbol!("pw_context_connect_fd"),
        context_destroy: symbol!("pw_context_destroy"),
        core_disconnect: symbol!("pw_core_disconnect"),
        properties_new_string: symbol!("pw_properties_new_string"),
        stream_new: symbol!("pw_stream_new"),
        stream_add_listener: symbol!("pw_stream_add_listener"),
        stream_connect: symbol!("pw_stream_connect"),
        stream_update_params: symbol!("pw_stream_update_params"),
        stream_dequeue_buffer: symbol!("pw_stream_dequeue_buffer"),
        stream_queue_buffer: symbol!("pw_stream_queue_buffer"),
        stream_disconnect: symbol!("pw_stream_disconnect"),
        stream_destroy: symbol!("pw_stream_destroy"),
    })
}

// --- C structures (spa/utils/hook.h, pipewire/stream.h, spa/buffer) -------

/// `struct spa_hook`: a list link, the callbacks, `removed` and `priv`.
#[repr(C)]
struct SpaHook([usize; 6]);

/// `struct pw_stream_events`, version 0: the fields every release has.
/// Later versions only append fields, and libpipewire reads none past the
/// version it is given.
#[repr(C)]
struct StreamEvents {
    version: u32,
    destroy: Option<unsafe extern "C" fn(Ptr)>,
    state_changed: Option<unsafe extern "C" fn(Ptr, c_int, c_int, *const c_char)>,
    control_info: Option<unsafe extern "C" fn(Ptr, u32, *const c_void)>,
    io_changed: Option<unsafe extern "C" fn(Ptr, u32, Ptr, u32)>,
    param_changed: Option<unsafe extern "C" fn(Ptr, u32, *const u8)>,
    add_buffer: Option<unsafe extern "C" fn(Ptr, *mut PwBuffer)>,
    remove_buffer: Option<unsafe extern "C" fn(Ptr, *mut PwBuffer)>,
    process: Option<unsafe extern "C" fn(Ptr)>,
    drained: Option<unsafe extern "C" fn(Ptr)>,
}

static EVENTS: StreamEvents = StreamEvents {
    version: 0,
    destroy: None,
    state_changed: Some(on_state_changed),
    control_info: None,
    io_changed: None,
    param_changed: Some(on_param_changed),
    add_buffer: None,
    remove_buffer: None,
    process: Some(on_process),
    drained: None,
};

/// `struct pw_buffer`; only its first field is read (later releases append
/// fields).
#[repr(C)]
struct PwBuffer {
    buffer: *mut SpaBuffer,
}

#[repr(C)]
struct SpaBuffer {
    n_metas: u32,
    n_datas: u32,
    metas: *mut SpaMeta,
    datas: *mut SpaData,
}

#[repr(C)]
struct SpaMeta {
    kind: u32,
    size: u32,
    data: *mut c_void,
}

#[repr(C)]
struct SpaData {
    kind: u32,
    flags: u32,
    fd: i64,
    mapoffset: u32,
    maxsize: u32,
    data: *mut c_void,
    chunk: *mut SpaChunk,
}

#[repr(C)]
struct SpaChunk {
    offset: u32,
    size: u32,
    stride: i32,
    flags: i32,
}

#[repr(C)]
struct SpaMetaHeader {
    flags: u32,
    offset: u32,
    pts: i64,
    dts_offset: i64,
    seq: u64,
}

// --- Constants (spa/utils/type.h, spa/param/*, pipewire/stream.h) --------

const PW_DIRECTION_INPUT: u32 = 0;
const PW_STREAM_FLAG_AUTOCONNECT: u32 = 1 << 0;
const PW_STREAM_FLAG_MAP_BUFFERS: u32 = 1 << 2;
const PW_STREAM_STATE_ERROR: c_int = -1;
const PW_STREAM_STATE_UNCONNECTED: c_int = 0;
const PW_STREAM_STATE_STREAMING: c_int = 3;

const SPA_TYPE_ID: u32 = 3;
const SPA_TYPE_INT: u32 = 4;
const SPA_TYPE_RECTANGLE: u32 = 10;
const SPA_TYPE_FRACTION: u32 = 11;
const SPA_TYPE_OBJECT: u32 = 15;
const SPA_TYPE_CHOICE: u32 = 19;
const SPA_TYPE_OBJECT_FORMAT: u32 = 0x40003;
const SPA_TYPE_OBJECT_PARAM_BUFFERS: u32 = 0x40004;
const SPA_TYPE_OBJECT_PARAM_META: u32 = 0x40005;

const SPA_CHOICE_RANGE: u32 = 1;
const SPA_CHOICE_ENUM: u32 = 3;
const SPA_CHOICE_FLAGS: u32 = 4;

const SPA_PARAM_ENUM_FORMAT: u32 = 3;
const SPA_PARAM_FORMAT: u32 = 4;
const SPA_PARAM_BUFFERS: u32 = 5;
const SPA_PARAM_META: u32 = 6;

const SPA_FORMAT_MEDIA_TYPE: u32 = 1;
const SPA_FORMAT_MEDIA_SUBTYPE: u32 = 2;
const SPA_FORMAT_VIDEO_FORMAT: u32 = 0x20001;
const SPA_FORMAT_VIDEO_SIZE: u32 = 0x20003;
const SPA_FORMAT_VIDEO_FRAMERATE: u32 = 0x20004;
const SPA_MEDIA_TYPE_VIDEO: u32 = 2;
const SPA_MEDIA_SUBTYPE_RAW: u32 = 1;

const SPA_PARAM_BUFFERS_DATA_TYPE: u32 = 6;
const SPA_PARAM_META_TYPE: u32 = 1;
const SPA_PARAM_META_SIZE: u32 = 2;
const SPA_DATA_MEM_PTR: u32 = 1;
const SPA_DATA_MEM_FD: u32 = 2;
const SPA_META_HEADER: u32 = 1;
const SPA_META_HEADER_FLAG_CORRUPTED: u32 = 1 << 1;
const SPA_CHUNK_FLAG_CORRUPTED: i32 = 1 << 0;

/// Packed 32-bit RGB formats (`enum spa_video_format`) and their GStreamer
/// names. Every compositor offers at least one; at 4 bytes a pixel, a row
/// is never padded in GStreamer's own layout.
const FORMATS: [(u32, &str); 8] = [
    (8, "BGRx"),
    (7, "RGBx"),
    (12, "BGRA"),
    (11, "RGBA"),
    (9, "xRGB"),
    (10, "xBGR"),
    (13, "ARGB"),
    (14, "ABGR"),
];
const BYTES_PER_PIXEL: usize = 4;
const MAX_SIZE: u32 = 16384;

// --- SPA pods -------------------------------------------------------------

/// A pod: its header, its body, then padding to 8 bytes. Nested pods are
/// passed in already padded, which is how SPA lays them out.
fn pod(kind: u32, body: &[u8]) -> Vec<u8> {
    let mut pod = Vec::with_capacity(8 + body.len() + 7);
    pod.extend_from_slice(&(body.len() as u32).to_ne_bytes());
    pod.extend_from_slice(&kind.to_ne_bytes());
    pod.extend_from_slice(body);
    pod.resize(pod.len().next_multiple_of(8), 0);
    pod
}

fn words(values: &[u32]) -> Vec<u8> {
    values
        .iter()
        .flat_map(|value| value.to_ne_bytes())
        .collect()
}

fn id(value: u32) -> Vec<u8> {
    pod(SPA_TYPE_ID, &words(&[value]))
}

fn int(value: i32) -> Vec<u8> {
    pod(SPA_TYPE_INT, &value.to_ne_bytes())
}

/// A choice of `values`, each a body of `size` bytes of type `kind`.
fn choice(choice: u32, kind: u32, size: u32, values: &[u32]) -> Vec<u8> {
    let mut body = words(&[choice, 0, size, kind]);
    body.extend(words(values));
    pod(SPA_TYPE_CHOICE, &body)
}

fn object(kind: u32, id: u32, properties: &[(u32, Vec<u8>)]) -> Vec<u8> {
    let mut body = words(&[kind, id]);
    for (key, value) in properties {
        body.extend(words(&[*key, 0]));
        body.extend(value);
    }
    pod(SPA_TYPE_OBJECT, &body)
}

/// What the stream accepts: raw video in one of `FORMATS`, any size, any
/// rate.
fn enum_format() -> Vec<u8> {
    let mut formats = vec![FORMATS[0].0];
    formats.extend(FORMATS.iter().map(|(format, _)| format));
    object(
        SPA_TYPE_OBJECT_FORMAT,
        SPA_PARAM_ENUM_FORMAT,
        &[
            (SPA_FORMAT_MEDIA_TYPE, id(SPA_MEDIA_TYPE_VIDEO)),
            (SPA_FORMAT_MEDIA_SUBTYPE, id(SPA_MEDIA_SUBTYPE_RAW)),
            (
                SPA_FORMAT_VIDEO_FORMAT,
                choice(SPA_CHOICE_ENUM, SPA_TYPE_ID, 4, &formats),
            ),
            (
                SPA_FORMAT_VIDEO_SIZE,
                choice(
                    SPA_CHOICE_RANGE,
                    SPA_TYPE_RECTANGLE,
                    8,
                    &[1920, 1080, 1, 1, MAX_SIZE, MAX_SIZE],
                ),
            ),
            (
                SPA_FORMAT_VIDEO_FRAMERATE,
                choice(
                    SPA_CHOICE_RANGE,
                    SPA_TYPE_FRACTION,
                    8,
                    &[0, 1, 0, 1, 1000, 1],
                ),
            ),
        ],
    )
}

/// Buffers in memory the process can map (no DMA-BUF), and the header
/// meta, which flags corrupted frames.
fn buffer_params() -> [Vec<u8>; 2] {
    [
        object(
            SPA_TYPE_OBJECT_PARAM_BUFFERS,
            SPA_PARAM_BUFFERS,
            &[(
                SPA_PARAM_BUFFERS_DATA_TYPE,
                choice(
                    SPA_CHOICE_FLAGS,
                    SPA_TYPE_INT,
                    4,
                    &[(1 << SPA_DATA_MEM_PTR) | (1 << SPA_DATA_MEM_FD)],
                ),
            )],
        ),
        object(
            SPA_TYPE_OBJECT_PARAM_META,
            SPA_PARAM_META,
            &[
                (SPA_PARAM_META_TYPE, id(SPA_META_HEADER)),
                (
                    SPA_PARAM_META_SIZE,
                    int(std::mem::size_of::<SpaMetaHeader>() as i32),
                ),
            ],
        ),
    ]
}

/// The negotiated video format.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Format {
    /// Index into `FORMATS`.
    format: usize,
    width: u32,
    height: u32,
}

fn word(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_ne_bytes(bytes.get(at..at + 4)?.try_into().ok()?))
}

/// The value of a property: the pod itself, or the default of a choice
/// (a fixed format may still wrap values in a `None` choice). Returns the
/// value's type and body.
fn value(pod: &[u8]) -> Option<(u32, &[u8])> {
    let size = word(pod, 0)? as usize;
    let kind = word(pod, 4)?;
    let body = pod.get(8..8 + size)?;
    if kind != SPA_TYPE_CHOICE {
        return Some((kind, body));
    }
    let child_size = word(body, 8)? as usize;
    let child_kind = word(body, 12)?;
    Some((child_kind, body.get(16..16 + child_size)?))
}

/// Reads the format, size and rate out of a `Format` object pod.
fn parse_format(pod: &[u8]) -> Option<Format> {
    let size = word(pod, 0)? as usize;
    if word(pod, 4)? != SPA_TYPE_OBJECT {
        return None;
    }
    let body = pod.get(8..8 + size)?;
    let (mut format, mut dimensions) = (None, None);
    let mut at = 8;
    while at + 16 <= body.len() {
        let key = word(body, at)?;
        let property = body.get(at + 8..)?;
        let value_size = word(property, 0)? as usize;
        match (key, value(property)?) {
            (SPA_FORMAT_VIDEO_FORMAT, (SPA_TYPE_ID, value)) => format = word(value, 0),
            (SPA_FORMAT_VIDEO_SIZE, (SPA_TYPE_RECTANGLE, value)) => {
                dimensions = Some((word(value, 0)?, word(value, 4)?));
            }
            _ => {}
        }
        at += 8 + (8 + value_size).next_multiple_of(8);
    }
    let format = FORMATS
        .iter()
        .position(|&(known, _)| Some(known) == format)?;
    let (width, height) = dimensions.filter(|&(width, height)| {
        (1..=MAX_SIZE).contains(&width) && (1..=MAX_SIZE).contains(&height)
    })?;
    Some(Format {
        format,
        width,
        height,
    })
}

/// A pod handed over by libpipewire, as bytes.
unsafe fn pod_bytes<'a>(pod: *const u8) -> Option<&'a [u8]> {
    if pod.is_null() {
        return None;
    }
    let size = std::ptr::read_unaligned(pod as *const u32) as usize;
    Some(std::slice::from_raw_parts(pod, 8 + size))
}

// --- The stream -------------------------------------------------------------

/// What the callbacks share, on libpipewire's thread.
struct State {
    api: &'static Api,
    stream: Ptr,
    appsrc: gst_app::AppSrc,
    sink: FrameSink,
    throttle: Mutex<Throttle>,
    format: Mutex<Option<Format>>,
    streaming: AtomicBool,
    stopping: AtomicBool,
}

/// A connected PipeWire video stream, pushing its frames into `appsrc`.
/// Dropping it disconnects the stream and stops libpipewire's thread.
pub(crate) struct VideoStream {
    api: &'static Api,
    thread_loop: Ptr,
    context: Ptr,
    core: Ptr,
    state: *mut State,
    hook: *mut SpaHook,
}

// The pointers are libpipewire objects, only touched under the thread
// loop's lock or after the loop stopped.
unsafe impl Send for VideoStream {}

impl VideoStream {
    /// Connects to `node`, through the portal's `remote` or, without one,
    /// the default PipeWire daemon. Frames over `frame_rate` are skipped
    /// before being copied.
    pub(crate) fn connect(
        remote: Option<&OwnedFd>,
        node: u32,
        frame_rate: u32,
        appsrc: gst_app::AppSrc,
        sink: FrameSink,
    ) -> Result<Self, String> {
        let api = api()?;
        // libpipewire closes the descriptor it is given with the connection.
        let remote = remote
            .map(|remote| remote.try_clone().map_err(|_| CONNECT_FAILED.to_string()))
            .transpose()?;
        unsafe {
            let name = c"noxxie-screen";
            let thread_loop = (api.thread_loop_new)(name.as_ptr(), std::ptr::null());
            if thread_loop.is_null() {
                return Err(CONNECT_FAILED.into());
            }
            let context = (api.context_new)(
                (api.thread_loop_get_loop)(thread_loop),
                std::ptr::null_mut(),
                0,
            );
            if context.is_null() {
                (api.thread_loop_destroy)(thread_loop);
                return Err(CONNECT_FAILED.into());
            }
            let mut stream = Self {
                api,
                thread_loop,
                context,
                core: std::ptr::null_mut(),
                state: std::ptr::null_mut(),
                hook: std::ptr::null_mut(),
            };
            if (api.thread_loop_start)(thread_loop) < 0 {
                return Err(CONNECT_FAILED.into());
            }
            (api.thread_loop_lock)(thread_loop);
            let result = stream.connect_locked(remote, node, frame_rate, appsrc, sink);
            (api.thread_loop_unlock)(thread_loop);
            result.map(|()| stream)
        }
    }

    /// Runs with the thread loop locked.
    unsafe fn connect_locked(
        &mut self,
        remote: Option<OwnedFd>,
        node: u32,
        frame_rate: u32,
        appsrc: gst_app::AppSrc,
        sink: FrameSink,
    ) -> Result<(), String> {
        let api = self.api;
        self.core = match remote {
            Some(remote) => (api.context_connect_fd)(
                self.context,
                remote.into_raw_fd(),
                std::ptr::null_mut(),
                0,
            ),
            None => (api.context_connect)(self.context, std::ptr::null_mut(), 0),
        };
        if self.core.is_null() {
            eprintln!(
                "disc-video: pw_context_connect: {}",
                std::io::Error::last_os_error()
            );
            return Err(CONNECT_FAILED.into());
        }
        let properties = (api.properties_new_string)(
            c"{ media.type = Video media.category = Capture media.role = Screen }".as_ptr(),
        );
        let stream = (api.stream_new)(self.core, c"noxxie-screen".as_ptr(), properties);
        if stream.is_null() {
            return Err(CONNECT_FAILED.into());
        }
        self.state = Box::into_raw(Box::new(State {
            api,
            stream,
            appsrc,
            sink,
            throttle: Mutex::new(Throttle::new(frame_rate)),
            format: Mutex::new(None),
            streaming: AtomicBool::new(false),
            stopping: AtomicBool::new(false),
        }));
        self.hook = Box::into_raw(Box::new(SpaHook([0; 6])));
        (api.stream_add_listener)(stream, self.hook, &EVENTS, self.state.cast());
        let format = enum_format();
        let mut params = [format.as_ptr()];
        let connected = (api.stream_connect)(
            stream,
            PW_DIRECTION_INPUT,
            // Portal nodes are addressed by ID, which `target.object` (a
            // serial or name since PipeWire 0.3.64) does not take.
            node,
            PW_STREAM_FLAG_AUTOCONNECT | PW_STREAM_FLAG_MAP_BUFFERS,
            params.as_mut_ptr(),
            params.len() as u32,
        );
        if connected < 0 {
            eprintln!("disc-video: pw_stream_connect: {connected}");
            return Err(CONNECT_FAILED.into());
        }
        Ok(())
    }
}

impl Drop for VideoStream {
    fn drop(&mut self) {
        let api = self.api;
        unsafe {
            (api.thread_loop_lock)(self.thread_loop);
            if let Some(state) = self.state.as_ref() {
                state.stopping.store(true, Ordering::SeqCst);
                (api.stream_disconnect)(state.stream);
                (api.stream_destroy)(state.stream);
            }
            (api.thread_loop_unlock)(self.thread_loop);
            (api.thread_loop_stop)(self.thread_loop);
            if !self.core.is_null() {
                (api.core_disconnect)(self.core);
            }
            (api.context_destroy)(self.context);
            (api.thread_loop_destroy)(self.thread_loop);
            if !self.state.is_null() {
                drop(Box::from_raw(self.state));
            }
            if !self.hook.is_null() {
                drop(Box::from_raw(self.hook));
            }
        }
    }
}

unsafe extern "C" fn on_state_changed(data: Ptr, _old: c_int, state: c_int, error: *const c_char) {
    let shared = &*(data as *const State);
    if shared.stopping.load(Ordering::SeqCst) {
        return;
    }
    match state {
        PW_STREAM_STATE_STREAMING => shared.streaming.store(true, Ordering::SeqCst),
        // The desktop stopped the cast (its node went away) or the
        // connection broke.
        PW_STREAM_STATE_ERROR => {
            let error = if error.is_null() {
                Default::default()
            } else {
                CStr::from_ptr(error).to_string_lossy()
            };
            eprintln!("disc-video: screen cast ended: stream error: {error}");
            shared.sink.fail(ENDED);
        }
        PW_STREAM_STATE_UNCONNECTED if shared.streaming.load(Ordering::SeqCst) => {
            eprintln!("disc-video: screen cast ended: stream disconnected");
            shared.sink.fail(ENDED);
        }
        _ => {}
    }
}

unsafe extern "C" fn on_param_changed(data: Ptr, id: u32, param: *const u8) {
    let shared = &*(data as *const State);
    if id != SPA_PARAM_FORMAT {
        return;
    }
    let Some(format) = pod_bytes(param).and_then(parse_format) else {
        return;
    };
    *shared
        .format
        .lock()
        .unwrap_or_else(|error| error.into_inner()) = Some(format);
    // The caps go out with the next frame; the pipeline rescales to them.
    shared.appsrc.set_caps(Some(
        &gst::Caps::builder("video/x-raw")
            .field("format", FORMATS[format.format].1)
            .field("width", format.width as i32)
            .field("height", format.height as i32)
            .field("framerate", gst::Fraction::new(0, 1))
            .build(),
    ));
    let params = buffer_params();
    let mut pointers = params.each_ref().map(|param| param.as_ptr());
    (shared.api.stream_update_params)(shared.stream, pointers.as_mut_ptr(), pointers.len() as u32);
}

unsafe extern "C" fn on_process(data: Ptr) {
    let shared = &*(data as *const State);
    let api = shared.api;
    // Only the newest frame matters; older ones go straight back.
    let mut buffer = (api.stream_dequeue_buffer)(shared.stream);
    if buffer.is_null() {
        return;
    }
    loop {
        let newer = (api.stream_dequeue_buffer)(shared.stream);
        if newer.is_null() {
            break;
        }
        (api.stream_queue_buffer)(shared.stream, buffer);
        buffer = newer;
    }
    let admitted = shared
        .throttle
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .admit(Instant::now());
    let format = *shared
        .format
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    if let (true, Some(format)) = (admitted, format) {
        if let Some(frame) = copy_frame(&*(*buffer).buffer, format) {
            // Fails only while the pipeline is stopping; the frame is dropped.
            let _ = shared.appsrc.push_buffer(frame);
        }
    }
    (api.stream_queue_buffer)(shared.stream, buffer);
}

/// Copies a frame out of PipeWire's buffer, without row padding.
unsafe fn copy_frame(buffer: &SpaBuffer, format: Format) -> Option<gst::Buffer> {
    if buffer.n_datas == 0 || buffer.datas.is_null() {
        return None;
    }
    let metas: &[SpaMeta] = if buffer.metas.is_null() {
        &[]
    } else {
        std::slice::from_raw_parts(buffer.metas, buffer.n_metas as usize)
    };
    let corrupted = metas.iter().any(|meta| {
        meta.kind == SPA_META_HEADER
            && meta.size as usize >= std::mem::size_of::<SpaMetaHeader>()
            && !meta.data.is_null()
            && (*(meta.data as *const SpaMetaHeader)).flags & SPA_META_HEADER_FLAG_CORRUPTED != 0
    });
    let data = &*buffer.datas;
    if corrupted || data.data.is_null() || data.chunk.is_null() {
        return None;
    }
    let chunk = &*data.chunk;
    if chunk.size == 0 || chunk.flags & SPA_CHUNK_FLAG_CORRUPTED != 0 {
        return None;
    }
    let (width, height) = (format.width as usize, format.height as usize);
    let row = width * BYTES_PER_PIXEL;
    let stride = match usize::try_from(chunk.stride) {
        Ok(0) | Err(_) => row,
        Ok(stride) => stride,
    };
    let offset = (chunk.offset % data.maxsize.max(1)) as usize;
    if stride < row || offset + stride * (height - 1) + row > data.maxsize as usize {
        return None;
    }
    let source = std::slice::from_raw_parts(
        (data.data as *const u8).add(offset),
        stride * (height - 1) + row,
    );
    let mut frame = gst::Buffer::with_size(row * height).ok()?;
    {
        let frame = frame.get_mut()?;
        let mut map = frame.map_writable().ok()?;
        for (line, target) in map.as_mut_slice().chunks_exact_mut(row).enumerate() {
            target.copy_from_slice(&source[line * stride..line * stride + row]);
        }
    }
    Some(frame)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn enum_format_is_a_well_formed_object() {
        let pod = enum_format();
        assert_eq!(pod.len() % 8, 0);
        assert_eq!(word(&pod, 0).unwrap() as usize + 8, pod.len());
        assert_eq!(word(&pod, 4), Some(SPA_TYPE_OBJECT));
        assert_eq!(word(&pod, 8), Some(SPA_TYPE_OBJECT_FORMAT));
        assert_eq!(word(&pod, 12), Some(SPA_PARAM_ENUM_FORMAT));
        // The default of each choice is what a fixed format reads as.
        let format = parse_format(&pod).unwrap();
        assert_eq!(
            format,
            Format {
                format: 0,
                width: 1920,
                height: 1080
            }
        );
    }

    #[test]
    fn parses_a_fixed_format() {
        let pod = object(
            SPA_TYPE_OBJECT_FORMAT,
            SPA_PARAM_FORMAT,
            &[
                (SPA_FORMAT_MEDIA_TYPE, id(SPA_MEDIA_TYPE_VIDEO)),
                (SPA_FORMAT_MEDIA_SUBTYPE, id(SPA_MEDIA_SUBTYPE_RAW)),
                (SPA_FORMAT_VIDEO_FORMAT, id(12)),
                (
                    SPA_FORMAT_VIDEO_SIZE,
                    pod(SPA_TYPE_RECTANGLE, &words(&[2560, 1440])),
                ),
                (
                    SPA_FORMAT_VIDEO_FRAMERATE,
                    pod(SPA_TYPE_FRACTION, &words(&[0, 1])),
                ),
            ],
        );
        assert_eq!(
            parse_format(&pod),
            Some(Format {
                format: 2,
                width: 2560,
                height: 1440
            })
        );
    }

    #[test]
    fn refuses_formats_it_cannot_copy() {
        let pod = object(
            SPA_TYPE_OBJECT_FORMAT,
            SPA_PARAM_FORMAT,
            &[
                // I420
                (SPA_FORMAT_VIDEO_FORMAT, id(2)),
                (
                    SPA_FORMAT_VIDEO_SIZE,
                    pod(SPA_TYPE_RECTANGLE, &words(&[640, 480])),
                ),
            ],
        );
        assert_eq!(parse_format(&pod), None);
        assert_eq!(parse_format(&[1, 0, 0]), None);
    }

    #[test]
    fn copies_rows_without_padding() {
        let (width, height, stride) = (3usize, 2usize, 16usize);
        let mut memory = vec![0u8; stride * height];
        for line in 0..height {
            for byte in 0..width * 4 {
                memory[line * stride + byte] = (line * 100 + byte) as u8;
            }
        }
        let mut chunk = SpaChunk {
            offset: 0,
            size: memory.len() as u32,
            stride: stride as i32,
            flags: 0,
        };
        let mut data = SpaData {
            kind: SPA_DATA_MEM_PTR,
            flags: 0,
            fd: -1,
            mapoffset: 0,
            maxsize: memory.len() as u32,
            data: memory.as_mut_ptr().cast(),
            chunk: &mut chunk,
        };
        let buffer = SpaBuffer {
            n_metas: 0,
            n_datas: 1,
            metas: std::ptr::null_mut(),
            datas: &mut data,
        };
        gst::init().unwrap();
        let format = Format {
            format: 0,
            width: width as u32,
            height: height as u32,
        };
        let frame = unsafe { copy_frame(&buffer, format) }.unwrap();
        let map = frame.map_readable().unwrap();
        let expected: Vec<u8> = (0..height)
            .flat_map(|line| (0..width * 4).map(move |byte| (line * 100 + byte) as u8))
            .collect();
        assert_eq!(map.as_slice(), expected);

        // A stride that runs past the memory is refused.
        unsafe { (*(*buffer.datas).chunk).stride = 64 };
        assert!(unsafe { copy_frame(&buffer, format) }.is_none());
    }
}
