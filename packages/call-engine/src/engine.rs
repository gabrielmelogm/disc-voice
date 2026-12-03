//! The engine the app manages: at most one call at a time, driven by the UI.

use crate::{
    audio::{Capture, Levels, Mixer, Playback, ScreenCapture},
    frames::{self, Frames},
    hub::{EncodedFrame, Kind, MediaHub},
    input::{decibels, InputControl, InputSettings},
    peer::{self, PeerCommand, PeerHandle},
    processing::{ProcessingControl, ProcessingSettings},
    video::VideoSender,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    sync::{
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::{sync::mpsc, task::JoinHandle};
use webrtc::peer_connection::RTCIceServer;

pub use crate::video::SCREEN_BITRATE;

/// How often the speaking indicators are recomputed (as in the browser).
const SPEAKING_INTERVAL: Duration = Duration::from_millis(150);
/// How often the microphone level goes to the settings meter, while open.
const METER_INTERVAL: Duration = Duration::from_millis(50);

#[derive(Clone, Debug, Deserialize)]
#[serde(untagged)]
pub enum IceUrls {
    One(String),
    Many(Vec<String>),
}

/// An `RTCIceServer` as the API sends it to the clients.
#[derive(Clone, Debug, Deserialize)]
pub struct IceServer {
    pub urls: IceUrls,
    #[serde(default)]
    pub username: Option<String>,
    #[serde(default)]
    pub credential: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CallConfig {
    pub ice_servers: Vec<IceServer>,
    /// PulseAudio source name; empty for the system default.
    #[serde(default)]
    pub input_id: String,
    /// PulseAudio sink name; empty for the system default.
    #[serde(default)]
    pub output_id: String,
    #[serde(default)]
    pub muted: bool,
    #[serde(default)]
    pub deafened: bool,
    /// Microphone volume, voice activity threshold and push-to-talk.
    #[serde(default)]
    pub input: InputSettings,
    /// Echo cancellation, noise suppression and automatic gain.
    #[serde(default)]
    pub processing: ProcessingSettings,
    /// Volume of everything the call plays, from 0 to 1.
    #[serde(default = "full_volume")]
    pub output_volume: f32,
}

fn full_volume() -> f32 {
    1.0
}

/// A volume from the UI, from 0 to 1.
fn volume(value: f32) -> f32 {
    if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        1.0
    }
}

/// Which of a participant's videos: each has its own track.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum VideoSource {
    Screen,
    Camera,
}

impl VideoSource {
    pub fn name(self) -> &'static str {
        match self {
            Self::Screen => "screen",
            Self::Camera => "camera",
        }
    }

    pub(crate) fn kind(self) -> Kind {
        match self {
            Self::Screen => Kind::Screen,
            Self::Camera => Kind::Camera,
        }
    }

    /// The source of a peer's video track, from its stream ID. Browser
    /// clients name their streams in `voice.signal` (`streams`); native ones
    /// use fixed IDs (`disc-call-camera`). Older clients only sent screens.
    pub(crate) fn of_stream(stream_id: &str, named: Option<VideoSource>) -> Self {
        named.unwrap_or(if stream_id.contains("camera") {
            Self::Camera
        } else {
            Self::Screen
        })
    }
}

