//! Pointing and drawing on a shared screen (issue #36).
//!
//! Everyone in the room may point at a screen they receive: their cursor
//! shows up for the others. Drawing follows the policy of the person sharing
//! it ([`DrawPolicy`], sent with the participants), who may also erase every
//! drawing. The strokes live here, in memory, while the screen is shared, so
//! whoever joins the room later sees them; they end with the sharing.
//!
//! Coordinates are integers from 0 to [`SCALE`] across the screen's width
//! and height, whatever its size in each app.

use super::*;

/// Coordinates go from 0 to this, left to right and top to bottom.
pub(crate) const SCALE: u16 = 10_000;
/// Strokes a screen may hold at once.
pub(crate) const MAX_STROKES: usize = 300;
/// Points in one stroke.
pub(crate) const MAX_STROKE_POINTS: usize = 2_000;
/// Points across every stroke of a screen.
pub(crate) const MAX_BOARD_POINTS: usize = 40_000;
/// Points in one `screen.draw`: apps send a stroke in pieces as it is drawn.
pub(crate) const MAX_BATCH: usize = 64;
/// People a sharer may pick to draw.
pub(crate) const MAX_ALLOWED: usize = 32;
/// Pointer moves, stroke pieces, erases and permission changes relayed per
/// connection each second; the apps send at most about 15. Pointer moves
/// beyond it are dropped, the rest refused.
const BUDGET: u32 = 25;
/// Someone may ask the same screen to draw again only after this.
const ASK_INTERVAL: std::time::Duration = std::time::Duration::from_secs(15);

/// Who may draw on someone's screen.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum DrawMode {
    /// Anyone in the room.
    #[default]
    Everyone,
    /// The people the sharer picked; the others may ask.
    Chosen,
    /// Nobody but the sharer.
    OnlyMe,
}

/// The sharer's choice of who draws on their screen.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) struct DrawPolicy {
    pub mode: DrawMode,
    /// Accounts picked in [`DrawMode::Chosen`].
    pub allowed: Vec<Uuid>,
}

impl DrawPolicy {
    /// Whether `user` may draw on a screen `sharer` shares.
    pub(crate) fn allows(&self, sharer: Uuid, user: Uuid) -> bool {
        user == sharer
            || match self.mode {
                DrawMode::Everyone => true,
                DrawMode::Chosen => self.allowed.contains(&user),
                DrawMode::OnlyMe => false,
            }
    }

    pub(crate) fn view(&self) -> Value {
        json!({ "mode": self.mode, "allowed": self.allowed })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Tool {
    Pen,
    /// Wide and translucent.
    Marker,
}

/// The palette of the drawing toolbar.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Color {
    Red,
    Lime,
    Blue,
    Yellow,
    White,
}

pub(crate) type Point = [u16; 2];

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Stroke {
    id: u32,
    user_id: Uuid,
    tool: Tool,
    color: Color,
    points: Vec<Point>,
}

/// The drawings on one shared screen.
#[derive(Default)]
pub(crate) struct Board {
    strokes: Vec<Stroke>,
    /// Points across `strokes`.
    points: usize,
}

impl Board {
    fn remove(&mut self, keep: impl Fn(&Stroke) -> bool) {
        self.strokes.retain(keep);
        self.points = self.strokes.iter().map(|s| s.points.len()).sum();
    }
}

/// What a connection pointing or drawing on `screen` needs to know of it.
struct Target {
    channel: Uuid,
    /// The account sharing the screen.
    sharer: Uuid,
    policy: DrawPolicy,
    /// Who else is in the room, to relay to.
    others: Vec<Uuid>,
}

fn valid(points: &[Point]) -> bool {
    points.iter().all(|[x, y]| *x <= SCALE && *y <= SCALE)
}

impl Hub {
    /// Checks that connection `id` is in the room where `screen` (a
    /// connection) shares its screen.
    fn target(clients: &HashMap<Uuid, Client>, id: Uuid, screen: Uuid) -> ApiResult<Target> {
        let mine = clients.get(&id).and_then(|c| c.voice.as_ref());
        let sharer = clients
            .get(&screen)
            .and_then(|c| Some((c, c.voice.as_ref()?)));
        match (mine, sharer) {
            (Some(mine), Some((client, theirs)))
                if mine.channel == theirs.channel && theirs.screen =>
            {
                Ok(Target {
                    channel: theirs.channel,
                    sharer: client.user.id,
                    policy: theirs.draw.clone(),
                    others: clients
                        .iter()
                        .filter(|(other, c)| {
                            **other != id
                                && c.voice
                                    .as_ref()
                                    .is_some_and(|v| v.channel == theirs.channel)
                        })
                        .map(|(other, _)| *other)
                        .collect(),
                })
            }
            _ => Err(ApiError::bad(
                "Essa tela não está sendo compartilhada na sua sala.",
            )),
        }
    }

