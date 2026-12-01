//! Editing and deleting a server, and banning people from it.

use super::*;
use crate::entities::ban;
use crate::roles::Permission;
use std::collections::HashSet;

/// Every field is optional: only the ones sent change.
#[derive(Deserialize)]
pub(crate) struct ServerInput {
    name: Option<String>,
    description: Option<String>,
    /// Id of an image sent with `POST /files` as the icon, or null to remove it.
    #[serde(default, deserialize_with = "crate::profile::present")]
    icon: Option<Option<Uuid>>,
}

/// The user's image that becomes the icon. It leaves their gallery and space,
/// so deleting it there can't break the icon.
pub(crate) async fn icon_file(
    tx: &sea_orm::DatabaseTransaction,
    owner: Uuid,
    id: Uuid,
) -> ApiResult<crate::entities::file::Model> {
    use crate::entities::file;
    let file = file::Entity::find_by_id(id)
        .filter(file::Column::OwnerId.eq(owner))
        .one(tx)
        .await?
        .ok_or_else(|| ApiError::bad("O ícone não existe mais. Envie-o de novo."))?;
    if !files::is_image(&file.content_type) {
        return Err(ApiError::bad(
            "O ícone deve ser uma imagem (PNG, JPG, GIF ou WebP).",
        ));
    }
    let mut active: file::ActiveModel = file.clone().into();
    active.owner_id = Set(None);
    active.update(tx).await?;
    Ok(file)
}

fn description(value: &str) -> ApiResult<String> {
    let value = value.trim().replace("\r\n", "\n");
    if value.chars().count() > 300 || value.chars().any(|c| c.is_control() && c != '\n') {
        return Err(ApiError::bad("A descrição deve ter até 300 caracteres."));
    }
    Ok(value)
}

pub(crate) async fn member_ids(db: &DatabaseConnection, server: Uuid) -> ApiResult<HashSet<Uuid>> {
    Ok(member::Entity::find()
        .filter(member::Column::ServerId.eq(server))
        .all(db)
        .await?
        .into_iter()
        .map(|m| m.user_id)
        .collect())
}

/// Changes the server's name, description or icon; every member sees it.
pub(crate) async fn update(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
    Json(input): Json<ServerInput>,
) -> ApiResult<Json<ServerView>> {
    let (server, _) = roles::require(&state.db, id, user.id, Permission::ManageServer).await?;
    let mut active: server::ActiveModel = server.clone().into();
    if let Some(name) = input.name {
        active.name = Set(server_name(&name)?);
    }
    if let Some(value) = input.description {
        active.description = Set(description(&value)?);
    }
    let tx = state.db.begin().await?;
    let mut replaced = None;
    if let Some(icon) = input.icon {
        let url = match icon {
            Some(file) => {
                let file = icon_file(&tx, user.id, file).await?;
                Some(files::url(file.id, &file.name))
            }
            None => None,
        };
        if url != server.icon_url {
            replaced = server.icon_url.as_deref().and_then(files::stored_id);
            active.icon_url = Set(url);
        }
    }
    let view = ServerView::from(active.update(&tx).await?);
    tx.commit().await?;
    if let Some(old) = replaced {
        files::discard(&state, old).await;
    }
    state.realtime.publish_users(
        &member_ids(&state.db, id).await?,
        serde_json::json!({ "type": "server.updated", "server": view }),
    );
    Ok(Json(view))
}

