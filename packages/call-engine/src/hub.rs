//! Fans every encoded frame (encoded once) out to every connected peer: in a
//! P2P mesh each participant gets its own copy.
//!
//! Each peer has its own writer task and small queues, so a peer on a slow
//! network never holds up the others, and frames never pile up in memory:
//! when a peer's video queue is full the frame is dropped for it, and so is
//! everything up to the next keyframe, which is asked of the encoder.

use bytes::Bytes;
use rtc::media::Sample;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, MutexGuard},
    time::{Duration, Instant},
};
use tokio::{
    sync::mpsc::{self, error::TrySendError, Receiver, Sender, UnboundedReceiver},
    task::JoinHandle,
};
use webrtc::media_stream::track_local::static_sample::TrackLocalStaticSample;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Kind {
    Audio,
    Screen,
    Camera,
    /// The computer's audio, sent with the screen.
    ScreenAudio,
}

/// An Opus packet or an H.264 access unit (Annex B).
pub(crate) struct EncodedFrame {
    pub kind: Kind,
    pub data: Bytes,
    pub duration: Duration,
}

/// Where one of our tracks is written for one peer: the track (one per
/// connection), its SSRC and the payload type the peer negotiated.
#[derive(Clone)]
pub(crate) struct Sink {
    pub track: Arc<TrackLocalStaticSample>,
    pub ssrc: u32,
    pub payload_type: u8,
}

#[derive(Clone, Default)]
pub(crate) struct PeerSinks {
    pub audio: Option<Sink>,
    pub screen: Option<Sink>,
    pub camera: Option<Sink>,
    pub screen_audio: Option<Sink>,
}

impl PeerSinks {
    fn get(&self, kind: Kind) -> Option<&Sink> {
        match kind {
            Kind::Audio => self.audio.as_ref(),
            Kind::Screen => self.screen.as_ref(),
            Kind::Camera => self.camera.as_ref(),
            Kind::ScreenAudio => self.screen_audio.as_ref(),
        }
    }
}

/// How many video frames may wait for one peer: a tenth of a second at
/// 60 fps. A peer that cannot keep up loses frames, not our memory.
const VIDEO_QUEUE: usize = 6;
/// How many Opus packets (voice and screen audio, 20 ms each) may wait for
/// one peer: half a second of each.
const AUDIO_QUEUE: usize = 50;

/// What one peer's writer sends next.
struct Outgoing {
    sink: Sink,
    sample: Arc<Sample>,
}

/// One peer's tracks and the bounded queues of its writer task.
struct Writer {
    sinks: PeerSinks,
    audio: Sender<Outgoing>,
    video: Sender<Outgoing>,
    /// The screen and the camera lost a frame for this peer: everything up
    /// to the next keyframe is useless to it.
    waiting: [bool; 2],
    task: JoinHandle<()>,
}

impl Writer {
    fn spawn(sinks: PeerSinks) -> Self {
        let (audio, audio_rx) = mpsc::channel(AUDIO_QUEUE);
        let (video, video_rx) = mpsc::channel(VIDEO_QUEUE);
        Self {
            sinks,
            audio,
            video,
            waiting: [false; 2],
            task: tokio::spawn(write(audio_rx, video_rx)),
        }
    }

    /// Queues a frame without ever waiting. Returns whether this peer just
    /// started losing video, so the encoder sends a keyframe.
    fn offer(&mut self, kind: Kind, sample: &Arc<Sample>, keyframe: bool) -> bool {
        let Some(sink) = self.sinks.get(kind).cloned() else {
            return false;
        };
        let outgoing = Outgoing {
            sink,
            sample: sample.clone(),
        };
        let Some(slot) = video_slot(kind) else {
            // Audio survives a lost packet: drop it while the peer is behind.
            let _ = self.audio.try_send(outgoing);
            return false;
        };
        offer_video(&self.video, &mut self.waiting[slot], outgoing, keyframe)
    }
}

