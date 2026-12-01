use super::*;
use crate::presence::Status;
use axum::{
    extract::ws::{Message, WebSocket, WebSocketUpgrade},
    http::HeaderMap,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use futures_util::{SinkExt, StreamExt};
use hmac::{Hmac, Mac};
use serde_json::{json, Value};
use std::{collections::HashMap, sync::Mutex, time::Instant};
use tokio::{
    sync::broadcast,
    time::{interval, timeout, Duration as Timeout},
};

mod annotations;
use annotations::{Board, Color, DrawMode, DrawPolicy, Point, Tool};

#[derive(Clone)]
struct Event {
    recipients: Vec<Uuid>,
    payload: Value,
    close: bool,
}

struct Client {
    user: UserView,
    session: String,
    watching: Option<Uuid>,
    voice: Option<Voice>,
    /// Channels this connection was allowed to type in, and who sees it.
    typing: HashMap<Uuid, Scope>,
}

/// Who can see activity in a channel.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Scope {
    /// The server's audience (everyone watching it or in one of its calls).
    Server(Uuid),
    /// The other person of a direct conversation.
    Direct(Uuid),
}

/// A person typing is announced at most this often per channel; clients
/// hide the indicator when the announcements stop.
const TYPING_INTERVAL: std::time::Duration = std::time::Duration::from_secs(2);

/// Open connections an account may keep at once (app, browser tabs, devices).
const MAX_CONNECTIONS_PER_USER: usize = 10;

#[derive(Clone)]
struct Voice {
    channel: Uuid,
    server: Uuid,
    /// The participant's own microphone switch.
    muted: bool,
    /// Silenced by the moderation (`members.voice_muted`): the microphone
    /// stays off whatever `voice.state` says, until someone lifts it.
    server_muted: bool,
    deafened: bool,
    /// Sharing the screen: the video arrives over the peer connections.
    screen: bool,
    /// Webcam on: the video arrives over the peer connections.
    camera: bool,
    /// The shared screen carries the computer's audio (only while `screen`).
    screen_audio: bool,
    /// Who may draw on the shared screen (only while `screen`).
    draw: DrawPolicy,
}

/// What a participant turned on or off in the call (`voice.state`).
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Controls {
    pub muted: bool,
    pub deafened: bool,
    pub screen: bool,
    pub camera: bool,
    pub screen_audio: bool,
}

/// How long a call to join a voice room rings before it counts as unanswered.
pub(crate) const RING_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(30);

/// The same person can be called again by the same caller only after this.
const RING_INTERVAL: std::time::Duration = std::time::Duration::from_secs(15);

/// Calls a person may have ringing at once.
const MAX_RINGS_PER_CALLER: usize = 5;

/// Someone in a voice room calling another member into it (`voice.ring`).
#[derive(Clone)]
struct Ring {
    caller: UserView,
    target: UserView,
    channel: Uuid,
    started: Instant,
}

/// Why a call stopped ringing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum RingEnd {
    /// The person joined the room.
    Accepted,
    Declined,
    /// Nobody answered in [`RING_TIMEOUT`].
    Timeout,
    /// The caller left the room (or it was deleted).
    Cancelled,
}

impl RingEnd {
    fn as_str(self) -> &'static str {
        match self {
            Self::Accepted => "accepted",
            Self::Declined => "declined",
            Self::Timeout => "timeout",
            Self::Cancelled => "cancelled",
        }
    }
}

pub(crate) struct Hub {
    clients: Mutex<HashMap<Uuid, Client>>,
    events: broadcast::Sender<Event>,
    capacity: usize,
    activities: Mutex<HashMap<Uuid, crate::activity::Activity>>,
    /// Last typing announcement relayed per (user, channel).
    typing: Mutex<HashMap<(Uuid, Uuid), Instant>>,
    /// Status each user chose (idle, do not disturb); online when absent.
    statuses: Mutex<HashMap<Uuid, Status>>,
    /// Calls ringing now, by (caller, called person). Locked after `clients`.
    rings: Mutex<HashMap<(Uuid, Uuid), Ring>>,
    /// When each caller last called each person, to throttle repeated calls.
    rung: Mutex<HashMap<(Uuid, Uuid), Instant>>,
    /// Drawings on each shared screen, by the sharer's connection. Locked after `clients`.
    boards: Mutex<HashMap<Uuid, Board>>,
    /// Pointer and drawing events each connection sent this second, since when.
    budgets: Mutex<HashMap<Uuid, (Instant, u32)>>,
    /// When each account last asked to draw on each screen.
    asks: Mutex<HashMap<(Uuid, Uuid), Instant>>,
}

impl Hub {
    pub(crate) fn new() -> Self {
        Self {
            clients: Mutex::new(HashMap::new()),
            activities: Mutex::new(HashMap::new()),
            statuses: Mutex::new(HashMap::new()),
            typing: Mutex::new(HashMap::new()),
            rings: Mutex::new(HashMap::new()),
            rung: Mutex::new(HashMap::new()),
            boards: Mutex::new(HashMap::new()),
            budgets: Mutex::new(HashMap::new()),
            asks: Mutex::new(HashMap::new()),
            events: broadcast::channel(512).0,
            capacity: std::env::var("VOICE_CHANNEL_CAPACITY")
                .ok()
                .and_then(|s| s.parse().ok())
                .unwrap_or(8)
                .clamp(2, 32),
        }
    }

    fn emit(&self, recipients: Vec<Uuid>, payload: Value, close: bool) {
        let _ = self.events.send(Event {
            recipients,
            payload,
            close,
        });
    }

    fn direct(&self, id: Uuid, payload: Value) {
        self.emit(vec![id], payload, false);
    }

    fn audience(clients: &HashMap<Uuid, Client>, server: Uuid) -> Vec<Uuid> {
        clients
            .iter()
            .filter(|(_, c)| {
                c.watching == Some(server) || c.voice.as_ref().is_some_and(|v| v.server == server)
            })
            .map(|(id, _)| *id)
            .collect()
    }

    fn participants(clients: &HashMap<Uuid, Client>, channel: Uuid) -> Vec<Value> {
        let mut members: Vec<_> = clients.iter().filter_map(|(id, c)| {
            let voice = c.voice.as_ref().filter(|v| v.channel == channel)?;
            let mut member = json!({
                "peerId": id, "user": c.user, "muted": voice.muted || voice.server_muted, "serverMuted": voice.server_muted,
                "deafened": voice.deafened, "screen": voice.screen, "camera": voice.camera, "screenAudio": voice.screen_audio
            });
            if voice.screen {
                member["draw"] = voice.draw.view();
            }
            Some(member)
        }).collect();
        members.sort_by_key(|m| m["peerId"].as_str().unwrap_or_default().to_owned());
        members
    }

    fn changed(&self, clients: &HashMap<Uuid, Client>, voice: &Voice) {
        self.prune_boards(clients);
        self.emit(
            Self::audience(clients, voice.server),
            json!({
                "type": "voice.participants", "serverId": voice.server, "channelId": voice.channel,
                "participants": Self::participants(clients, voice.channel)
            }),
            false,
        );
        self.settle_rings(clients, voice.channel);
    }

    /// Every live connection of these accounts.
    fn connections_of(clients: &HashMap<Uuid, Client>, users: &[Uuid]) -> Vec<Uuid> {
        clients
            .iter()
            .filter(|(_, c)| users.contains(&c.user.id))
            .map(|(id, _)| *id)
            .collect()
    }

    fn in_room(clients: &HashMap<Uuid, Client>, user: Uuid, channel: Uuid) -> bool {
        clients
            .values()
            .any(|c| c.user.id == user && c.voice.as_ref().is_some_and(|v| v.channel == channel))
    }

    /// Tells the caller and the called person that a call stopped ringing.
    fn ring_ended(&self, clients: &HashMap<Uuid, Client>, ring: &Ring, reason: RingEnd) {
        self.emit(
            Self::connections_of(clients, &[ring.caller.id, ring.target.id]),
            json!({
                "type": "voice.ring.ended", "caller": ring.caller, "user": ring.target,
                "channelId": ring.channel, "reason": reason.as_str()
            }),
            false,
        );
    }

