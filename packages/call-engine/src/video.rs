//! Shared screens and cameras as H.264 (OpenH264, built from source): ours
//! is encoded once, straight from the capture's I420 frames, for every peer;
//! each peer's is reassembled from RTP and decoded; the UI's JPEG is only
//! made when it reads a picture ([`frames`]).

use crate::{
    engine::{CallEvent, FrameSource, Shared, VideoSource},
    frames::{self, Picture},
    hub::{self, EncodedFrame},
};
use bytes::Bytes;
use disc_video::RawFrame;
use openh264::{
    decoder::Decoder,
    encoder::{BitRate, Encoder, EncoderConfig, FrameRate, RateControlMode, UsageType},
    formats::{YUVSlices, YUVSource},
    OpenH264API,
};
use rtc::{
    media::io::sample_builder::SampleBuilder,
    rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication,
    rtp::codec::h264::H264Packet,
};
use std::{
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc, Arc,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tokio::sync::mpsc::UnboundedSender;
use webrtc::media_stream::track_remote::{TrackRemote, TrackRemoteEvent};

/// Screen upload per participant, as the browser client: sharp enough for
/// text.
pub const SCREEN_BITRATE: u32 = 2_500_000;
const FRAME_WAIT: Duration = Duration::from_millis(250);
/// Screens only produce frames when their content changes; the last one is
/// sent again this often so a still screen keeps flowing.
const REPEAT: Duration = Duration::from_secs(1);
/// How often we may ask a peer for a keyframe while we cannot decode.
const PLI_EVERY: Duration = Duration::from_secs(1);
/// How many received frames may wait for the decoder. A machine that decodes
/// slower than the peer sends drops frames (up to the next keyframe) instead
/// of piling them up.
const DECODE_QUEUE: usize = 8;

/// A raw capture frame as the encoder reads it, without copying.
pub(crate) fn planes(frame: &RawFrame) -> YUVSlices<'_> {
    let (width, height) = (frame.width as usize, frame.height as usize);
    let (y, chroma) = frame.i420.split_at(width * height);
    let (u, v) = chroma.split_at(width * height / 4);
    YUVSlices::new((y, u, v), (width, height), (width, width / 2, width / 2))
}

pub(crate) struct VideoEncoder {
    pub(crate) encoder: Encoder,
    size: (usize, usize),
}

impl VideoEncoder {
    pub(crate) fn new(
        source: VideoSource,
        frame_rate: u32,
        bitrate: u32,
        size: (usize, usize),
    ) -> Result<Self, String> {
        let usage = match source {
            VideoSource::Screen => UsageType::ScreenContentRealTime,
            VideoSource::Camera => UsageType::CameraVideoRealTime,
        };
        let config = EncoderConfig::new()
            .bitrate(BitRate::from_bps(bitrate))
            .max_frame_rate(FrameRate::from_hz(frame_rate.max(1) as f32))
            .rate_control_mode(RateControlMode::Bitrate)
            .usage_type(usage)
            // With skipping on, every keyframe (~250 KB at 1080p) made the
            // rate control drop ~15 frames to stay on budget: the screen
            // froze for half a second. Without it the average stays the
            // same and only the keyframe itself goes over.
            .skip_frames(false);
        let encoder = Encoder::with_api_config(OpenH264API::from_source(), config)
            .map_err(|error| format!("Não foi possível iniciar o codificador de vídeo: {error}"))?;
        Ok(Self { encoder, size })
    }
}

