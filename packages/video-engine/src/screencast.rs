//! Linux screen capture: the ScreenCast portal plus PipeWire, processed by
//! GStreamer.
//!
//! The portal shows the desktop's own picker (GNOME, KDE, wlroots...) and
//! works the same on X11, Wayland and inside a Flatpak sandbox. Its session
//! hands out a PipeWire node, read through the system's libpipewire (see
//! `pw_stream.rs`) into an `appsrc`. Frames are rate limited, scaled down
//! and encoded to JPEG for the UI.

use crate::backend::FrameSink;
use crate::pipewire::{element, init};
use crate::portal::{self, Outcome};
use crate::pw_stream::VideoStream;
use crate::screen::{fit, CancelToken, ScreenBackend, ScreenRequest, ScreenSource, SourceKind};
use gio::{glib, prelude::*};
use gstreamer as gst;
use gstreamer::prelude::*;
use gstreamer_app as gst_app;
use std::{
    os::fd::OwnedFd,
    sync::{Arc, Mutex},
    time::Duration,
};

const SCREENCAST_INTERFACE: &str = "org.freedesktop.portal.ScreenCast";
/// `types` bits of `SelectSources`.
const SOURCE_MONITOR: u32 = 1;
const SOURCE_WINDOW: u32 = 2;
const SOURCE_VIRTUAL: u32 = 4;
/// `cursor_mode` bits of `SelectSources`.
const CURSOR_HIDDEN: u32 = 1;
const CURSOR_EMBEDDED: u32 = 2;
/// Session setup needs no user interaction.
const SETUP_TIMEOUT: Duration = Duration::from_secs(30);
/// The user picks a screen or window in the system dialog meanwhile.
const PICK_TIMEOUT: Duration = Duration::from_secs(300);
/// Screens carry text; a lower quality smears it.
const JPEG_QUALITY: i32 = 80;
/// Scaling and conversion of large screens are split across threads.
const CONVERT_THREADS: u32 = 4;

const NO_PORTAL: &str = "O portal de compartilhamento de tela do sistema não está disponível. \
                         Verifique se o xdg-desktop-portal está em execução.";
const DENIED: &str = "O sistema recusou o compartilhamento de tela.";
const NO_ANSWER: &str = "O sistema não respondeu ao pedido de compartilhamento de tela.";
const NOTHING_PICKED: &str = "Nenhuma tela ou janela foi selecionada.";
const BUILD_FAILED: &str = "Não foi possível montar a captura da tela.";
pub(crate) const ENDED: &str = "O compartilhamento de tela foi encerrado.";

/// Stateless: every capture runs its own portal session, so the user picks
/// what to share each time.
pub struct ScreenCastBackend;

impl ScreenCastBackend {
    /// Does not touch the portal yet: a missing portal must not stop the app
    /// from opening, it only makes starting a capture report an error.
    pub fn new() -> Result<Self, String> {
        Ok(Self)
    }
}

impl ScreenBackend for ScreenCastBackend {
    type Stream = ScreenCastStream;

    fn open(
        &mut self,
        request: &ScreenRequest,
        cancel: &CancelToken,
        sink: FrameSink,
    ) -> Result<Option<(ScreenCastStream, ScreenSource)>, String> {
        init()?;
        let connection = portal::session_bus().map_err(|error| format!("{NO_PORTAL} ({error})"))?;
        let cancelled = || cancel.is_cancelled();
        let Some(session) = Session::create(&connection, &cancelled)? else {
            return Ok(None);
        };
        if !session.select_sources(request.cursor, &cancelled)? {
            return Ok(None);
        }
        let Some(stream) = session.start(&cancelled)? else {
            return Ok(None);
        };
        let remote =
            portal::open_pipewire_remote(&connection, SCREENCAST_INTERFACE, &[session.handle()?])
                .map_err(|error| format!("{DENIED} ({error})"))?;
        let (pipeline, appsrc) = build_pipeline(request, sink.clone())?;
        let video = pipeline
            .set_state(gst::State::Playing)
            .map_err(|_| "Não foi possível iniciar a captura da tela.".to_string())
            .and_then(|_| {
                VideoStream::connect(
                    Some(&remote),
                    stream.node_id,
                    request.frame_rate,
                    appsrc,
                    sink,
                )
            });
        let video = match video {
            Ok(video) => video,
            Err(error) => {
                let _ = pipeline.set_state(gst::State::Null);
                return Err(error);
            }
        };
        let capture = ScreenCastStream {
            _video: video,
            pipeline,
            _remote: remote,
            _session: session,
        };
        Ok(Some((capture, stream.source)))
    }
}

