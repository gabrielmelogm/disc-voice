//! Server invites: links that let people join, each made by a member and
//! valid for the [`Lifetime`] they chose (30 days by default) or forever, and
//! for up to [`MAX_USES`] people when they set a limit. Whoever made one can
//! revoke it; Gerenciar servidor revokes anyone's.

use super::*;
use crate::roles::Permission;
use sea_orm::{sea_query::Expr, ConnectionTrait, PaginatorTrait, QuerySelect};
use std::collections::HashMap;

/// How long a new invite works.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
pub(crate) enum Lifetime {
    #[serde(rename = "1h")]
    Hour,
    #[serde(rename = "1d")]
    Day,
    #[serde(rename = "7d")]
    Week,
    #[default]
    #[serde(rename = "30d")]
    Month,
    #[serde(rename = "never")]
    Never,
}

impl Lifetime {
    /// When an invite made at `now` stops working; `None` for never.
    fn expiry(self, now: chrono::DateTime<Utc>) -> Option<chrono::DateTime<Utc>> {
        match self {
            Self::Hour => Some(now + Duration::hours(1)),
            Self::Day => Some(now + Duration::days(1)),
            Self::Week => Some(now + Duration::days(7)),
            Self::Month => Some(now + Duration::days(30)),
            Self::Never => None,
        }
    }
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CreateInput {
    #[serde(default)]
    expires_in: Lifetime,
    /// How many people may join with it; missing or null for no limit.
    #[serde(default)]
    max_uses: Option<u32>,
}

/// The highest use limit an invite may have.
pub(crate) const MAX_USES: u32 = 100;
/// Working invites (not expired nor used up) a server may have at once.
pub(crate) const MAX_ACTIVE: u64 = 100;

/// What a new invite allows: how long and for how many people.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) struct Limits {
    pub lifetime: Lifetime,
    pub max_uses: Option<i32>,
}

impl CreateInput {
    fn limits(self) -> ApiResult<Limits> {
        let max_uses = match self.max_uses {
            None => None,
            Some(n @ 1..=MAX_USES) => Some(n as i32),
            Some(_) => {
                return Err(ApiError::bad(&format!(
                    "O limite de usos deve ser de 1 a {MAX_USES}."
                )))
            }
        };
        Ok(Limits {
            lifetime: self.expires_in,
            max_uses,
        })
    }
}

/// What someone opening a link sees: the server and when the link stops working.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InviteView {
    code: Uuid,
    url: String,
    /// Null when it never expires.
    expires_at: Option<chrono::DateTime<Utc>>,
    /// Null when anyone may join with it.
    max_uses: Option<i32>,
    uses: i32,
    pub(crate) server: ServerView,
}

/// An invite in the server's list, with who made it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InviteDetails {
    code: Uuid,
    url: String,
    created_at: chrono::DateTime<Utc>,
    /// Null when it never expires.
    expires_at: Option<chrono::DateTime<Utc>>,
    /// Null when anyone may join with it.
    max_uses: Option<i32>,
    /// How many people joined with it.
    uses: i32,
    author: Option<UserView>,
}

fn url(state: &AppState, code: Uuid) -> String {
    format!("{}/?invite={code}", state.web_url.trim_end_matches('/'))
}

pub(crate) fn view(state: &AppState, invite: &invite::Model, server: server::Model) -> InviteView {
    InviteView {
        code: invite.code,
        url: url(state, invite.code),
        expires_at: invite.expires_at,
        max_uses: invite.max_uses,
        uses: invite.uses,
        server: server.into(),
    }
}

fn details(state: &AppState, invite: invite::Model, author: Option<UserView>) -> InviteDetails {
    InviteDetails {
        code: invite.code,
        url: url(state, invite.code),
        created_at: invite.created_at,
        expires_at: invite.expires_at,
        max_uses: invite.max_uses,
        uses: invite.uses,
        author,
    }
}

/// Saves a new invite made by `author`.
pub(crate) async fn insert(
    db: &impl ConnectionTrait,
    server: Uuid,
    author: Uuid,
    limits: Limits,
) -> ApiResult<invite::Model> {
    let now = Utc::now();
    Ok(invite::ActiveModel {
        code: Set(Uuid::new_v4()),
        server_id: Set(server),
        created_by: Set(author),
        created_at: Set(now),
        expires_at: Set(limits.lifetime.expiry(now)),
        max_uses: Set(limits.max_uses),
        uses: Set(0),
    }
    .insert(db)
    .await?)
}