    /// After a room changed: calls whose person arrived were answered, and
    /// calls whose caller is gone stop ringing.
    fn settle_rings(&self, clients: &HashMap<Uuid, Client>, channel: Uuid) {
        let mut rings = self.rings.lock().unwrap();
        let mut ended = Vec::new();
        rings.retain(|_, ring| {
            if ring.channel != channel {
                return true;
            }
            let reason = if Self::in_room(clients, ring.target.id, channel) {
                RingEnd::Accepted
            } else if !Self::in_room(clients, ring.caller.id, channel) {
                RingEnd::Cancelled
            } else {
                return true;
            };
            ended.push((ring.clone(), reason));
            false
        });
        drop(rings);
        for (ring, reason) in ended {
            self.ring_ended(clients, &ring, reason);
        }
    }

    /// The voice room this connection is talking in, as (server, channel).
    fn room_of(&self, id: Uuid) -> Option<(Uuid, Uuid)> {
        let clients = self.clients.lock().unwrap();
        let voice = clients.get(&id)?.voice.as_ref()?;
        Some((voice.server, voice.channel))
    }

    /// Checks what needs no database before calling someone: the throttle
    /// and how many calls are ringing.
    fn may_ring(&self, caller: Uuid, target: Uuid) -> ApiResult<()> {
        if caller == target {
            return Err(ApiError::bad("Você não pode chamar a si mesmo."));
        }
        let now = Instant::now();
        if self
            .rung
            .lock()
            .unwrap()
            .get(&(caller, target))
            .is_some_and(|last| now.duration_since(*last) < RING_INTERVAL)
        {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "Você chamou essa pessoa agora há pouco. Aguarde um pouco para chamar de novo."
                    .into(),
            ));
        }
        let ringing = self
            .rings
            .lock()
            .unwrap()
            .keys()
            .filter(|(from, _)| *from == caller)
            .count();
        if ringing >= MAX_RINGS_PER_CALLER {
            return Err(ApiError(
                StatusCode::TOO_MANY_REQUESTS,
                "Você já está chamando muitas pessoas. Aguarde alguém responder.".into(),
            ));
        }
        Ok(())
    }

    /// Rings `target` into the room connection `id` is in (already checked
    /// to be `channel`, and the person a member who can join it). Returns
    /// when it started, which identifies the call for its timeout.
    fn ring(
        &self,
        id: Uuid,
        target: UserView,
        channel: (Uuid, &str),
        server: (Uuid, &str),
    ) -> ApiResult<Instant> {
        let clients = self.clients.lock().unwrap();
        let caller = clients.get(&id).ok_or_else(ApiError::unauthorized)?;
        if caller.voice.as_ref().is_none_or(|v| v.channel != channel.0) {
            return Err(ApiError::bad("Entre numa sala de voz para chamar alguém."));
        }
        let caller = caller.user.clone();
        self.may_ring(caller.id, target.id)?;
        if Self::in_room(&clients, target.id, channel.0) {
            return Err(ApiError::bad("Essa pessoa já está na sala."));
        }
        let recipients = Self::connections_of(&clients, &[target.id]);
        if recipients.is_empty() {
            return Err(ApiError::bad("Essa pessoa está offline agora."));
        }
        let started = Instant::now();
        {
            let mut rung = self.rung.lock().unwrap();
            if rung.len() > 1024 {
                rung.retain(|_, last| started.duration_since(*last) < RING_INTERVAL);
            }
            rung.insert((caller.id, target.id), started);
        }
        let ring = Ring {
            caller: caller.clone(),
            target: target.clone(),
            channel: channel.0,
            started,
        };
        // A newer call from the same caller replaces one to another room.
        if let Some(old) = self
            .rings
            .lock()
            .unwrap()
            .insert((caller.id, target.id), ring)
        {
            if old.channel != channel.0 {
                self.ring_ended(&clients, &old, RingEnd::Cancelled);
            }
        }
        self.emit(
            recipients,
            json!({
                "type": "voice.ring", "caller": caller, "serverId": server.0, "serverName": server.1,
                "channelId": channel.0, "channelName": channel.1,
                "expiresInMs": RING_TIMEOUT.as_millis() as u64
            }),
            false,
        );
        self.emit(
            Self::connections_of(&clients, &[caller.id]),
            json!({ "type": "voice.ring.started", "user": target, "channelId": channel.0 }),
            false,
        );
        Ok(started)
    }

    /// Ends a call that is still ringing; `started` picks one call (for its
    /// timeout), so a later call between the same people is left alone.
    pub(crate) fn end_ring(
        &self,
        caller: Uuid,
        target: Uuid,
        started: Option<Instant>,
        reason: RingEnd,
    ) {
        let clients = self.clients.lock().unwrap();
        let mut rings = self.rings.lock().unwrap();
        let ring = match rings.get(&(caller, target)) {
            Some(ring) if started.is_none_or(|s| s == ring.started) => {
                rings.remove(&(caller, target)).unwrap()
            }
            _ => return,
        };
        drop(rings);
        self.ring_ended(&clients, &ring, reason);
    }

    /// The person on connection `id` declined a call from `caller`.
    fn decline(&self, id: Uuid, caller: Uuid) {
        let Some(target) = self.clients.lock().unwrap().get(&id).map(|c| c.user.id) else {
            return;
        };
        self.end_ring(caller, target, None, RingEnd::Declined);
    }

    pub(crate) fn publish_server(&self, server: Uuid, payload: Value) {
        let clients = self.clients.lock().unwrap();
        self.emit(Self::audience(&clients, server), payload, false);
    }

    /// Sends to every live connection of these accounts.
    pub(crate) fn publish_users(&self, users: &std::collections::HashSet<Uuid>, payload: Value) {
        let clients = self.clients.lock().unwrap();
        let recipients = clients
            .iter()
            .filter(|(_, c)| users.contains(&c.user.id))
            .map(|(id, _)| *id)
            .collect();
        self.emit(recipients, payload, false);
    }

    /// Sends to every live connection; returns how many there are.
    pub(crate) fn publish_all(&self, payload: Value) -> usize {
        let clients = self.clients.lock().unwrap();
        let recipients: Vec<_> = clients.keys().copied().collect();
        let count = recipients.len();
        self.emit(recipients, payload, false);
        count
    }

    /// Which of these accounts have the app open somewhere.
    pub(crate) fn online(
        &self,
        users: &std::collections::HashSet<Uuid>,
    ) -> std::collections::HashSet<Uuid> {
        let clients = self.clients.lock().unwrap();
        clients
            .values()
            .map(|c| c.user.id)
            .filter(|id| users.contains(id))
            .collect()
    }

    /// A user's presence: offline without a live connection, else the status they chose.
    pub(crate) fn presence(&self, user: Uuid) -> Status {
        let online = self
            .clients
            .lock()
            .unwrap()
            .values()
            .any(|c| c.user.id == user);
        if !online {
            return Status::Offline;
        }
        self.statuses
            .lock()
            .unwrap()
            .get(&user)
            .copied()
            .unwrap_or_default()
    }

    /// Presence of each of these accounts.
    pub(crate) fn presences(
        &self,
        users: &std::collections::HashSet<Uuid>,
    ) -> HashMap<Uuid, Status> {
        let online = self.online(users);
        let statuses = self.statuses.lock().unwrap();
        users
            .iter()
            .map(|id| {
                let status = if online.contains(id) {
                    statuses.get(id).copied().unwrap_or_default()
                } else {
                    Status::Offline
                };
                (*id, status)
            })
            .collect()
    }

    /// Stores the status a user chose; returns whether it changed.
    fn set_status(&self, user: Uuid, status: Status) -> ApiResult<bool> {
        if status == Status::Offline {
            return Err(ApiError::bad("Escolha online, ausente ou não perturbe."));
        }
        let mut statuses = self.statuses.lock().unwrap();
        let previous = statuses.get(&user).copied().unwrap_or_default();
        if status == Status::Online {
            statuses.remove(&user);
        } else {
            statuses.insert(user, status);
        }
        Ok(previous != status)
    }

    /// Adds a connection; returns whether it is the account's first one, or
    /// `None` when the account already has [`MAX_CONNECTIONS_PER_USER`] open.
    fn connect(&self, id: Uuid, client: Client) -> Option<bool> {
        let mut clients = self.clients.lock().unwrap();
        let user = client.user.id;
        let open = clients.values().filter(|c| c.user.id == user).count();
        if open >= MAX_CONNECTIONS_PER_USER {
            return None;
        }
        clients.insert(id, client);
        Some(open == 0)
    }

    /// Stores a user's activity; returns whether it changed.
    pub(crate) fn set_activity(
        &self,
        user: Uuid,
        activity: Option<crate::activity::Activity>,
    ) -> bool {
        let mut activities = self.activities.lock().unwrap();
        if activities.get(&user) == activity.as_ref() {
            return false;
        }
        match activity {
            Some(activity) => activities.insert(user, activity),
            None => activities.remove(&user),
        };
        true
    }

    pub(crate) fn activities(
        &self,
        users: &std::collections::HashSet<Uuid>,
    ) -> HashMap<Uuid, crate::activity::Activity> {
        let activities = self.activities.lock().unwrap();
        users
            .iter()
            .filter_map(|id| Some((*id, activities.get(id)?.clone())))
            .collect()
    }

    /// Refreshes the profile kept by the user's live connections and tells
    /// everyone who can see them (the same servers, or their own devices).
    pub(crate) fn profile_updated(&self, user: &UserView, servers: &[Uuid]) {
        let mut clients = self.clients.lock().unwrap();
        let mut rooms = Vec::new();
        for client in clients.values_mut().filter(|c| c.user.id == user.id) {
            client.user = user.clone();
            rooms.extend(client.voice.clone());
        }
        let recipients = clients
            .iter()
            .filter(|(_, c)| {
                c.user.id == user.id
                    || c.watching.is_some_and(|s| servers.contains(&s))
                    || c.voice
                        .as_ref()
                        .is_some_and(|v| servers.contains(&v.server))
            })
            .map(|(id, _)| *id)
            .collect();
        self.emit(
            recipients,
            json!({ "type": "user.updated", "user": user }),
            false,
        );
        for voice in rooms {
            self.changed(&clients, &voice);
        }
    }

    /// Takes these people (everyone, when `users` is None) out of a server
    /// they lost: they stop watching it and leave its voice rooms.
    pub(crate) fn remove_from_server(&self, server: Uuid, users: Option<Uuid>) {
        let mut clients = self.clients.lock().unwrap();
        let mut left = Vec::new();
        for (id, client) in clients
            .iter_mut()
            .filter(|(_, c)| users.is_none_or(|u| u == c.user.id))
        {
            if client.watching == Some(server) {
                client.watching = None;
            }
            client
                .typing
                .retain(|_, scope| *scope != Scope::Server(server));
            if client.voice.as_ref().is_some_and(|v| v.server == server) {
                left.push((*id, client.voice.take().unwrap()));
            }
        }
        for (id, voice) in left {
            self.direct(
                id,
                json!({ "type": "voice.left", "channelId": voice.channel, "reason": "removed" }),
            );
            self.changed(&clients, &voice);
        }
    }

    /// A deleted channel: whoever was talking in it leaves the call, and
    /// nobody can keep typing there.
    pub(crate) fn remove_channel(&self, channel: Uuid) {
        let mut clients = self.clients.lock().unwrap();
        let mut left = Vec::new();
        for (id, client) in clients.iter_mut() {
            client.typing.remove(&channel);
            if client.voice.as_ref().is_some_and(|v| v.channel == channel) {
                left.push((*id, client.voice.take().unwrap()));
            }
        }
        for (id, voice) in left {
            self.direct(
                id,
                json!({ "type": "voice.left", "channelId": voice.channel, "reason": "removed" }),
            );
            self.changed(&clients, &voice);
        }
    }

    pub(crate) fn revoke(&self, hash: &str) {
        let mut clients = self.clients.lock().unwrap();
        let ids: Vec<_> = clients
            .iter()
            .filter(|(_, c)| c.session == hash)
            .map(|(id, _)| *id)
            .collect();
        for id in &ids {
            if let Some(client) = clients.remove(id) {
                if let Some(voice) = client.voice {
                    self.changed(&clients, &voice);
                }
            }
        }
        self.emit(ids, json!({ "type": "session.expired" }), true);
    }

    fn disconnect(&self, id: Uuid) {
        self.budgets.lock().unwrap().remove(&id);
        let mut clients = self.clients.lock().unwrap();
        if let Some(client) = clients.remove(&id) {
            if let Some(voice) = client.voice {
                self.changed(&clients, &voice);
            }
        }
    }

    fn watch(&self, id: Uuid, server: Option<Uuid>) {
        let mut clients = self.clients.lock().unwrap();
        let Some(client) = clients.get_mut(&id) else {
            return;
        };
        client.watching = server;
        let mut channels = HashMap::new();
        for client in clients.values() {
            if let Some(voice) = &client.voice {
                if Some(voice.server) == server {
                    channels
                        .entry(voice.channel)
                        .or_insert_with(|| Self::participants(&clients, voice.channel));
                }
            }
        }
        self.direct(
            id,
            json!({ "type": "server.snapshot", "serverId": server, "channels": channels }),
        );
    }

    fn join(
        &self,
        id: Uuid,
        channel: channel::Model,
        muted: bool,
        deafened: bool,
        server_muted: bool,
    ) -> ApiResult<bool> {
        let mut clients = self.clients.lock().unwrap();
        let user = clients.get(&id).ok_or_else(ApiError::unauthorized)?.user.id;
        let others = clients
            .values()
            .filter(|c| {
                c.user.id != user && c.voice.as_ref().is_some_and(|v| v.channel == channel.id)
            })
            .count();
        if others >= self.capacity {
            return Err(ApiError::bad("Este canal de voz está cheio."));
        }
        // One active voice membership per account, including other tabs/devices.
        let old: Vec<_> = clients
            .iter_mut()
            .filter(|(_, c)| c.user.id == user)
            .filter_map(|(peer, c)| c.voice.take().map(|voice| (*peer, voice)))
            .collect();
        // Moving to another device in the same room is not a new arrival.
        let arrived = !old.iter().any(|(_, voice)| voice.channel == channel.id);
        for (peer, voice) in old {
            self.direct(
                peer,
                json!({ "type": "voice.left", "channelId": voice.channel, "reason": "replaced" }),
            );
            self.changed(&clients, &voice);
        }
        let voice = Voice {
            channel: channel.id,
            server: server_of(&channel)?,
            muted,
            server_muted,
            deafened,
            screen: false,
            camera: false,
            screen_audio: false,
            draw: DrawPolicy::default(),
        };
        clients.get_mut(&id).unwrap().voice = Some(voice.clone());
        self.direct(
            id,
            json!({
                "type": "voice.joined", "channelId": channel.id, "peerId": id,
                "participants": Self::participants(&clients, channel.id),
                "boards": self.boards_in(&clients, channel.id)
            }),
        );
        self.changed(&clients, &voice);
        Ok(arrived)
    }

    fn leave(&self, id: Uuid) {
        let mut clients = self.clients.lock().unwrap();
        if let Some(voice) = clients.get_mut(&id).and_then(|c| c.voice.take()) {
            self.direct(
                id,
                json!({ "type": "voice.left", "channelId": voice.channel, "reason": "left" }),
            );
            self.changed(&clients, &voice);
        }
    }

    fn update(&self, id: Uuid, controls: Controls) {
        let mut clients = self.clients.lock().unwrap();
        if let Some(voice) = clients.get_mut(&id).and_then(|c| c.voice.as_mut()) {
            voice.muted = controls.muted;
            voice.deafened = controls.deafened;
            voice.screen = controls.screen;
            voice.camera = controls.camera;
            // Audio only travels with a shared screen.
            voice.screen_audio = controls.screen && controls.screen_audio;
            // A new sharing starts with anyone allowed to draw again.
            if !controls.screen {
                voice.draw = DrawPolicy::default();
            }
            let voice = voice.clone();
            self.changed(&clients, &voice);
        }
    }

    /// Whether this account is in this voice room, on any connection.
    pub(crate) fn user_in_room(&self, user: Uuid, channel: Uuid) -> bool {
        Self::in_room(&self.clients.lock().unwrap(), user, channel)
    }

    /// Silences (or lets speak again) this person in the server's voice
    /// rooms; everyone in the room sees it.
    pub(crate) fn set_server_muted(&self, server: Uuid, user: Uuid, muted: bool) {
        let mut clients = self.clients.lock().unwrap();
        let mut rooms = Vec::new();
        for client in clients.values_mut().filter(|c| c.user.id == user) {
            if let Some(voice) = client.voice.as_mut().filter(|v| v.server == server) {
                voice.server_muted = muted;
                rooms.push(voice.clone());
            }
        }
        for voice in rooms {
            self.changed(&clients, &voice);
        }
    }

    /// Takes this person out of a voice room on the moderation's behalf:
    /// moved to `to` (their app joins it next) or disconnected. `Ok(false)`
    /// when they are not in the room.
    pub(crate) fn take_out(
        &self,
        user: Uuid,
        channel: Uuid,
        by: &UserView,
        to: Option<channel::Model>,
    ) -> ApiResult<bool> {
        let mut clients = self.clients.lock().unwrap();
        if let Some(to) = &to {
            let others = clients
                .values()
                .filter(|c| {
                    c.user.id != user && c.voice.as_ref().is_some_and(|v| v.channel == to.id)
                })
                .count();
            if others >= self.capacity {
                return Err(ApiError::bad("A sala de destino está cheia."));
            }
        }
        let left: Vec<_> = clients
            .iter_mut()
            .filter(|(_, c)| {
                c.user.id == user && c.voice.as_ref().is_some_and(|v| v.channel == channel)
            })
            .map(|(id, c)| (*id, c.voice.take().unwrap()))
            .collect();
        let Some((_, voice)) = left.first().cloned() else {
            return Ok(false);
        };
        let payload = match to {
            Some(to) => json!({
                "type": "voice.left", "channelId": channel, "reason": "moved",
                "by": by, "to": ChannelView::from(to)
            }),
            None => {
                json!({ "type": "voice.left", "channelId": channel, "reason": "disconnected", "by": by })
            }
        };
        for (id, _) in left {
            self.direct(id, payload.clone());
        }
        self.changed(&clients, &voice);
        Ok(true)
    }

    /// Where a connection may already type in a channel (checked before).
    fn typing_scope(&self, id: Uuid, channel: Uuid) -> Option<Scope> {
        let clients = self.clients.lock().unwrap();
        clients.get(&id)?.typing.get(&channel).copied()
    }

    fn allow_typing(&self, id: Uuid, channel: Uuid, scope: Scope) {
        if let Some(client) = self.clients.lock().unwrap().get_mut(&id) {
            client.typing.insert(channel, scope);
        }
    }

    /// Tells who can see the channel that this connection's user is typing,
    /// except the user's own connections. Returns false when throttled.
    fn typing(&self, id: Uuid, channel: Uuid, scope: Scope) -> bool {
        let clients = self.clients.lock().unwrap();
        let Some(user) = clients.get(&id).map(|c| c.user.clone()) else {
            return false;
        };
        {
            let mut typing = self.typing.lock().unwrap();
            let now = Instant::now();
            if typing
                .get(&(user.id, channel))
                .is_some_and(|last| now.duration_since(*last) < TYPING_INTERVAL)
            {
                return false;
            }
            if typing.len() > 1024 {
                typing.retain(|_, last| now.duration_since(*last) < TYPING_INTERVAL);
            }
            typing.insert((user.id, channel), now);
        }
        let recipients = match scope {
            Scope::Server(server) => Self::audience(&clients, server),
            Scope::Direct(other) => clients
                .iter()
                .filter(|(_, c)| c.user.id == other)
                .map(|(id, _)| *id)
                .collect(),
        }
        .into_iter()
        .filter(|peer| clients.get(peer).is_some_and(|c| c.user.id != user.id))
        .collect();
        self.emit(
            recipients,
            json!({ "type": "typing", "channelId": channel, "user": user }),
            false,
        );
        true
    }

    fn signal(&self, id: Uuid, target: Uuid, data: Value) -> ApiResult<()> {
        let clients = self.clients.lock().unwrap();
        let source = clients.get(&id).and_then(|c| c.voice.as_ref());
        let destination = clients.get(&target).and_then(|c| c.voice.as_ref());
        match (source, destination) {
            (Some(a), Some(b)) if id != target && a.channel == b.channel => {
                self.direct(target, json!({ "type": "voice.signal", "peerId": id, "channelId": a.channel, "data": data }));
                Ok(())
            }
            _ => Err(ApiError::bad("Participante indisponível neste canal.")),
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "type")]
enum Command {
    #[serde(rename = "ping")]
    Ping,
    #[serde(rename = "server.watch", rename_all = "camelCase")]
    Watch { server_id: Option<Uuid> },
    #[serde(rename = "voice.join", rename_all = "camelCase")]
    Join {
        channel_id: Uuid,
        muted: bool,
        deafened: bool,
    },
    #[serde(rename = "voice.leave")]
    Leave,
    #[serde(rename = "voice.state")]
    VoiceState {
        muted: bool,
        deafened: bool,
        /// Absent in clients without screen sharing.
        #[serde(default)]
        screen: bool,
        /// Absent in clients without webcam video.
        #[serde(default)]
        camera: bool,
        /// Absent in clients without screen audio.
        #[serde(default, rename = "screenAudio")]
        screen_audio: bool,
    },
    #[serde(rename = "voice.signal", rename_all = "camelCase")]
    Signal { peer_id: Uuid, data: Value },
    #[serde(rename = "typing.start", rename_all = "camelCase")]
    Typing { channel_id: Uuid },
    /// The user chose a status: online, idle or dnd.
    #[serde(rename = "presence.set")]
    Presence { status: Status },
    /// Calls a member of the server into the voice room the user is in.
    #[serde(rename = "voice.ring", rename_all = "camelCase")]
    Ring { user_id: Uuid },
    /// Declines a call from `caller_id`.
    #[serde(rename = "voice.ring.decline", rename_all = "camelCase")]
    DeclineRing { caller_id: Uuid },
    /// Moves (or hides, with no `at`) the user's pointer on a shared screen.
    #[serde(rename = "screen.point", rename_all = "camelCase")]
    Point {
        screen_id: Uuid,
        #[serde(default)]
        at: Option<Point>,
    },
    /// Starts a stroke on a shared screen, or adds points to it.
    #[serde(rename = "screen.draw", rename_all = "camelCase")]
    Draw {
        screen_id: Uuid,
        stroke: u32,
        tool: Tool,
        color: Color,
        points: Vec<Point>,
    },
    /// Erases one of the user's strokes, all of them, or (`all`) everyone's.
    #[serde(rename = "screen.erase", rename_all = "camelCase")]
    Erase {
        screen_id: Uuid,
        #[serde(default)]
        stroke: Option<u32>,
        #[serde(default)]
        all: bool,
    },
    /// Who may draw on the screen the user shares.
    #[serde(rename = "screen.policy", rename_all = "camelCase")]
    Policy {
        mode: DrawMode,
        #[serde(default)]
        allowed: Vec<Uuid>,
    },
    /// Asks the person sharing a screen to let the user draw on it.
    #[serde(rename = "screen.ask", rename_all = "camelCase")]
    Ask { screen_id: Uuid },
}