    /// Spends one of the connection's pointer and drawing events this second.
    fn spend(&self, id: Uuid) -> bool {
        let now = Instant::now();
        let mut budgets = self.budgets.lock().unwrap();
        let (since, used) = budgets.entry(id).or_insert((now, 0));
        if now.duration_since(*since) >= std::time::Duration::from_secs(1) {
            *since = now;
            *used = 0;
        }
        *used += 1;
        *used <= BUDGET
    }

    /// Like [`Self::spend`], refusing the event once the second's budget is gone.
    fn throttle(&self, id: Uuid) -> ApiResult<()> {
        if self.spend(id) {
            return Ok(());
        }
        Err(ApiError(
            StatusCode::TOO_MANY_REQUESTS,
            "Rápido demais. Tente de novo em instantes.".into(),
        ))
    }

    /// Moves (or hides, with `None`) this connection's pointer on `screen`.
    pub(super) fn point(&self, id: Uuid, screen: Uuid, at: Option<Point>) -> ApiResult<()> {
        if at.is_some_and(|at| !valid(&[at])) {
            return Err(ApiError::bad("Posição fora da tela."));
        }
        let clients = self.clients.lock().unwrap();
        let target = Self::target(&clients, id, screen)?;
        // Hiding always goes through, so no pointer is left behind.
        if at.is_some() && !self.spend(id) {
            return Ok(());
        }
        let user = clients[&id].user.id;
        self.emit(
            target.others,
            json!({
                "type": "screen.point", "channelId": target.channel, "screenId": screen,
                "peerId": id, "userId": user, "at": at
            }),
            false,
        );
        Ok(())
    }