/// The owner deletes the server with everything in it. It disappears for every
/// member, and its voice rooms end.
pub(crate) async fn remove(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    require_member(&state.db, id, user.id).await?;
    let server = roles::find_server(&state.db, id).await?;
    if server.owner_id != user.id {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Somente o dono pode excluir o servidor.".into(),
        ));
    }
    let members = member_ids(&state.db, id).await?;
    // Channels, messages, members, roles, bans, invites and Discord links go
    // with it (ON DELETE CASCADE).
    server::Entity::delete_by_id(id).exec(&state.db).await?;
    state.realtime.publish_users(
        &members,
        serde_json::json!({ "type": "server.deleted", "serverId": id, "serverName": server.name }),
    );
    state.realtime.remove_from_server(id, None);
    if let Some(icon) = server.icon_url.as_deref().and_then(files::stored_id) {
        files::discard(&state, icon).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BanView {
    user: UserView,
    reason: String,
    created_at: chrono::DateTime<Utc>,
}

pub(crate) async fn bans(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<BanView>>> {
    roles::require(&state.db, id, user.id, Permission::BanMembers).await?;
    let bans = ban::Entity::find()
        .filter(ban::Column::ServerId.eq(id))
        .order_by_desc(ban::Column::CreatedAt)
        .all(&state.db)
        .await?;
    let users: std::collections::HashMap<Uuid, user::Model> = user::Entity::find()
        .filter(user::Column::Id.is_in(bans.iter().map(|b| b.user_id)))
        .all(&state.db)
        .await?
        .into_iter()
        .map(|u| (u.id, u))
        .collect();
    Ok(Json(
        bans.into_iter()
            .filter_map(|b| {
                Some(BanView {
                    user: users.get(&b.user_id)?.clone().into(),
                    reason: b.reason,
                    created_at: b.created_at,
                })
            })
            .collect(),
    ))
}

#[derive(Default, Deserialize)]
pub(crate) struct BanInput {
    #[serde(default)]
    reason: String,
}

/// Bans someone: they leave the server at once and can't come back through
/// the invite until unbanned.
pub(crate) async fn ban(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path((id, target)): Path<(Uuid, Uuid)>,
    input: Option<Json<BanInput>>,
) -> ApiResult<StatusCode> {
    let (server, access) = roles::require(&state.db, id, user.id, Permission::BanMembers).await?;
    let reason = input.map(|Json(i)| i.reason).unwrap_or_default();
    let reason = reason.split_whitespace().collect::<Vec<_>>().join(" ");
    if reason.chars().count() > 512 {
        return Err(ApiError::bad("O motivo deve ter até 512 caracteres."));
    }
    if target == user.id {
        return Err(ApiError::bad("Você não pode banir a si mesmo."));
    }
    if target == server.owner_id {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "O dono do servidor não pode ser banido.".into(),
        ));
    }
    if user::Entity::find_by_id(target)
        .one(&state.db)
        .await?
        .is_none()
    {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "Pessoa não encontrada.".into(),
        ));
    }
    if !roles::outranks(&state.db, &server, &access, target).await? {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Você só pode banir pessoas com cargos abaixo do seu.".into(),
        ));
    }
    let tx = state.db.begin().await?;
    ban::Entity::insert(ban::ActiveModel {
        server_id: Set(id),
        user_id: Set(target),
        banned_by: Set(Some(user.id)),
        reason: Set(reason),
        created_at: Set(Utc::now()),
    })
    .on_conflict(
        OnConflict::columns([ban::Column::ServerId, ban::Column::UserId])
            .update_columns([ban::Column::BannedBy, ban::Column::Reason])
            .to_owned(),
    )
    .exec_without_returning(&tx)
    .await?;
    let removed = member::Entity::delete_by_id((id, target))
        .exec(&tx)
        .await?
        .rows_affected;
    tx.commit().await?;
    if removed > 0 {
        state.realtime.publish_server(
            id,
            serde_json::json!({ "type": "member.left", "serverId": id, "userId": target }),
        );
        state.realtime.publish_users(
            &HashSet::from([target]),
            serde_json::json!({ "type": "server.banned", "serverId": id, "serverName": server.name }),
        );
        state.realtime.remove_from_server(id, Some(target));
    }
    Ok(StatusCode::NO_CONTENT)
}

pub(crate) async fn unban(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path((id, target)): Path<(Uuid, Uuid)>,
) -> ApiResult<StatusCode> {
    let (server, access) = roles::require(&state.db, id, user.id, Permission::BanMembers).await?;
    let Some(existing) = ban::Entity::find_by_id((id, target)).one(&state.db).await? else {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "Banimento não encontrado.".into(),
        ));
    };
    // A ban stands against anyone below whoever made it.
    if let Some(by) = existing.banned_by.filter(|by| *by != user.id) {
        if !roles::outranks(&state.db, &server, &access, by).await? {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Só quem tem um cargo acima de quem baniu pode desfazer este banimento.".into(),
            ));
        }
    }
    let removed = ban::Entity::delete_by_id((id, target))
        .exec(&state.db)
        .await?
        .rows_affected;
    if removed == 0 {
        return Err(ApiError(
            StatusCode::NOT_FOUND,
            "Banimento não encontrado.".into(),
        ));
    }
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct LeaveInput {
    /// Who becomes the owner; required when the owner leaves.
    new_owner_id: Option<Uuid>,
    /// Leave without the notice in the first text channel.
    #[serde(default)]
    silent: bool,
}