/// Our screen or camera, encoded for the hub.
pub(crate) struct VideoSender {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl VideoSender {
    pub fn start(
        video: VideoSource,
        mut source: FrameSource,
        frame_rate: u32,
        bitrate: u32,
        shared: Arc<Shared>,
        out: UnboundedSender<EncodedFrame>,
    ) -> Result<Self, String> {
        let stop = Arc::new(AtomicBool::new(false));
        let flag = stop.clone();
        let ended = move |shared: &Shared, message| {
            shared.emit(CallEvent::VideoEnded {
                source: video,
                message,
            })
        };
        let thread = thread::Builder::new()
            .name(format!("disc-call-{}", video.name()))
            .spawn(move || {
                let mut encoder: Option<VideoEncoder> = None;
                let mut last: Option<Arc<RawFrame>> = None;
                let mut sent = Instant::now();
                while !flag.load(Ordering::Relaxed) {
                    match source(FRAME_WAIT) {
                        Ok(Some(frame)) => last = Some(frame),
                        Ok(None) if last.is_some() && sent.elapsed() >= REPEAT => {}
                        Ok(None) => continue,
                        Err(message) => {
                            if !flag.load(Ordering::Relaxed) {
                                ended(&shared, message);
                            }
                            break;
                        }
                    }
                    let Some(frame) = &last else { continue };
                    let yuv = planes(frame);
                    let size = yuv.dimensions();
                    if encoder.as_ref().is_none_or(|current| current.size != size) {
                        match VideoEncoder::new(video, frame_rate, bitrate, size) {
                            Ok(created) => encoder = Some(created),
                            Err(message) => {
                                ended(&shared, message);
                                break;
                            }
                        }
                        shared.keyframe(video).store(true, Ordering::Relaxed);
                    }
                    let encoder = &mut encoder.as_mut().expect("created above").encoder;
                    // Keyframes only when needed: a new peer, a new size, or
                    // a peer that lost a picture (PLI/FIR).
                    if shared.keyframe(video).swap(false, Ordering::Relaxed) {
                        encoder.force_intra_frame();
                    }
                    let Ok(bitstream) = encoder.encode(&yuv) else {
                        continue;
                    };
                    let data = bitstream.to_vec();
                    let duration = sent.elapsed().clamp(Duration::from_millis(1), REPEAT);
                    sent = Instant::now();
                    if !data.is_empty() {
                        let _ = out.send(EncodedFrame {
                            kind: video.kind(),
                            data: Bytes::from(data),
                            duration,
                        });
                    }
                }
            })
            .map_err(|error| error.to_string())?;
        Ok(Self {
            stop,
            thread: Some(thread),
        })
    }
}

impl Drop for VideoSender {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
        // The thread wakes within one frame wait; never block the caller
        // (an IPC command) for longer than that.
        if let Some(thread) = self.thread.take() {
            let deadline = Instant::now() + FRAME_WAIT * 2;
            while !thread.is_finished() && Instant::now() < deadline {
                thread::sleep(Duration::from_millis(5));
            }
            if thread.is_finished() {
                let _ = thread.join();
            }
        }
    }
}

/// Receives one peer's screen or camera until its track ends.
///
/// The track outlives the video: a peer that stops sharing (or a screen we
/// paused) just stops sending, and the track only ends with the call. So the
/// decoder, its buffers and both threads are let go after [`IDLE`] without
/// pictures, and started again when pictures come back.
pub(crate) async fn receive(
    peer: String,
    source: VideoSource,
    track: Arc<dyn TrackRemote>,
    shared: Arc<Shared>,
) {
    let receiver = Receiver {
        slot: frames::slot(&peer, source),
        peer,
        source,
        owner: shared.frames.owner(),
        shared,
        active: Arc::new(AtomicBool::new(false)),
        live: Arc::new(AtomicBool::new(true)),
    };
    let (wants_keyframe, mut keyframe_requests) = tokio::sync::mpsc::unbounded_channel::<()>();
    let mut decoding: Option<Decoding> = None;
    let mut builder = SampleBuilder::new(512, H264Packet::default(), 90_000)
        .with_max_time_delay(Duration::from_millis(400));
    let mut media_ssrc = 0;
    loop {
        tokio::select! {
            event = track.poll() => {
                match event {
                    Some(TrackRemoteEvent::OnRtpPacket(packet)) => {
                        media_ssrc = packet.header.ssrc;
                        let now = Instant::now();
                        builder.push(now, packet);
                        while let Some(sample) = builder.pop(now) {
                            if !receiver.decode(&mut decoding, sample.data, &wants_keyframe) {
                                return;
                            }
                        }
                    }
                    Some(TrackRemoteEvent::OnEnded) | None => break,
                    Some(_) => {}
                }
            }
            Some(()) = keyframe_requests.recv() => {
                if media_ssrc != 0 {
                    let _ = track
                        .write_rtcp(vec![Box::new(PictureLossIndication {
                            sender_ssrc: 0,
                            media_ssrc,
                        })])
                        .await;
                }
            }
        }
        if !receiver.shared.alive() {
            break;
        }
    }
    // Dropping the sender ends the threads; the slot goes once they are done.
    if let Some(decoding) = decoding.take() {
        drop(decoding.units);
        let _ = tokio::task::spawn_blocking(move || decoding.thread.join()).await;
    }
    // Dropping the receiver ends the video for the UI, here or when the task
    // is aborted (the peer left, or its track went inactive).
    drop(receiver);
}