/// A running capture. The pipeline stops first (in `Drop`), then fields
/// drop in order: the PipeWire stream disconnects before its remote closes,
/// and the portal session ends last, which also removes the desktop's
/// sharing indicator.
pub struct ScreenCastStream {
    _video: VideoStream,
    pipeline: gst::Pipeline,
    _remote: OwnedFd,
    _session: Session,
}

impl Drop for ScreenCastStream {
    fn drop(&mut self) {
        let _ = self.pipeline.set_state(gst::State::Null);
    }
}

/// A portal ScreenCast session, closed on drop.
struct Session {
    connection: gio::DBusConnection,
    path: String,
}

/// One PipeWire stream of a started session.
#[derive(Debug, PartialEq, Eq)]
struct PortalStream {
    node_id: u32,
    source: ScreenSource,
}

impl Session {
    fn create(
        connection: &gio::DBusConnection,
        cancelled: &dyn Fn() -> bool,
    ) -> Result<Option<Self>, String> {
        let token = portal::token();
        let outcome = portal::request(
            connection,
            SCREENCAST_INTERFACE,
            "CreateSession",
            &[],
            &[("session_handle_token", token.to_variant())],
            SETUP_TIMEOUT,
            cancelled,
        )
        .map_err(|error| format!("{NO_PORTAL} ({error})"))?;
        let results = granted(outcome)?;
        let Some(results) = results else {
            return Ok(None);
        };
        // `session_handle` is a string in the spec, but some portals send an
        // object path; both read as text. Fall back to the documented path.
        let path = match results
            .lookup_value("session_handle", None)
            .and_then(|value| value.str().map(str::to_owned))
        {
            Some(path) => path,
            None => portal::session_path(connection, &token)?,
        };
        Ok(Some(Self {
            connection: connection.clone(),
            path,
        }))
    }

    fn handle(&self) -> Result<glib::Variant, String> {
        portal::object_path(&self.path)
    }

    /// Monitors and windows, one at a time, with the pointer drawn in when
    /// asked and supported. Returns `false` when cancelled.
    fn select_sources(&self, cursor: bool, cancelled: &dyn Fn() -> bool) -> Result<bool, String> {
        let available = |name| {
            portal::property(&self.connection, SCREENCAST_INTERFACE, name)
                .and_then(|value| value.get::<u32>())
        };
        let mut options = vec![("multiple", false.to_variant())];
        let types = available("AvailableSourceTypes")
            .map_or(SOURCE_MONITOR | SOURCE_WINDOW, |types| {
                types & (SOURCE_MONITOR | SOURCE_WINDOW)
            });
        if types != 0 {
            options.push(("types", types.to_variant()));
        }
        if let Some(mode) = cursor_mode(cursor, available("AvailableCursorModes")) {
            options.push(("cursor_mode", mode.to_variant()));
        }
        let outcome = portal::request(
            &self.connection,
            SCREENCAST_INTERFACE,
            "SelectSources",
            &[self.handle()?],
            &options,
            SETUP_TIMEOUT,
            cancelled,
        )
        .map_err(|error| format!("{NO_PORTAL} ({error})"))?;
        Ok(granted(outcome)?.is_some())
    }

    /// Shows the picker and returns the stream of what the user chose.
    fn start(&self, cancelled: &dyn Fn() -> bool) -> Result<Option<PortalStream>, String> {
        let outcome = portal::request(
            &self.connection,
            SCREENCAST_INTERFACE,
            "Start",
            // No parent window: the app does not export a window handle.
            &[self.handle()?, "".to_variant()],
            &[],
            PICK_TIMEOUT,
            cancelled,
        )
        .map_err(|error| format!("{NO_PORTAL} ({error})"))?;
        let Some(results) = granted(outcome)? else {
            return Ok(None);
        };
        let streams = results
            .lookup_value("streams", None)
            .map(|streams| parse_streams(&streams))
            .unwrap_or_default();
        streams
            .into_iter()
            .next()
            .map(Some)
            .ok_or_else(|| NOTHING_PICKED.to_string())
    }
}