/// The path of a peer's selected ICE candidate pair, shown on its tile.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
pub struct CallRoute {
    /// `None` when neither candidate carries an IP (an mDNS name).
    pub family: Option<IpFamily>,
    /// Either side relays through TURN.
    pub relay: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum IpFamily {
    Ipv4,
    Ipv6,
}

/// What the engine tells the UI. Peer IDs are the API's call peer IDs.
#[derive(Clone, Debug, Serialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum CallEvent {
    /// To relay as `voice.signal`: `{ description }` or `{ candidate }`,
    /// in the browser's JSON format.
    Signal {
        peer_id: String,
        data: serde_json::Value,
    },
    /// `RTCPeerConnectionState` of one peer, as the browser names it.
    PeerState { peer_id: String, state: String },
    /// Round trip to a peer in milliseconds, when it changes; `None` until
    /// measured.
    Latency { peer_id: String, ms: Option<u32> },
    /// How the media reaches a peer, when it changes; `None` until ICE
    /// selects a candidate pair.
    Route {
        peer_id: String,
        route: Option<CallRoute>,
    },
    /// Who is speaking now; includes our own peer ID while unmuted.
    Speaking { peer_ids: Vec<String> },
    /// A peer's screen or camera started (first picture decoded) or ended.
    Video {
        peer_id: String,
        source: VideoSource,
        active: bool,
    },
    /// Our screen or camera capture ended by itself (stopped from the
    /// system UI, camera unplugged...).
    VideoEnded {
        source: VideoSource,
        message: String,
    },
    /// The microphone's loudest moment since the last one, in dBFS (after
    /// its volume, before the gate), while the settings meter is open.
    InputLevel { db: f32 },
    /// The call cannot go on (the microphone or speakers failed...).
    Error { message: String },
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallDevice {
    pub id: String,
    pub name: String,
    pub is_default: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct CallDevices {
    pub inputs: Vec<CallDevice>,
    pub outputs: Vec<CallDevice>,
}

pub type EventSink = Arc<dyn Fn(CallEvent) + Send + Sync>;
/// Pulls the next raw (I420) frame of the screen or camera being sent,
/// waiting at most the given time (`None`: no new frame). An error means the
/// capture ended. Our own preview is drawn by the UI from the capture's JPEGs.
pub type FrameSource =
    Box<dyn FnMut(Duration) -> Result<Option<Arc<disc_video::RawFrame>>, String> + Send>;

/// State shared by everything that runs for one call.
pub(crate) struct Shared {
    alive: AtomicBool,
    events: EventSink,
    pub hub: MediaHub,
    /// Everyone's voice.
    pub mixer: Mixer,
    /// The audio of the screens shared with us, each at its local volume.
    pub screen_mixer: Mixer,
    pub levels: Levels,
    pub frames: Frames,
    /// Set when a new peer connects or one lost a picture: the next screen
    /// frame is a keyframe.
    pub screen_keyframe: AtomicBool,
    /// The same, for the camera.
    pub camera_keyframe: AtomicBool,
    pub muted: AtomicBool,
    pub deafened: AtomicBool,
    /// Microphone volume, gate and push-to-talk.
    pub input: InputControl,
    /// Echo, noise and gain switches, and what the speakers play for the
    /// echo canceller.
    pub processing: ProcessingControl,
    /// Volume of everything played (f32 bits), from 0 to 1.
    output_volume: AtomicU32,
    /// The settings meter is open: report the microphone level.
    metering: AtomicBool,
}

impl Shared {
    pub fn emit(&self, event: CallEvent) {
        if self.alive.load(Ordering::Acquire) {
            (self.events)(event);
        }
    }

    pub fn keyframe(&self, source: VideoSource) -> &AtomicBool {
        match source {
            VideoSource::Screen => &self.screen_keyframe,
            VideoSource::Camera => &self.camera_keyframe,
        }
    }

    pub fn alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    pub fn output_volume(&self) -> f32 {
        f32::from_bits(self.output_volume.load(Ordering::Relaxed))
    }

    /// A call without audio devices, for tests of the network side.
    #[cfg(test)]
    pub fn detached(events: EventSink) -> Arc<Self> {
        Arc::new(Self {
            alive: AtomicBool::new(true),
            events,
            hub: MediaHub::default(),
            mixer: Mixer::default(),
            screen_mixer: Mixer::default(),
            levels: Levels::default(),
            frames: Frames::default(),
            screen_keyframe: AtomicBool::new(true),
            camera_keyframe: AtomicBool::new(true),
            muted: AtomicBool::new(false),
            deafened: AtomicBool::new(false),
            input: InputControl::new(InputSettings::default()),
            processing: ProcessingControl::new(ProcessingSettings::default()),
            output_volume: AtomicU32::new(1.0_f32.to_bits()),
            metering: AtomicBool::new(false),
        })
    }
}

struct Session {
    id: u64,
    shared: Arc<Shared>,
    ice_servers: Vec<RTCIceServer>,
    self_id: String,
    peers: HashMap<String, PeerHandle>,
    encoded: mpsc::UnboundedSender<EncodedFrame>,
    capture: Option<Capture>,
    playback: Option<Playback>,
    screen: Option<VideoSender>,
    camera: Option<VideoSender>,
    screen_audio: Option<ScreenCapture>,
    tasks: Vec<JoinHandle<()>>,
}

impl Session {
    fn video(&mut self, source: VideoSource) -> &mut Option<VideoSender> {
        match source {
            VideoSource::Screen => &mut self.screen,
            VideoSource::Camera => &mut self.camera,
        }
    }

    fn close(mut self) {
        self.shared.alive.store(false, Ordering::Release);
        // Stopping the threads first keeps them from feeding closing peers.
        self.screen = None;
        self.camera = None;
        self.screen_audio = None;
        self.capture = None;
        self.playback = None;
        for (_, peer) in self.peers.drain() {
            peer.send(PeerCommand::Close);
        }
        for task in self.tasks.drain(..) {
            task.abort();
        }
        self.shared.hub.clear();
        self.shared.frames.clear();
    }
}

struct Inner {
    runtime: tokio::runtime::Runtime,
    session: Mutex<Option<Session>>,
    next_id: AtomicU64,
}

/// Cheap to clone; every clone drives the same call.
#[derive(Clone)]
pub struct CallEngine {
    inner: Arc<Inner>,
}

impl CallEngine {
    pub fn new() -> Result<Self, String> {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .thread_name("disc-call")
            .enable_all()
            .build()
            .map_err(|error| format!("Não foi possível iniciar o motor de chamadas: {error}"))?;
        Ok(Self {
            inner: Arc::new(Inner {
                runtime,
                session: Mutex::new(None),
                next_id: AtomicU64::new(1),
            }),
        })
    }

    fn session(&self) -> std::sync::MutexGuard<'_, Option<Session>> {
        self.inner
            .session
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Opens the microphone and speakers for a new call, ending any previous
    /// one. Returns the call's ID, for [`CallEngine::leave`].
    pub fn join(&self, config: CallConfig, events: EventSink) -> Result<u64, String> {
        self.leave(None);
        let shared = Arc::new(Shared {
            alive: AtomicBool::new(true),
            events,
            hub: MediaHub::default(),
            mixer: Mixer::default(),
            screen_mixer: Mixer::default(),
            levels: Levels::default(),
            frames: Frames::default(),
            screen_keyframe: AtomicBool::new(true),
            camera_keyframe: AtomicBool::new(true),
            muted: AtomicBool::new(config.muted || config.deafened),
            deafened: AtomicBool::new(config.deafened),
            input: InputControl::new(config.input),
            processing: ProcessingControl::new(config.processing),
            output_volume: AtomicU32::new(volume(config.output_volume).to_bits()),
            metering: AtomicBool::new(false),
        });
        let (encoded, frames) = mpsc::unbounded_channel();
        let capture = Capture::start(&config.input_id, shared.clone(), encoded.clone())?;
        let playback = Playback::start(&config.output_id, shared.clone())?;
        let _guard = self.inner.runtime.enter();
        let tasks = vec![
            tokio::spawn(shared.hub.clone().run(frames, {
                // Weak: the hub lives in `shared`.
                let shared = Arc::downgrade(&shared);
                move |kind| {
                    let source = match kind {
                        Kind::Screen => VideoSource::Screen,
                        Kind::Camera => VideoSource::Camera,
                        Kind::Audio | Kind::ScreenAudio => return,
                    };
                    if let Some(shared) = shared.upgrade() {
                        shared.keyframe(source).store(true, Ordering::Relaxed);
                    }
                }
            })),
            tokio::spawn(speaking(shared.clone())),
            tokio::spawn(meter(shared.clone())),
        ];
        let id = self.inner.next_id.fetch_add(1, Ordering::Relaxed);
        *self.session() = Some(Session {
            id,
            shared,
            ice_servers: config.ice_servers.iter().map(ice_server).collect(),
            self_id: String::new(),
            peers: HashMap::new(),
            encoded,
            capture: Some(capture),
            playback: Some(playback),
            screen: None,
            camera: None,
            screen_audio: None,
            tasks,
        });
        Ok(id)
    }

    /// Ends the call `id` (any call when `None`). A late `leave` from an
    /// abandoned join never ends the call that replaced it.
    pub fn leave(&self, id: Option<u64>) {
        let session = {
            let mut current = self.session();
            match &*current {
                Some(session) if id.is_none_or(|id| id == session.id) => current.take(),
                _ => None,
            }
        };
        if let Some(session) = session {
            let _guard = self.inner.runtime.enter();
            session.close();
        }
    }

    /// Connects to exactly these peers (everyone else in the call).
    pub fn set_peers(&self, self_id: &str, peer_ids: &[String]) {
        let mut current = self.session();
        let Some(session) = current.as_mut() else {
            return;
        };
        let _guard = self.inner.runtime.enter();
        if session.self_id != self_id {
            // A new call peer ID: every connection belongs to the old one.
            for (_, peer) in session.peers.drain() {
                peer.send(PeerCommand::Close);
            }
            session.self_id = self_id.to_owned();
            session.shared.levels.set_local(self_id);
        }
        let wanted: HashSet<&str> = peer_ids.iter().map(String::as_str).collect();
        session.peers.retain(|id, peer| {
            let keep = wanted.contains(id.as_str());
            if !keep {
                peer.send(PeerCommand::Close);
            }
            keep
        });
        for id in peer_ids {
            if id == self_id || session.peers.contains_key(id) {
                continue;
            }
            let peer = peer::spawn(
                id.clone(),
                self_id.to_owned(),
                session.ice_servers.clone(),
                session.shared.clone(),
            );
            session.peers.insert(id.clone(), peer);
        }
    }

    /// A `voice.signal` payload a peer sent us.
    pub fn signal(&self, peer_id: &str, data: serde_json::Value) {
        if let Some(peer) = self
            .session()
            .as_ref()
            .and_then(|session| session.peers.get(peer_id))
        {
            peer.send(PeerCommand::Remote(data));
        }
    }

    pub fn set_muted(&self, muted: bool) {
        if let Some(session) = &*self.session() {
            session.shared.muted.store(muted, Ordering::Relaxed);
        }
    }

    pub fn set_deafened(&self, deafened: bool) {
        if let Some(session) = &*self.session() {
            session.shared.deafened.store(deafened, Ordering::Relaxed);
            if deafened {
                session.shared.mixer.clear();
                session.shared.screen_mixer.clear();
            }
        }
    }

    /// Microphone volume, voice activity threshold and push-to-talk; the
    /// microphone uses them from its next packet.
    pub fn set_input_settings(&self, settings: InputSettings) {
        if let Some(session) = &*self.session() {
            session.shared.input.set(settings);
        }
    }

    /// Echo cancellation, noise suppression and automatic gain; the
    /// microphone uses them from its next 10 ms block.
    pub fn set_processing(&self, settings: ProcessingSettings) {
        if let Some(session) = &*self.session() {
            session.shared.processing.set(settings);
        }
    }

    /// Whether the push-to-talk shortcut is held.
    pub fn set_push_to_talk(&self, held: bool) {
        if let Some(session) = &*self.session() {
            session.shared.input.set_held(held);
        }
    }

    /// Volume of everything the call plays, from 0 to 1.
    pub fn set_output_volume(&self, value: f32) {
        if let Some(session) = &*self.session() {
            session
                .shared
                .output_volume
                .store(volume(value).to_bits(), Ordering::Relaxed);
        }
    }

    /// Reports the microphone level ([`CallEvent::InputLevel`]) while on.
    pub fn set_metering(&self, on: bool) {
        if let Some(session) = &*self.session() {
            session.shared.metering.store(on, Ordering::Relaxed);
        }
    }

    /// The current call's ID and what opening a device for it needs, so
    /// devices open without holding the session lock: opening one can take a
    /// while, and every other call command (signaling, volumes) waits on it.
    fn current(&self) -> Option<(u64, Arc<Shared>, mpsc::UnboundedSender<EncodedFrame>)> {
        let current = self.session();
        let session = current.as_ref()?;
        Some((session.id, session.shared.clone(), session.encoded.clone()))
    }

    /// Puts `device` in call `id` with `place`, unless that call ended while
    /// it opened. Whatever it replaces (or `device` itself, too late) closes
    /// after the lock is released.
    fn install<T>(&self, id: u64, device: T, place: impl FnOnce(&mut Session) -> &mut Option<T>) {
        let replaced = match self.session().as_mut() {
            Some(session) if session.id == id => place(session).replace(device),
            _ => Some(device),
        };
        drop(replaced);
    }

    /// Switches the microphone; the previous one keeps working on failure.
    pub fn set_input(&self, input_id: &str) -> Result<(), String> {
        let Some((id, shared, encoded)) = self.current() else {
            return Ok(());
        };
        let capture = Capture::start(input_id, shared, encoded)?;
        self.install(id, capture, |session| &mut session.capture);
        Ok(())
    }

    /// Switches the speakers; the previous ones keep working on failure.
    pub fn set_output(&self, output_id: &str) -> Result<(), String> {
        let Some((id, shared, _)) = self.current() else {
            return Ok(());
        };
        let playback = Playback::start(output_id, shared)?;
        self.install(id, playback, |session| &mut session.playback);
        Ok(())
    }

    /// Sends the frames of `frames` as our `source` video to everyone in
    /// the call, at most `frame_rate` per second and `bitrate` bits per
    /// second for each peer.
    pub fn start_video(
        &self,
        source: VideoSource,
        frames: FrameSource,
        frame_rate: u32,
        bitrate: u32,
    ) -> Result<(), String> {
        let mut current = self.session();
        let session = current.as_mut().ok_or(match source {
            VideoSource::Screen => "Entre em um canal de voz para compartilhar a tela.",
            VideoSource::Camera => "Entre em um canal de voz para ligar a câmera.",
        })?;
        *session.video(source) = None;
        session
            .shared
            .keyframe(source)
            .store(true, Ordering::Relaxed);
        let sender = VideoSender::start(
            source,
            frames,
            frame_rate,
            bitrate,
            session.shared.clone(),
            session.encoded.clone(),
        )?;
        *session.video(source) = Some(sender);
        Ok(())
    }

    pub fn stop_video(&self, source: VideoSource) {
        if let Some(session) = self.session().as_mut() {
            *session.video(source) = None;
            if source == VideoSource::Screen {
                session.screen_audio = None;
            }
        }
    }

    /// Sends the computer's audio with our screen, leaving out what this
    /// app plays (so nobody hears the call back).
    pub fn start_screen_audio(&self) -> Result<(), String> {
        let (id, _, encoded) = self
            .current()
            .ok_or("Entre em um canal de voz para compartilhar a tela.")?;
        // The previous capture stops first, so it is never captured twice.
        let previous = self
            .session()
            .as_mut()
            .and_then(|session| session.screen_audio.take());
        drop(previous);
        let capture = ScreenCapture::start(encoded)?;
        self.install(id, capture, |session| &mut session.screen_audio);
        Ok(())
    }

    pub fn stop_screen_audio(&self) {
        if let Some(session) = self.session().as_mut() {
            session.screen_audio = None;
        }
    }

    /// The local volume of a peer's screen audio, from 0 (muted) to 1. It
    /// changes nothing for the others, nor the peer's voice.
    pub fn set_screen_volume(&self, peer_id: &str, volume: f32) {
        if let Some(session) = &*self.session() {
            session.shared.screen_mixer.set_gain(peer_id, volume, 1.0);
        }
    }

    /// The local volume of a peer's voice, from 0 (muted for us) to 2 (twice
    /// as loud). It changes nothing for the others, nor the peer's screen audio.
    pub fn set_voice_volume(&self, peer_id: &str, volume: f32) {
        if let Some(session) = &*self.session() {
            session.shared.mixer.set_gain(peer_id, volume, 2.0);
        }
    }

    /// The next picture of a peer's screen or camera as JPEG. `None` when no
    /// new one arrived in time.
    pub fn video_frame(
        &self,
        peer_id: &str,
        source: VideoSource,
        timeout: Duration,
    ) -> Option<Vec<u8>> {
        let shared = self.session().as_ref()?.shared.clone();
        shared.frames.next(&frames::slot(peer_id, source), timeout)
    }

    /// Microphones and speakers, identified by their PulseAudio names.
    pub fn devices(&self) -> Result<CallDevices, String> {
        use disc_audio::backend::{Backend, Direction};
        let mut backend = disc_audio::PulseBackend::new()?;
        let list = |backend: &mut disc_audio::PulseBackend, direction| {
            backend.devices(direction).map(|devices| {
                devices
                    .into_iter()
                    .map(|found| CallDevice {
                        id: found.device.name().to_owned(),
                        name: found.name,
                        is_default: found.is_default,
                    })
                    .collect()
            })
        };
        Ok(CallDevices {
            inputs: list(&mut backend, Direction::Input)?,
            outputs: list(&mut backend, Direction::Output)?,
        })
    }

    /// Ends the call; for the app's shutdown.
    pub fn shutdown(&self) {
        self.leave(None);
    }
}

fn ice_server(server: &IceServer) -> RTCIceServer {
    RTCIceServer {
        urls: match &server.urls {
            IceUrls::One(url) => vec![url.clone()],
            IceUrls::Many(urls) => urls.clone(),
        },
        username: server.username.clone().unwrap_or_default(),
        credential: server.credential.clone().unwrap_or_default(),
    }
}

async fn speaking(shared: Arc<Shared>) {
    let mut interval = tokio::time::interval(SPEAKING_INTERVAL);
    let mut previous: Vec<String> = Vec::new();
    loop {
        interval.tick().await;
        let muted = shared.muted.load(Ordering::Relaxed);
        let now = shared.levels.speaking(muted);
        if now != previous {
            shared.emit(CallEvent::Speaking {
                peer_ids: now.clone(),
            });
            previous = now;
        }
    }
}

/// The microphone level, for the settings meter while it is open.
async fn meter(shared: Arc<Shared>) {
    let mut interval = tokio::time::interval(METER_INTERVAL);
    loop {
        interval.tick().await;
        let level = shared.input.take_level();
        if shared.metering.load(Ordering::Relaxed) {
            shared.emit(CallEvent::InputLevel {
                db: decibels(level),
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn config_accepts_the_browser_ice_server_shapes() {
        let config: CallConfig = serde_json::from_value(serde_json::json!({
            "iceServers": [
                { "urls": "stun:stun.example.com:3478" },
                { "urls": ["turn:turn.example.com:3478?transport=udp"], "username": "u", "credential": "c" }
            ],
            "inputId": "alsa_input.usb",
            "muted": true
        }))
        .unwrap();
        let servers: Vec<RTCIceServer> = config.ice_servers.iter().map(ice_server).collect();
        assert_eq!(servers[0].urls, ["stun:stun.example.com:3478"]);
        assert_eq!(servers[1].username, "u");
        assert_eq!(servers[1].credential, "c");
        assert_eq!(config.input_id, "alsa_input.usb");
        assert_eq!(config.output_id, "");
        assert!(config.muted && !config.deafened);
        assert_eq!(config.input, InputSettings::default());
        assert_eq!(config.output_volume, 1.0);
    }

    #[test]
    fn config_carries_the_input_settings() {
        let config: CallConfig = serde_json::from_value(serde_json::json!({
            "iceServers": [],
            "input": { "gain": 1.5, "threshold": -35, "pushToTalk": true },
            "outputVolume": 0.4
        }))
        .unwrap();
        assert_eq!(
            config.input,
            InputSettings {
                gain: 1.5,
                threshold: -35.0,
                push_to_talk: true
            }
        );
        assert_eq!(volume(config.output_volume), 0.4);
        assert_eq!(volume(7.0), 1.0);
        assert_eq!(volume(f32::NAN), 1.0);
        assert_eq!(
            serde_json::to_value(CallEvent::InputLevel { db: -20.0 }).unwrap(),
            serde_json::json!({ "type": "inputLevel", "db": -20.0 })
        );
    }

    #[test]
    fn events_use_the_ui_names() {
        let event = serde_json::to_value(CallEvent::PeerState {
            peer_id: "p1".into(),
            state: "connected".into(),
        })
        .unwrap();
        assert_eq!(
            event,
            serde_json::json!({ "type": "peerState", "peerId": "p1", "state": "connected" })
        );
        let event = serde_json::to_value(CallEvent::Speaking {
            peer_ids: vec!["p1".into()],
        })
        .unwrap();
        assert_eq!(
            event,
            serde_json::json!({ "type": "speaking", "peerIds": ["p1"] })
        );
        let event = serde_json::to_value(CallEvent::Video {
            peer_id: "p1".into(),
            source: VideoSource::Camera,
            active: true,
        })
        .unwrap();
        assert_eq!(
            event,
            serde_json::json!({ "type": "video", "peerId": "p1", "source": "camera", "active": true })
        );
    }

    #[test]
    fn video_sources_follow_named_streams_then_native_ids() {
        assert_eq!(
            VideoSource::of_stream("disc-call-camera", None),
            VideoSource::Camera
        );
        assert_eq!(
            VideoSource::of_stream("disc-call-screen", None),
            VideoSource::Screen
        );
        // Browser stream IDs are random: they say what they are in signaling,
        // and an unnamed one comes from a client that only shared screens.
        assert_eq!(
            VideoSource::of_stream("{a1b2}", Some(VideoSource::Camera)),
            VideoSource::Camera
        );
        assert_eq!(VideoSource::of_stream("{a1b2}", None), VideoSource::Screen);
    }

    /// Switching devices over and over, with the system's PulseAudio: the
    /// other commands never wait for a device to open.
    #[test]
    #[ignore = "needs PulseAudio with a default microphone and speakers"]
    fn commands_do_not_wait_for_devices_to_open() {
        let engine = CallEngine::new().unwrap();
        let config: CallConfig =
            serde_json::from_value(serde_json::json!({ "iceServers": [] })).unwrap();
        engine.join(config, Arc::new(|_| {})).unwrap();
        let switching = Arc::new(AtomicBool::new(true));
        let (switcher, running) = (engine.clone(), switching.clone());
        let opens = std::thread::spawn(move || {
            let started = std::time::Instant::now();
            let mut count = 0;
            while started.elapsed() < Duration::from_secs(3) {
                switcher.set_input("").unwrap();
                switcher.set_output("").unwrap();
                count += 2;
            }
            running.store(false, Ordering::SeqCst);
            (count, started.elapsed() / count)
        });
        let mut slowest = Duration::ZERO;
        while switching.load(Ordering::SeqCst) {
            let started = std::time::Instant::now();
            engine.set_voice_volume("peer", 0.5);
            slowest = slowest.max(started.elapsed());
            std::thread::sleep(Duration::from_millis(1));
        }
        let (count, each) = opens.join().unwrap();
        engine.leave(None);
        println!("{count} devices opened, {each:?} each; slowest volume change {slowest:?}");
        assert!(slowest < each / 2, "{slowest:?} vs {each:?} per open");
    }
}