/// Calls `target` into the room connection `id` is in, if they are a member
/// of its server, and stops the ringing after [`RING_TIMEOUT`].
async fn ring(state: &AppState, id: Uuid, caller: &UserView, target: Uuid) -> ApiResult<()> {
    let (server_id, channel_id) = state
        .realtime
        .room_of(id)
        .ok_or_else(|| ApiError::bad("Entre numa sala de voz para chamar alguém."))?;
    // Cheap checks first: the database is only asked for calls that may ring.
    state.realtime.may_ring(caller.id, target)?;
    // The permission is checked in the server of the room the caller is in.
    let (server, _) = crate::roles::require(
        &state.db,
        server_id,
        caller.id,
        crate::roles::Permission::CallMembers,
    )
    .await?;
    if member::Entity::find_by_id((server_id, target))
        .one(&state.db)
        .await?
        .is_none()
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Essa pessoa não tem acesso a esta sala.".into(),
        ));
    }
    let person: UserView = user::Entity::find_by_id(target)
        .one(&state.db)
        .await?
        .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Pessoa não encontrada.".into()))?
        .into();
    let channel = channel::Entity::find_by_id(channel_id)
        .one(&state.db)
        .await?
        .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Canal não encontrado.".into()))?;
    let started = state.realtime.ring(
        id,
        person,
        (channel.id, &channel.name),
        (server.id, &server.name),
    )?;
    let hub = state.realtime.clone();
    let caller = caller.id;
    tokio::spawn(async move {
        tokio::time::sleep(RING_TIMEOUT).await;
        hub.end_ring(caller, target, Some(started), RingEnd::Timeout);
    });
    Ok(())
}