/// The user leaves the server. The owner hands it to another member first.
/// Unless `silent`, a notice goes to the server's first text channel.
pub(crate) async fn leave(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
    input: Option<Json<LeaveInput>>,
) -> ApiResult<StatusCode> {
    use sea_orm::{PaginatorTrait, QuerySelect};
    let input = input.map(|Json(i)| i).unwrap_or_default();
    require_member(&state.db, id, user.id).await?;
    let tx = state.db.begin().await?;
    // Locked so the owner can't change between the check and the leave.
    let server = server::Entity::find_by_id(id)
        .lock_exclusive()
        .one(&tx)
        .await?
        .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Servidor não encontrado.".into()))?;
    let owner = server.owner_id == user.id;
    let new_owner = match (owner, input.new_owner_id) {
        (false, None) => None,
        (false, Some(_)) => {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                "Somente o dono pode passar a posse do servidor.".into(),
            ));
        }
        (true, None) => {
            let others = member::Entity::find()
                .filter(member::Column::ServerId.eq(id))
                .filter(member::Column::UserId.ne(user.id))
                .count(&tx)
                .await?;
            return Err(ApiError::bad(if others == 0 {
                "Você é a única pessoa do servidor. Para sair, exclua o servidor."
            } else {
                "Escolha quem vai ser o novo dono."
            }));
        }
        (true, Some(next)) if next == user.id => {
            return Err(ApiError::bad("Escolha outra pessoa para ser o novo dono."));
        }
        (true, Some(next)) => {
            let member = member::Entity::find_by_id((id, next))
                .one(&tx)
                .await?
                .ok_or_else(|| ApiError::bad("Essa pessoa não faz parte do servidor."))?;
            Some(member)
        }
    };
    let mut server = server;
    if let Some(next) = &new_owner {
        let mut active: server::ActiveModel = server.into();
        active.owner_id = Set(next.user_id);
        server = active.update(&tx).await?;
    }
    member::Entity::delete_by_id((id, user.id))
        .exec(&tx)
        .await?;
    let general = if input.silent {
        None
    } else {
        general_channel(&state, &tx, id).await?
    };
    let notice = match general {
        Some(channel) => {
            crate::messages::lock_channel(&tx, channel.id).await?;
            let row = crate::entities::message::ActiveModel {
                channel_id: Set(channel.id),
                author_id: Set(Some(user.id)),
                client_id: Set(Uuid::new_v4()),
                content: Set("saiu do servidor.".into()),
                created_at: Set(Utc::now()),
                attachments: Set(serde_json::json!([])),
                kind: Set(crate::messages::MEMBER_LEFT.into()),
                ..Default::default()
            }
            .insert(&tx)
            .await?;
            Some((channel, row))
        }
        None => None,
    };
    tx.commit().await?;

    state.realtime.publish_server(
        id,
        serde_json::json!({ "type": "member.left", "serverId": id, "userId": user.id }),
    );
    if let Some(next) = new_owner {
        let person = user::Entity::find_by_id(next.user_id)
            .one(&state.db)
            .await?;
        state.realtime.publish_users(
            &member_ids(&state.db, id).await?,
            serde_json::json!({ "type": "server.updated", "server": ServerView::from(server.clone()) }),
        );
        if let Some(person) = person {
            let roles = roles::roles_of(&state.db, id, next.user_id).await?;
            let view = crate::members::view(&state, &server, &next, person.into(), roles);
            state.realtime.publish_server(
                id,
                serde_json::json!({ "type": "member.updated", "serverId": id, "member": view }),
            );
        }
    }
    // The user's other windows drop the server too.
    state.realtime.publish_users(
        &HashSet::from([user.id]),
        serde_json::json!({ "type": "server.left", "serverId": id, "serverName": server.name }),
    );
    state.realtime.remove_from_server(id, Some(user.id));
    if let Some((channel, row)) = notice {
        let view = crate::messages::view_one(&state.db, row).await?;
        crate::messages::publish_to_members(&state, id, &channel, &view).await?;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// The server's first text channel, where notices go, as clients show it.
/// Channels still being imported from Discord are skipped.
async fn general_channel(
    state: &AppState,
    tx: &sea_orm::DatabaseTransaction,
    server: Uuid,
) -> ApiResult<Option<channel::Model>> {
    let importing = crate::discord::importing(&state.db, server).await?;
    Ok(channel::Entity::find()
        .filter(channel::Column::ServerId.eq(server))
        .filter(channel::Column::Kind.eq("text"))
        .order_by_asc(channel::Column::CreatedAt)
        .order_by_asc(channel::Column::Id)
        .all(tx)
        .await?
        .into_iter()
        .find(|c| !importing.contains(&c.id)))
}

/// Whether this person is banned from the server.
pub(crate) async fn banned(db: &DatabaseConnection, server: Uuid, user: Uuid) -> ApiResult<bool> {
    Ok(ban::Entity::find_by_id((server, user))
        .one(db)
        .await?
        .is_some())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_descriptions() {
        assert_eq!(description(" a\r\nb ").unwrap(), "a\nb");
        assert!(description(&"á".repeat(300)).is_ok());
        assert!(description(&"á".repeat(301)).is_err());
        assert!(description("tab\there").is_err());
    }
}
