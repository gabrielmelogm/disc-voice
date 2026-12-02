//! Screen capture on macOS through ScreenCaptureKit.
//!
//! The system picker (`SCContentSharingPicker`, macOS 14+) asks what to
//! share, like the portal on Linux and `GraphicsCapturePicker` on Windows.
//! Content picked there needs no Screen Recording permission: the user's
//! choice is the consent. The `SCStream` scales the frames to the requested
//! size and rate itself; they are encoded to JPEG here.
//!
//! The same stream captures the computer's audio, leaving out this app's
//! (so the call is never sent back); [`set_audio_sink`] receives it.

use crate::backend::FrameSink;
use crate::screen::{
    fit, CancelToken, ScreenBackend, ScreenRequest, ScreenSource, SourceKind, Throttle,
};
use block2::RcBlock;
use dispatch2::{DispatchQueue, DispatchRetained};
use objc2::rc::Retained;
use objc2::runtime::ProtocolObject;
use objc2::{define_class, msg_send, AllocAnyThread, DefinedClass, Message};
use objc2_core_audio_types::{
    kAudioFormatFlagIsFloat, kAudioFormatFlagIsNonInterleaved, AudioBuffer, AudioBufferList,
};
use objc2_core_foundation::CFRetained;
use objc2_core_media::{
    CMAudioFormatDescriptionGetStreamBasicDescription, CMBlockBuffer, CMSampleBuffer, CMTime,
};
use objc2_core_video::{
    kCVPixelFormatType_32BGRA, CVPixelBufferGetBaseAddress, CVPixelBufferGetBytesPerRow,
    CVPixelBufferGetHeight, CVPixelBufferGetPixelFormatType, CVPixelBufferGetWidth,
    CVPixelBufferLockBaseAddress, CVPixelBufferLockFlags, CVPixelBufferUnlockBaseAddress,
};
use objc2_foundation::{
    NSArray, NSBundle, NSError, NSObject, NSObjectProtocol, NSOperatingSystemVersion,
    NSProcessInfo, NSString,
};
use objc2_screen_capture_kit::{
    SCContentFilter, SCContentSharingPicker, SCContentSharingPickerConfiguration,
    SCContentSharingPickerMode, SCContentSharingPickerObserver, SCShareableContentStyle, SCStream,
    SCStreamConfiguration, SCStreamDelegate, SCStreamOutput, SCStreamOutputType,
};
use std::{
    ptr::NonNull,
    sync::{
        mpsc::{self, Receiver, RecvTimeoutError, Sender},
        Mutex, PoisonError,
    },
    time::{Duration, Instant},
};

/// How often a pending picker checks whether the UI cancelled it.
const PICK_POLL: Duration = Duration::from_millis(25);
/// Starting a stream takes a moment; past this something is wrong.
const START_TIMEOUT: Duration = Duration::from_secs(10);
/// Screens carry text; a lower quality smears it (same as Windows and Linux).
const JPEG_QUALITY: u8 = 80;
/// Frames ScreenCaptureKit may hold while one is being encoded.
const QUEUE_DEPTH: isize = 5;
/// What the computer's audio is captured as: 48 kHz stereo, like the other platforms.
const AUDIO_RATE: isize = 48_000;
const AUDIO_CHANNELS: isize = 2;

const UNSUPPORTED: &str = "O compartilhamento de tela requer o macOS 14 (Sonoma) ou mais recente.";
const PICKER_FAILED: &str = "Não foi possível abrir o seletor de tela do macOS.";
const START_FAILED: &str = "Não foi possível iniciar a captura da tela.";
const ENDED: &str = "O compartilhamento de tela foi encerrado.";

/// Where the computer's audio goes: interleaved 48 kHz stereo `f32`.
pub type AudioSink = Box<dyn FnMut(&[f32]) + Send>;

/// One capture runs at a time, so the audio has a single destination.
static AUDIO: Mutex<Option<AudioSink>> = Mutex::new(None);

/// Sends the audio of the running (and of every later) capture to `sink`,
/// or stops sending it with `None`.
pub fn set_audio_sink(sink: Option<AudioSink>) {
    *AUDIO.lock().unwrap_or_else(PoisonError::into_inner) = sink;
}