/// Invites that still work: not expired and not used up.
fn working() -> sea_orm::Condition {
    sea_orm::Condition::all()
        .add(
            sea_orm::Condition::any()
                .add(invite::Column::ExpiresAt.is_null())
                .add(invite::Column::ExpiresAt.gt(Utc::now())),
        )
        .add(
            sea_orm::Condition::any()
                .add(invite::Column::MaxUses.is_null())
                .add(Expr::col(invite::Column::Uses).lt(Expr::col(invite::Column::MaxUses))),
        )
}

/// The server's invites that still work, newest first.
fn active(server: Uuid) -> sea_orm::Select<invite::Entity> {
    invite::Entity::find()
        .filter(invite::Column::ServerId.eq(server))
        .filter(working())
        .order_by_desc(invite::Column::CreatedAt)
}

/// Makes a new invite unless the server already has [`MAX_ACTIVE`]; the ones
/// that stopped working are cleared first so they don't count.
async fn create_checked(
    state: &AppState,
    server: Uuid,
    author: Uuid,
    limits: Limits,
) -> ApiResult<invite::Model> {
    let tx = state.db.begin().await?;
    // Serializes concurrent creations in the same server, so the count holds.
    tx.execute(sea_orm::Statement::from_sql_and_values(
        sea_orm::DbBackend::Postgres,
        "SELECT 1 FROM servers WHERE id = $1 FOR UPDATE",
        [server.into()],
    ))
    .await?;
    invite::Entity::delete_many()
        .filter(invite::Column::ServerId.eq(server))
        .filter(working().not())
        .exec(&tx)
        .await?;
    if active(server).count(&tx).await? >= MAX_ACTIVE {
        return Err(ApiError::bad(
            "Este servidor já tem convites demais. Revogue alguns antes de criar outro.",
        ));
    }
    let invite = insert(&tx, server, author, limits).await?;
    tx.commit().await?;
    Ok(invite)
}

/// `GET /servers/{id}/invite`: a link to share with anyone. The user's own
/// newest invite without a use limit that works for at least another day, or
/// a new one; when the server is full, any that works.
pub(crate) async fn share(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<InviteView>> {
    let (server, _) = roles::require(&state.db, id, user.id, Permission::CreateInvite).await?;
    let own = active(id)
        .filter(invite::Column::CreatedBy.eq(user.id))
        .filter(invite::Column::MaxUses.is_null())
        .filter(
            sea_orm::Condition::any()
                .add(invite::Column::ExpiresAt.is_null())
                .add(invite::Column::ExpiresAt.gt(Utc::now() + Duration::days(1))),
        )
        .one(&state.db)
        .await?;
    let invite = match own {
        Some(invite) => invite,
        None => match create_checked(&state, id, user.id, Limits::default()).await {
            Ok(invite) => invite,
            Err(error) => active(id).one(&state.db).await?.ok_or(error)?,
        },
    };
    Ok(Json(view(&state, &invite, server)))
}

/// `POST /servers/{id}/invites`
pub(crate) async fn create(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
    input: Option<Json<CreateInput>>,
) -> ApiResult<(StatusCode, Json<InviteDetails>)> {
    roles::require(&state.db, id, user.id, Permission::CreateInvite).await?;
    let limits = input.map(|Json(i)| i).unwrap_or_default().limits()?;
    let invite = create_checked(&state, id, user.id, limits).await?;
    Ok((
        StatusCode::CREATED,
        Json(details(&state, invite, Some(user))),
    ))
}

/// `GET /servers/{id}/invites`: every working invite for Gerenciar servidor,
/// otherwise only the user's own.
pub(crate) async fn list(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<InviteDetails>>> {
    let (_, access) = roles::require(&state.db, id, user.id, Permission::CreateInvite).await?;
    let mut query = active(id);
    if !access.has(Permission::ManageServer) {
        query = query.filter(invite::Column::CreatedBy.eq(user.id));
    }
    let invites = query.limit(MAX_ACTIVE).all(&state.db).await?;
    let ids: Vec<Uuid> = invites.iter().map(|i| i.created_by).collect();
    let authors: HashMap<Uuid, UserView> = user::Entity::find()
        .filter(user::Column::Id.is_in(ids))
        .all(&state.db)
        .await?
        .into_iter()
        .map(|u| (u.id, UserView::from(u)))
        .collect();
    Ok(Json(
        invites
            .into_iter()
            .map(|invite| {
                let author = authors.get(&invite.created_by).cloned();
                details(&state, invite, author)
            })
            .collect(),
    ))
}

fn not_found() -> ApiError {
    ApiError(StatusCode::NOT_FOUND, "Convite não encontrado.".into())
}

/// `DELETE /servers/{id}/invites/{code}`: the author revokes their own;
/// Gerenciar servidor revokes anyone's.
pub(crate) async fn revoke(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path((id, code)): Path<(Uuid, Uuid)>,
) -> ApiResult<StatusCode> {
    let server = roles::find_server(&state.db, id).await?;
    let access = roles::access(&state.db, &server, user.id).await?;
    // Only invites of the server in the path, so one server's permission
    // never reaches another's invites.
    let invite = invite::Entity::find_by_id(code)
        .filter(invite::Column::ServerId.eq(id))
        .one(&state.db)
        .await?
        .ok_or_else(not_found)?;
    if invite.created_by != user.id && !access.has(Permission::ManageServer) {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Só quem criou o convite ou quem pode gerenciar o servidor pode revogá-lo.".into(),
        ));
    }
    let removed = invite::Entity::delete_many()
        .filter(invite::Column::Code.eq(code))
        .filter(invite::Column::ServerId.eq(id))
        .exec(&state.db)
        .await?
        .rows_affected;
    if removed == 0 {
        return Err(not_found());
    }
    Ok(StatusCode::NO_CONTENT)
}