/// Tells every online member of the server, whatever they have open, that someone
/// entered one of its voice rooms.
async fn announce_arrival(
    state: &AppState,
    user: &UserView,
    channel: &channel::Model,
) -> ApiResult<()> {
    let server = server::Entity::find_by_id(server_of(channel)?)
        .one(&state.db)
        .await?
        .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Servidor não encontrado.".into()))?;
    let members: std::collections::HashSet<Uuid> = member::Entity::find()
        .filter(member::Column::ServerId.eq(server.id))
        .all(&state.db)
        .await?
        .into_iter()
        .map(|m| m.user_id)
        .collect();
    state.realtime.publish_users(
        &members,
        json!({
            "type": "voice.member.joined", "serverId": server.id, "serverName": server.name,
            "channelId": channel.id, "channelName": channel.name, "user": user
        }),
    );
    Ok(())
}

async fn command(state: &AppState, id: Uuid, user: &UserView, command: Command) -> ApiResult<()> {
    match command {
        Command::Ping => state.realtime.direct(id, json!({ "type": "pong" })),
        Command::Watch { server_id } => {
            if let Some(server) = server_id {
                require_member(&state.db, server, user.id).await?;
            }
            state.realtime.watch(id, server_id);
        }
        Command::Join {
            channel_id,
            muted,
            deafened,
        } => {
            let channel = require_channel(&state.db, channel_id, user.id, "voice").await?;
            // Silenced by the moderation: it lasts across calls.
            let server_muted = member::Entity::find_by_id((server_of(&channel)?, user.id))
                .one(&state.db)
                .await?
                .is_some_and(|m| m.voice_muted);
            if state
                .realtime
                .join(id, channel.clone(), muted, deafened, server_muted)?
            {
                // The arrival is only a notification: a failure here must not undo the join.
                if let Err(error) = announce_arrival(state, user, &channel).await {
                    eprintln!(
                        "Não foi possível avisar a entrada na sala de voz: {}",
                        error.1
                    );
                }
            }
        }
        Command::Leave => state.realtime.leave(id),
        Command::VoiceState {
            muted,
            deafened,
            screen,
            camera,
            screen_audio,
        } => state.realtime.update(
            id,
            Controls {
                muted,
                deafened,
                screen,
                camera,
                screen_audio,
            },
        ),
        Command::Signal { peer_id, data } => state.realtime.signal(id, peer_id, data)?,
        Command::Typing { channel_id } => {
            // Access is checked once per connection and channel: typing is chatty.
            let scope = match state.realtime.typing_scope(id, channel_id) {
                Some(scope) => scope,
                None => {
                    let channel =
                        require_channel(&state.db, channel_id, user.id, crate::MESSAGES).await?;
                    let scope = match channel.server_id {
                        Some(server) => Scope::Server(server),
                        None => Scope::Direct(
                            crate::dms::require_participant(&state.db, channel.id, user.id)
                                .await?
                                .other(user.id),
                        ),
                    };
                    state.realtime.allow_typing(id, channel_id, scope);
                    scope
                }
            };
            state.realtime.typing(id, channel_id, scope);
        }
        Command::Presence { status } => {
            if state.realtime.set_status(user.id, status)? {
                announce(state, user.id).await;
            }
        }
        Command::Ring { user_id } => ring(state, id, user, user_id).await?,
        Command::DeclineRing { caller_id } => state.realtime.decline(id, caller_id),
        Command::Point { screen_id, at } => state.realtime.point(id, screen_id, at)?,
        Command::Draw {
            screen_id,
            stroke,
            tool,
            color,
            points,
        } => state
            .realtime
            .draw(id, screen_id, stroke, tool, color, points)?,
        Command::Erase {
            screen_id,
            stroke,
            all,
        } => state.realtime.erase(id, screen_id, stroke, all)?,
        Command::Policy { mode, allowed } => state.realtime.set_policy(id, mode, allowed)?,
        Command::Ask { screen_id } => state.realtime.ask_to_draw(id, screen_id)?,
    }
    Ok(())
}