/// Whether this macOS has the system picker the capture relies on.
pub fn supported() -> bool {
    NSProcessInfo::processInfo().isOperatingSystemAtLeastVersion(NSOperatingSystemVersion {
        majorVersion: 14,
        minorVersion: 0,
        patchVersion: 0,
    })
}

/// Lets an Objective-C object cross to the main queue and back. Retain and
/// release are thread safe; every method used on these objects is too, or is
/// only called from the main queue.
struct Shared<T>(T);
// SAFETY: see above.
unsafe impl<T> Send for Shared<T> {}

enum Picked {
    Filter(Shared<Retained<SCContentFilter>>),
    Cancelled,
    Failed(String),
}

struct PickerIvars {
    picked: Sender<Picked>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements; no Drop impl.
    #[unsafe(super(NSObject))]
    #[name = "NoxxieScreenPickerObserver"]
    #[ivars = PickerIvars]
    struct PickerObserver;

    unsafe impl NSObjectProtocol for PickerObserver {}

    unsafe impl SCContentSharingPickerObserver for PickerObserver {
        #[unsafe(method(contentSharingPicker:didCancelForStream:))]
        fn did_cancel(&self, _picker: &SCContentSharingPicker, _stream: Option<&SCStream>) {
            let _ = self.ivars().picked.send(Picked::Cancelled);
        }

        #[unsafe(method(contentSharingPicker:didUpdateWithFilter:forStream:))]
        fn did_update(
            &self,
            _picker: &SCContentSharingPicker,
            filter: &SCContentFilter,
            _stream: Option<&SCStream>,
        ) {
            let filter = Shared(filter.retain());
            let _ = self.ivars().picked.send(Picked::Filter(filter));
        }

        #[unsafe(method(contentSharingPickerStartDidFailWithError:))]
        fn did_fail(&self, error: &NSError) {
            let _ = self
                .ivars()
                .picked
                .send(Picked::Failed(describe(PICKER_FAILED, error)));
        }
    }
);

impl PickerObserver {
    fn new(picked: Sender<Picked>) -> Retained<Self> {
        let this = Self::alloc().set_ivars(PickerIvars { picked });
        // SAFETY: NSObject's designated initializer.
        unsafe { msg_send![super(this), init] }
    }
}

struct OutputIvars {
    sink: FrameSink,
    throttle: Mutex<Throttle>,
    /// Reused between frames: the tightly packed BGRA copy and the JPEG.
    pixels: Mutex<(Vec<u8>, Vec<u8>)>,
    /// Interleaved audio, reused between buffers.
    audio: Mutex<Vec<f32>>,
}

define_class!(
    // SAFETY: NSObject has no subclassing requirements; no Drop impl.
    #[unsafe(super(NSObject))]
    #[name = "NoxxieScreenOutput"]
    #[ivars = OutputIvars]
    struct Output;

    unsafe impl NSObjectProtocol for Output {}

    unsafe impl SCStreamOutput for Output {
        #[unsafe(method(stream:didOutputSampleBuffer:ofType:))]
        fn did_output(
            &self,
            _stream: &SCStream,
            sample: &CMSampleBuffer,
            kind: SCStreamOutputType,
        ) {
            if kind == SCStreamOutputType::Screen {
                self.on_frame(sample);
            } else if kind == SCStreamOutputType::Audio {
                self.on_audio(sample);
            }
        }
    }

    unsafe impl SCStreamDelegate for Output {
        /// The user stopped sharing from the menu bar, the window closed...
        #[unsafe(method(stream:didStopWithError:))]
        fn did_stop(&self, _stream: &SCStream, error: &NSError) {
            eprintln!("{}", describe(ENDED, error));
            self.ivars().sink.fail(ENDED);
        }
    }
);

impl Output {
    fn new(sink: FrameSink, frame_rate: u32) -> Retained<Self> {
        let this = Self::alloc().set_ivars(OutputIvars {
            sink,
            throttle: Mutex::new(Throttle::new(frame_rate)),
            pixels: Mutex::new((Vec::new(), Vec::new())),
            audio: Mutex::new(Vec::new()),
        });
        // SAFETY: NSObject's designated initializer.
        unsafe { msg_send![super(this), init] }
    }

