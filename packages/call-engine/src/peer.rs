//! One WebRTC connection per participant. Negotiation mirrors the browser
//! client (`voice.ts`), so both kinds of peers agree on who does what:
//!
//! - the peer with the smaller ID makes the first offer;
//! - later renegotiations (a screen or camera being added) may come from
//!   either side,
//!   and a collision is settled by "perfect negotiation": the peer with the
//!   larger ID is polite and rolls its own offer back.
//!
//! Every connection carries our audio and two video tracks (screen, camera)
//! from the start. A video track is only written to while that video is on,
//! so starting and stopping never needs a renegotiation from this side.
//! Peers learn what is on from the API's participant list, not from tracks.
//! A peer that stops receiving our screen says so (`screenPaused`), and its
//! screen tracks are left unwritten until it resumes. One that only stops
//! playing our screen's audio (another screen is in focus there) says
//! `screenAudioPaused`, and the audio alone is left unwritten.
//!
//! Browser clients cannot name their streams, so their `voice.signal`
//! descriptions carry `streams: { [streamId]: "screen" | "camera" }`; ours
//! have fixed IDs (`disc-call-screen`, `disc-call-camera`).

use crate::{
    audio::Decoder,
    engine::{CallEvent, CallRoute, IpFamily, Shared, VideoSource},
    frames,
    hub::{PeerSinks, Sink},
    keyframes::{asks_keyframe, KeyframeRequests, UNKNOWN_RTT},
    video,
};
use rtc::{
    interceptor::Slot,
    media_stream::MediaStreamTrack,
    peer_connection::transport::{RTCDtlsRole, RTCIceCandidate, RTCIceCandidateType},
    rtp_transceiver::rtp_sender::{
        RTCPFeedback, RTCRtpCodec, RTCRtpCodecParameters, RTCRtpCodingParameters,
        RTCRtpEncodingParameters, RtpCodecKind,
    },
};
use serde_json::{json, Value};
use std::{
    collections::{hash_map::RandomState, HashMap},
    hash::BuildHasher,
    sync::{
        atomic::{AtomicU32, AtomicU64, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

/// How often the round trip to a peer is reported (when it changed).
const LATENCY_EVERY: Duration = Duration::from_secs(2);
use tokio::{
    sync::mpsc::{unbounded_channel, UnboundedReceiver, UnboundedSender},
    task::JoinHandle,
};
use webrtc::{
    media_stream::{
        track_local::{static_sample::TrackLocalStaticSample, TrackLocal, TrackLocalEvent},
        track_remote::{TrackRemote, TrackRemoteEvent},
    },
    peer_connection::{
        register_default_interceptors, MediaEngine, PeerConnection, PeerConnectionBuilder,
        PeerConnectionEventHandler, RTCConfigurationBuilder, RTCIceCandidateInit, RTCIceServer,
        RTCPeerConnectionIceEvent, RTCPeerConnectionState, RTCSdpType, RTCSessionDescription,
        Registry, SettingEngineBuilder,
    },
    rtp_transceiver::{RTCRtpTransceiverDirection, RtpSender},
};

const MIME_OPUS: &str = "audio/opus";
const MIME_H264: &str = "video/H264";
/// Constrained Baseline, what every browser decodes (and OpenH264 makes).
const H264_FMTP: &str = "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f";

pub(crate) enum PeerCommand {
    /// A `voice.signal` payload from the peer.
    Remote(Value),
    NegotiationNeeded,
    LocalCandidate(RTCIceCandidateInit),
    State(RTCPeerConnectionState),
    Track(Arc<dyn TrackRemote>),
    Close,
}

pub(crate) struct PeerHandle {
    commands: UnboundedSender<PeerCommand>,
}

impl PeerHandle {
    pub fn send(&self, command: PeerCommand) {
        let _ = self.commands.send(command);
    }
}

/// Starts the connection's task; must be called inside the engine's runtime.
pub(crate) fn spawn(
    id: String,
    self_id: String,
    ice_servers: Vec<RTCIceServer>,
    shared: Arc<Shared>,
) -> PeerHandle {
    let (commands, receiver) = unbounded_channel();
    tokio::spawn(run(
        id,
        self_id,
        ice_servers,
        shared,
        commands.clone(),
        receiver,
    ));
    PeerHandle { commands }
}

fn opus() -> RTCRtpCodec {
    RTCRtpCodec {
        mime_type: MIME_OPUS.to_owned(),
        clock_rate: 48_000,
        channels: 2,
        // Stereo for the screen's audio; voice stays mono inside it.
        sdp_fmtp_line: "minptime=10;useinbandfec=1;stereo=1;sprop-stereo=1".to_owned(),
        rtcp_feedback: vec![],
    }
}

fn h264() -> RTCRtpCodec {
    let feedback = |typ: &str, parameter: &str| RTCPFeedback {
        typ: typ.to_owned(),
        parameter: parameter.to_owned(),
    };
    RTCRtpCodec {
        mime_type: MIME_H264.to_owned(),
        clock_rate: 90_000,
        channels: 0,
        sdp_fmtp_line: H264_FMTP.to_owned(),
        rtcp_feedback: vec![
            feedback("nack", ""),
            feedback("nack", "pli"),
            feedback("ccm", "fir"),
        ],
    }
}

/// Forwards the connection's events to its task.
struct Handler {
    commands: UnboundedSender<PeerCommand>,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_negotiation_needed(&self) {
        let _ = self.commands.send(PeerCommand::NegotiationNeeded);
    }

    async fn on_ice_candidate(&self, event: RTCPeerConnectionIceEvent) {
        if let Ok(candidate) = event.candidate.to_json() {
            let _ = self.commands.send(PeerCommand::LocalCandidate(candidate));
        }
    }

    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        let _ = self.commands.send(PeerCommand::State(state));
    }

    async fn on_track(&self, track: Arc<dyn TrackRemote>) {
        let _ = self.commands.send(PeerCommand::Track(track));
    }
}

struct LocalTrack {
    track: Arc<TrackLocalStaticSample>,
    ssrc: u32,
    sender: Arc<dyn RtpSender>,
}

impl LocalTrack {
    /// Where to write, once the peer agreed on a payload type.
    async fn sink(&self) -> Option<Sink> {
        let parameters = self.sender.get_parameters().await.ok()?;
        let payload_type = parameters.rtp_parameters.codecs.first()?.payload_type;
        Some(Sink {
            track: self.track.clone(),
            ssrc: self.ssrc,
            payload_type,
        })
    }
}

fn ssrc() -> u32 {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    let random = RandomState::new().hash_one(COUNTER.fetch_add(1, Ordering::Relaxed));
    (random as u32).max(1)
}

/// Our tracks, as `(stream, track)` IDs. The screen's audio shares the
/// screen's stream, so receivers know what it is and play it in sync.
const AUDIO: (&str, &str) = ("disc-call-audio", "disc-call-audio-track");
const SCREEN: (&str, &str) = ("disc-call-screen", "disc-call-screen-track");
const CAMERA: (&str, &str) = ("disc-call-camera", "disc-call-camera-track");
const SCREEN_AUDIO: (&str, &str) = ("disc-call-screen", "disc-call-screen-audio");
const OUR_TRACKS: [(&str, &str); 4] = [AUDIO, SCREEN, CAMERA, SCREEN_AUDIO];

async fn add_track(
    pc: &Arc<dyn PeerConnection>,
    kind: RtpCodecKind,
    (stream, id): (&str, &str),
    codec: RTCRtpCodec,
) -> webrtc::error::Result<LocalTrack> {
    let ssrc = ssrc();
    let track = Arc::new(TrackLocalStaticSample::new(
        Instant::now(),
        MediaStreamTrack::new(
            stream.to_owned(),
            id.to_owned(),
            id.to_owned(),
            kind,
            vec![RTCRtpEncodingParameters {
                rtp_coding_parameters: RTCRtpCodingParameters {
                    ssrc: Some(ssrc),
                    ..Default::default()
                },
                codec,
                ..Default::default()
            }],
        ),
    )?);
    let sender = pc.add_track(track.clone() as Arc<dyn TrackLocal>).await?;
    Ok(LocalTrack {
        track,
        ssrc,
        sender,
    })
}

struct Connection {
    pc: Arc<dyn PeerConnection>,
    audio: LocalTrack,
    screen: LocalTrack,
    camera: LocalTrack,
    screen_audio: LocalTrack,
    /// Round trip in ms, from the peer's RTCP reports.
    rtt: Arc<AtomicU32>,
}

async fn connect(
    ice_servers: Vec<RTCIceServer>,
    commands: UnboundedSender<PeerCommand>,
) -> webrtc::error::Result<Connection> {
    let mut media = MediaEngine::default();
    media.register_codec(
        RTCRtpCodecParameters {
            rtp_codec: opus(),
            payload_type: 111,
        },
        RtpCodecKind::Audio,
    )?;
    media.register_codec(
        RTCRtpCodecParameters {
            rtp_codec: h264(),
            payload_type: 102,
        },
        RtpCodecKind::Video,
    )?;
    // Closest to the application: it marks PLI/FIR so they reach our
    // track's events, and measures the round trip (see `keyframes`).
    let rtt = Arc::new(AtomicU32::new(UNKNOWN_RTT));
    let registry = register_default_interceptors(Registry::new(), &mut media)?
        .with(Slot::from(14_000), KeyframeRequests::new(rtt.clone()));
    let configuration = RTCConfigurationBuilder::new()
        .with_ice_servers(ice_servers)
        .build();
    // webrtc-rs answers every offer with its configured DTLS role, ignoring
    // the one the first exchange settled (browsers then reject the answer:
    // "Failed to set SSL role"). As the server we never change roles with
    // browsers, which always take the client role when they can; between
    // two native peers only the initial offerer restarts ICE (see `state`).
    let settings = SettingEngineBuilder::new()
        .with_answering_dtls_role(RTCDtlsRole::Server)
        .build();
    let pc = PeerConnectionBuilder::new()
        .with_configuration(configuration)
        .with_setting_engine(settings)
        .with_media_engine(media)
        .with_interceptor_registry(registry)
        .with_handler(Arc::new(Handler { commands }))
        .with_udp_addrs(udp_addrs(has_ipv6_route()))
        .build()
        .await?;
    let pc: Arc<dyn PeerConnection> = Arc::new(pc);
    let audio = add_track(&pc, RtpCodecKind::Audio, AUDIO, opus()).await?;
    let screen = add_track(&pc, RtpCodecKind::Video, SCREEN, h264()).await?;
    let camera = add_track(&pc, RtpCodecKind::Video, CAMERA, h264()).await?;
    let screen_audio = add_track(&pc, RtpCodecKind::Audio, SCREEN_AUDIO, opus()).await?;
    Ok(Connection {
        pc,
        audio,
        screen,
        camera,
        screen_audio,
        rtt,
    })
}

/// Local UDP addresses for ICE. webrtc-rs expands each wildcard into one
/// socket per usable interface of that family (skipping loopback and
/// link-local), and again on every ICE restart.
///
/// IPv6 matters on home fiber: IPv4 there is often behind carrier-grade NAT,
/// where two homes cannot reach each other without TURN, while each device
/// has a public IPv6 address that only needs the routers' outbound state.
/// It is left out without an IPv6 route, since webrtc-rs would then bind
/// `[::]` itself and announce `::`, which no peer can reach.
fn udp_addrs(ipv6: bool) -> Vec<String> {
    let mut addrs = vec!["0.0.0.0:0".to_owned()];
    if ipv6 {
        addrs.push("[::]:0".to_owned());
    }
    addrs
}

/// Whether the machine can route to the IPv6 internet. Connecting a UDP
/// socket only consults the routing table: nothing is sent.
fn has_ipv6_route() -> bool {
    let Ok(socket) = std::net::UdpSocket::bind("[::]:0") else {
        return false;
    };
    // Any global address works; this one is Google's public DNS.
    socket.connect("[2001:4860:4860::8888]:53").is_ok()
        && socket
            .local_addr()
            .is_ok_and(|addr| !addr.ip().is_unspecified() && !addr.ip().is_loopback())
}

/// The route of the selected ICE pair; `None` until ICE selects one.
async fn selected_route(sender: &Arc<dyn RtpSender>) -> Option<CallRoute> {
    let transport = sender.transport().await.ok()??;
    let pair = transport
        .ice_transport()
        .get_selected_candidate_pair()
        .await
        .ok()??;
    Some(route_of(pair.local(), pair.remote()))
}

fn route_of(local: &RTCIceCandidate, remote: &RTCIceCandidate) -> CallRoute {
    let family = |candidate: &RTCIceCandidate| {
        candidate
            .address
            .parse::<std::net::IpAddr>()
            .ok()
            .map(|ip| match ip {
                std::net::IpAddr::V4(_) => IpFamily::Ipv4,
                std::net::IpAddr::V6(_) => IpFamily::Ipv6,
            })
    };
    CallRoute {
        family: family(local).or_else(|| family(remote)),
        relay: local.typ == RTCIceCandidateType::Relay || remote.typ == RTCIceCandidateType::Relay,
    }
}

fn state_name(state: RTCPeerConnectionState) -> &'static str {
    match state {
        RTCPeerConnectionState::New => "new",
        RTCPeerConnectionState::Connecting => "connecting",
        RTCPeerConnectionState::Connected => "connected",
        RTCPeerConnectionState::Disconnected => "disconnected",
        RTCPeerConnectionState::Failed => "failed",
        RTCPeerConnectionState::Closed => "closed",
        _ => "new",
    }
}

/// Whether a local description already sends all of our tracks.
fn carries_our_tracks(sdp: &str) -> bool {
    OUR_TRACKS.iter().all(|(stream, track)| {
        sdp.lines()
            .any(|line| line.trim_end() == format!("a=msid:{stream} {track}"))
    })
}

/// Whether a peer's audio track is its screen's audio rather than its
/// voice: it travels in the screen's stream, which browsers name in their
/// signaling and native peers call `disc-call-screen`.
fn is_screen_audio(stream: &str, named: Option<VideoSource>) -> bool {
    named == Some(VideoSource::Screen) || stream == SCREEN_AUDIO.0
}

/// The ICE username fragment a session description uses.
fn ufrag(sdp: &str) -> Option<&str> {
    sdp.lines()
        .find_map(|line| line.trim_end().strip_prefix("a=ice-ufrag:"))
}

struct Peer {
    id: String,
    shared: Arc<Shared>,
    conn: Connection,
    /// Larger ID: waits for the first offer and yields on collisions.
    polite: bool,
    /// Our offer is out, waiting for the answer.
    offering: bool,
    /// The next offer must carry new ICE credentials.
    restart: bool,
    ignore_offer: bool,
    connected: bool,
    /// Candidates that arrived before the description they belong to.
    candidates: Vec<RTCIceCandidateInit>,
    /// What the peer's video streams are, as its signaling named them.
    streams: HashMap<String, VideoSource>,
    /// The peer stopped receiving our screen (to save its connection):
    /// neither the picture nor its audio is written for it.
    screen_paused: bool,
    /// The peer does not play our screen's audio: it is not written for it.
    screen_audio_paused: bool,
    receivers: Vec<JoinHandle<()>>,
    /// What plays each of the peer's tracks.
    tracks: Vec<(Arc<dyn TrackRemote>, JoinHandle<()>)>,
}

/// `screenPaused` in a peer's signal: it stops (`true`) or resumes
/// (`false`) receiving our screen.
fn screen_paused(data: &Value) -> Option<bool> {
    data.get("screenPaused").and_then(Value::as_bool)
}

/// `screenAudioPaused` in a peer's signal: it stops (`true`) or resumes
/// (`false`) playing our screen's audio, so we stop or resume sending it.
fn screen_audio_paused(data: &Value) -> Option<bool> {
    data.get("screenAudioPaused").and_then(Value::as_bool)
}

/// Whether two handles are the same remote track (the connection hands out
/// one `Arc` per track, to `on_track` and to its receiver alike).
fn same_track(a: &Arc<dyn TrackRemote>, b: &Arc<dyn TrackRemote>) -> bool {
    std::ptr::addr_eq(Arc::as_ptr(a), Arc::as_ptr(b))
}

/// The `streams` a browser client sends with its descriptions.
fn named_streams(data: &Value) -> HashMap<String, VideoSource> {
    data.get("streams")
        .and_then(|streams| serde_json::from_value(streams.clone()).ok())
        .unwrap_or_default()
}

impl Peer {
    fn signal(&self, data: Value) {
        self.shared.emit(CallEvent::Signal {
            peer_id: self.id.clone(),
            data,
        });
    }

    async fn send_description(&self) {
        if let Some(description) = self.conn.pc.local_description().await {
            self.signal(json!({ "description": description }));
        }
    }

    async fn negotiate(&mut self) -> webrtc::error::Result<()> {
        if self.offering {
            return Ok(());
        }
        let remote = self.conn.pc.remote_description().await.is_some();
        if !remote && self.polite {
            // The other side makes the first offer.
            return Ok(());
        }
        // We never add tracks later, so once all of ours are negotiated
        // the only reason to offer again is an ICE restart. (The event of
        // the initial `add_track`s arrives late, after the first exchange.)
        let negotiated = self
            .conn
            .pc
            .current_local_description()
            .await
            .is_some_and(|local| carries_our_tracks(&local.sdp));
        if negotiated && !self.restart {
            return Ok(());
        }
        let offer = self.conn.pc.create_offer(None).await?;
        self.conn.pc.set_local_description(offer).await?;
        self.offering = true;
        self.restart = false;
        self.send_description().await;
        Ok(())
    }

    async fn remote(&mut self, data: Value) -> Result<(), String> {
        if let Some(paused) = screen_paused(&data) {
            if paused != self.screen_paused {
                self.screen_paused = paused;
                self.refresh_sinks().await;
                if !paused {
                    // Back to receiving: a picture right away, not at the next keyframe.
                    self.shared.screen_keyframe.store(true, Ordering::Relaxed);
                }
            }
            return Ok(());
        }
        if let Some(paused) = screen_audio_paused(&data) {
            if paused != self.screen_audio_paused {
                self.screen_audio_paused = paused;
                self.refresh_sinks().await;
            }
            return Ok(());
        }
        if let Some(description) = data.get("description") {
            // Before the description, whose tracks open afterwards.
            let named = named_streams(&data);
            self.streams.extend(named.clone());
            let description: RTCSessionDescription =
                serde_json::from_value(description.clone()).map_err(|error| error.to_string())?;
            self.description(description)
                .await
                .map_err(|error| error.to_string())?;
            self.prune_tracks(&named).await;
            Ok(())
        } else if let Some(candidate) = data.get("candidate") {
            let Ok(candidate) = serde_json::from_value::<RTCIceCandidateInit>(candidate.clone())
            else {
                return Ok(());
            };
            if candidate.candidate.is_empty() {
                return Ok(());
            }
            if self.conn.pc.remote_description().await.is_some() {
                // A bad candidate (or one from an ignored offer) only
                // loses that path, never the call.
                let _ = self.conn.pc.add_ice_candidate(candidate).await;
            } else {
                self.candidates.push(candidate);
            }
            Ok(())
        } else {
            Ok(())
        }
    }

    async fn description(
        &mut self,
        description: RTCSessionDescription,
    ) -> webrtc::error::Result<()> {
        let offer = description.sdp_type == RTCSdpType::Offer;
        if !offer && !self.offering {
            // A stale answer (to an offer we rolled back).
            return Ok(());
        }
        let collision = offer && self.offering;
        self.ignore_offer = !self.polite && collision;
        if self.ignore_offer {
            return Ok(());
        }
        if collision {
            // Built through serde: the parsed SDP it carries is private.
            let rollback: RTCSessionDescription =
                serde_json::from_value(json!({ "type": "rollback", "sdp": "" }))
                    .expect("valid rollback description");
            self.conn.pc.set_local_description(rollback).await?;
        }
        let accepted = ufrag(&description.sdp).map(str::to_owned);
        self.conn.pc.set_remote_description(description).await?;
        self.offering = false;
        for candidate in std::mem::take(&mut self.candidates) {
            // Candidates of a rolled-back offer belong to an obsolete ICE
            // generation; keep the ones matching what was accepted.
            if candidate
                .username_fragment
                .as_deref()
                .is_some_and(|fragment| accepted.as_deref().is_some_and(|ok| ok != fragment))
            {
                continue;
            }
            let _ = self.conn.pc.add_ice_candidate(candidate).await;
        }
        if offer {
            let answer = self.conn.pc.create_answer(None).await?;
            self.conn.pc.set_local_description(answer).await?;
            self.send_description().await;
        }
        self.refresh_sinks().await;
        Ok(())
    }

    /// Starts writing our tracks to the peer (again, after a renegotiation
    /// that may have changed what it accepts).
    async fn refresh_sinks(&self) {
        if !self.connected {
            return;
        }
        let sinks = PeerSinks {
            audio: self.conn.audio.sink().await,
            screen: match self.screen_paused {
                true => None,
                false => self.conn.screen.sink().await,
            },
            camera: self.conn.camera.sink().await,
            screen_audio: match self.screen_paused || self.screen_audio_paused {
                true => None,
                false => self.conn.screen_audio.sink().await,
            },
        };
        self.shared.hub.set(&self.id, sinks);
    }

    async fn state(&mut self, state: RTCPeerConnectionState) {
        self.shared.emit(CallEvent::PeerState {
            peer_id: self.id.clone(),
            state: state_name(state).to_owned(),
        });
        match state {
            RTCPeerConnectionState::Connected => {
                self.connected = true;
                self.refresh_sinks().await;
                self.shared.screen_keyframe.store(true, Ordering::Relaxed);
                self.shared.camera_keyframe.store(true, Ordering::Relaxed);
            }
            RTCPeerConnectionState::Failed => {
                self.connected = false;
                self.shared.hub.remove(&self.id);
                // Renegotiates with fresh ICE credentials. Browsers restart
                // by themselves; between native peers the initial offerer
                // does, so the DTLS server stays the one that answers.
                if !self.polite && self.conn.pc.restart_ice().await.is_ok() {
                    self.restart = true;
                    if let Err(error) = self.negotiate().await {
                        self.shared.emit(CallEvent::Error {
                            message: format!("Falha ao reconectar o áudio: {error}"),
                        });
                    }
                }
            }
            RTCPeerConnectionState::Closed => {
                self.connected = false;
                self.shared.hub.remove(&self.id);
            }
            _ => {}
        }
    }

    async fn track(&mut self, track: Arc<dyn TrackRemote>) {
        let shared = self.shared.clone();
        let id = self.id.clone();
        let played = track.clone();
        let task = match track.kind().await {
            RtpCodecKind::Audio => {
                let stream = track.stream_id().await;
                if is_screen_audio(&stream, self.streams.get(&stream).copied()) {
                    tokio::spawn(receive_screen_audio(id, played, shared))
                } else {
                    tokio::spawn(receive_audio(id, played, shared))
                }
            }
            RtpCodecKind::Video => {
                let stream = track.stream_id().await;
                let source = VideoSource::of_stream(&stream, self.streams.get(&stream).copied());
                tokio::spawn(video::receive(id, source, played, shared))
            }
            _ => return,
        };
        self.tracks.retain(|(_, task)| !task.is_finished());
        self.tracks.push((track, task));
    }

    /// Stops playing the tracks the peer no longer sends. A browser that
    /// stops and starts its screen or camera removes the track and adds a
    /// new one, on a new transceiver; the old one goes inactive, and its
    /// track may never end by itself. Also forgets the names of streams
    /// that left with them.
    async fn prune_tracks(&mut self, named: &HashMap<String, VideoSource>) {
        let mut receiving: Vec<Arc<dyn TrackRemote>> = Vec::new();
        for transceiver in self.conn.pc.get_transceivers().await {
            let Ok(Some(receiver)) = transceiver.receiver().await else {
                continue;
            };
            let direction = transceiver
                .current_direction()
                .await
                .unwrap_or(RTCRtpTransceiverDirection::Unspecified);
            if !matches!(
                direction,
                RTCRtpTransceiverDirection::Inactive | RTCRtpTransceiverDirection::Sendonly
            ) {
                receiving.push(receiver.track().clone());
            }
        }
        let mut kept = Vec::with_capacity(self.tracks.len());
        for (track, task) in std::mem::take(&mut self.tracks) {
            if task.is_finished() {
                continue;
            }
            if !receiving.iter().any(|live| same_track(live, &track)) {
                // Its video ends for the UI as the task drops.
                task.abort();
                continue;
            }
            kept.push((track, task));
        }
        self.tracks = kept;
        let mut streams = Vec::with_capacity(self.tracks.len());
        for (track, _) in &self.tracks {
            streams.push(track.stream_id().await);
        }
        self.streams
            .retain(|id, _| named.contains_key(id) || streams.contains(id));
    }

    async fn close(self) {
        for task in &self.receivers {
            task.abort();
        }
        for (_, task) in &self.tracks {
            task.abort();
        }
        self.shared.hub.remove(&self.id);
        self.shared.mixer.forget(&self.id);
        self.shared.screen_mixer.forget(&self.id);
        self.shared.levels.remove(&self.id);
        for source in [VideoSource::Screen, VideoSource::Camera] {
            if self
                .shared
                .frames
                .release_any(&frames::slot(&self.id, source))
            {
                self.shared.emit(CallEvent::Video {
                    peer_id: self.id.clone(),
                    source,
                    active: false,
                });
            }
        }
        let _ = self.conn.pc.close().await;
    }
}

async fn receive_audio(peer: String, track: Arc<dyn TrackRemote>, shared: Arc<Shared>) {
    let Ok(mut decoder) = Decoder::new() else {
        return;
    };
    while let Some(event) = track.poll().await {
        match event {
            TrackRemoteEvent::OnRtpPacket(packet) => {
                if packet.payload.is_empty() {
                    continue;
                }
                if let Some(pcm) = decoder.decode(&packet.payload) {
                    shared.levels.feed(&peer, pcm);
                    if !shared.deafened.load(Ordering::Relaxed) {
                        shared.mixer.push(&peer, pcm);
                    }
                }
            }
            TrackRemoteEvent::OnEnded => break,
            _ => {}
        }
    }
    shared.mixer.remove(&peer);
    shared.levels.remove(&peer);
}

/// The audio of a peer's shared screen: played at its own local volume, and
/// never counted as the peer speaking. While it would not be heard (another
/// screen in focus, silenced, or deafened) it is not even decoded: newer peers
/// stop sending it then, older ones keep sending it for nothing.
async fn receive_screen_audio(peer: String, track: Arc<dyn TrackRemote>, shared: Arc<Shared>) {
    let Ok(mut decoder) = Decoder::new() else {
        return;
    };
    let mut skipped = false;
    while let Some(event) = track.poll().await {
        match event {
            TrackRemoteEvent::OnRtpPacket(packet) => {
                if packet.payload.is_empty() {
                    continue;
                }
                if shared.deafened.load(Ordering::Relaxed) || shared.screen_mixer.silent(&peer) {
                    skipped = true;
                    continue;
                }
                if std::mem::take(&mut skipped) {
                    // Back after a gap: a fresh decoder, not one expecting the packets skipped.
                    let Ok(fresh) = Decoder::new() else {
                        break;
                    };
                    decoder = fresh;
                }
                if let Some(pcm) = decoder.decode(&packet.payload) {
                    shared.screen_mixer.push(&peer, pcm);
                }
            }
            TrackRemoteEvent::OnEnded => break,
            _ => {}
        }
    }
    shared.screen_mixer.remove(&peer);
}

async fn run(
    id: String,
    self_id: String,
    ice_servers: Vec<RTCIceServer>,
    shared: Arc<Shared>,
    commands: UnboundedSender<PeerCommand>,
    mut receiver: UnboundedReceiver<PeerCommand>,
) {
    let conn = match connect(ice_servers, commands.clone()).await {
        Ok(conn) => conn,
        Err(error) => {
            shared.emit(CallEvent::Error {
                message: format!("Não foi possível criar a conexão de voz: {error}"),
            });
            return;
        }
    };
    let mut peer = Peer {
        polite: self_id > id,
        id,
        shared,
        conn,
        offering: false,
        restart: false,
        ignore_offer: false,
        connected: false,
        candidates: Vec::new(),
        streams: HashMap::new(),
        screen_paused: false,
        screen_audio_paused: false,
        receivers: Vec::new(),
        tracks: Vec::new(),
    };
    // The negotiation-needed event of the tracks just added waits in the
    // core until its driver wakes up, which (before ICE starts) is never:
    // ask for the first negotiation ourselves.
    let _ = commands.send(PeerCommand::NegotiationNeeded);
    // A peer that lost a picture of our screen or camera asks for a keyframe.
    for (source, local) in [
        (VideoSource::Screen, &peer.conn.screen),
        (VideoSource::Camera, &peer.conn.camera),
    ] {
        let (track, shared) = (local.track.clone(), peer.shared.clone());
        peer.receivers.push(tokio::spawn(async move {
            while let Some(event) = track.poll().await {
                if let TrackLocalEvent::OnRtcpPacket(packets) = event {
                    if asks_keyframe(&packets) {
                        shared.keyframe(source).store(true, Ordering::Relaxed);
                    }
                }
            }
        }));
    }
    // The UI shows the round trip and the route on the peer's tile.
    {
        let (rtt, shared, id) = (peer.conn.rtt.clone(), peer.shared.clone(), peer.id.clone());
        let sender = peer.conn.audio.sender.clone();
        peer.receivers.push(tokio::spawn(async move {
            let mut interval = tokio::time::interval(LATENCY_EVERY);
            let mut previous = UNKNOWN_RTT;
            let mut previous_route = None;
            loop {
                interval.tick().await;
                let now = rtt.load(Ordering::Relaxed);
                if now != previous {
                    previous = now;
                    shared.emit(CallEvent::Latency {
                        peer_id: id.clone(),
                        ms: (now != UNKNOWN_RTT).then_some(now),
                    });
                }
                let route = selected_route(&sender).await;
                if route != previous_route {
                    previous_route = route;
                    shared.emit(CallEvent::Route {
                        peer_id: id.clone(),
                        route,
                    });
                }
            }
        }));
    }
    drop(commands);
    while let Some(command) = receiver.recv().await {
        match command {
            PeerCommand::Close => break,
            PeerCommand::NegotiationNeeded => {
                if let Err(error) = peer.negotiate().await {
                    peer.shared.emit(CallEvent::Error {
                        message: format!("Falha ao negociar o áudio: {error}"),
                    });
                }
            }
            PeerCommand::Remote(data) => {
                if let Err(error) = peer.remote(data).await {
                    if !peer.ignore_offer {
                        peer.shared.emit(CallEvent::Error {
                            message: format!("Falha ao negociar o áudio: {error}"),
                        });
                    }
                }
            }
            PeerCommand::LocalCandidate(candidate) => {
                peer.signal(json!({ "candidate": candidate }))
            }
            PeerCommand::State(state) => peer.state(state).await,
            PeerCommand::Track(track) => peer.track(track).await,
        }
    }
    peer.close().await;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_screen_pause_signal() {
        assert_eq!(screen_paused(&json!({ "screenPaused": true })), Some(true));
        assert_eq!(
            screen_paused(&json!({ "screenPaused": false })),
            Some(false)
        );
        assert_eq!(screen_paused(&json!({ "screenPaused": "yes" })), None);
        assert_eq!(screen_paused(&json!({ "candidate": {} })), None);
        assert_eq!(
            screen_audio_paused(&json!({ "screenAudioPaused": true })),
            Some(true)
        );
        assert_eq!(screen_audio_paused(&json!({ "screenPaused": true })), None);
    }

    #[test]
    fn candidates_use_the_browser_json_names() {
        let browser = json!({
            "candidate": "candidate:1 1 udp 2122260223 192.168.0.2 50000 typ host",
            "sdpMid": "0",
            "sdpMLineIndex": 0,
            "usernameFragment": "abcd"
        });
        let candidate: RTCIceCandidateInit = serde_json::from_value(browser.clone()).unwrap();
        assert_eq!(candidate.sdp_mline_index, Some(0));
        assert_eq!(candidate.username_fragment.as_deref(), Some("abcd"));
        assert_eq!(serde_json::to_value(&candidate).unwrap(), browser);
    }

    #[test]
    fn descriptions_use_the_browser_json_names() {
        let description: RTCSessionDescription =
            serde_json::from_value(json!({ "type": "offer", "sdp": "v=0\r\n" })).unwrap();
        assert_eq!(description.sdp_type, RTCSdpType::Offer);
        assert_eq!(
            serde_json::to_value(&description).unwrap(),
            json!({ "type": "offer", "sdp": "v=0\r\n" })
        );
    }

    #[test]
    fn recognizes_a_description_with_our_tracks() {
        let sdp = "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=msid:disc-call-audio disc-call-audio-track\r\n\
                   m=video 9 UDP/TLS/RTP/SAVPF 102\r\na=msid:disc-call-screen disc-call-screen-track\r\n\
                   m=video 9 UDP/TLS/RTP/SAVPF 102\r\na=msid:disc-call-camera disc-call-camera-track\r\n\
                   m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=msid:disc-call-screen disc-call-screen-audio\r\n";
        assert!(carries_our_tracks(sdp));
        // A description from before the screen audio track still needs an offer.
        assert!(!carries_our_tracks(
            &sdp[..sdp
                .find("m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=msid:disc-call-screen")
                .unwrap()]
        ));
        assert!(!carries_our_tracks(
            "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=msid:disc-call-audio x\r\n"
        ));
    }

    #[test]
    fn tells_screen_audio_from_voice() {
        // Native peers send it in the screen's stream.
        assert!(is_screen_audio("disc-call-screen", None));
        assert!(!is_screen_audio("disc-call-audio", None));
        // Browsers name their screen's stream; their microphone's is unnamed.
        assert!(is_screen_audio("{s}", Some(VideoSource::Screen)));
        assert!(!is_screen_audio("{mic}", None));
        assert!(!is_screen_audio("{cam}", Some(VideoSource::Camera)));
    }

    #[test]
    fn reads_the_streams_a_browser_names() {
        let data =
            json!({ "description": {}, "streams": { "{abc}": "camera", "{def}": "screen" } });
        let streams = named_streams(&data);
        assert_eq!(streams["{abc}"], VideoSource::Camera);
        assert_eq!(streams["{def}"], VideoSource::Screen);
        assert!(named_streams(&json!({ "description": {} })).is_empty());
        assert!(named_streams(&json!({ "streams": { "x": "speaker" } })).is_empty());
    }

    #[test]
    fn describes_the_route_of_a_candidate_pair() {
        let candidate = |address: &str, typ| RTCIceCandidate {
            address: address.to_owned(),
            typ,
            ..Default::default()
        };
        let host6 = candidate("2804:14c::1", RTCIceCandidateType::Host);
        let srflx4 = candidate("203.0.113.7", RTCIceCandidateType::Srflx);
        let relay4 = candidate("198.51.100.2", RTCIceCandidateType::Relay);
        let mdns = candidate("f1c2.local", RTCIceCandidateType::Host);
        let route = |family, relay| CallRoute { family, relay };
        assert_eq!(route_of(&host6, &host6), route(Some(IpFamily::Ipv6), false));
        assert_eq!(
            route_of(&srflx4, &relay4),
            route(Some(IpFamily::Ipv4), true)
        );
        assert_eq!(
            route_of(&relay4, &srflx4),
            route(Some(IpFamily::Ipv4), true)
        );
        // A peer behind an mDNS name: the family comes from our side.
        assert_eq!(route_of(&mdns, &srflx4), route(Some(IpFamily::Ipv4), false));
        assert_eq!(route_of(&mdns, &mdns), route(None, false));
    }

    #[test]
    fn binds_ipv6_only_with_a_route() {
        assert_eq!(udp_addrs(false), vec!["0.0.0.0:0"]);
        assert_eq!(udp_addrs(true), vec!["0.0.0.0:0", "[::]:0"]);
    }

    #[test]
    fn reads_the_ice_username_fragment() {
        assert_eq!(
            ufrag("v=0\r\na=ice-ufrag:Xy12\r\na=ice-pwd:p\r\n"),
            Some("Xy12")
        );
        assert_eq!(ufrag("v=0\r\n"), None);
    }

    use crate::hub::{EncodedFrame, Kind};
    use bytes::Bytes;
    use std::time::Duration;

    /// Two native peers in one process, signaling through each other's
    /// events exactly as the UI relays them over the socket.
    /// Keeps a's round trip to b from any event that goes by.
    fn note_round_trip(round_trip: &mut Option<u32>, from: &str, event: &CallEvent) {
        if let (
            "a",
            CallEvent::Latency {
                peer_id,
                ms: Some(ms),
            },
        ) = (from, event)
        {
            assert_eq!(peer_id, "b");
            *round_trip = Some(*ms);
        }
    }

    #[test]
    fn two_native_peers_connect_and_exchange_voice_screen_and_camera() {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap();
        runtime.block_on(async {
            let (to_test, mut events) = unbounded_channel::<(&'static str, CallEvent)>();
            let sink = |name: &'static str| {
                let to_test = to_test.clone();
                Arc::new(move |event| {
                    let _ = to_test.send((name, event));
                }) as crate::engine::EventSink
            };
            let a = Shared::detached(sink("a"));
            let b = Shared::detached(sink("b"));
            let peer_a = spawn("b".into(), "a".into(), vec![], a.clone());
            let peer_b = spawn("a".into(), "b".into(), vec![], b.clone());

            let (frames_a, from_a) = unbounded_channel::<EncodedFrame>();
            tokio::spawn(a.hub.clone().run(from_a, |_| {}));
            let mut encoder =
                opus::Encoder::new(48_000, opus::Channels::Mono, opus::Application::Voip).unwrap();
            let tone: Vec<f32> = (0..960)
                .map(|i| 0.3 * (i as f32 * 440.0 * std::f32::consts::TAU / 48_000.0).sin())
                .collect();
            let mut packet = [0_u8; 1500];

            let mut connected = (false, false);
            let mut descriptions = 0;
            // The engine reports the round trip only when it changes, and on
            // loopback it settles at once: it may arrive during any step.
            let mut round_trip = None;
            let deadline = tokio::time::Instant::now() + Duration::from_secs(20);
            let mut ticker = tokio::time::interval(Duration::from_millis(20));
            loop {
                tokio::select! {
                    Some((from, event)) = events.recv() => {
                        note_round_trip(&mut round_trip, from, &event);
                        match (from, event) {
                            (_, CallEvent::Signal { ref data, .. }) if data.get("description").is_some() => {
                                descriptions += 1;
                                let data = data.clone();
                                if from == "a" { peer_b.send(PeerCommand::Remote(data)) } else { peer_a.send(PeerCommand::Remote(data)) }
                            }
                            ("a", CallEvent::Signal { data, .. }) => peer_b.send(PeerCommand::Remote(data)),
                            ("b", CallEvent::Signal { data, .. }) => peer_a.send(PeerCommand::Remote(data)),
                            ("a", CallEvent::PeerState { state, .. }) => connected.0 |= state == "connected",
                            ("b", CallEvent::PeerState { state, .. }) => connected.1 |= state == "connected",
                            (_, CallEvent::Error { message }) => panic!("call error: {message}"),
                            _ => {}
                        }
                    },
                    _ = ticker.tick() => {
                        let size = encoder.encode_float(&tone, &mut packet).unwrap();
                        let _ = frames_a.send(EncodedFrame {
                            kind: Kind::Audio,
                            data: Bytes::copy_from_slice(&packet[..size]),
                            duration: Duration::from_millis(20),
                        });
                        if connected == (true, true) && b.levels.speaking(true) == ["a"] {
                            // Offer and answer, without a needless second round.
                            assert_eq!(descriptions, 2);
                            break;
                        }
                    }
                    _ = tokio::time::sleep_until(deadline) => {
                        panic!("timed out: connected {connected:?}, b hears {:?}", b.levels.speaking(true));
                    }
                }
            }

            // Now a's screen, then a's camera, each starting mid-stream: b
            // cannot decode P-frames without the keyframe, asks for one
            // (PLI) on that track, and a sends it. Each arrives as what it is.
            for source in [VideoSource::Screen, VideoSource::Camera] {
                let frame = crate::video::tests::raw(320, 180, 0);
                let mut encoder = crate::video::VideoEncoder::new(
                    source,
                    30,
                    crate::video::SCREEN_BITRATE,
                    (320, 180),
                )
                .unwrap();
                let _missed_keyframe =
                    encoder.encoder.encode(&crate::video::planes(&frame)).unwrap().to_vec();
                a.keyframe(source).store(false, Ordering::Relaxed);
                let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
                let mut ticker = tokio::time::interval(Duration::from_millis(33));
                let mut shift = 0;
                loop {
                    tokio::select! {
                        Some((from, event)) = events.recv() => {
                            note_round_trip(&mut round_trip, from, &event);
                            if let ("b", CallEvent::Video { peer_id, source: got, active: true }) = (from, event) {
                                assert_eq!(peer_id, "a");
                                assert_eq!(got, source, "video arrived as the wrong source");
                                break;
                            }
                        },
                        _ = ticker.tick() => {
                            shift += 2;
                            if a.keyframe(source).swap(false, Ordering::Relaxed) {
                                encoder.encoder.force_intra_frame();
                            }
                            let frame = crate::video::tests::raw(320, 180, shift);
                            let bits = encoder.encoder.encode(&crate::video::planes(&frame)).unwrap().to_vec();
                            let _ = frames_a.send(EncodedFrame {
                                kind: source.kind(),
                                data: Bytes::from(bits),
                                duration: Duration::from_millis(33),
                            });
                        }
                        _ = tokio::time::sleep_until(deadline) => panic!("b never decoded a's {source:?} (no PLI round trip?)"),
                    }
                }
                let jpeg = b
                    .frames
                    .next(&frames::slot("a", source), Duration::from_secs(1))
                    .expect("a decoded picture");
                assert!(jpeg.starts_with(&[0xFF, 0xD8]));
            }

            // a stops sending its screen for longer than IDLE: b lets the
            // decoder go without turning the video off, and a fresh one
            // decodes (after a PLI) once a sends again.
            let slot = frames::slot("a", VideoSource::Screen);
            tokio::time::sleep(crate::video::IDLE * 3).await;
            let _ = b.frames.next(&slot, Duration::ZERO);
            let mut screen = crate::video::VideoEncoder::new(
                VideoSource::Screen,
                30,
                crate::video::SCREEN_BITRATE,
                (320, 180),
            )
            .unwrap();
            let _missed_keyframe = screen
                .encoder
                .encode(&crate::video::planes(&crate::video::tests::raw(320, 180, 0)))
                .unwrap();
            a.keyframe(VideoSource::Screen).store(false, Ordering::Relaxed);
            let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
            let mut ticker = tokio::time::interval(Duration::from_millis(33));
            let mut shift = 0;
            loop {
                tokio::select! {
                    Some((from, event)) = events.recv() => {
                        note_round_trip(&mut round_trip, from, &event);
                        if let ("b", CallEvent::Video { active: false, .. }) = (from, event) {
                            panic!("b turned a's paused screen off");
                        }
                    },
                    _ = ticker.tick() => {
                        if b.frames.next(&slot, Duration::ZERO).is_some() {
                            break;
                        }
                        shift += 2;
                        if a.keyframe(VideoSource::Screen).swap(false, Ordering::Relaxed) {
                            screen.encoder.force_intra_frame();
                        }
                        let frame = crate::video::tests::raw(320, 180, shift);
                        let bits = screen.encoder.encode(&crate::video::planes(&frame)).unwrap().to_vec();
                        let _ = frames_a.send(EncodedFrame {
                            kind: VideoSource::Screen.kind(),
                            data: Bytes::from(bits),
                            duration: Duration::from_millis(33),
                        });
                    }
                    _ = tokio::time::sleep_until(deadline) => panic!("b never decoded a's screen again after it went idle"),
                }
            }

            // a's screen audio reaches b's screen mixer, not its voice mixer,
            // and plays at the volume b chose for a's screen.
            let mut stereo =
                opus::Encoder::new(48_000, opus::Channels::Stereo, opus::Application::Audio).unwrap();
            let music: Vec<f32> = tone.iter().flat_map(|&value| [value, value]).collect();
            let mut send_music = || {
                let size = stereo.encode_float(&music, &mut packet).unwrap();
                let _ = frames_a.send(EncodedFrame {
                    kind: Kind::ScreenAudio,
                    data: Bytes::copy_from_slice(&packet[..size]),
                    duration: Duration::from_millis(20),
                });
            };
            // Muted (or out of focus) on b, it is not even decoded: nothing
            // is buffered for when the volume comes back.
            b.screen_mixer.set_gain("a", 0.0, 1.0);
            let mut ticker = tokio::time::interval(Duration::from_millis(20));
            for _ in 0..50 {
                ticker.tick().await;
                send_music();
            }
            tokio::time::sleep(Duration::from_millis(300)).await;
            b.screen_mixer.set_gain("a", 1.0, 1.0);
            let mut out = [0.0_f32; 480];
            b.screen_mixer.mix(&mut out);
            assert!(
                out.iter().all(|&sample| sample == 0.0),
                "b decoded a's screen audio while it was muted"
            );
            let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
            loop {
                tokio::select! {
                    _ = ticker.tick() => {
                        send_music();
                        let mut out = [0.0_f32; 480];
                        b.screen_mixer.mix(&mut out);
                        if out.iter().any(|&sample| sample.abs() > 0.01) {
                            break;
                        }
                    }
                    _ = tokio::time::sleep_until(deadline) => panic!("b never heard a's screen audio"),
                }
            }

            // b's reports on a's audio echo a's sender reports: a learns
            // the round trip, which is tiny on loopback.
            let deadline = tokio::time::Instant::now() + Duration::from_secs(15);
            let mut ticker = tokio::time::interval(Duration::from_millis(20));
            while round_trip.is_none() {
                tokio::select! {
                    Some((from, event)) = events.recv() => note_round_trip(&mut round_trip, from, &event),
                    _ = ticker.tick() => {
                        let size = encoder.encode_float(&tone, &mut packet).unwrap();
                        let _ = frames_a.send(EncodedFrame {
                            kind: Kind::Audio,
                            data: Bytes::copy_from_slice(&packet[..size]),
                            duration: Duration::from_millis(20),
                        });
                    }
                    _ = tokio::time::sleep_until(deadline) => panic!("a never measured the round trip to b"),
                }
            }
            let ms = round_trip.unwrap();
            assert!(ms < 200, "{ms} ms on loopback");

            peer_a.send(PeerCommand::Close);
            peer_b.send(PeerCommand::Close);
        });
    }
}