/// How long a video may send nothing before its decoder is let go. Longer
/// than [`REPEAT`], so a still screen keeps its decoder.
pub(crate) const IDLE: Duration = if cfg!(test) {
    Duration::from_millis(500)
} else {
    Duration::from_secs(5)
};

/// One peer's screen or camera, as the UI knows it.
struct Receiver {
    peer: String,
    source: VideoSource,
    owner: u64,
    slot: String,
    shared: Arc<Shared>,
    /// Whether the UI was told the video is on; kept while the decoder
    /// rests, so a paused or still video does not blink off and on.
    active: Arc<AtomicBool>,
    /// Cleared when the receiver ends: its decoder, maybe still finishing a
    /// picture, may no longer publish one.
    live: Arc<AtomicBool>,
}

impl Drop for Receiver {
    fn drop(&mut self) {
        self.end();
    }
}

/// A running decoder, fed through `units`.
struct Decoding {
    units: mpsc::SyncSender<Bytes>,
    /// The decoder fell behind and frames were dropped: the next ones are
    /// useless to it until a keyframe.
    skipping: bool,
    /// The decoder thread.
    thread: JoinHandle<()>,
}

impl Receiver {
    /// Hands `unit` to the decoder, starting one if there is none or the last
    /// went idle. False when no decoder can be started.
    fn decode(
        &self,
        decoding: &mut Option<Decoding>,
        unit: Bytes,
        wants_keyframe: &UnboundedSender<()>,
    ) -> bool {
        let unit = match decoding.as_mut() {
            Some(running) => {
                let keyframe = hub::is_keyframe(&unit);
                if running.skipping && !keyframe {
                    return true;
                }
                match running.units.try_send(unit) {
                    Ok(()) => {
                        running.skipping = false;
                        return true;
                    }
                    Err(mpsc::TrySendError::Full(_)) => {
                        if !running.skipping {
                            running.skipping = true;
                            let _ = wants_keyframe.send(());
                        }
                        return true;
                    }
                    Err(mpsc::TrySendError::Disconnected(unit)) => unit,
                }
            }
            None => unit,
        };
        // The last decoder went idle and dropped its receiver; it is only
        // releasing its memory, so this wait is short.
        if let Some(idle) = decoding.take() {
            let _ = idle.thread.join();
        }
        let Some(started) = self.start(wants_keyframe.clone()) else {
            return false;
        };
        let _ = started.units.try_send(unit);
        *decoding = Some(started);
        true
    }

    fn start(&self, wants_keyframe: UnboundedSender<()>) -> Option<Decoding> {
        let (units, decode) = mpsc::sync_channel::<Bytes>(DECODE_QUEUE);
        let (shared, peer, source, active, live, slot, owner) = (
            self.shared.clone(),
            self.peer.clone(),
            self.source,
            self.active.clone(),
            self.live.clone(),
            self.slot.clone(),
            self.owner,
        );
        // Decoding runs on its own thread so it never stalls the network tasks.
        let thread = thread::Builder::new()
            .name("disc-call-decode".into())
            .spawn(move || {
                if let Ok(mut decoder) = Decoder::new() {
                    let mut asked: Option<Instant> = None;
                    let mut decoded = false;
                    let ask = |asked: &mut Option<Instant>| {
                        if asked.is_none_or(|at| at.elapsed() >= PLI_EVERY) {
                            *asked = Some(Instant::now());
                            let _ = wants_keyframe.send(());
                        }
                    };
                    // Ends when the track ends or the video goes idle.
                    while let Ok(unit) = decode.recv_timeout(IDLE) {
                        match decoder.decode(&unit) {
                            Ok(Some(yuv)) => {
                                // Replaces a picture the UI has not read yet: a
                                // slow (or hidden) one skips frames instead of
                                // lagging, and costs only this copy.
                                let picture = packed(&yuv, shared.frames.spare(&slot, owner));
                                if shared
                                    .frames
                                    .publish_while(&slot, owner, picture, &live)
                                    .is_none()
                                {
                                    // Ended: nothing left to show.
                                    break;
                                }
                                decoded = true;
                                if !active.swap(true, Ordering::AcqRel) {
                                    shared.emit(CallEvent::Video {
                                        peer_id: peer.clone(),
                                        source,
                                        active: true,
                                    });
                                }
                            }
                            // A fresh decoder (the first, or after an idle
                            // spell) waits for a keyframe.
                            Ok(None) if !decoded => ask(&mut asked),
                            Ok(None) => {}
                            Err(_) => ask(&mut asked),
                        }
                    }
                }
                drop(decode);
                release_memory();
            })
            .ok();
        let thread = thread?;
        Some(Decoding {
            units,
            skipping: false,
            thread,
        })
    }