    fn on_frame(&self, sample: &CMSampleBuffer) {
        let ivars = self.ivars();
        // Idle frames (nothing changed on screen) carry no image.
        // SAFETY: a valid sample buffer from ScreenCaptureKit.
        let Some(image) = (unsafe { sample.image_buffer() }) else {
            return;
        };
        if !ivars
            .throttle
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .admit(Instant::now())
        {
            return;
        }
        if CVPixelBufferGetPixelFormatType(&image) != kCVPixelFormatType_32BGRA {
            return;
        }
        let mut buffers = ivars.pixels.lock().unwrap_or_else(PoisonError::into_inner);
        let (pixels, jpeg) = &mut *buffers;
        let (width, height) = (
            CVPixelBufferGetWidth(&image),
            CVPixelBufferGetHeight(&image),
        );
        let (Ok(w16), Ok(h16)) = (u16::try_from(width), u16::try_from(height)) else {
            return;
        };
        // SAFETY: the base address is valid while locked; each row holds at
        // least `width` BGRA pixels and `bytes_per_row` bytes.
        unsafe {
            if CVPixelBufferLockBaseAddress(&image, CVPixelBufferLockFlags::ReadOnly) != 0 {
                return;
            }
            let base = CVPixelBufferGetBaseAddress(&image) as *const u8;
            let stride = CVPixelBufferGetBytesPerRow(&image);
            let row = width * 4;
            pixels.clear();
            if !base.is_null() && stride >= row {
                for y in 0..height {
                    let line = std::slice::from_raw_parts(base.add(y * stride), row);
                    pixels.extend_from_slice(line);
                }
            }
            CVPixelBufferUnlockBaseAddress(&image, CVPixelBufferLockFlags::ReadOnly);
        }
        if pixels.len() != width * height * 4 {
            return;
        }
        jpeg.clear();
        let encoder = jpeg_encoder::Encoder::new(&mut *jpeg, JPEG_QUALITY);
        match encoder.encode(pixels, w16, h16, jpeg_encoder::ColorType::Bgra) {
            Ok(()) => ivars.sink.publish(jpeg),
            Err(error) => eprintln!("Não foi possível codificar a tela: {error}"),
        }
    }

    fn on_audio(&self, sample: &CMSampleBuffer) {
        let mut sink = AUDIO.lock().unwrap_or_else(PoisonError::into_inner);
        let Some(sink) = sink.as_mut() else {
            return;
        };
        let mut audio = self
            .ivars()
            .audio
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        audio.clear();
        // SAFETY: a valid audio sample buffer from ScreenCaptureKit.
        if unsafe { interleave(sample, &mut audio) } && !audio.is_empty() {
            sink(&audio);
        }
    }
}

/// An `AudioBufferList` with room for two buffers (planar stereo).
#[repr(C)]
struct StereoBufferList {
    number_buffers: u32,
    buffers: [AudioBuffer; 2],
}

/// Appends the samples of `sample` to `out` as interleaved stereo `f32`.
/// ScreenCaptureKit delivers planar float; mono or interleaved float is
/// handled too, anything else is skipped.
///
/// # Safety
/// `sample` must be a valid audio sample buffer.
unsafe fn interleave(sample: &CMSampleBuffer, out: &mut Vec<f32>) -> bool {
    let Some(format) = sample.format_description() else {
        return false;
    };
    let description = CMAudioFormatDescriptionGetStreamBasicDescription(&format);
    let Some(description) = description.as_ref() else {
        return false;
    };
    if description.mFormatFlags & kAudioFormatFlagIsFloat == 0 || description.mBitsPerChannel != 32
    {
        return false;
    }
    let mut list = StereoBufferList {
        number_buffers: 0,
        buffers: [
            AudioBuffer {
                mNumberChannels: 0,
                mDataByteSize: 0,
                mData: std::ptr::null_mut(),
            },
            AudioBuffer {
                mNumberChannels: 0,
                mDataByteSize: 0,
                mData: std::ptr::null_mut(),
            },
        ],
    };
    let mut block: *mut CMBlockBuffer = std::ptr::null_mut();
    let status = sample.audio_buffer_list_with_retained_block_buffer(
        std::ptr::null_mut(),
        (&mut list as *mut StereoBufferList).cast::<AudioBufferList>(),
        std::mem::size_of::<StereoBufferList>(),
        None,
        None,
        0,
        &mut block,
    );
    // Releases the block buffer that keeps the samples alive, after use.
    let _block = NonNull::new(block).map(|block| CFRetained::from_raw(block));
    if status != 0 {
        return false;
    }
    let samples = |buffer: &AudioBuffer| -> &[f32] {
        if buffer.mData.is_null() {
            return &[];
        }
        std::slice::from_raw_parts(
            buffer.mData as *const f32,
            buffer.mDataByteSize as usize / std::mem::size_of::<f32>(),
        )
    };
    let planar = description.mFormatFlags & kAudioFormatFlagIsNonInterleaved != 0;
    match (planar, list.number_buffers) {
        (true, 2..) => {
            let (left, right) = (samples(&list.buffers[0]), samples(&list.buffers[1]));
            out.extend(left.iter().zip(right).flat_map(|(&l, &r)| [l, r]));
        }
        (true, 1) => out.extend(samples(&list.buffers[0]).iter().flat_map(|&s| [s, s])),
        (false, 1..) => {
            let data = samples(&list.buffers[0]);
            match list.buffers[0].mNumberChannels {
                1 => out.extend(data.iter().flat_map(|&s| [s, s])),
                2 => out.extend_from_slice(data),
                channels if channels > 2 => out.extend(
                    data.chunks_exact(channels as usize)
                        .flat_map(|frame| [frame[0], frame[1]]),
                ),
                _ => return false,
            }
        }
        _ => return false,
    }
    true
}