impl Drop for Session {
    fn drop(&mut self) {
        portal::close_session(&self.connection, &self.path);
    }
}

/// The results of a granted request, `None` when cancelled.
fn granted(outcome: Outcome) -> Result<Option<glib::VariantDict>, String> {
    match outcome {
        Outcome::Granted(results) => Ok(Some(results)),
        Outcome::Cancelled => Ok(None),
        Outcome::Denied => Err(DENIED.into()),
        Outcome::TimedOut => Err(NO_ANSWER.into()),
    }
}

/// Embedded pointer when wanted, hidden otherwise. Without the portal's
/// list of modes the option is left out (the portal default applies);
/// an unsupported mode would make `SelectSources` fail.
fn cursor_mode(cursor: bool, available: Option<u32>) -> Option<u32> {
    let wanted = if cursor {
        CURSOR_EMBEDDED
    } else {
        CURSOR_HIDDEN
    };
    available
        .filter(|modes| modes & wanted != 0)
        .map(|_| wanted)
}

/// Reads the `streams` result of `Start`: `a(ua{sv})` with the PipeWire
/// node ID and its properties.
fn parse_streams(streams: &glib::Variant) -> Vec<PortalStream> {
    streams
        .iter()
        .filter_map(|stream| {
            let node_id = stream.try_child_value(0)?.get::<u32>()?;
            let properties = glib::VariantDict::new(Some(&stream.try_child_value(1)?));
            let kind = match properties
                .lookup_value("source_type", None)
                .and_then(|value| value.get::<u32>())
            {
                Some(SOURCE_MONITOR) => SourceKind::Monitor,
                Some(SOURCE_WINDOW) => SourceKind::Window,
                Some(SOURCE_VIRTUAL) => SourceKind::Virtual,
                _ => SourceKind::Unknown,
            };
            let size = properties
                .lookup_value("size", None)
                .and_then(|value| value.get::<(i32, i32)>())
                .and_then(|(width, height)| {
                    Some((u32::try_from(width).ok()?, u32::try_from(height).ok()?))
                })
                .filter(|&(width, height)| width > 0 && height > 0);
            let position = properties
                .lookup_value("position", None)
                .and_then(|value| value.get::<(i32, i32)>());
            Some(PortalStream {
                node_id,
                source: ScreenSource {
                    kind,
                    size,
                    position,
                },
            })
        })
        .collect()
}

/// Fixed output caps for a source of `size`.
fn scaled_caps(size: (u32, u32), request: &ScreenRequest) -> gst::Caps {
    let (width, height) = fit(size, (request.max_width, request.max_height));
    gst::Caps::builder("video/x-raw")
        .field("width", width as i32)
        .field("height", height as i32)
        .field("pixel-aspect-ratio", gst::Fraction::new(1, 1))
        .build()
}

