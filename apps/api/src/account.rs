//! The account itself: a copy of everything kept about the person
//! (`GET /me/export`) and deleting it (`DELETE /me`), as the privacy policy
//! promises (LGPD, art. 18).
//!
//! Deleting removes the profile, sessions, the linked Discord account with its
//! tokens, friendships, memberships, direct message conversations and the
//! files the person sent (from the database and from storage). Messages sent
//! in servers stay for the people there, shown as "Usuário removido".
//!
//! Servers the person owns: one where they are alone goes with the account;
//! one with other people blocks the deletion until it is handed over (leaving
//! it with a new owner) or deleted, so nobody loses a server by surprise.

use super::*;
use crate::entities::{discord_account, dm_channel, file};
use sea_orm::{ConnectionTrait, DbBackend, FromQueryResult, QuerySelect, Statement};
use std::collections::HashSet;

/// Servers named in the refusal; the rest are counted.
const NAMED_SERVERS: usize = 3;

#[derive(FromQueryResult)]
struct Person {
    id: Uuid,
}

/// Deletes the signed-in account for good.
pub(crate) async fn remove(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
) -> ApiResult<StatusCode> {
    let tx = state.db.begin().await?;
    // Locked so nobody joins a server between the check and its deletion.
    let owned = server::Entity::find()
        .filter(server::Column::OwnerId.eq(user.id))
        .order_by_asc(server::Column::CreatedAt)
        .lock_exclusive()
        .all(&tx)
        .await?;
    let mut shared = Vec::new();
    let mut alone = Vec::new();
    for server in owned {
        let others = member::Entity::find()
            .filter(member::Column::ServerId.eq(server.id))
            .filter(member::Column::UserId.ne(user.id))
            .limit(1)
            .all(&tx)
            .await?;
        if others.is_empty() {
            alone.push(server);
        } else {
            shared.push(server.name);
        }
    }
    if !shared.is_empty() {
        return Err(ApiError(StatusCode::CONFLICT, still_owner(&shared)));
    }

    // Who has to hear about it once it's done.
    let joined: Vec<Uuid> = member::Entity::find()
        .filter(member::Column::UserId.eq(user.id))
        .all(&tx)
        .await?
        .into_iter()
        .map(|m| m.server_id)
        .filter(|id| !alone.iter().any(|s| s.id == *id))
        .collect();
    let friends: HashSet<Uuid> = Person::find_by_statement(statement(
        "SELECT CASE WHEN requester_id = $1 THEN addressee_id ELSE requester_id END AS id \
         FROM friendships WHERE requester_id = $1 OR addressee_id = $1",
        user.id,
    ))
    .all(&tx)
    .await?
    .into_iter()
    .map(|p| p.id)
    .collect();
    let conversations = dm_channel::Entity::find()
        .filter(
            sea_orm::Condition::any()
                .add(dm_channel::Column::UserA.eq(user.id))
                .add(dm_channel::Column::UserB.eq(user.id)),
        )
        .all(&tx)
        .await?;
    let sessions: Vec<String> = session::Entity::find()
        .filter(session::Column::UserId.eq(user.id))
        .all(&tx)
        .await?
        .into_iter()
        .map(|s| s.token_hash)
        .collect();
    let files = file::Entity::find()
        .filter(file::Column::OwnerId.eq(user.id))
        .all(&tx)
        .await?;

    // Messages that stay keep the files' names, marked as deleted, like
    // deleting a file from the gallery does.
    tx.execute(Statement::from_sql_and_values(
        DbBackend::Postgres,
        r#"UPDATE messages SET attachments = (
               SELECT jsonb_agg(CASE WHEN EXISTS (
                       SELECT 1 FROM files f WHERE f.owner_id = $1 AND f.id::text = a->>'id')
                   THEN a || '{"deleted": true}'::jsonb ELSE a END ORDER BY i)
               FROM jsonb_array_elements(attachments) WITH ORDINALITY AS t(a, i))
           WHERE author_id = $1 AND jsonb_array_length(attachments) > 0"#,
        [user.id.into()],
    ))
    .await?;
    // A conversation needs both people: it goes, with its messages.
    if !conversations.is_empty() {
        channel::Entity::delete_many()
            .filter(channel::Column::Id.is_in(conversations.iter().map(|c| c.channel_id)))
            .exec(&tx)
            .await?;
    }
    if !alone.is_empty() {
        server::Entity::delete_many()
            .filter(server::Column::Id.is_in(alone.iter().map(|s| s.id)))
            .exec(&tx)
            .await?;
    }
    // Sessions, memberships, roles, friendships, the Discord account and its
    // tokens, reactions, read marks, invites and file rows go with the row
    // (ON DELETE CASCADE); messages in servers lose their author.
    user::Entity::delete_by_id(user.id).exec(&tx).await?;
    tx.commit().await?;

    for server in joined {
        state.realtime.publish_server(
            server,
            serde_json::json!({ "type": "member.left", "serverId": server, "userId": user.id }),
        );
        state.realtime.remove_from_server(server, Some(user.id));
    }
    for server in &alone {
        state.realtime.remove_from_server(server.id, None);
    }
    let others: HashSet<Uuid> = conversations
        .iter()
        .map(|c| c.other(user.id))
        .chain(friends)
        .collect();
    state
        .realtime
        .publish_users(&others, serde_json::json!({ "type": "friends.changed" }));
    for conversation in &conversations {
        state.realtime.publish_users(
            &HashSet::from([conversation.other(user.id)]),
            serde_json::json!({ "type": "channel.deleted", "serverId": null, "channelId": conversation.channel_id }),
        );
        state.realtime.remove_channel(conversation.channel_id);
    }
    for hash in &sessions {
        state.realtime.revoke(hash);
    }
    for file in files {
        files::erase(&state, file.id, &file.storage).await;
    }
    for server in alone {
        if let Some(icon) = server.icon_url.as_deref().and_then(files::stored_id) {
            files::discard(&state, icon).await;
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Why the account can't go yet, naming the servers to hand over.
fn still_owner(servers: &[String]) -> String {
    let mut names = servers
        .iter()
        .take(NAMED_SERVERS)
        .map(|name| format!("\"{name}\""))
        .collect::<Vec<_>>()
        .join(", ");
    if servers.len() > NAMED_SERVERS {
        names.push_str(&format!(" e mais {}", servers.len() - NAMED_SERVERS));
    }
    format!(
        "Você é dono de servidores com outras pessoas: {names}. Passe a posse para outra pessoa \
         (saindo do servidor) ou exclua esses servidores antes de excluir a conta."
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Export {
    exported_at: chrono::DateTime<Utc>,
    profile: ExportProfile,
    servers: Vec<ExportServer>,
    friendships: Vec<ExportFriendship>,
    messages: Vec<ExportMessage>,
    reactions: Vec<ExportReaction>,
    files: Vec<files::FileView>,
    discord_account: Option<ExportDiscord>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportProfile {
    id: Uuid,
    email: String,
    name: String,
    pronouns: String,
    bio: String,
    banner: String,
    banner_gif: Option<String>,
    avatar: Option<String>,
    avatar_source: Option<String>,
    language: Option<String>,
    /// Signs in with Google (the account's id there is not included).
    google_linked: bool,
    created_at: chrono::DateTime<Utc>,
}

#[derive(Serialize, FromQueryResult)]
#[serde(rename_all = "camelCase")]
struct ExportServer {
    id: Uuid,
    name: String,
    owner: bool,
    joined_at: chrono::DateTime<Utc>,
    roles: serde_json::Value,
}

#[derive(FromQueryResult)]
struct FriendshipRow {
    requester_id: Uuid,
    other_id: Uuid,
    other_name: String,
    status: String,
    created_at: chrono::DateTime<Utc>,
    accepted_at: Option<chrono::DateTime<Utc>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportFriendship {
    user_id: Uuid,
    name: String,
    /// `pending` or `accepted`.
    status: String,
    /// `sent` or `received`.
    direction: &'static str,
    created_at: chrono::DateTime<Utc>,
    accepted_at: Option<chrono::DateTime<Utc>>,
}

#[derive(FromQueryResult)]
struct MessageRow {
    id: i64,
    channel_id: Uuid,
    channel_name: String,
    channel_type: String,
    server_id: Option<Uuid>,
    server_name: Option<String>,
    dm_with: Option<String>,
    content: String,
    kind: String,
    created_at: chrono::DateTime<Utc>,
    edited_at: Option<chrono::DateTime<Utc>>,
    attachments: serde_json::Value,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportMessage {
    id: String,
    channel_id: Uuid,
    /// The channel's name; for direct messages, the other person's name.
    channel: String,
    channel_type: String,
    server_id: Option<Uuid>,
    server: Option<String>,
    content: String,
    kind: String,
    created_at: chrono::DateTime<Utc>,
    edited_at: Option<chrono::DateTime<Utc>>,
    attachments: serde_json::Value,
}

#[derive(Serialize, FromQueryResult)]
#[serde(rename_all = "camelCase")]
struct ExportReaction {
    #[serde(serialize_with = "as_string")]
    message_id: i64,
    emoji: String,
    created_at: chrono::DateTime<Utc>,
}

fn as_string<S: serde::Serializer>(value: &i64, serializer: S) -> Result<S::Ok, S::Error> {
    serializer.collect_str(value)
}

/// The linked Discord account, without its tokens.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ExportDiscord {
    discord_id: String,
    username: String,
    display_name: Option<String>,
    avatar_url: Option<String>,
    share_activity: bool,
    linked_at: chrono::DateTime<Utc>,
    consent_at: Option<chrono::DateTime<Utc>>,
}

fn statement(sql: &str, user: Uuid) -> Statement {
    Statement::from_sql_and_values(DbBackend::Postgres, sql, [user.into()])
}

/// Everything kept about the signed-in person, as a JSON file to save.
pub(crate) async fn export(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
) -> ApiResult<Response> {
    let db = &state.db;
    let row = user::Entity::find_by_id(user.id)
        .one(db)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    let profile = ExportProfile {
        id: row.id,
        email: row.email,
        name: row.name,
        pronouns: row.pronouns,
        bio: row.bio,
        banner: row.banner,
        banner_gif: row.banner_gif,
        avatar: row.avatar_url,
        avatar_source: row.avatar_source,
        language: row.language,
        google_linked: row.google_sub.is_some(),
        created_at: row.created_at,
    };
    let servers = ExportServer::find_by_statement(statement(
        r#"SELECT s.id, s.name, s.owner_id = $1 AS owner, m.joined_at,
                  COALESCE((SELECT jsonb_agg(r.name ORDER BY r.position DESC)
                            FROM member_roles mr JOIN roles r ON r.id = mr.role_id
                            WHERE mr.server_id = m.server_id AND mr.user_id = m.user_id),
                           '[]'::jsonb) AS roles
           FROM members m JOIN servers s ON s.id = m.server_id
           WHERE m.user_id = $1 ORDER BY m.joined_at, s.id"#,
        user.id,
    ))
    .all(db)
    .await?;
    let friendships = FriendshipRow::find_by_statement(statement(
        r#"SELECT f.requester_id, u.id AS other_id, u.name AS other_name, f.status,
                  f.created_at, f.accepted_at
           FROM friendships f
           JOIN users u ON u.id = CASE WHEN f.requester_id = $1
                                       THEN f.addressee_id ELSE f.requester_id END
           WHERE f.requester_id = $1 OR f.addressee_id = $1
           ORDER BY f.created_at"#,
        user.id,
    ))
    .all(db)
    .await?
    .into_iter()
    .map(|f| ExportFriendship {
        direction: if f.requester_id == user.id {
            "sent"
        } else {
            "received"
        },
        user_id: f.other_id,
        name: f.other_name,
        status: f.status,
        created_at: f.created_at,
        accepted_at: f.accepted_at,
    })
    .collect();
    let messages = MessageRow::find_by_statement(statement(
        r#"SELECT m.id, m.channel_id, c.name AS channel_name, c.type AS channel_type,
                  c.server_id, s.name AS server_name,
                  (SELECT u.name FROM dm_channels d
                   JOIN users u ON u.id = CASE WHEN d.user_a = $1 THEN d.user_b ELSE d.user_a END
                   WHERE d.channel_id = c.id) AS dm_with,
                  m.content, m.kind, m.created_at, m.edited_at, m.attachments
           FROM messages m
           JOIN channels c ON c.id = m.channel_id
           LEFT JOIN servers s ON s.id = c.server_id
           WHERE m.author_id = $1 ORDER BY m.id"#,
        user.id,
    ))
    .all(db)
    .await?
    .into_iter()
    .map(|m| ExportMessage {
        id: m.id.to_string(),
        channel_id: m.channel_id,
        channel: m.dm_with.unwrap_or(m.channel_name),
        channel_type: m.channel_type,
        server_id: m.server_id,
        server: m.server_name,
        content: m.content,
        kind: m.kind,
        created_at: m.created_at,
        edited_at: m.edited_at,
        attachments: m.attachments,
    })
    .collect();
    let reactions = ExportReaction::find_by_statement(statement(
        "SELECT message_id, emoji, created_at FROM message_reactions \
         WHERE user_id = $1 ORDER BY created_at",
        user.id,
    ))
    .all(db)
    .await?;
    let files = file::Entity::find()
        .filter(file::Column::OwnerId.eq(user.id))
        .order_by_desc(file::Column::CreatedAt)
        .all(db)
        .await?
        .into_iter()
        .map(Into::into)
        .collect();
    let discord_account = discord_account::Entity::find_by_id(user.id)
        .one(db)
        .await?
        .map(|a| ExportDiscord {
            discord_id: a.discord_id,
            username: a.username,
            display_name: a.display_name,
            avatar_url: a.avatar_url,
            share_activity: a.share_activity,
            linked_at: a.linked_at,
            consent_at: a.consent_at,
        });
    let export = Export {
        exported_at: Utc::now(),
        profile,
        servers,
        friendships,
        messages,
        reactions,
        files,
        discord_account,
    };
    let mut response = Json(export).into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_DISPOSITION,
        HeaderValue::from_static("attachment; filename=\"noxxie-meus-dados.json\""),
    );
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_a_few_servers_to_hand_over() {
        let one = still_owner(&["Clube".into()]);
        assert!(one.contains("\"Clube\""), "{one}");
        let many: Vec<String> = (1..=5).map(|i| format!("S{i}")).collect();
        let message = still_owner(&many);
        assert!(message.contains("\"S3\" e mais 2"), "{message}");
        assert!(!message.contains("S4"), "{message}");
    }
}