pub(crate) async fn upgrade(
    State(state): State<AppState>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
    origins: Arc<Vec<HeaderValue>>,
) -> ApiResult<Response> {
    if let Some(origin) = headers.get(header::ORIGIN) {
        if !origins.contains(origin) {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Origem não permitida.".into(),
            ));
        }
    }
    Ok(ws
        .max_message_size(64 * 1024)
        .max_frame_size(64 * 1024)
        .on_upgrade(move |socket| connected(state, socket))
        .into_response())
}

async fn session_user(state: &AppState, hash: &str) -> ApiResult<UserView> {
    let session = session::Entity::find_by_id(hash)
        .filter(session::Column::ExpiresAt.gt(Utc::now()))
        .one(&state.db)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    let user = user::Entity::find_by_id(session.user_id)
        .one(&state.db)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    Ok(user.into())
}

async fn connected(state: AppState, mut socket: WebSocket) {
    // Browser WebSockets cannot attach an Authorization header. Authenticate in
    // the first frame, never putting the session token in URLs or access logs.
    let hash = match timeout(Timeout::from_secs(5), socket.recv()).await {
        Ok(Some(Ok(Message::Text(text)))) => {
            let input = serde_json::from_str::<Value>(&text).unwrap_or(Value::Null);
            match (input["type"].as_str(), input["token"].as_str()) {
                (Some("authenticate"), Some(token)) if token.len() == 64 => token_hash(token),
                _ => return,
            }
        }
        _ => return,
    };
    let user = match session_user(&state, &hash).await {
        Ok(user) => user,
        Err(_) => {
            let _ = socket
                .send(Message::Text(
                    json!({ "type": "session.expired" }).to_string().into(),
                ))
                .await;
            return;
        }
    };
    let id = Uuid::new_v4();
    let mut events = state.realtime.events.subscribe();
    let Some(first) = state.realtime.connect(
        id,
        Client {
            user: user.clone(),
            session: hash.clone(),
            watching: None,
            voice: None,
            typing: HashMap::new(),
        },
    ) else {
        // Each connection receives every event; an account doesn't need more.
        let _ = socket
            .send(Message::Text(
                json!({
                    "type": "error",
                    "operation": "authenticate",
                    "message": "Há conexões demais abertas com esta conta. Feche o app em outro lugar e tente de novo."
                })
                .to_string()
                .into(),
            ))
            .await;
        return;
    };
    if first {
        announce(&state, user.id).await;
    }
    let (mut sender, mut receiver) = socket.split();
    let ready = Message::Text(json!({ "type": "ready", "peerId": id }).to_string().into());
    if sender.send(ready).await.is_err() {
        state.realtime.disconnect(id);
        went_offline(&state, user.id).await;
        return;
    }
    let mut heartbeat = interval(Timeout::from_secs(15));
    let mut last_seen = Instant::now();
    let mut window = Instant::now();
    let mut count = 0;
    loop {
        tokio::select! {
            incoming = receiver.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        last_seen = Instant::now();
                        if window.elapsed().as_secs() >= 10 { window = Instant::now(); count = 0; }
                        count += 1;
                        if count > 300 { break; }
                        let value = serde_json::from_str::<Value>(&text).unwrap_or(Value::Null);
                        let operation = value["type"].as_str().unwrap_or("unknown").to_owned();
                        let result = match serde_json::from_value::<Command>(value) {
                            Ok(input) => command(&state, id, &user, input).await,
                            Err(_) => Err(ApiError::bad("Evento inválido.")),
                        };
                        if let Err(error) = result {
                            state.realtime.direct(id, json!({
                                "type": "error", "operation": operation, "message": error.1
                            }));
                        }
                    }
                    Some(Ok(Message::Pong(_))) => last_seen = Instant::now(),
                    Some(Ok(Message::Ping(data))) => {
                        if sender.send(Message::Pong(data)).await.is_err() { break; }
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    _ => {}
                }
            }
            event = events.recv() => {
                let Ok(event) = event else { break };
                if event.recipients.contains(&id) {
                    let result = timeout(Timeout::from_secs(5), sender.send(Message::Text(event.payload.to_string().into()))).await;
                    if !matches!(result, Ok(Ok(()))) || event.close { break; }
                }
            }
            _ = heartbeat.tick() => {
                if last_seen.elapsed().as_secs() > 45 { break; }
                if session_user(&state, &hash).await.is_err() {
                    let _ = sender.send(Message::Text(json!({ "type": "session.expired" }).to_string().into())).await;
                    break;
                }
                if sender.send(Message::Ping(Vec::new().into())).await.is_err() { break; }
            }
        }
    }
    state.realtime.disconnect(id);
    went_offline(&state, user.id).await;
    let _ = timeout(Timeout::from_secs(1), sender.close()).await;
}

/// Presence is a courtesy: a failure to tell others must not drop the connection.
async fn announce(state: &AppState, user: Uuid) {
    if let Err(error) = crate::presence::announce(state, user).await {
        tracing::warn!(error = %error.1, "Não foi possível avisar a presença");
    }
}