/// The processing half of a capture: frames pushed into the returned
/// `appsrc` (by `VideoStream`) come out as JPEG previews and raw I420
/// frames for the call.
fn build_pipeline(
    request: &ScreenRequest,
    sink: FrameSink,
) -> Result<(gst::Pipeline, gst_app::AppSrc), String> {
    let pipeline = gst::Pipeline::new();
    // Live, timestamped on arrival; caps come with the first frame and again
    // whenever the stream's size changes.
    let source = gst_app::AppSrc::builder()
        .is_live(true)
        .do_timestamp(true)
        .format(gst::Format::Time)
        .build();
    // Decouples PipeWire's thread from scaling and encoding: a frame still
    // waiting when the next one arrives is replaced, so slow encoding lowers
    // the rate instead of adding latency.
    let queue = gst::ElementFactory::make("queue")
        .property("max-size-buffers", 1u32)
        .property("max-size-bytes", 0u32)
        .property("max-size-time", 0u64)
        .property_from_str("leaky", "downstream")
        .build()
        .map_err(|_| BUILD_FAILED)?;
    let scale = element("videoscale")?;
    // Any size until the source announces its own; see the caps probe below.
    let size = gst::ElementFactory::make("capsfilter")
        .property("caps", gst::Caps::builder("video/x-raw").build())
        .build()
        .map_err(|_| BUILD_FAILED)?;
    let convert = element("videoconvert")?;
    for threaded in [&scale, &convert] {
        if threaded.find_property("n-threads").is_some() {
            threaded.set_property("n-threads", CONVERT_THREADS);
        }
    }
    // I420 is what both outputs want: JPEG's 4:2:0 and the call's H.264.
    let i420 = gst::ElementFactory::make("capsfilter")
        .property(
            "caps",
            gst::Caps::builder("video/x-raw")
                .field("format", "I420")
                .build(),
        )
        .build()
        .map_err(|_| BUILD_FAILED)?;
    let tee = element("tee")?;
    // Each branch drops frames on its own, so a slow preview never slows
    // the call down (or the reverse).
    let branch_queue = || {
        gst::ElementFactory::make("queue")
            .property("max-size-buffers", 1u32)
            .property("max-size-bytes", 0u32)
            .property("max-size-time", 0u64)
            .property_from_str("leaky", "downstream")
            .build()
            .map_err(|_| BUILD_FAILED)
    };
    let (jpeg_queue, raw_queue) = (branch_queue()?, branch_queue()?);
    let encoder = element("jpegenc")?;
    encoder.set_property("quality", JPEG_QUALITY);
    // Not async: the pipeline must not wait for every sink to preroll. The
    // JPEG branch gets no buffer until someone reads the preview (hidden by
    // default), and while the pipeline waited for it the raw sink stayed
    // blocked in preroll: the call got nothing until "Ver minha tela"
    // (issue #224).
    let sink_element = || {
        let sink = gst_app::AppSink::builder()
            .max_buffers(1)
            .drop(true)
            .sync(false)
            .build();
        sink.set_property("async", false);
        sink
    };
    let (appsink, raw_sink) = (sink_element(), sink_element());

    let chain = [
        source.clone().upcast(),
        queue,
        scale,
        size.clone(),
        convert,
        i420,
        tee.clone(),
    ];
    let jpeg_branch = [jpeg_queue, encoder, appsink.clone().upcast()];
    let raw_branch = [raw_queue, raw_sink.clone().upcast()];
    pipeline.add_many(&chain).map_err(|_| BUILD_FAILED)?;
    pipeline.add_many(&jpeg_branch).map_err(|_| BUILD_FAILED)?;
    pipeline.add_many(&raw_branch).map_err(|_| BUILD_FAILED)?;
    gst::Element::link_many(&chain).map_err(|_| BUILD_FAILED)?;
    for branch in [&jpeg_branch[..], &raw_branch[..]] {
        tee.link(&branch[0]).map_err(|_| BUILD_FAILED)?;
        gst::Element::link_many(branch).map_err(|_| BUILD_FAILED)?;
    }

    // Every time the source announces its size (at start, and again when a
    // shared window is resized), the output size is recomputed from it,
    // before the caps reach the scaler.
    let request_size = request.clone();
    let size_filter = size;
    source
        .static_pad("src")
        .ok_or(BUILD_FAILED)?
        .add_probe(gst::PadProbeType::EVENT_DOWNSTREAM, move |_, info| {
            if let Some(gst::EventView::Caps(event)) = info.event().map(|event| event.view()) {
                let source_size = event.caps().structure(0).and_then(|structure| {
                    let width = structure.get::<i32>("width").ok()?;
                    let height = structure.get::<i32>("height").ok()?;
                    Some((u32::try_from(width).ok()?, u32::try_from(height).ok()?))
                });
                if let Some(source_size) = source_size {
                    size_filter.set_property("caps", scaled_caps(source_size, &request_size));
                }
            }
            gst::PadProbeReturn::Ok
        })
        .ok_or(BUILD_FAILED)?;

    // The preview's JPEG is only made while someone reads it (the own-screen
    // preview is hidden by default): other frames stop before the queue.
    // The last one skipped is kept, and sent through as soon as a reader
    // comes back, since a still screen sends no new frame.
    let jpeg_side = jpeg_branch[0].static_pad("sink").ok_or(BUILD_FAILED)?;
    let skipped = Arc::new(Mutex::new(None::<gst::Buffer>));
    let (wanted, kept) = (sink.clone(), skipped.clone());
    jpeg_side
        .add_probe(gst::PadProbeType::BUFFER, move |_, info| {
            let mut kept = kept.lock().unwrap_or_else(|error| error.into_inner());
            if wanted.wants_jpeg() {
                *kept = None;
                return gst::PadProbeReturn::Ok;
            }
            *kept = info.buffer().cloned();
            gst::PadProbeReturn::Drop
        })
        .ok_or(BUILD_FAILED)?;
    let jpeg_side = jpeg_side.downgrade();
    sink.on_wanted(move || {
        let buffer = skipped
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .take();
        if let (Some(buffer), Some(pad)) = (buffer, jpeg_side.upgrade()) {
            // Goes through the probe again, now wanted, into the leaky queue.
            let _ = pad.chain(buffer);
        }
    });

    let raw_frames = sink.clone();
    raw_sink.set_callbacks(
        gst_app::AppSinkCallbacks::builder()
            .new_sample(move |appsink| {
                let sample = appsink.pull_sample().map_err(|_| gst::FlowError::Eos)?;
                if let Some(frame) = packed_i420(&sample) {
                    raw_frames.publish_raw(frame.0, frame.1, frame.2);
                }
                Ok(gst::FlowSuccess::Ok)
            })
            .build(),
    );

    let frames = sink.clone();
    appsink.set_callbacks(
        gst_app::AppSinkCallbacks::builder()
            .new_sample(move |appsink| {
                let sample = appsink.pull_sample().map_err(|_| gst::FlowError::Eos)?;
                if let Some(map) = sample
                    .buffer()
                    .and_then(|buffer| buffer.map_readable().ok())
                {
                    frames.publish(map.as_slice());
                }
                Ok(gst::FlowSuccess::Ok)
            })
            .build(),
    );

    // Errors and end of stream mean the cast is over; every other message
    // is dropped so the bus never fills up.
    pipeline
        .bus()
        .ok_or(BUILD_FAILED)?
        .set_sync_handler(move |_, message| {
            match message.view() {
                gst::MessageView::Error(error) => {
                    // The cause ("all buffers have been removed" when the
                    // desktop stops the cast) means nothing to the user.
                    eprintln!("disc-video: screen cast ended: {}", error.error());
                    sink.fail(ENDED);
                }
                gst::MessageView::Eos(_) => sink.fail(ENDED),
                _ => {}
            }
            gst::BusSyncReply::Drop
        });
    Ok((pipeline, source))
}