/// Queues a video frame unless the peer is waiting for a keyframe and this
/// is not one. Returns whether the peer just started losing frames.
fn offer_video<T>(queue: &Sender<T>, waiting: &mut bool, frame: T, keyframe: bool) -> bool {
    if *waiting && !keyframe {
        return false;
    }
    match queue.try_send(frame) {
        Ok(()) => {
            *waiting = false;
            false
        }
        Err(TrySendError::Full(_)) => !std::mem::replace(waiting, true),
        Err(TrySendError::Closed(_)) => false,
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// Writes one peer's frames, voice first.
async fn write(mut audio: Receiver<Outgoing>, mut video: Receiver<Outgoing>) {
    loop {
        let next = tokio::select! {
            biased;
            Some(next) = audio.recv() => next,
            Some(next) = video.recv() => next,
            else => return,
        };
        // A peer that is going away fails here; it is removed soon after.
        let _ = next
            .sink
            .track
            .write_sample(next.sink.ssrc, next.sink.payload_type, &next.sample, &[])
            .await;
    }
}

fn video_slot(kind: Kind) -> Option<usize> {
    match kind {
        Kind::Screen => Some(0),
        Kind::Camera => Some(1),
        Kind::Audio | Kind::ScreenAudio => None,
    }
}

/// Whether an H.264 access unit (Annex B) starts a new picture sequence:
/// an IDR slice, or the SPS sent right before one.
pub(crate) fn is_keyframe(data: &[u8]) -> bool {
    let mut i = 0;
    while i + 3 < data.len() {
        if data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1 {
            if matches!(data[i + 3] & 0x1F, 5 | 7) {
                return true;
            }
            i += 3;
        } else {
            i += 1;
        }
    }
    false
}

#[derive(Clone, Default)]
pub(crate) struct MediaHub {
    writers: Arc<Mutex<HashMap<String, Writer>>>,
}

impl MediaHub {
    fn writers(&self) -> MutexGuard<'_, HashMap<String, Writer>> {
        self.writers
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Sets what we send to `peer`. Needs a Tokio runtime: the first call
    /// for a peer starts its writer.
    pub fn set(&self, peer: &str, sinks: PeerSinks) {
        let mut writers = self.writers();
        match writers.get_mut(peer) {
            Some(writer) => writer.sinks = sinks,
            None => {
                writers.insert(peer.to_owned(), Writer::spawn(sinks));
            }
        }
    }

    /// Stops writing to `peer`, dropping whatever was still queued for it.
    pub fn remove(&self, peer: &str) {
        let removed = self.writers().remove(peer);
        drop(removed);
    }

    pub fn clear(&self) {
        let removed: Vec<Writer> = self.writers().drain().map(|(_, writer)| writer).collect();
        drop(removed);
    }

    /// Hands every frame to each peer's writer without waiting for any of
    /// them. `keyframe` is called with the screen or camera when a peer fell
    /// behind and lost a frame.
    pub async fn run(
        self,
        mut frames: UnboundedReceiver<EncodedFrame>,
        keyframe: impl Fn(Kind) + Send + 'static,
    ) {
        while let Some(frame) = frames.recv().await {
            if frame.data.is_empty() {
                continue;
            }
            let key = video_slot(frame.kind).is_some() && is_keyframe(&frame.data);
            let sample = Arc::new(Sample {
                data: frame.data,
                duration: frame.duration,
                ..Sample::new(Instant::now())
            });
            let mut lost = false;
            for writer in self.writers().values_mut() {
                lost |= writer.offer(frame.kind, &sample, key);
            }
            if lost {
                keyframe(frame.kind);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_keyframes_in_annex_b() {
        // SPS, PPS and an IDR slice.
        assert!(is_keyframe(&[
            0, 0, 0, 1, 0x67, 1, 0, 0, 1, 0x68, 2, 0, 0, 1, 0x65, 3
        ]));
        assert!(is_keyframe(&[0, 0, 1, 0x65, 3]));
        // A P slice.
        assert!(!is_keyframe(&[0, 0, 0, 1, 0x41, 0x9a, 0, 1]));
        assert!(!is_keyframe(&[]));
    }

    #[test]
    fn a_peer_that_falls_behind_waits_for_the_next_keyframe() {
        // A queue nobody drains, standing in for a slow peer.
        let (queue, mut written) = mpsc::channel::<u32>(2);
        let mut waiting = false;
        assert!(!offer_video(&queue, &mut waiting, 1, true));
        assert!(!offer_video(&queue, &mut waiting, 2, false));
        // Full: the frame is lost and a keyframe is asked for, once.
        assert!(offer_video(&queue, &mut waiting, 3, false));
        assert!(waiting);
        assert!(!offer_video(&queue, &mut waiting, 4, false));
        // The peer catches up, but frames before a keyframe stay out.
        assert_eq!(written.try_recv().ok(), Some(1));
        assert_eq!(written.try_recv().ok(), Some(2));
        assert!(!offer_video(&queue, &mut waiting, 5, false));
        assert!(written.try_recv().is_err());
        assert!(!offer_video(&queue, &mut waiting, 6, true));
        assert!(!waiting);
        assert!(!offer_video(&queue, &mut waiting, 7, false));
        assert_eq!(written.try_recv().ok(), Some(6));
        assert_eq!(written.try_recv().ok(), Some(7));
    }
}