    /// Starts stroke `stroke` of this connection's account on `screen`, or
    /// adds `points` to it.
    pub(super) fn draw(
        &self,
        id: Uuid,
        screen: Uuid,
        stroke: u32,
        tool: Tool,
        color: Color,
        points: Vec<Point>,
    ) -> ApiResult<()> {
        if points.is_empty() || points.len() > MAX_BATCH || !valid(&points) {
            return Err(ApiError::bad("Traço inválido."));
        }
        let clients = self.clients.lock().unwrap();
        let target = Self::target(&clients, id, screen)?;
        let user = clients[&id].user.id;
        if !target.policy.allows(target.sharer, user) {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Quem compartilha não liberou o desenho para você.".into(),
            ));
        }
        self.throttle(id)?;
        let mut boards = self.boards.lock().unwrap();
        let board = boards.entry(screen).or_default();
        if board.points + points.len() > MAX_BOARD_POINTS {
            return Err(ApiError::bad(
                "Esta tela já tem desenhos demais. Apague alguns para continuar.",
            ));
        }
        match board
            .strokes
            .iter_mut()
            .find(|s| s.id == stroke && s.user_id == user)
        {
            Some(existing) => {
                if existing.points.len() + points.len() > MAX_STROKE_POINTS {
                    return Err(ApiError::bad("Traço longo demais."));
                }
                existing.points.extend_from_slice(&points);
            }
            None => {
                if board.strokes.len() >= MAX_STROKES {
                    return Err(ApiError::bad(
                        "Esta tela já tem desenhos demais. Apague alguns para continuar.",
                    ));
                }
                board.strokes.push(Stroke {
                    id: stroke,
                    user_id: user,
                    tool,
                    color,
                    points: points.clone(),
                });
            }
        }
        board.points += points.len();
        drop(boards);
        self.emit(
            target.others,
            json!({
                "type": "screen.draw", "channelId": target.channel, "screenId": screen,
                "stroke": { "id": stroke, "userId": user, "tool": tool, "color": color },
                "points": points
            }),
            false,
        );
        Ok(())
    }

    /// Erases on `screen`: one stroke of the caller's account, every stroke
    /// of it, or (`all`, for the sharer only) everyone's.
    pub(super) fn erase(
        &self,
        id: Uuid,
        screen: Uuid,
        stroke: Option<u32>,
        all: bool,
    ) -> ApiResult<()> {
        let clients = self.clients.lock().unwrap();
        let target = Self::target(&clients, id, screen)?;
        let user = clients[&id].user.id;
        if all && user != target.sharer {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Só quem compartilha a tela pode apagar os desenhos de todos.".into(),
            ));
        }
        self.throttle(id)?;
        if let Some(board) = self.boards.lock().unwrap().get_mut(&screen) {
            match (all, stroke) {
                (true, _) => board.remove(|_| false),
                (false, Some(stroke)) => board.remove(|s| !(s.id == stroke && s.user_id == user)),
                (false, None) => board.remove(|s| s.user_id != user),
            }
        }
        self.emit(
            target.others,
            json!({
                "type": "screen.erase", "channelId": target.channel, "screenId": screen,
                "userId": if all { None } else { Some(user) },
                "stroke": if all { None } else { stroke }
            }),
            false,
        );
        Ok(())
    }

    /// The sharer on connection `id` chooses who may draw on their screen;
    /// everyone in the room learns it with the participants.
    pub(super) fn set_policy(&self, id: Uuid, mode: DrawMode, allowed: Vec<Uuid>) -> ApiResult<()> {
        if allowed.len() > MAX_ALLOWED {
            return Err(ApiError::bad(
                "Pessoas demais na lista de quem pode desenhar.",
            ));
        }
        let mut clients = self.clients.lock().unwrap();
        let client = clients.get_mut(&id).ok_or_else(ApiError::unauthorized)?;
        let user = client.user.id;
        let Some(voice) = client.voice.as_mut().filter(|v| v.screen) else {
            return Err(ApiError::bad(
                "Compartilhe a tela para escolher quem pode desenhar.",
            ));
        };
        let mut allowed: Vec<Uuid> = allowed.into_iter().filter(|u| *u != user).collect();
        allowed.sort();
        allowed.dedup();
        let policy = DrawPolicy { mode, allowed };
        if voice.draw == policy {
            return Ok(());
        }
        // Each change reaches everyone with the server open.
        self.throttle(id)?;
        voice.draw = policy;
        let voice = voice.clone();
        self.changed(&clients, &voice);
        Ok(())
    }

    /// Asks the person sharing `screen` to let this connection's account draw.
    pub(super) fn ask_to_draw(&self, id: Uuid, screen: Uuid) -> ApiResult<()> {
        let clients = self.clients.lock().unwrap();
        let target = Self::target(&clients, id, screen)?;
        let user = &clients[&id].user;
        if target.policy.mode != DrawMode::Chosen || target.policy.allows(target.sharer, user.id) {
            return Err(ApiError::bad("Não há o que pedir para esta tela."));
        }
        let now = Instant::now();
        {
            let mut asks = self.asks.lock().unwrap();
            if asks
                .get(&(user.id, screen))
                .is_some_and(|last| now.duration_since(*last) < ASK_INTERVAL)
            {
                return Err(ApiError(
                    StatusCode::TOO_MANY_REQUESTS,
                    "Você pediu agora há pouco. Aguarde a resposta.".into(),
                ));
            }
            if asks.len() > 1024 {
                asks.retain(|_, last| now.duration_since(*last) < ASK_INTERVAL);
            }
            asks.insert((user.id, screen), now);
        }
        self.direct(
            screen,
            json!({ "type": "screen.asked", "channelId": target.channel, "screenId": screen, "user": user }),
        );
        Ok(())
    }

    /// The drawings on each screen shared in `channel`, by the sharer's connection.
    pub(super) fn boards_in(&self, clients: &HashMap<Uuid, Client>, channel: Uuid) -> Value {
        let boards = self.boards.lock().unwrap();
        let map: serde_json::Map<String, Value> = boards
            .iter()
            .filter(|(screen, board)| {
                !board.strokes.is_empty()
                    && clients
                        .get(screen)
                        .and_then(|c| c.voice.as_ref())
                        .is_some_and(|v| v.channel == channel && v.screen)
            })
            .map(|(screen, board)| (screen.to_string(), json!(board.strokes)))
            .collect();
        Value::Object(map)
    }

    /// Drops the drawings of screens no longer shared (the sharing ended,
    /// the person left or disconnected).
    pub(super) fn prune_boards(&self, clients: &HashMap<Uuid, Client>) {
        self.boards.lock().unwrap().retain(|screen, _| {
            clients
                .get(screen)
                .and_then(|c| c.voice.as_ref())
                .is_some_and(|v| v.screen)
        });
    }

    #[cfg(test)]
    pub(super) fn strokes_on(&self, screen: Uuid) -> usize {
        self.boards
            .lock()
            .unwrap()
            .get(&screen)
            .map_or(0, |b| b.strokes.len())
    }
}