    /// The track ended: the UI drops the video.
    fn end(&self) {
        self.live.store(false, Ordering::Release);
        if self.shared.frames.release(&self.slot, self.owner) && self.active.load(Ordering::Acquire)
        {
            self.shared.emit(CallEvent::Video {
                peer_id: self.peer.clone(),
                source: self.source,
                active: false,
            });
        }
    }
}

/// A decoded picture copied out of the decoder (which reuses its buffers),
/// without the row padding, into `buffer`.
fn packed(yuv: &impl YUVSource, mut buffer: Vec<u8>) -> Picture {
    let (width, height) = yuv.dimensions();
    let (chroma_width, chroma_height) = (width.div_ceil(2), height.div_ceil(2));
    let (y_stride, u_stride, v_stride) = yuv.strides();
    buffer.clear();
    buffer.reserve(Picture::len(width, height));
    for (plane, stride, columns, rows) in [
        (yuv.y(), y_stride, width, height),
        (yuv.u(), u_stride, chroma_width, chroma_height),
        (yuv.v(), v_stride, chroma_width, chroma_height),
    ] {
        for row in 0..rows {
            buffer.extend_from_slice(&plane[row * stride..][..columns]);
        }
    }
    Picture {
        width,
        height,
        i420: buffer,
    }
}

/// Gives the memory a decoder freed back to the system: each decoder thread
/// gets its own malloc arena, which otherwise keeps its peak (tens of MB for
/// a 1080p video) for as long as the app runs.
fn release_memory() {
    #[cfg(target_env = "gnu")]
    {
        extern "C" {
            fn malloc_trim(pad: usize) -> i32;
        }
        // SAFETY: glibc's malloc_trim only hands free pages back to the system.
        unsafe {
            malloc_trim(0);
        }
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// A screen-like test frame: I420 with a moving bar.
    pub(crate) fn raw(width: u32, height: u32, shift: usize) -> RawFrame {
        let (w, h) = (width as usize, height as usize);
        let mut i420 = vec![128; w * h * 3 / 2];
        for (i, luma) in i420[..w * h].iter_mut().enumerate() {
            *luma = if (i % w + shift) % 64 < 8 { 30 } else { 230 };
        }
        RawFrame {
            width,
            height,
            i420,
        }
    }

    #[test]
    fn raw_frames_survive_an_encode_decode_round_trip() {
        let frame = raw(160, 90, 0);
        let yuv = planes(&frame);
        let mut encoder =
            VideoEncoder::new(VideoSource::Screen, 30, SCREEN_BITRATE, yuv.dimensions()).unwrap();
        encoder.encoder.force_intra_frame();
        let mut decoder = Decoder::new().unwrap();
        let mut decoded = None;
        for _ in 0..3 {
            let bits = encoder.encoder.encode(&yuv).unwrap().to_vec();
            if let Ok(Some(picture)) = decoder.decode(&bits) {
                decoded = Some(picture.dimensions());
            }
        }
        assert_eq!(decoded, Some((160, 90)));
    }

    #[test]
    fn keyframes_do_not_make_the_encoder_drop_frames() {
        let frames: Vec<RawFrame> = (0..60).map(|i| raw(1280, 720, i * 4)).collect();
        let mut encoder =
            VideoEncoder::new(VideoSource::Screen, 30, SCREEN_BITRATE, (1280, 720)).unwrap();
        let mut sent = 0;
        for (i, frame) in frames.iter().enumerate() {
            if i % 20 == 0 {
                encoder.encoder.force_intra_frame();
            }
            if !encoder
                .encoder
                .encode(&planes(frame))
                .unwrap()
                .to_vec()
                .is_empty()
            {
                sent += 1;
            }
        }
        assert_eq!(sent, 60);
    }
}