fn describe(context: &str, error: &NSError) -> String {
    format!("{context} ({})", error.localizedDescription())
}

/// Runs `work` on the main thread, where the picker's UI lives.
fn on_main(work: impl FnOnce() + Send + 'static) {
    DispatchQueue::main().exec_async(work);
}

/// The app's bundle identifier, to keep its own windows and sound out.
fn own_bundle_id() -> Option<Retained<NSString>> {
    NSBundle::mainBundle().bundleIdentifier()
}

/// A running capture. Dropping it stops the stream and the menu bar's
/// sharing indicator.
pub struct SckStream {
    stream: Retained<SCStream>,
    _output: Retained<Output>,
    _queue: DispatchRetained<DispatchQueue>,
}

impl Drop for SckStream {
    fn drop(&mut self) {
        // SAFETY: a started stream; stopping twice is harmless.
        unsafe { self.stream.stopCaptureWithCompletionHandler(None) };
        on_main(|| {
            // SAFETY: the shared picker on the main thread.
            unsafe { SCContentSharingPicker::sharedPicker().setActive(false) };
        });
    }
}

/// The macOS backend. Holds nothing: the picker is a system singleton.
pub struct SckBackend;

impl SckBackend {
    pub fn new() -> Result<Self, String> {
        Ok(Self)
    }

    /// Shows the system picker and waits for the user, polling `cancel`.
    /// `Ok(None)` when dismissed or cancelled.
    fn pick(&self, cancel: &CancelToken) -> Result<Option<Retained<SCContentFilter>>, String> {
        if !supported() {
            return Err(UNSUPPORTED.into());
        }
        let (picked, answers): (Sender<Picked>, Receiver<Picked>) = mpsc::channel();
        let observer = Shared(PickerObserver::new(picked));
        let bundle = own_bundle_id().map(Shared);
        let shown = Shared(observer.0.clone());
        on_main(move || {
            let observer = shown;
            // SAFETY: the shared picker, configured and shown on the main thread.
            unsafe {
                let picker = SCContentSharingPicker::sharedPicker();
                let config = SCContentSharingPickerConfiguration::new();
                config.setAllowedPickerModes(
                    SCContentSharingPickerMode::SingleDisplay
                        | SCContentSharingPickerMode::SingleWindow
                        | SCContentSharingPickerMode::SingleApplication,
                );
                if let Some(bundle) = bundle {
                    config.setExcludedBundleIDs(&NSArray::from_retained_slice(&[bundle.0]));
                }
                picker.setDefaultConfiguration(&config);
                picker.addObserver(ProtocolObject::from_ref(&*observer.0));
                picker.setActive(true);
                picker.present();
            }
        });
        let answer = loop {
            match answers.recv_timeout(PICK_POLL) {
                Ok(answer) => break answer,
                Err(RecvTimeoutError::Timeout) if cancel.is_cancelled() => break Picked::Cancelled,
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => break Picked::Failed(PICKER_FAILED.into()),
            }
        };
        let picked_something = matches!(answer, Picked::Filter(_));
        on_main(move || {
            let observer = observer;
            // SAFETY: the shared picker on the main thread.
            unsafe {
                let picker = SCContentSharingPicker::sharedPicker();
                picker.removeObserver(ProtocolObject::from_ref(&*observer.0));
                // A running stream keeps the picker active until it stops.
                if !picked_something {
                    picker.setActive(false);
                }
            }
        });
        match answer {
            Picked::Filter(filter) => Ok(Some(filter.0)),
            Picked::Cancelled => Ok(None),
            Picked::Failed(error) => Err(error),
        }
    }
}