/// An I420 sample's planes without the row padding GStreamer may add.
pub(crate) fn packed_i420(sample: &gst::Sample) -> Option<(u32, u32, Vec<u8>)> {
    let info = gstreamer_video::VideoInfo::from_caps(sample.caps()?).ok()?;
    if info.format() != gstreamer_video::VideoFormat::I420 {
        return None;
    }
    let frame =
        gstreamer_video::VideoFrameRef::from_buffer_ref_readable(sample.buffer()?, &info).ok()?;
    let (width, height) = (info.width() as usize, info.height() as usize);
    let mut packed = Vec::with_capacity(width * height * 3 / 2);
    for plane in 0..3 {
        let (plane_width, rows) = if plane == 0 {
            (width, height)
        } else {
            (width.div_ceil(2), height.div_ceil(2))
        };
        let stride = usize::try_from(*frame.plane_stride().get(plane as usize)?).ok()?;
        let data = frame.plane_data(plane).ok()?;
        for row in 0..rows {
            packed.extend_from_slice(data.get(row * stride..row * stride + plane_width)?);
        }
    }
    Some((info.width(), info.height(), packed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{format, ScreenEngine};
    use std::time::Instant;

    fn stream_variant(node: u32, properties: &[(&str, glib::Variant)]) -> glib::Variant {
        glib::Variant::tuple_from_iter([node.to_variant(), portal::dict(properties)])
    }

    #[test]
    fn parses_the_streams_the_portal_returns() {
        let streams = glib::Variant::array_from_iter_with_type(
            glib::VariantTy::new("(ua{sv})").unwrap(),
            [
                stream_variant(
                    42,
                    &[
                        ("source_type", SOURCE_MONITOR.to_variant()),
                        ("size", (2560i32, 1440i32).to_variant()),
                        ("position", (0i32, 0i32).to_variant()),
                    ],
                ),
                stream_variant(7, &[("source_type", 16u32.to_variant())]),
            ],
        );
        assert_eq!(
            parse_streams(&streams),
            [
                PortalStream {
                    node_id: 42,
                    source: ScreenSource {
                        kind: SourceKind::Monitor,
                        size: Some((2560, 1440)),
                        position: Some((0, 0)),
                    },
                },
                PortalStream {
                    node_id: 7,
                    source: ScreenSource {
                        kind: SourceKind::Unknown,
                        size: None,
                        position: None,
                    },
                },
            ]
        );
    }

    #[test]
    fn cursor_mode_only_asks_for_supported_modes() {
        assert_eq!(cursor_mode(true, Some(7)), Some(CURSOR_EMBEDDED));
        assert_eq!(cursor_mode(false, Some(7)), Some(CURSOR_HIDDEN));
        assert_eq!(cursor_mode(true, Some(CURSOR_HIDDEN)), None);
        assert_eq!(cursor_mode(true, None), None);
    }

    /// Pushes `count` BGRx frames into the pipeline's `appsrc`, as
    /// `VideoStream` does, `interval` apart.
    fn push_frames(appsrc: &gst_app::AppSrc, count: usize, interval: Duration) {
        let (width, height) = (320, 180);
        appsrc.set_caps(Some(
            &gst::Caps::builder("video/x-raw")
                .field("format", "BGRx")
                .field("width", width)
                .field("height", height)
                .field("framerate", gst::Fraction::new(0, 1))
                .build(),
        ));
        for index in 0..count {
            let mut frame = gst::Buffer::with_size((width * height * 4) as usize).unwrap();
            frame
                .get_mut()
                .unwrap()
                .map_writable()
                .unwrap()
                .as_mut_slice()
                .fill(index as u8);
            appsrc.push_buffer(frame).unwrap();
            std::thread::sleep(interval);
        }
    }

    /// Issue #224: the own-screen preview starts hidden, so nobody reads
    /// the JPEG frames until "Ver minha tela". The call's raw frames must
    /// flow from the start anyway.
    #[test]
    fn raw_frames_flow_before_anyone_reads_the_preview() {
        use crate::backend::Frames;
        use std::sync::Arc;

        init().unwrap();
        let frames = Arc::new(Frames::default());
        let request = ScreenRequest::default();
        let sink = frames.begin();
        let (pipeline, appsrc) = build_pipeline(&request, sink.clone()).unwrap();
        pipeline.set_state(gst::State::Playing).unwrap();
        let pusher =
            std::thread::spawn(move || push_frames(&appsrc, 20, Duration::from_millis(50)));
        let started = Instant::now();
        let mut raw = 0;
        while started.elapsed() < Duration::from_secs(3) && raw < 3 {
            if frames
                .next_raw(Duration::from_millis(100))
                .unwrap()
                .is_some()
            {
                raw += 1;
            }
        }
        pusher.join().unwrap();
        assert_eq!(frames.published(), 0, "JPEG made with nobody reading");
        assert!(!sink.wants_jpeg());
        // The preview opening later gets a picture at once.
        let back = frames.next(Duration::from_millis(500)).unwrap();
        pipeline.set_state(gst::State::Null).unwrap();
        assert!(raw >= 3, "only {raw} raw frames with the preview hidden");
        assert!(back.is_some(), "no JPEG once the preview opened");
    }

    /// Reads a local PipeWire video node through the real pipeline, e.g.
    /// `gst-launch-1.0 videotestsrc is-live=true !
    /// video/x-raw,format=BGRx,width=2560,height=1440,framerate=60/1 !
    /// pipewiresink mode=provide` and its node ID (from `pw-dump`) in
    /// NOXXIE_TEST_NODE.
    #[test]
    #[ignore = "needs a PipeWire video node in NOXXIE_TEST_NODE"]
    fn scales_and_throttles_a_pipewire_node() {
        use crate::backend::Frames;
        use std::sync::Arc;

        let node: u32 = std::env::var("NOXXIE_TEST_NODE")
            .expect("NOXXIE_TEST_NODE")
            .parse()
            .unwrap();
        init().unwrap();
        let frame_rate = std::env::var("NOXXIE_TEST_FPS")
            .ok()
            .and_then(|rate| rate.parse().ok())
            .unwrap_or(15);
        let frames = Arc::new(Frames::default());
        let request = ScreenRequest {
            frame_rate,
            ..ScreenRequest::default()
        };
        let sink = frames.begin();
        let (pipeline, appsrc) = build_pipeline(&request, sink.clone()).unwrap();
        pipeline.set_state(gst::State::Playing).unwrap();
        let video = VideoStream::connect(None, node, frame_rate, appsrc, sink).unwrap();
        // Timed from the first frame, so start-up does not count.
        let mut last = frames.next(Duration::from_secs(5)).unwrap();
        assert!(last.is_some(), "no frame in 5 s");
        let started = Instant::now();
        let (mut count, mut raw_count, mut raw) = (0, 0, None);
        while started.elapsed() < Duration::from_secs(4) {
            if let Some(frame) = frames.next(Duration::from_millis(500)).unwrap() {
                count += 1;
                last = Some(frame);
            }
            // The call's uncompressed branch flows alongside the previews.
            if let Some(frame) = frames.next_raw(Duration::ZERO).unwrap() {
                raw_count += 1;
                raw = Some(frame);
            }
        }
        let elapsed = started.elapsed();
        // Nobody reads the previews: no JPEG is made, the raw frames go on.
        std::thread::sleep(crate::backend::JPEG_IDLE + Duration::from_millis(200));
        let published = frames.published();
        let idle = Instant::now();
        let mut idle_raw = 0;
        while idle.elapsed() < Duration::from_secs(2) {
            if frames
                .next_raw(Duration::from_millis(100))
                .unwrap()
                .is_some()
            {
                idle_raw += 1;
            }
        }
        assert_eq!(
            frames.published(),
            published,
            "JPEG made with nobody reading"
        );
        assert!(idle_raw > 0, "raw frames stopped");
        // A reader coming back gets a frame at once.
        let back = Instant::now();
        assert!(frames.next(Duration::from_millis(500)).unwrap().is_some());
        println!(
            "idle: {idle_raw} raw, first JPEG back in {:?}",
            back.elapsed()
        );
        drop(video);
        pipeline.set_state(gst::State::Null).unwrap();
        let fps = f64::from(count) / elapsed.as_secs_f64();
        let frame = last.unwrap();
        assert!(format::is_complete_jpeg(&frame));
        let size = jpeg_size(&frame).expect("no SOF marker");
        println!(
            "{frame_rate} fps requested: {count} frames, {fps:.1} fps, {size:?}; {raw_count} raw"
        );
        let raw = raw.expect("no raw frame");
        assert_eq!((raw.width, raw.height), size);
        assert_eq!(raw.i420.len(), (size.0 * size.1 * 3 / 2) as usize);
        assert!(
            raw_count >= count * 8 / 10,
            "raw {raw_count} vs jpeg {count}"
        );
        assert!(size.0 <= 1280 && size.1 <= 720, "{size:?}");
        assert!(size.0 > 1 && size.1 > 1, "{size:?}");
        let expected = f64::from(frame_rate);
        assert!(
            (expected * 0.8..=expected * 1.1).contains(&fps),
            "{fps:.1} fps"
        );
    }

    /// Like [`scales_and_throttles_a_pipewire_node`], at 1 fps, standing in
    /// for a still screen: a reader coming back after the previews were
    /// skipped gets the last frame at once, not at the next change.
    #[test]
    #[ignore = "needs a PipeWire video node in NOXXIE_TEST_NODE"]
    fn sends_the_skipped_frame_when_a_reader_comes_back() {
        use crate::backend::{Frames, JPEG_IDLE};
        use std::sync::Arc;

        let node: u32 = std::env::var("NOXXIE_TEST_NODE")
            .expect("NOXXIE_TEST_NODE")
            .parse()
            .unwrap();
        init().unwrap();
        let frames = Arc::new(Frames::default());
        let request = ScreenRequest {
            frame_rate: 1,
            ..ScreenRequest::default()
        };
        let sink = frames.begin();
        let (pipeline, appsrc) = build_pipeline(&request, sink.clone()).unwrap();
        pipeline.set_state(gst::State::Playing).unwrap();
        let video = VideoStream::connect(None, node, request.frame_rate, appsrc, sink).unwrap();
        assert!(frames.next(Duration::from_secs(5)).unwrap().is_some());
        // Skipped for a while, including at least one frame.
        std::thread::sleep(JPEG_IDLE + Duration::from_millis(1500));
        let published = frames.published();
        let back = Instant::now();
        // The mailbox may still hold one made while it was read; the skipped
        // frame follows at once, long before the next one at 1 fps.
        while frames.published() == published && back.elapsed() < Duration::from_secs(2) {
            let _ = frames.next(Duration::from_millis(20)).unwrap();
        }
        let waited = back.elapsed();
        drop(video);
        pipeline.set_state(gst::State::Null).unwrap();
        println!("back in {waited:?}");
        assert!(frames.published() > published);
        assert!(waited < Duration::from_millis(150), "{waited:?}");
    }

    /// Like the desktop stopping a cast: stop the process that provides
    /// the node in NOXXIE_TEST_NODE while this waits, and the capture must
    /// report that sharing ended.
    #[test]
    #[ignore = "needs a PipeWire video node in NOXXIE_TEST_NODE, stopped by hand"]
    fn reports_the_end_when_the_node_goes_away() {
        use crate::backend::Frames;
        use std::sync::Arc;

        let node: u32 = std::env::var("NOXXIE_TEST_NODE")
            .expect("NOXXIE_TEST_NODE")
            .parse()
            .unwrap();
        init().unwrap();
        let frames = Arc::new(Frames::default());
        let request = ScreenRequest::default();
        let sink = frames.begin();
        let (pipeline, appsrc) = build_pipeline(&request, sink.clone()).unwrap();
        pipeline.set_state(gst::State::Playing).unwrap();
        let video = VideoStream::connect(None, node, request.frame_rate, appsrc, sink).unwrap();
        assert!(frames.next(Duration::from_secs(5)).unwrap().is_some());
        println!("streaming; stop the node's provider now");
        let started = Instant::now();
        let ended = loop {
            match frames.next(Duration::from_millis(500)) {
                Err(error) => break error,
                Ok(_) => assert!(started.elapsed() < Duration::from_secs(60), "never ended"),
            }
        };
        assert_eq!(ended, ENDED);
        drop(video);
        pipeline.set_state(gst::State::Null).unwrap();
    }

    /// Width and height from a JPEG's baseline/progressive SOF segment.
    fn jpeg_size(jpeg: &[u8]) -> Option<(u32, u32)> {
        let mut index = 2;
        while index + 9 < jpeg.len() {
            if jpeg[index] != 0xFF {
                return None;
            }
            let marker = jpeg[index + 1];
            let length = usize::from(u16::from_be_bytes([jpeg[index + 2], jpeg[index + 3]]));
            if matches!(marker, 0xC0..=0xC2) {
                let height = u16::from_be_bytes([jpeg[index + 5], jpeg[index + 6]]);
                let width = u16::from_be_bytes([jpeg[index + 7], jpeg[index + 8]]);
                return Some((u32::from(width), u32::from(height)));
            }
            index += 2 + length;
        }
        None
    }

    /// Needs a desktop with the ScreenCast portal; pick a screen in the
    /// dialog that opens. Frames are discarded.
    #[test]
    #[ignore = "needs xdg-desktop-portal and a user to pick a screen"]
    fn captures_valid_jpeg_frames_from_the_portal() {
        let engine = ScreenEngine::new().unwrap();
        let info = engine
            .start(ScreenRequest::default())
            .unwrap()
            .expect("picker dismissed");
        println!("{info:?}");
        let started = Instant::now();
        let mut frames = 0;
        while started.elapsed() < Duration::from_secs(4) {
            if let Some(frame) = engine.next_frame(Duration::from_millis(500)).unwrap() {
                assert!(format::is_complete_jpeg(&frame));
                frames += 1;
            }
        }
        println!("{frames} frames in 4 s");
        assert!(frames >= 1, "no frame in 4 s");
        engine.stop();
        assert_eq!(engine.next_frame(Duration::from_millis(50)), Ok(None));
        engine.shutdown();
    }
}