fn used_up() -> ApiError {
    ApiError(
        StatusCode::GONE,
        "Este convite atingiu o limite de usos. Peça um novo para quem enviou.".into(),
    )
}

/// Counts one more person joining with the invite; `410` when it stopped
/// working meanwhile. The check and the count are one statement, so two
/// people can't take the last use together.
pub(crate) async fn spend(db: &impl ConnectionTrait, code: Uuid) -> ApiResult<()> {
    let spent = invite::Entity::update_many()
        .col_expr(invite::Column::Uses, Expr::col(invite::Column::Uses).add(1))
        .filter(invite::Column::Code.eq(code))
        .filter(working())
        .exec(db)
        .await?
        .rows_affected;
    if spent == 0 {
        return Err(used_up());
    }
    Ok(())
}

/// The invite behind a code and its server; `404` when unknown, `410` when
/// it expired or was used up.
pub(crate) async fn resolve(
    state: &AppState,
    code: &str,
) -> ApiResult<(invite::Model, server::Model)> {
    let code = Uuid::parse_str(code).map_err(|_| ApiError::missing())?;
    let invite = invite::Entity::find_by_id(code)
        .one(&state.db)
        .await?
        .ok_or_else(ApiError::missing)?;
    if invite.expires_at.is_some_and(|at| at <= Utc::now()) {
        return Err(ApiError(
            StatusCode::GONE,
            "Convite expirado. Peça um novo para quem enviou.".into(),
        ));
    }
    if invite.max_uses.is_some_and(|max| invite.uses >= max) {
        return Err(used_up());
    }
    let server = server::Entity::find_by_id(invite.server_id)
        .one(&state.db)
        .await?
        .ok_or_else(ApiError::missing)?;
    Ok((invite, server))
}

/// `GET /invites/{code}`
pub(crate) async fn preview(
    State(state): State<AppState>,
    Path(code): Path<String>,
) -> ApiResult<Json<InviteView>> {
    let (invite, server) = resolve(&state, &code).await?;
    Ok(Json(view(&state, &invite, server)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lifetimes() {
        let now = Utc::now();
        let parse = |body: &str| serde_json::from_str::<CreateInput>(body).map(|i| i.expires_in);
        assert_eq!(parse("{}").unwrap(), Lifetime::Month);
        assert_eq!(parse(r#"{"expiresIn":"1h"}"#).unwrap(), Lifetime::Hour);
        assert_eq!(parse(r#"{"expiresIn":"never"}"#).unwrap(), Lifetime::Never);
        assert!(parse(r#"{"expiresIn":"2y"}"#).is_err());
        assert!(parse(r#"{"expiresIn":3600}"#).is_err());
        assert_eq!(Lifetime::Week.expiry(now), Some(now + Duration::days(7)));
        assert_eq!(Lifetime::Never.expiry(now), None);
    }

    #[test]
    fn use_limits() {
        let limits = |body: &str| {
            serde_json::from_str::<CreateInput>(body)
                .unwrap()
                .limits()
                .map(|l| l.max_uses)
        };
        assert_eq!(limits("{}").unwrap(), None);
        assert_eq!(limits(r#"{"maxUses":null}"#).unwrap(), None);
        assert_eq!(limits(r#"{"maxUses":1}"#).unwrap(), Some(1));
        assert_eq!(limits(r#"{"maxUses":100}"#).unwrap(), Some(100));
        assert!(limits(r#"{"maxUses":0}"#).is_err());
        assert!(limits(r#"{"maxUses":101}"#).is_err());
        assert!(serde_json::from_str::<CreateInput>(r#"{"maxUses":-1}"#).is_err());
    }
}