/// After a connection ends (or a logout revoked it), the account may be gone.
async fn went_offline(state: &AppState, user: Uuid) {
    if state.realtime.presence(user) == Status::Offline {
        announce(state, user).await;
    }
}

pub(crate) async fn ice_config(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
) -> ApiResult<Json<Value>> {
    if let Some(turn) = &state.turn {
        match turn.ice_servers().await {
            Ok(servers) => return Ok(Json(json!({ "iceServers": servers }))),
            Err(error) => tracing::warn!(
                %error,
                "Não foi possível obter o TURN da Cloudflare; usando STUN/TURN próprio"
            ),
        }
    }
    own_ice_config(&user)
}

/// `STUN_URL` plus, when `TURN_URLS` is set, TURN REST credentials signed
/// with `TURN_SECRET` (Coturn's `use-auth-secret`).
fn own_ice_config(user: &UserView) -> ApiResult<Json<Value>> {
    let mut servers = vec![json!({
        "urls": std::env::var("STUN_URL").unwrap_or_else(|_| "stun:stun.l.google.com:19302".into())
    })];
    if let Ok(urls) = std::env::var("TURN_URLS") {
        if !urls.trim().is_empty() {
            let secret = std::env::var("TURN_SECRET").map_err(ApiError::internal)?;
            if secret.is_empty() {
                return Err(ApiError::internal("TURN_SECRET está vazio"));
            }
            let username = format!(
                "{}:{}",
                (Utc::now() + Duration::hours(24)).timestamp(),
                user.id
            );
            let mut mac = Hmac::<sha1::Sha1>::new_from_slice(secret.as_bytes())
                .map_err(ApiError::internal)?;
            mac.update(username.as_bytes());
            servers.push(json!({
                "urls": urls.split(',').map(str::trim).filter(|s| !s.is_empty()).collect::<Vec<_>>(),
                "username": username, "credential": STANDARD.encode(mac.finalize().into_bytes())
            }));
        }
    }
    Ok(Json(json!({ "iceServers": servers })))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn client(hub: &Hub, user: Uuid) -> Uuid {
        let id = Uuid::new_v4();
        hub.clients.lock().unwrap().insert(
            id,
            Client {
                user: UserView {
                    id: user,
                    email: "voice@example.com".into(),
                    language: None,
                    name: "Voz".into(),
                    pronouns: String::new(),
                    bio: String::new(),
                    banner: "brand".into(),
                    avatar: None,
                    avatar_source: None,
                    discord: None,
                    ..Default::default()
                },
                session: id.to_string(),
                watching: None,
                voice: None,
                typing: HashMap::new(),
            },
        );
        id
    }

    #[test]
    fn caps_connections_per_account() {
        let hub = Hub::new();
        let user = Uuid::new_v4();
        let open = |hub: &Hub, user: Uuid| {
            let id = Uuid::new_v4();
            let session = Client {
                user: UserView {
                    id: user,
                    ..Default::default()
                },
                session: id.to_string(),
                watching: None,
                voice: None,
                typing: HashMap::new(),
            };
            hub.connect(id, session)
        };
        assert_eq!(open(&hub, user), Some(true));
        for _ in 1..MAX_CONNECTIONS_PER_USER {
            assert_eq!(open(&hub, user), Some(false));
        }
        assert_eq!(open(&hub, user), None);
        // Other accounts are not affected.
        assert_eq!(open(&hub, Uuid::new_v4()), Some(true));
        assert_eq!(
            hub.clients.lock().unwrap().len(),
            MAX_CONNECTIONS_PER_USER + 1
        );
    }

    fn room(server: Uuid) -> channel::Model {
        channel::Model {
            id: Uuid::new_v4(),
            server_id: Some(server),
            name: "voz".into(),
            kind: "voice".into(),
            created_by: Some(Uuid::new_v4()),
            created_at: Utc::now(),
            source: "local".into(),
        }
    }

    #[test]
    fn full_room_preserves_previous_membership_and_replacement_is_atomic() {
        let hub = Hub {
            capacity: 2,
            ..Hub::new()
        };
        let server = Uuid::new_v4();
        let target = room(server);
        let previous = room(server);
        let user = Uuid::new_v4();
        let first = client(&hub, user);
        let second = client(&hub, Uuid::new_v4());
        let third = client(&hub, Uuid::new_v4());
        assert!(hub.join(first, target.clone(), false, false, false).is_ok());
        assert!(hub
            .join(second, target.clone(), false, false, false)
            .is_ok());
        assert!(hub
            .join(third, previous.clone(), false, false, false)
            .is_ok());
        assert!(hub
            .join(third, target.clone(), false, false, false)
            .is_err());
        assert_eq!(
            hub.clients.lock().unwrap()[&third]
                .voice
                .as_ref()
                .unwrap()
                .channel,
            previous.id
        );
        let replacement = client(&hub, user);
        assert!(hub
            .join(replacement, target.clone(), true, false, false)
            .is_ok());
        {
            let clients = hub.clients.lock().unwrap();
            assert!(clients[&first].voice.is_none());
            assert_eq!(Hub::participants(&clients, target.id).len(), 2);
        }
        hub.disconnect(replacement);
        assert_eq!(
            Hub::participants(&hub.clients.lock().unwrap(), target.id).len(),
            1
        );
    }

    fn recipients(events: &mut broadcast::Receiver<Event>) -> Vec<Uuid> {
        let mut found = events.try_recv().expect("an event").recipients;
        found.sort();
        found
    }

    #[test]
    fn typing_reaches_others_and_is_throttled_per_user_and_channel() {
        let hub = Hub::new();
        let mut events = hub.events.subscribe();
        let server = Uuid::new_v4();
        let (me, other) = (Uuid::new_v4(), Uuid::new_v4());
        let desktop = client(&hub, me);
        let laptop = client(&hub, me);
        let watcher = client(&hub, other);
        let elsewhere = client(&hub, Uuid::new_v4());
        hub.watch(desktop, Some(server));
        hub.watch(laptop, Some(server));
        hub.watch(watcher, Some(server));
        hub.watch(elsewhere, Some(Uuid::new_v4()));
        while events.try_recv().is_ok() {}

        let channel = Uuid::new_v4();
        assert!(hub.typing(desktop, channel, Scope::Server(server)));
        // Neither of the typist's own connections hears it; other servers neither.
        assert_eq!(recipients(&mut events), vec![watcher]);
        // Another device of the same person is throttled too.
        assert!(!hub.typing(laptop, channel, Scope::Server(server)));
        assert!(events.try_recv().is_err());
        // Throttling is per channel.
        assert!(hub.typing(desktop, Uuid::new_v4(), Scope::Server(server)));
        let _ = events.try_recv();

        // A conversation reaches only the other person, wherever they are.
        let dm = Uuid::new_v4();
        assert!(hub.typing(desktop, dm, Scope::Direct(other)));
        assert_eq!(recipients(&mut events), vec![watcher]);
    }

    #[test]
    fn presence_follows_connections_and_the_chosen_status() {
        let hub = Hub::new();
        let user = Uuid::new_v4();
        assert_eq!(hub.presence(user), Status::Offline);
        let desktop = client(&hub, user);
        assert_eq!(hub.presence(user), Status::Online);
        assert!(hub.set_status(user, Status::Offline).is_err());
        assert_eq!(hub.set_status(user, Status::Dnd).ok(), Some(true));
        assert_eq!(hub.set_status(user, Status::Dnd).ok(), Some(false));
        let laptop = client(&hub, user);
        assert_eq!(
            hub.presences(&std::collections::HashSet::from([user])),
            HashMap::from([(user, Status::Dnd)])
        );
        hub.disconnect(desktop);
        assert_eq!(hub.presence(user), Status::Dnd);
        hub.disconnect(laptop);
        assert_eq!(hub.presence(user), Status::Offline);
        // The chosen status returns with the next connection.
        client(&hub, user);
        assert_eq!(hub.presence(user), Status::Dnd);
        assert_eq!(hub.set_status(user, Status::Online).ok(), Some(true));
        assert_eq!(hub.presence(user), Status::Online);
    }

    #[test]
    fn only_new_arrivals_count_as_joins() {
        let hub = Hub::new();
        let server = Uuid::new_v4();
        let first_room = room(server);
        let second_room = room(server);
        let user = Uuid::new_v4();
        let desktop = client(&hub, user);
        assert_eq!(
            hub.join(desktop, first_room.clone(), false, false, false)
                .ok(),
            Some(true)
        );
        // Same account, same room, another connection: not someone new.
        let laptop = client(&hub, user);
        assert_eq!(
            hub.join(laptop, first_room, false, false, false).ok(),
            Some(false)
        );
        // Moving to another room is an arrival there.
        assert_eq!(
            hub.join(laptop, second_room, false, false, false).ok(),
            Some(true)
        );
    }

    #[test]
    fn moderation_silence_outlasts_voice_state_and_take_out_reaches_only_the_room() {
        let hub = Hub {
            capacity: 2,
            ..Hub::new()
        };
        let mut events = hub.events.subscribe();
        let server = Uuid::new_v4();
        let room_a = room(server);
        let room_b = room(server);
        let (alvo, mod_user) = (Uuid::new_v4(), Uuid::new_v4());
        let target = client(&hub, alvo);
        let moderator = client(&hub, mod_user);
        let by = hub.clients.lock().unwrap()[&moderator].user.clone();
        assert!(hub
            .join(target, room_a.clone(), false, false, false)
            .is_ok());
        let muted = |hub: &Hub| {
            let clients = hub.clients.lock().unwrap();
            let entry = Hub::participants(&clients, room_a.id)[0].clone();
            (entry["muted"].clone(), entry["serverMuted"].clone())
        };
        hub.set_server_muted(server, alvo, true);
        assert_eq!(muted(&hub), (json!(true), json!(true)));
        // The person's own switch can't turn the microphone back on.
        hub.update(target, Controls::default());
        assert_eq!(muted(&hub), (json!(true), json!(true)));
        hub.set_server_muted(server, alvo, false);
        assert_eq!(muted(&hub), (json!(false), json!(false)));
        // Another server's silence changes nothing here.
        hub.set_server_muted(Uuid::new_v4(), alvo, true);
        assert_eq!(muted(&hub), (json!(false), json!(false)));

        assert!(hub.user_in_room(alvo, room_a.id) && !hub.user_in_room(alvo, room_b.id));
        // Not in that room: nothing happens.
        assert_eq!(hub.take_out(alvo, room_b.id, &by, None).ok(), Some(false));
        // A full destination keeps the person where they are.
        let others: Vec<_> = (0..2).map(|_| client(&hub, Uuid::new_v4())).collect();
        for other in &others {
            assert!(hub
                .join(*other, room_b.clone(), false, false, false)
                .is_ok());
        }
        assert!(hub
            .take_out(alvo, room_a.id, &by, Some(room_b.clone()))
            .is_err());
        assert!(hub.user_in_room(alvo, room_a.id));
        hub.leave(others[0]);
        while events.try_recv().is_ok() {}
        assert_eq!(
            hub.take_out(alvo, room_a.id, &by, Some(room_b.clone()))
                .ok(),
            Some(true)
        );
        assert!(!hub.user_in_room(alvo, room_a.id));
        let left = events.try_recv().unwrap();
        assert_eq!(left.recipients, vec![target]);
        assert_eq!(left.payload["reason"], "moved");
        assert_eq!(left.payload["to"]["id"], json!(room_b.id));
        assert_eq!(left.payload["by"]["id"], json!(mod_user));
    }

    #[test]
    fn signals_cannot_cross_rooms_and_revocation_removes_presence() {
        let hub = Hub::new();
        let a = client(&hub, Uuid::new_v4());
        let b = client(&hub, Uuid::new_v4());
        let room_a = room(Uuid::new_v4());
        let room_b = room(Uuid::new_v4());
        assert!(hub.join(a, room_a.clone(), false, false, false).is_ok());
        assert!(hub.join(b, room_b, false, false, false).is_ok());
        assert!(hub.signal(a, b, json!({})).is_err());
        assert!(hub.join(b, room_a.clone(), false, false, false).is_ok());
        assert!(hub.signal(a, b, json!({})).is_ok());
        hub.revoke(&b.to_string());
        assert!(hub.signal(a, b, json!({})).is_err());
        assert_eq!(
            Hub::participants(&hub.clients.lock().unwrap(), room_a.id).len(),
            1
        );
    }

    /// Events of one type in what was emitted so far, with their recipients.
    fn emitted(events: &mut broadcast::Receiver<Event>, kind: &str) -> Vec<(Vec<Uuid>, Value)> {
        let mut found = Vec::new();
        while let Ok(event) = events.try_recv() {
            if event.payload["type"] == kind {
                let mut recipients = event.recipients;
                recipients.sort();
                found.push((recipients, event.payload));
            }
        }
        found
    }

    fn sorted(mut ids: Vec<Uuid>) -> Vec<Uuid> {
        ids.sort();
        ids
    }

    fn person(id: Uuid) -> UserView {
        UserView {
            id,
            name: "Pessoa".into(),
            ..Default::default()
        }
    }

    #[test]
    fn rings_reach_the_person_and_end_when_they_join() {
        let hub = Hub::new();
        let server = Uuid::new_v4();
        let call = room(server);
        let (ana, bia) = (Uuid::new_v4(), Uuid::new_v4());
        let caller = client(&hub, ana);
        let (phone, desktop) = (client(&hub, bia), client(&hub, bia));
        let place = (call.id, "voz");
        let home = (server, "Servidor");

        // Only from inside the room.
        assert!(hub.ring(caller, person(bia), place, home).is_err());
        hub.join(caller, call.clone(), false, false, false).unwrap();
        let mut events = hub.events.subscribe();
        hub.ring(caller, person(bia), place, home).unwrap();
        let rang = emitted(&mut events, "voice.ring");
        assert_eq!(rang.len(), 1);
        assert_eq!(rang[0].0, sorted(vec![phone, desktop]));
        assert_eq!(rang[0].1["caller"]["id"], ana.to_string());
        assert_eq!(rang[0].1["channelId"], call.id.to_string());

        // Calling again right away is throttled.
        assert_eq!(
            hub.ring(caller, person(bia), place, home).unwrap_err().0,
            StatusCode::TOO_MANY_REQUESTS
        );
        assert!(hub.ring(caller, person(ana), place, home).is_err());

        // Joining from one device answers the call on all of them.
        hub.join(desktop, call, false, false, false).unwrap();
        let ended = emitted(&mut events, "voice.ring.ended");
        assert_eq!(ended.len(), 1);
        assert_eq!(ended[0].0, sorted(vec![caller, phone, desktop]));
        assert_eq!(ended[0].1["reason"], "accepted");
        assert!(hub.rings.lock().unwrap().is_empty());
    }

    #[test]
    fn rings_stop_when_declined_ignored_or_the_caller_leaves() {
        let hub = Hub::new();
        let server = Uuid::new_v4();
        let call = room(server);
        let (ana, bia, caio, duda) = (
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
            Uuid::new_v4(),
        );
        let caller = client(&hub, ana);
        let bia_ws = client(&hub, bia);
        client(&hub, caio);
        client(&hub, duda);
        let place = (call.id, "voz");
        let home = (server, "Servidor");
        hub.join(caller, call.clone(), false, false, false).unwrap();
        // Nobody to ring without a connection.
        assert!(hub
            .ring(caller, person(Uuid::new_v4()), place, home)
            .is_err());
        hub.ring(caller, person(bia), place, home).unwrap();
        let caio_started = hub.ring(caller, person(caio), place, home).unwrap();
        hub.ring(caller, person(duda), place, home).unwrap();
        let mut events = hub.events.subscribe();

        // Only the called person can decline, and only their own call.
        hub.decline(caller, ana);
        hub.decline(bia_ws, Uuid::new_v4());
        assert!(emitted(&mut events, "voice.ring.ended").is_empty());
        hub.decline(bia_ws, ana);
        assert_eq!(
            emitted(&mut events, "voice.ring.ended")[0].1["reason"],
            "declined"
        );

        // A stale timeout leaves a newer call alone.
        hub.end_ring(
            ana,
            caio,
            Some(caio_started + std::time::Duration::from_millis(1)),
            RingEnd::Timeout,
        );
        assert!(emitted(&mut events, "voice.ring.ended").is_empty());
        hub.end_ring(ana, caio, Some(caio_started), RingEnd::Timeout);
        assert_eq!(
            emitted(&mut events, "voice.ring.ended")[0].1["reason"],
            "timeout"
        );

        // The caller hanging up stops the rest.
        hub.leave(caller);
        let ended = emitted(&mut events, "voice.ring.ended");
        assert_eq!(ended.len(), 1);
        assert_eq!(ended[0].1["user"]["id"], duda.to_string());
        assert_eq!(ended[0].1["reason"], "cancelled");
        assert!(hub.rings.lock().unwrap().is_empty());
    }

    #[test]
    fn a_caller_rings_a_few_people_at_once() {
        let hub = Hub::new();
        let server = Uuid::new_v4();
        let call = room(server);
        let caller = client(&hub, Uuid::new_v4());
        hub.join(caller, call.clone(), false, false, false).unwrap();
        for _ in 0..MAX_RINGS_PER_CALLER {
            let other = Uuid::new_v4();
            client(&hub, other);
            hub.ring(caller, person(other), (call.id, "voz"), (server, "S"))
                .unwrap();
        }
        let other = Uuid::new_v4();
        client(&hub, other);
        assert_eq!(
            hub.ring(caller, person(other), (call.id, "voz"), (server, "S"))
                .unwrap_err()
                .0,
            StatusCode::TOO_MANY_REQUESTS
        );
    }

    fn sharing(hub: &Hub, id: Uuid) {
        hub.update(
            id,
            Controls {
                screen: true,
                ..Controls::default()
            },
        );
    }

    #[test]
    fn pointing_and_drawing_reach_only_the_room_and_follow_the_sharers_policy() {
        let hub = Hub::new();
        let server = Uuid::new_v4();
        let voice_room = room(server);
        let (owner, guest, other) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let sharer = client(&hub, owner);
        let viewer = client(&hub, guest);
        let third = client(&hub, other);
        let outsider = client(&hub, Uuid::new_v4());
        for id in [sharer, viewer, third] {
            hub.join(id, voice_room.clone(), false, false, false)
                .unwrap();
        }
        hub.join(outsider, room(server), false, false, false)
            .unwrap();

        // Nothing to point at before the screen is shared.
        assert!(hub.point(viewer, sharer, Some([10, 10])).is_err());
        sharing(&hub, sharer);
        let mut events = hub.events.subscribe();

        hub.point(viewer, sharer, Some([5_000, 2_500])).unwrap();
        let pointed = emitted(&mut events, "screen.point");
        assert_eq!(pointed.len(), 1);
        assert_eq!(pointed[0].0, sorted(vec![sharer, third]));
        assert_eq!(pointed[0].1["at"], json!([5_000, 2_500]));
        assert_eq!(pointed[0].1["userId"], json!(guest));
        // Another room can't point or draw at it, nor anywhere off the screen.
        assert!(hub.point(outsider, sharer, Some([1, 1])).is_err());
        assert!(hub
            .point(viewer, sharer, Some([annotations::SCALE + 1, 0]))
            .is_err());
        assert!(hub
            .draw(outsider, sharer, 1, Tool::Pen, Color::Red, vec![[1, 1]])
            .is_err());

        // Anyone draws by default; strokes arrive in pieces.
        hub.draw(
            viewer,
            sharer,
            7,
            Tool::Pen,
            Color::Red,
            vec![[1, 1], [2, 2]],
        )
        .unwrap();
        hub.draw(viewer, sharer, 7, Tool::Pen, Color::Red, vec![[3, 3]])
            .unwrap();
        hub.draw(third, sharer, 7, Tool::Marker, Color::Lime, vec![[9, 9]])
            .unwrap();
        assert_eq!(hub.strokes_on(sharer), 2);
        let drawn = emitted(&mut events, "screen.draw");
        assert_eq!(drawn.len(), 3);
        assert_eq!(drawn[0].0, sorted(vec![sharer, third]));
        assert_eq!(drawn[0].1["stroke"]["userId"], json!(guest));
        assert!(hub
            .draw(viewer, sharer, 8, Tool::Pen, Color::Red, vec![])
            .is_err());
        assert!(hub
            .draw(
                viewer,
                sharer,
                8,
                Tool::Pen,
                Color::Red,
                vec![[0, 0]; annotations::MAX_BATCH + 1]
            )
            .is_err());

        // Whoever joins later sees the drawings.
        let late = client(&hub, Uuid::new_v4());
        hub.join(late, voice_room.clone(), false, false, false)
            .unwrap();
        let joined = emitted(&mut events, "voice.joined");
        assert_eq!(
            joined[0].1["boards"][sharer.to_string()]
                .as_array()
                .unwrap()
                .len(),
            2
        );

        // Only the sharer erases everyone's drawings; anyone erases their own.
        assert_eq!(
            hub.erase(viewer, sharer, None, true).unwrap_err().0,
            StatusCode::FORBIDDEN
        );
        hub.erase(viewer, sharer, Some(7), false).unwrap();
        assert_eq!(hub.strokes_on(sharer), 1);
        hub.erase(sharer, sharer, None, true).unwrap();
        assert_eq!(hub.strokes_on(sharer), 0);
        let erased = emitted(&mut events, "screen.erase");
        assert_eq!(erased.last().unwrap().1["userId"], Value::Null);

        // "Only me": nobody else draws, and the room learns it.
        hub.set_policy(sharer, DrawMode::OnlyMe, vec![]).unwrap();
        let participants = emitted(&mut events, "voice.participants");
        let me = participants[0].1["participants"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["peerId"] == json!(sharer))
            .unwrap()
            .clone();
        assert_eq!(me["draw"]["mode"], "onlyMe");
        assert_eq!(
            hub.draw(viewer, sharer, 9, Tool::Pen, Color::Blue, vec![[1, 1]])
                .unwrap_err()
                .0,
            StatusCode::FORBIDDEN
        );
        hub.draw(sharer, sharer, 1, Tool::Pen, Color::White, vec![[1, 1]])
            .unwrap();
        // Nothing to ask while drawing is closed to everyone.
        assert!(hub.ask_to_draw(viewer, sharer).is_err());

        // "Chosen": the picked people draw, the others may ask (now and then).
        hub.set_policy(sharer, DrawMode::Chosen, vec![other])
            .unwrap();
        hub.draw(third, sharer, 2, Tool::Pen, Color::Yellow, vec![[1, 1]])
            .unwrap();
        assert!(hub
            .draw(viewer, sharer, 3, Tool::Pen, Color::Yellow, vec![[1, 1]])
            .is_err());
        hub.ask_to_draw(viewer, sharer).unwrap();
        let asked = emitted(&mut events, "screen.asked");
        assert_eq!(asked[0].0, vec![sharer]);
        assert_eq!(asked[0].1["user"]["id"], json!(guest));
        assert_eq!(
            hub.ask_to_draw(viewer, sharer).unwrap_err().0,
            StatusCode::TOO_MANY_REQUESTS
        );
        // A policy is only set for one's own screen.
        assert!(hub.set_policy(viewer, DrawMode::OnlyMe, vec![]).is_err());
        assert!(hub
            .set_policy(
                sharer,
                DrawMode::Chosen,
                vec![Uuid::new_v4(); annotations::MAX_ALLOWED + 1]
            )
            .is_err());

        // Stopping the sharing drops the drawings and reopens drawing next time.
        hub.update(sharer, Controls::default());
        assert_eq!(hub.strokes_on(sharer), 0);
        sharing(&hub, sharer);
        hub.draw(viewer, sharer, 4, Tool::Pen, Color::Red, vec![[1, 1]])
            .unwrap();
        hub.leave(sharer);
        assert_eq!(hub.strokes_on(sharer), 0);
    }

    #[test]
    fn pointer_moves_beyond_the_budget_are_dropped() {
        let hub = Hub::new();
        let voice_room = room(Uuid::new_v4());
        let sharer = client(&hub, Uuid::new_v4());
        let viewer = client(&hub, Uuid::new_v4());
        for id in [sharer, viewer] {
            hub.join(id, voice_room.clone(), false, false, false)
                .unwrap();
        }
        sharing(&hub, sharer);
        let mut events = hub.events.subscribe();
        for _ in 0..40 {
            hub.point(viewer, sharer, Some([1, 1])).unwrap();
        }
        // Hiding the pointer always goes through.
        hub.point(viewer, sharer, None).unwrap();
        let pointed = emitted(&mut events, "screen.point");
        assert_eq!(pointed.len(), 26);
        assert_eq!(pointed.last().unwrap().1["at"], Value::Null);
        assert_eq!(
            hub.draw(viewer, sharer, 1, Tool::Pen, Color::Red, vec![[1, 1]])
                .unwrap_err()
                .0,
            StatusCode::TOO_MANY_REQUESTS
        );
    }
}
