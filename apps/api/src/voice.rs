//! Moderation in the voice rooms: silencing someone in the server's rooms,
//! moving them to another room and taking them out of the call.
//!
//! The silence is kept in `members.voice_muted` and enforced by the API: the
//! person's `voice.state` can't turn the microphone back on. Calls are
//! peer-to-peer, so the API never carries the audio itself; a modified app
//! could keep sending it, and the other participants' apps drop the voice of
//! whoever is marked `serverMuted` instead.

use super::*;
use crate::roles::{self, Permission};

fn not_in_room() -> ApiError {
    ApiError(
        StatusCode::NOT_FOUND,
        "Essa pessoa não está nesta sala de voz.".into(),
    )
}

/// The voice room, once the caller has `permission` in its server and
/// outranks the person they act on (never the owner, never themselves).
async fn moderated_room(
    state: &AppState,
    actor: &UserView,
    room: Uuid,
    target: Uuid,
    permission: Permission,
) -> ApiResult<channel::Model> {
    let room = channel::Entity::find_by_id(room)
        .one(&state.db)
        .await?
        .filter(|c| c.kind == "voice" && c.server_id.is_some())
        .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Sala de voz não encontrada.".into()))?;
    let (server, access) =
        roles::require(&state.db, server_of(&room)?, actor.id, permission).await?;
    if target == actor.id {
        return Err(ApiError::bad(
            "Use os controles da chamada para o seu próprio microfone.",
        ));
    }
    if target == server.owner_id || !roles::outranks(&state.db, &server, &access, target).await? {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Você só pode moderar pessoas com cargos abaixo do seu.".into(),
        ));
    }
    Ok(room)
}

/// Silences (`PUT`) someone in the server's voice rooms, or lets them speak
/// again (`DELETE`, also after they left the call).
pub(crate) async fn mute(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    method: axum::http::Method,
    Path((id, target)): Path<(Uuid, Uuid)>,
) -> ApiResult<StatusCode> {
    let room = moderated_room(&state, &user, id, target, Permission::MuteMembers).await?;
    let server = server_of(&room)?;
    let muted = method == axum::http::Method::PUT;
    if muted && !state.realtime.user_in_room(target, room.id) {
        return Err(not_in_room());
    }
    let updated = member::Entity::update_many()
        .col_expr(member::Column::VoiceMuted, muted.into())
        .filter(member::Column::ServerId.eq(server))
        .filter(member::Column::UserId.eq(target))
        .exec(&state.db)
        .await?
        .rows_affected;
    if updated == 0 {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "Pessoa não encontrada neste servidor.".into(),
        ));
    }
    state.realtime.set_server_muted(server, target, muted);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MoveInput {
    channel_id: Uuid,
}

/// Moves someone to another voice room of the same server: they leave this
/// one at once, and their app joins the other one, telling them who did it.
pub(crate) async fn move_member(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path((id, target)): Path<(Uuid, Uuid)>,
    Json(input): Json<MoveInput>,
) -> ApiResult<StatusCode> {
    let room = moderated_room(&state, &user, id, target, Permission::MoveMembers).await?;
    if input.channel_id == room.id {
        return Err(ApiError::bad("Essa pessoa já está nesta sala."));
    }
    // Rooms of other servers answer as if they did not exist.
    let to = channel::Entity::find_by_id(input.channel_id)
        .one(&state.db)
        .await?
        .filter(|c| c.kind == "voice" && c.server_id == room.server_id)
        .ok_or_else(|| ApiError::bad("Escolha uma sala de voz deste servidor."))?;
    // The person must be able to enter it on their own.
    require_channel(&state.db, to.id, target, "voice").await?;
    if !state.realtime.take_out(target, room.id, &user, Some(to))? {
        return Err(not_in_room());
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Takes someone out of the call, telling them who did it.
pub(crate) async fn disconnect(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path((id, target)): Path<(Uuid, Uuid)>,
) -> ApiResult<StatusCode> {
    let room = moderated_room(&state, &user, id, target, Permission::MoveMembers).await?;
    if !state.realtime.take_out(target, room.id, &user, None)? {
        return Err(not_in_room());
    }
    Ok(StatusCode::NO_CONTENT)
}
