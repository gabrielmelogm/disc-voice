//! The API plugins call with their installation token (`/plugin/v1`). Every
//! route requires the feature it needs and only reaches the installation's
//! server. The message logic is the same as people's (see [`crate::messages`]).

use super::{features::Feature, Installation};
use crate::messages::{self, Draft, History, MessageView, Page, Sender};
use crate::*;
use axum::extract::Query;

fn no_access() -> ApiError {
    ApiError(
        StatusCode::FORBIDDEN,
        "Este plugin não tem acesso a este canal.".into(),
    )
}

/// A channel with messages on the installation's server.
async fn channel_of(
    state: &AppState,
    installation: &Installation,
    id: Uuid,
) -> ApiResult<channel::Model> {
    let channel = channel::Entity::find_by_id(id)
        .one(&state.db)
        .await?
        .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Canal não encontrado.".into()))?;
    if channel.server_id != Some(installation.server) {
        return Err(no_access());
    }
    if !kind_allows(MESSAGES, &channel.kind) {
        return Err(ApiError::bad(
            "Este tipo de canal não suporta esta operação.",
        ));
    }
    Ok(channel)
}

/// `GET /plugin/v1/channels`: the server's channels.
pub(crate) async fn channels(
    State(state): State<AppState>,
    Extension(installation): Extension<Installation>,
) -> ApiResult<Json<Vec<ChannelView>>> {
    installation.require(Feature::ChannelsRead)?;
    let channels = channel::Entity::find()
        .filter(channel::Column::ServerId.eq(installation.server))
        .order_by_asc(channel::Column::CreatedAt)
        .order_by_asc(channel::Column::Id)
        .all(&state.db)
        .await?;
    let importing = discord::importing(&state.db, installation.server).await?;
    Ok(Json(
        channels
            .into_iter()
            .map(|c| ChannelView {
                read_only: importing.contains(&c.id),
                ..c.into()
            })
            .collect(),
    ))
}

/// `GET /plugin/v1/channels/{id}/messages`: history, like people read it.
pub(crate) async fn history(
    State(state): State<AppState>,
    Extension(installation): Extension<Installation>,
    Path(id): Path<Uuid>,
    Query(input): Query<History>,
) -> ApiResult<Json<Page>> {
    installation.require(Feature::MessagesRead)?;
    let channel = channel_of(&state, &installation, id).await?;
    Ok(Json(messages::history(&state, channel.id, input).await?))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct PluginMessage {
    /// Chosen by the plugin; sending again with it returns the same message.
    client_id: Uuid,
    content: String,
    /// Id of a message of the same channel that this one answers.
    #[serde(default)]
    reply_to: Option<String>,
}

/// `POST /plugin/v1/channels/{id}/messages`: a message with the plugin's
/// name and the "Plugin" badge.
pub(crate) async fn send(
    State(state): State<AppState>,
    Extension(installation): Extension<Installation>,
    Path(id): Path<Uuid>,
    Json(input): Json<PluginMessage>,
) -> ApiResult<Json<MessageView>> {
    installation.require(Feature::MessagesSend)?;
    let channel = channel_of(&state, &installation, id).await?;
    messages::reject_importing(&state, &channel).await?;
    let draft = Draft {
        client_id: input.client_id,
        content: input.content,
        attachments: Vec::new(),
        reply_to: input.reply_to,
    };
    let view = messages::post(&state, &channel, Sender::Plugin(installation.plugin), draft).await?;
    Ok(Json(view))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PluginEdit {
    content: String,
}

/// `PATCH /plugin/v1/channels/{id}/messages/{message}`: only its own.
pub(crate) async fn edit(
    State(state): State<AppState>,
    Extension(installation): Extension<Installation>,
    Path((id, message)): Path<(Uuid, i64)>,
    Json(input): Json<PluginEdit>,
) -> ApiResult<Json<MessageView>> {
    installation.require(Feature::MessagesSend)?;
    let channel = channel_of(&state, &installation, id).await?;
    let message = messages::in_channel(&state.db, channel.id, message).await?;
    let sender = Sender::Plugin(installation.plugin);
    if message.plugin_id != Some(installation.plugin) {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "O plugin só pode alterar as próprias mensagens.".into(),
        ));
    }
    let view = messages::change(&state, &channel, message, sender, &input.content).await?;
    Ok(Json(view))
}

/// `DELETE /plugin/v1/channels/{id}/messages/{message}`: its own with
/// `messages.send`; anyone's with `messages.manage`.
pub(crate) async fn remove(
    State(state): State<AppState>,
    Extension(installation): Extension<Installation>,
    Path((id, message)): Path<(Uuid, i64)>,
) -> ApiResult<StatusCode> {
    if !installation.features.contains(&Feature::MessagesManage) {
        installation.require(Feature::MessagesSend)?;
    }
    let channel = channel_of(&state, &installation, id).await?;
    let message = messages::in_channel(&state.db, channel.id, message).await?;
    installation.require(if message.plugin_id == Some(installation.plugin) {
        Feature::MessagesSend
    } else {
        Feature::MessagesManage
    })?;
    messages::delete(&state, &channel, message).await?;
    Ok(StatusCode::NO_CONTENT)
}