impl ScreenBackend for SckBackend {
    type Stream = SckStream;

    fn open(
        &mut self,
        request: &ScreenRequest,
        cancel: &CancelToken,
        sink: FrameSink,
    ) -> Result<Option<(SckStream, ScreenSource)>, String> {
        let Some(filter) = self.pick(cancel)? else {
            return Ok(None);
        };
        // SAFETY: plain getters of a filter from the picker.
        let (rect, scale, style) = unsafe {
            (
                filter.contentRect(),
                filter.pointPixelScale(),
                filter.style(),
            )
        };
        let scale = f64::from(scale.max(1.0));
        let native = (
            (rect.size.width * scale).round().max(0.0) as u32,
            (rect.size.height * scale).round().max(0.0) as u32,
        );
        let size = Some(native).filter(|&(w, h)| w > 0 && h > 0);
        let (width, height) = fit(
            size.unwrap_or((request.max_width, request.max_height)),
            (request.max_width, request.max_height),
        );
        let kind = if style == SCShareableContentStyle::Display {
            SourceKind::Monitor
        } else if style == SCShareableContentStyle::Window {
            SourceKind::Window
        } else {
            SourceKind::Unknown
        };

        let output = Output::new(sink, request.frame_rate);
        let queue = DispatchQueue::new("io.noxxie.screen", None);
        // SAFETY: a fresh configuration and stream; every object outlives the
        // calls, and the output and queue live as long as the stream.
        let stream = unsafe {
            let config = SCStreamConfiguration::new();
            config.setWidth(width as usize);
            config.setHeight(height as usize);
            config.setMinimumFrameInterval(CMTime::new(1, request.frame_rate.max(1) as i32));
            config.setPixelFormat(kCVPixelFormatType_32BGRA);
            config.setShowsCursor(request.cursor);
            config.setQueueDepth(QUEUE_DEPTH);
            config.setCapturesAudio(true);
            config.setSampleRate(AUDIO_RATE);
            config.setChannelCount(AUDIO_CHANNELS);
            config.setExcludesCurrentProcessAudio(true);

            let stream = SCStream::initWithFilter_configuration_delegate(
                SCStream::alloc(),
                &filter,
                &config,
                Some(ProtocolObject::from_ref(&*output)),
            );
            for kind in [SCStreamOutputType::Screen, SCStreamOutputType::Audio] {
                stream
                    .addStreamOutput_type_sampleHandlerQueue_error(
                        ProtocolObject::from_ref(&*output),
                        kind,
                        Some(&queue),
                    )
                    .map_err(|error| describe(START_FAILED, &error))?;
            }
            stream
        };
        let started = start(&stream);
        let stream = SckStream {
            stream,
            _output: output,
            _queue: queue,
        };
        // Dropping the stream on failure also hides the sharing indicator.
        started?;
        Ok(Some((
            stream,
            ScreenSource {
                kind,
                size,
                position: None,
            },
        )))
    }
}

/// Starts capturing and waits for ScreenCaptureKit to confirm.
fn start(stream: &SCStream) -> Result<(), String> {
    let (done, result) = mpsc::channel::<Result<(), String>>();
    let handler = RcBlock::new(move |error: *mut NSError| {
        // SAFETY: a null or valid NSError from the completion handler.
        let outcome = match unsafe { error.as_ref() } {
            None => Ok(()),
            Some(error) => Err(describe(START_FAILED, error)),
        };
        let _ = done.send(outcome);
    });
    // SAFETY: the handler is copied by the callee.
    unsafe { stream.startCaptureWithCompletionHandler(Some(&handler)) };
    match result.recv_timeout(START_TIMEOUT) {
        Ok(outcome) => outcome,
        Err(_) => Err(START_FAILED.into()),
    }
}
