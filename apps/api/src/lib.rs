mod activity;
pub mod discord;
mod dms;
mod entities;
mod files;
mod friends;
pub mod google;
mod invites;
pub mod klipy;
mod members;
mod messages;
pub mod migration;
mod plugins;
mod presence;
mod profile;
pub mod rate_limit;
mod reads;
mod realtime;
mod releases;
mod roles;
mod search;
mod servers;
pub mod storage;
pub mod turn;

use axum::{
    extract::{DefaultBodyLimit, Path, Request, State},
    http::{header, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Extension, Json, Router,
};
use chrono::{Duration, Utc};
use entities::{channel, invite, member, server, session, user};
use invites::InviteView;
use sea_orm::{
    sea_query::OnConflict, ActiveModelTrait, ColumnTrait, DatabaseConnection, DbErr, EntityTrait,
    QueryFilter, QueryOrder, Set, SqlErr, TransactionTrait,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::sync::Arc;
use tower_http::{cors::CorsLayer, trace::TraceLayer};
use uuid::Uuid;

#[derive(Clone)]
pub struct AppState {
    pub db: DatabaseConnection,
    pub web_url: String,
    google: Arc<google::GoogleConfig>,
    http: reqwest::Client,
    realtime: Arc<realtime::Hub>,
    /// Present when the Discord integration is configured.
    discord: Option<Arc<discord::Discord>>,
    /// Present when Cloudflare's managed TURN is configured.
    turn: Option<Arc<turn::CloudflareTurn>>,
    /// Present when GIFs from Klipy are configured.
    klipy: Option<Arc<klipy::Klipy>>,
    /// Where stored files live (see [`files`]) without a bucket, and files
    /// kept before it existed.
    uploads: std::path::PathBuf,
    /// Present when the S3 bucket for files is configured.
    bucket: Option<Arc<storage::Bucket>>,
    /// Present when the release workflow may announce new app versions
    /// (see [`releases`]).
    release_token: Option<Arc<str>>,
    /// Present when request limits are on (see [`rate_limit`]).
    limits: Option<Arc<rate_limit::Limiter>>,
    /// Tests only: plugin endpoints are reached on this machine over HTTP.
    local_plugin_endpoints: bool,
}

impl AppState {
    pub fn new(db: DatabaseConnection, web_url: String, google: google::GoogleConfig) -> Self {
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .expect("HTTP client");
        Self {
            db,
            web_url,
            google: Arc::new(google),
            http,
            realtime: Arc::new(realtime::Hub::new()),
            discord: None,
            turn: None,
            klipy: None,
            uploads: std::env::temp_dir().join("noxxie-files"),
            bucket: None,
            release_token: None,
            limits: None,
            local_plugin_endpoints: false,
        }
    }

    /// Tests only: delivers to plugin endpoints at `127.0.0.1` over plain
    /// HTTP, whatever their domain, instead of the public HTTPS address.
    pub fn with_local_plugin_endpoints(mut self) -> Self {
        self.local_plugin_endpoints = true;
        self
    }

    /// Limits how often each client may call the costly routes.
    pub fn with_rate_limits(mut self) -> Self {
        self.limits = Some(Arc::new(rate_limit::Limiter::new()));
        self
    }

    /// Lets `POST /api/releases/notify` with this bearer token announce a new
    /// desktop version to every open app.
    pub fn with_release_token(mut self, token: impl Into<String>) -> Self {
        let token = token.into();
        self.release_token = (!token.trim().is_empty()).then(|| Arc::from(token.trim()));
        self
    }

    /// Keeps new files in this S3 bucket instead of the uploads directory.
    pub fn with_bucket(mut self, config: storage::BucketConfig) -> Self {
        self.bucket = Some(Arc::new(storage::Bucket::new(config, self.http.clone())));
        self
    }

    /// Directory for stored files; it must persist across restarts.
    pub fn with_uploads(mut self, dir: impl Into<std::path::PathBuf>) -> Self {
        self.uploads = dir.into();
        self
    }

    /// Enables the Discord integration (bot, imports and activity).
    pub fn with_discord(mut self, config: discord::DiscordConfig) -> Self {
        self.discord = Some(Arc::new(discord::Discord::new(config, self.http.clone())));
        self
    }

    /// Serves TURN relays from Cloudflare Realtime on `/voice/config`.
    pub fn with_cloudflare_turn(mut self, config: turn::CloudflareTurnConfig) -> Self {
        self.turn = Some(Arc::new(turn::CloudflareTurn::new(
            config,
            self.http.clone(),
        )));
        self
    }

    /// Serves GIF search and trending from Klipy on `/gifs`.
    pub fn with_klipy(mut self, config: klipy::KlipyConfig) -> Self {
        self.klipy = Some(Arc::new(klipy::Klipy::new(config, self.http.clone())));
        self
    }
}

pub fn router(state: AppState, origins: Vec<HeaderValue>) -> Router {
    let ws_origins = Arc::new(origins.clone());
    // Applied inside each router's `route_layer`, so it sees the matched route
    // and, on protected routes, the signed-in user.
    let limited = |router: Router<AppState>| match &state.limits {
        Some(limiter) => router.route_layer(middleware::from_fn_with_state(
            limiter.clone(),
            rate_limit::limit,
        )),
        None => router,
    };
    let protected = Router::new()
        .route("/me", get(me).patch(profile::update))
        .route("/search", get(search::search))
        .route("/auth/logout", post(logout))
        .route("/servers", get(list_servers).post(create_server))
        .route("/servers/{id}/invite", get(invites::share))
        .route(
            "/servers/{id}/invites",
            get(invites::list).post(invites::create),
        )
        .route(
            "/servers/{id}/invites/{code}",
            axum::routing::delete(invites::revoke),
        )
        .route(
            "/servers/{id}",
            axum::routing::patch(servers::update).delete(servers::remove),
        )
        .route("/servers/{id}/members", get(members::list))
        .route("/servers/{id}/leave", axum::routing::post(servers::leave))
        .route(
            "/servers/{id}/members/{user}/roles/{role}",
            axum::routing::put(roles::assign).delete(roles::assign),
        )
        .route(
            "/servers/{id}/roles",
            get(roles::list).post(roles::create).put(roles::reorder),
        )
        .route(
            "/servers/{id}/roles/{role}",
            axum::routing::patch(roles::update).delete(roles::remove),
        )
        .route("/servers/{id}/bans", get(servers::bans))
        .route(
            "/servers/{id}/bans/{user}",
            axum::routing::put(servers::ban).delete(servers::unban),
        )
        .route(
            "/servers/{id}/channels",
            get(list_channels).post(create_channel),
        )
        .route(
            "/channels/{id}",
            axum::routing::patch(update_channel).delete(remove_channel),
        )
        .route("/invites/{code}", get(invites::preview))
        .route("/invites/{code}/join", post(join_invite))
        .route(
            "/channels/{id}/messages",
            get(messages::list).post(messages::send),
        )
        .route(
            "/channels/{id}/messages/{message}",
            axum::routing::patch(messages::edit).delete(messages::remove),
        )
        .route(
            "/channels/{id}/messages/{message}/reactions/{emoji}",
            axum::routing::put(messages::react).delete(messages::react),
        )
        .route(
            "/channels/{id}/messages/{message}/pin",
            axum::routing::put(messages::pin).delete(messages::pin),
        )
        .route("/channels/{id}/pins", get(messages::pins))
        .route("/channels/{id}/read", post(reads::mark))
        .route("/reads", get(reads::list))
        .route("/dms", get(dms::list).post(dms::open))
        .route("/friends", get(friends::list))
        .route("/friends/requests", post(friends::request))
        .route("/friends/requests/{id}/accept", post(friends::accept))
        .route("/friends/{id}", axum::routing::delete(friends::remove))
        .route("/users/{id}/profile", get(friends::profile))
        .route(
            "/files",
            get(files::list)
                .post(files::upload)
                .layer(DefaultBodyLimit::max(files::MAX_FILE_BYTES as usize)),
        )
        .route("/files/{id}", axum::routing::delete(files::remove))
        .route("/voice/config", get(realtime::ice_config))
        .route("/gifs", get(klipy::list))
        .route("/activities", get(activity::list))
        .route("/discord", get(discord::routes::status))
        .route("/discord/link", post(discord::routes::link_account))
        .route("/discord/consent", post(discord::routes::consent))
        .route("/discord/guilds", get(discord::routes::managed_guilds))
        .route(
            "/discord/guilds/{guild}/import",
            post(discord::routes::import_guild),
        )
        .route(
            "/discord/account",
            axum::routing::patch(discord::routes::update_account)
                .delete(discord::routes::unlink_account),
        )
        .route("/servers/{id}/discord", get(discord::routes::server))
        .route(
            "/servers/{id}/discord/install",
            post(discord::routes::install),
        )
        .route(
            "/servers/{id}/discord/guilds/{guild}",
            axum::routing::delete(discord::routes::unlink_guild),
        )
        .route(
            "/servers/{id}/discord/imports",
            post(discord::routes::create_import),
        )
        .route(
            "/discord/imports/{channel}/retry",
            post(discord::routes::retry_import),
        )
        .route(
            "/discord/imports/{channel}/finish",
            post(discord::routes::finish_import),
        )
        .route(
            "/plugins",
            get(plugins::mine)
                .post(plugins::create)
                .layer(DefaultBodyLimit::max(plugins::MAX_MANIFEST_BYTES)),
        )
        .route(
            "/plugins/{id}",
            get(plugins::show)
                .put(plugins::update)
                .delete(plugins::remove)
                .layer(DefaultBodyLimit::max(plugins::MAX_MANIFEST_BYTES)),
        )
        .route("/plugins/{id}/secret", post(plugins::rotate_secret))
        .route("/servers/{id}/plugins", get(plugins::installed))
        .route(
            "/servers/{id}/plugins/{plugin}",
            post(plugins::install).delete(plugins::uninstall),
        );
    let protected =
        limited(protected).route_layer(middleware::from_fn_with_state(state.clone(), authenticate));
    // Called by plugins with an installation token instead of a session.
    let plugin_api = limited(
        Router::new()
            .route("/plugin/v1/channels", get(plugins::api::channels))
            .route(
                "/plugin/v1/channels/{id}/messages",
                get(plugins::api::history).post(plugins::api::send),
            )
            .route(
                "/plugin/v1/channels/{id}/messages/{message}",
                axum::routing::patch(plugins::api::edit).delete(plugins::api::remove),
            ),
    )
    .route_layer(middleware::from_fn_with_state(
        state.clone(),
        plugins::authenticate,
    ));
    let sign_in = limited(
        Router::new()
            .route("/auth/google", post(google_login))
            .route("/auth/discord/start", post(discord::routes::login_start))
            .route("/auth/discord", post(discord::routes::login_finish)),
    );
    // Public routes limited per client IP.
    let public = limited(
        Router::new()
            .route(
                "/discord/callback",
                get(discord::routes::callback).post(discord::routes::confirm),
            )
            .route("/releases/notify", post(releases::notify))
            .route(
                "/realtime",
                get(move |state, headers, ws| {
                    realtime::upgrade(state, headers, ws, ws_origins.clone())
                }),
            ),
    );

    Router::new()
        .nest(
            "/api",
            Router::new()
                .route(
                    "/health",
                    get(|| async { Json(serde_json::json!({ "status": "ok" })) }),
                )
                .route("/auth/google/config", get(google_config))
                .route("/auth/discord/config", get(discord::routes::login_config))
                .merge(sign_in)
                .merge(public)
                .route("/files/{id}/{name}", get(files::serve))
                .merge(protected)
                .merge(plugin_api)
                .fallback(|| async {
                    ApiError(StatusCode::NOT_FOUND, "Rota não encontrada.".into())
                })
                .layer(middleware::map_response(generic_rejection)),
        )
        .layer(DefaultBodyLimit::max(16 * 1024))
        .layer(
            CorsLayer::new()
                .allow_origin(origins)
                .allow_methods([
                    Method::GET,
                    Method::POST,
                    Method::PUT,
                    Method::PATCH,
                    Method::DELETE,
                ])
                .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION]),
        )
        .layer(TraceLayer::new_for_http())
        .with_state(state)
}

#[derive(Debug)]
struct ApiError(StatusCode, String);
type ApiResult<T> = Result<T, ApiError>;

impl ApiError {
    fn bad(message: &str) -> Self {
        Self(StatusCode::BAD_REQUEST, message.into())
    }
    fn unauthorized() -> Self {
        Self(
            StatusCode::UNAUTHORIZED,
            "Entre na sua conta para continuar.".into(),
        )
    }
    fn missing() -> Self {
        Self(
            StatusCode::NOT_FOUND,
            "Servidor ou convite não encontrado.".into(),
        )
    }
    fn internal(error: impl std::fmt::Display) -> Self {
        tracing::error!(%error, "Falha interna");
        Self(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Não foi possível concluir a operação.".into(),
        )
    }
}

impl From<DbErr> for ApiError {
    fn from(error: DbErr) -> Self {
        if matches!(error.sql_err(), Some(SqlErr::UniqueConstraintViolation(_))) {
            Self(
                StatusCode::CONFLICT,
                "Este e-mail ou nome de canal já está em uso.".into(),
            )
        } else {
            Self::internal(error)
        }
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (self.0, Json(serde_json::json!({ "error": self.1 }))).into_response()
    }
}

/// Axum's own rejections (malformed JSON, path or query, body too large…)
/// answer in plain text with serde's message, which names fields and types.
/// They become the usual `{"error": …}`, and the detail stays in the log.
async fn generic_rejection(response: Response) -> Response {
    let status = response.status();
    let plain = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.starts_with("text/plain"));
    if !plain || !status.is_client_error() {
        return response;
    }
    if let Ok(detail) = axum::body::to_bytes(response.into_body(), 4096).await {
        tracing::debug!(%status, detail = %String::from_utf8_lossy(&detail), "Requisição recusada");
    }
    let message = match status {
        StatusCode::PAYLOAD_TOO_LARGE => "O conteúdo enviado é grande demais.",
        StatusCode::UNSUPPORTED_MEDIA_TYPE => "Envie os dados em JSON.",
        _ => "Requisição inválida.",
    };
    ApiError(status, message.into()).into_response()
}

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UserView {
    pub id: Uuid,
    /// Never sent with the view, which goes to other people too: only the
    /// account itself sees it, through [`OwnUserView`].
    #[serde(skip)]
    pub email: String,
    pub name: String,
    pub pronouns: String,
    pub bio: String,
    pub banner: String,
    /// Profile photo URL (from Google or Discord), or null to show initials.
    pub avatar: Option<String>,
    /// `google` or `discord`: the account the photo follows; `gif` for a GIF
    /// from Klipy.
    pub avatar_source: Option<String>,
    /// Still frame of a GIF avatar, for people who prefer reduced motion.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub avatar_still: Option<String>,
    /// A GIF from Klipy over the banner color.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub banner_gif: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub banner_still: Option<String>,
    /// Discord username of an author known only from imported messages.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub discord: Option<String>,
    /// A plugin installed on the server, not a person: it has no profile.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub plugin: bool,
}

impl From<user::Model> for UserView {
    fn from(user: user::Model) -> Self {
        Self {
            id: user.id,
            email: user.email,
            name: user.name,
            pronouns: user.pronouns,
            bio: user.bio,
            banner: user.banner,
            avatar: user.avatar_url,
            avatar_source: user.avatar_source,
            avatar_still: user.avatar_still,
            banner_gif: user.banner_gif,
            banner_still: user.banner_still,
            discord: None,
            plugin: false,
        }
    }
}

/// The signed-in user's own profile: the public view plus the e-mail address.
#[derive(Serialize)]
pub(crate) struct OwnUserView {
    #[serde(flatten)]
    user: UserView,
    email: String,
}

impl From<UserView> for OwnUserView {
    fn from(user: UserView) -> Self {
        Self {
            email: user.email.clone(),
            user,
        }
    }
}

fn user_name(name: &str) -> ApiResult<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() || name.chars().count() > 32 || name.chars().any(char::is_control) {
        return Err(ApiError::bad("O nome deve ter entre 1 e 32 caracteres."));
    }
    Ok(name)
}

fn token_hash(token: &str) -> String {
    format!("{:x}", Sha256::digest(token.as_bytes()))
}

/// Sessions end after this long without use; each use pushes it forward.
const SESSION_LIFETIME: Duration = Duration::days(30);

/// Slides the expiry of a session in use, writing at most once a day.
async fn renew(db: &DatabaseConnection, session: session::Model) -> ApiResult<()> {
    let expires_at = Utc::now() + SESSION_LIFETIME;
    if expires_at - session.expires_at >= Duration::days(1) {
        let mut active: session::ActiveModel = session.into();
        active.expires_at = Set(expires_at);
        active.update(db).await?;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct AuthView {
    user: OwnUserView,
    token: String,
    /// Signed in with Discord and not yet asked what the integration may use.
    discord_consent: bool,
}

async fn new_session(db: &DatabaseConnection, user: UserView) -> ApiResult<Json<AuthView>> {
    let token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    session::ActiveModel {
        token_hash: Set(token_hash(&token)),
        user_id: Set(user.id),
        expires_at: Set(Utc::now() + SESSION_LIFETIME),
    }
    .insert(db)
    .await?;
    Ok(Json(AuthView {
        user: user.into(),
        token,
        discord_consent: false,
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct GoogleClientIds {
    desktop_client_id: Option<String>,
    web_client_id: Option<String>,
}

async fn google_config(State(state): State<AppState>) -> Json<GoogleClientIds> {
    Json(GoogleClientIds {
        desktop_client_id: state.google.desktop.as_ref().map(|c| c.id.clone()),
        web_client_id: state.google.web.as_ref().map(|c| c.id.clone()),
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoogleLogin {
    code: String,
    code_verifier: String,
    redirect_uri: String,
    platform: google::Platform,
}

/// Display name for a new account: the Google name, or the e-mail's local part.
fn google_name(claims: &google::Claims) -> String {
    let local = claims.email.split('@').next().unwrap_or_default();
    [claims.name.as_deref().unwrap_or_default(), local]
        .into_iter()
        .map(|name| name.chars().take(32).collect::<String>())
        .find_map(|name| user_name(&name).ok())
        .unwrap_or_else(|| "Usuário".into())
}

async fn google_login(
    State(state): State<AppState>,
    Json(input): Json<GoogleLogin>,
) -> ApiResult<Json<AuthView>> {
    let client = match input.platform {
        google::Platform::Desktop => state.google.desktop.as_ref(),
        google::Platform::Web => state.google.web.as_ref(),
    }
    .ok_or_else(|| {
        ApiError(
            StatusCode::SERVICE_UNAVAILABLE,
            "O login com Google não está configurado neste servidor.".into(),
        )
    })?;
    if !google::valid_redirect(input.platform, &input.redirect_uri)
        || input.code.is_empty()
        || input.code.len() > 512
        || !(43..=128).contains(&input.code_verifier.len())
    {
        return Err(ApiError::bad("Requisição de login inválida."));
    }
    let claims = google::exchange(
        &state.http,
        &state.google.token_url,
        client,
        &input.code,
        &input.code_verifier,
        &input.redirect_uri,
    )
    .await?;

    let existing = user::Entity::find()
        .filter(user::Column::GoogleSub.eq(&claims.sub))
        .one(&state.db)
        .await?;
    // The photo follows the Google account (refreshed on every sign-in)
    // unless the user chose their Discord photo or a GIF.
    let follows_google =
        |user: &user::Model| !matches!(user.avatar_source.as_deref(), Some("discord" | "gif"));
    let google_source = claims.picture.as_ref().map(|_| "google".to_owned());
    let user = match existing {
        Some(user) if follows_google(&user) && user.avatar_url != claims.picture => {
            let mut active: user::ActiveModel = user.into();
            active.avatar_url = Set(claims.picture.clone());
            active.avatar_source = Set(google_source.clone());
            active.update(&state.db).await?
        }
        Some(user) => user,
        None => match user::Entity::find()
            .filter(user::Column::Email.eq(&claims.email))
            .one(&state.db)
            .await?
        {
            // Accounts created before Google Sign-In (or with Discord) are
            // linked by verified e-mail.
            Some(user) if user.google_sub.is_none() => {
                let keep_photo = !follows_google(&user);
                let mut active: user::ActiveModel = user.into();
                active.google_sub = Set(Some(claims.sub.clone()));
                if !keep_photo {
                    active.avatar_url = Set(claims.picture.clone());
                    active.avatar_source = Set(google_source.clone());
                }
                active.update(&state.db).await?
            }
            Some(_) => {
                return Err(ApiError(
                    StatusCode::CONFLICT,
                    "Este e-mail já está ligado a outra conta Google.".into(),
                ))
            }
            None => {
                user::ActiveModel {
                    id: Set(Uuid::new_v4()),
                    email: Set(claims.email.clone()),
                    name: Set(google_name(&claims)),
                    pronouns: Set(String::new()),
                    bio: Set(String::new()),
                    banner: Set(profile::DEFAULT_BANNER.into()),
                    password_hash: Set(None),
                    google_sub: Set(Some(claims.sub.clone())),
                    avatar_url: Set(claims.picture.clone()),
                    avatar_source: Set(google_source),
                    created_at: Set(Utc::now()),
                    ..Default::default()
                }
                .insert(&state.db)
                .await?
            }
        },
    };
    new_session(&state.db, user.into()).await
}

#[derive(Clone)]
struct SessionHash(String);

async fn authenticate(
    State(state): State<AppState>,
    mut request: Request,
    next: Next,
) -> ApiResult<Response> {
    let token = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .filter(|s| s.len() == 64)
        .ok_or_else(ApiError::unauthorized)?;
    let hash = token_hash(token);
    let session = session::Entity::find_by_id(hash.clone())
        .filter(session::Column::ExpiresAt.gt(Utc::now()))
        .one(&state.db)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    renew(&state.db, session.clone()).await?;
    let user = user::Entity::find_by_id(session.user_id)
        .one(&state.db)
        .await?
        .ok_or_else(ApiError::unauthorized)?;
    request.extensions_mut().insert(UserView::from(user));
    request.extensions_mut().insert(SessionHash(hash));
    Ok(next.run(request).await)
}

async fn me(Extension(user): Extension<UserView>) -> Json<OwnUserView> {
    Json(user.into())
}

async fn logout(
    State(state): State<AppState>,
    Extension(hash): Extension<SessionHash>,
) -> ApiResult<StatusCode> {
    session::Entity::delete_by_id(hash.0.clone())
        .exec(&state.db)
        .await?;
    state.realtime.revoke(&hash.0);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ServerView {
    id: Uuid,
    name: String,
    owner_id: Uuid,
    /// Icon URL (servers imported from Discord), or null for initials.
    icon: Option<String>,
    description: String,
    /// How many people are in the server. Only in the user's server list.
    #[serde(skip_serializing_if = "Option::is_none")]
    member_count: Option<u64>,
    /// How many of them have the app open. Only in the user's server list.
    #[serde(skip_serializing_if = "Option::is_none")]
    online_count: Option<u64>,
}
impl From<server::Model> for ServerView {
    fn from(s: server::Model) -> Self {
        Self {
            id: s.id,
            name: s.name,
            owner_id: s.owner_id,
            icon: s.icon_url,
            description: s.description,
            member_count: None,
            online_count: None,
        }
    }
}

async fn require_member(db: &DatabaseConnection, server_id: Uuid, user_id: Uuid) -> ApiResult<()> {
    if member::Entity::find_by_id((server_id, user_id))
        .one(db)
        .await?
        .is_none()
    {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Você não faz parte deste servidor.".into(),
        ));
    }
    Ok(())
}

async fn list_servers(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
) -> ApiResult<Json<Vec<ServerView>>> {
    let ids: Vec<_> = member::Entity::find()
        .filter(member::Column::UserId.eq(user.id))
        .all(&state.db)
        .await?
        .into_iter()
        .map(|m| m.server_id)
        .collect();
    let servers = server::Entity::find()
        .filter(server::Column::Id.is_in(ids))
        .order_by_asc(server::Column::CreatedAt)
        .order_by_asc(server::Column::Id)
        .all(&state.db)
        .await?;
    // Members and who of them is online, for the "Seus servidores" grid.
    use std::collections::{HashMap, HashSet};
    let memberships = member::Entity::find()
        .filter(member::Column::ServerId.is_in(servers.iter().map(|s| s.id)))
        .all(&state.db)
        .await?;
    let people: HashSet<Uuid> = memberships.iter().map(|m| m.user_id).collect();
    let online = state.realtime.online(&people);
    let mut counts: HashMap<Uuid, (u64, u64)> = HashMap::new();
    for membership in &memberships {
        let count = counts.entry(membership.server_id).or_default();
        count.0 += 1;
        if online.contains(&membership.user_id) {
            count.1 += 1;
        }
    }
    Ok(Json(
        servers
            .into_iter()
            .map(|s| {
                let (members, live) = counts.get(&s.id).copied().unwrap_or_default();
                ServerView {
                    member_count: Some(members),
                    online_count: Some(live),
                    ..ServerView::from(s)
                }
            })
            .collect(),
    ))
}

#[derive(Deserialize)]
struct NameInput {
    name: String,
}

fn server_name(name: &str) -> ApiResult<String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 100 || name.chars().any(char::is_control) {
        return Err(ApiError::bad(
            "O nome do servidor deve ter entre 1 e 100 caracteres.",
        ));
    }
    Ok(name.into())
}

fn channel_name(name: &str) -> ApiResult<String> {
    let name = name.trim().to_lowercase();
    if name.is_empty()
        || name.chars().count() > 64
        || !name
            .chars()
            .all(|c| c.is_alphanumeric() || c == '-' || c == '_')
    {
        return Err(ApiError::bad(
            "Use de 1 a 64 letras, números, hífens ou sublinhados no canal.",
        ));
    }
    Ok(name)
}

async fn create_server(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Json(input): Json<NameInput>,
) -> ApiResult<(StatusCode, Json<InviteView>)> {
    let name = server_name(&input.name)?;
    let view = insert_server(&state, user.id, name, None).await?;
    Ok((StatusCode::CREATED, Json(view)))
}

/// Creates a server owned by `owner`, with its invite.
async fn insert_server(
    state: &AppState,
    owner: Uuid,
    name: String,
    icon: Option<String>,
) -> ApiResult<InviteView> {
    let tx = state.db.begin().await?;
    let server = server::ActiveModel {
        id: Set(Uuid::new_v4()),
        name: Set(name),
        owner_id: Set(owner),
        created_at: Set(Utc::now()),
        icon_url: Set(icon),
        description: Set(String::new()),
    }
    .insert(&tx)
    .await?;
    roles::create_everyone(&tx, server.id).await?;
    member::ActiveModel {
        server_id: Set(server.id),
        user_id: Set(owner),
        joined_at: Set(Utc::now()),
    }
    .insert(&tx)
    .await?;
    let invite = invites::insert(&tx, server.id, owner, invites::Limits::default()).await?;
    tx.commit().await?;
    Ok(invites::view(state, &invite, server))
}

async fn join_invite(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(code): Path<String>,
) -> ApiResult<Json<ServerView>> {
    let (invite, server) = invites::resolve(&state, &code).await?;
    if servers::banned(&state.db, server.id, user.id).await? {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Você foi banido deste servidor.".into(),
        ));
    }
    let member = member::ActiveModel {
        server_id: Set(server.id),
        user_id: Set(user.id),
        joined_at: Set(Utc::now()),
    };
    let tx = state.db.begin().await?;
    let inserted = member::Entity::insert(member)
        .on_conflict(
            OnConflict::columns([member::Column::ServerId, member::Column::UserId])
                .do_nothing()
                .to_owned(),
        )
        .exec_without_returning(&tx)
        .await?;
    // Only someone new spends a use; members opening the link again don't.
    if inserted == 1 {
        invites::spend(&tx, invite.code).await?;
    }
    tx.commit().await?;
    if inserted == 1 {
        // Whoever has the server open sees the newcomer in its people list.
        if let Some(member) = member::Entity::find_by_id((server.id, user.id))
            .one(&state.db)
            .await?
        {
            let view = members::view(&state, &server, &member, user.clone(), Vec::new());
            state.realtime.publish_server(
                server.id,
                serde_json::json!({ "type": "member.joined", "serverId": server.id, "member": view }),
            );
        }
    }
    Ok(Json(server.into()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChannelView {
    id: Uuid,
    /// Null for direct message conversations.
    server_id: Option<Uuid>,
    name: String,
    #[serde(rename = "type")]
    kind: String,
    /// `discord` for channels imported from Discord.
    source: String,
    /// Still importing its Discord history: nobody can send messages yet.
    read_only: bool,
}
impl From<channel::Model> for ChannelView {
    fn from(c: channel::Model) -> Self {
        Self {
            id: c.id,
            server_id: c.server_id,
            name: c.name,
            kind: c.kind,
            source: c.source,
            read_only: false,
        }
    }
}

async fn list_channels(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<ChannelView>>> {
    require_member(&state.db, id, user.id).await?;
    let channels = channel::Entity::find()
        .filter(channel::Column::ServerId.eq(id))
        .order_by_asc(channel::Column::CreatedAt)
        .order_by_asc(channel::Column::Id)
        .all(&state.db)
        .await?;
    let importing = discord::importing(&state.db, id).await?;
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

async fn create_channel(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
    Json(input): Json<ChannelInput>,
) -> ApiResult<(StatusCode, Json<ChannelView>)> {
    roles::require(&state.db, id, user.id, roles::Permission::ManageChannels).await?;
    let name = channel_name(&input.name)?;
    let channel = channel::ActiveModel {
        id: Set(Uuid::new_v4()),
        server_id: Set(Some(id)),
        name: Set(name),
        kind: Set(input.kind.as_str().into()),
        created_by: Set(user.id),
        created_at: Set(Utc::now()),
        source: Set("local".into()),
    }
    .insert(&state.db)
    .await?;
    let view = ChannelView::from(channel);
    state.realtime.publish_server(
        id,
        serde_json::json!({ "type": "channel.created", "channel": view }),
    );
    Ok((StatusCode::CREATED, Json(view)))
}

/// A server's channel that whoever has Gerenciar canais may change.
async fn managed_channel(
    state: &AppState,
    id: Uuid,
    user: Uuid,
) -> ApiResult<(Uuid, channel::Model)> {
    let channel = channel::Entity::find_by_id(id)
        .one(&state.db)
        .await?
        .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Canal não encontrado.".into()))?;
    let server = server_of(&channel)?;
    roles::require(&state.db, server, user, roles::Permission::ManageChannels).await?;
    Ok((server, channel))
}

#[derive(Deserialize)]
struct ChannelUpdate {
    name: String,
}

/// Renames a text or voice channel; everyone on the server sees it.
async fn update_channel(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
    Json(input): Json<ChannelUpdate>,
) -> ApiResult<Json<ChannelView>> {
    let (server, channel) = managed_channel(&state, id, user.id).await?;
    let name = channel_name(&input.name)?;
    let mut active: channel::ActiveModel = channel.into();
    active.name = Set(name);
    let channel = active.update(&state.db).await?;
    let importing = discord::importing(&state.db, server).await?;
    let view = ChannelView {
        read_only: importing.contains(&channel.id),
        ..channel.into()
    };
    state.realtime.publish_server(
        server,
        serde_json::json!({ "type": "channel.updated", "channel": view }),
    );
    Ok(Json(view))
}

/// Deletes a channel with its messages for everyone; its call ends.
async fn remove_channel(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let (server, channel) = managed_channel(&state, id, user.id).await?;
    // Messages, read marks and Discord imports go with it (ON DELETE CASCADE).
    channel::Entity::delete_by_id(channel.id)
        .exec(&state.db)
        .await?;
    // Every member, so unread badges of servers they aren't viewing go too.
    state.realtime.publish_users(
        &servers::member_ids(&state.db, server).await?,
        serde_json::json!({ "type": "channel.deleted", "serverId": server, "channelId": channel.id }),
    );
    state.realtime.remove_channel(channel.id);
    Ok(StatusCode::NO_CONTENT)
}

#[derive(Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum ChannelKind {
    #[default]
    Text,
    Voice,
}

impl ChannelKind {
    fn as_str(&self) -> &'static str {
        match self {
            Self::Text => "text",
            Self::Voice => "voice",
        }
    }
}

#[derive(Deserialize)]
struct ChannelInput {
    name: String,
    #[serde(default, rename = "type")]
    kind: ChannelKind,
}

/// Channels that hold messages: text channels, direct messages and the room
/// chat of voice channels.
const MESSAGES: &str = "messages";

/// Whether an operation on channels of `kind` accepts a channel of `actual`.
fn kind_allows(kind: &str, actual: &str) -> bool {
    match kind {
        // Direct messages hold messages like text channels do.
        "text" => matches!(actual, "text" | "dm"),
        MESSAGES => matches!(actual, "text" | "dm" | "voice"),
        _ => kind == actual,
    }
}

/// `kind` is a channel type, or [`MESSAGES`] for any channel with messages.
async fn require_channel(
    db: &DatabaseConnection,
    id: Uuid,
    user: Uuid,
    kind: &str,
) -> ApiResult<channel::Model> {
    let channel = channel::Entity::find_by_id(id)
        .one(db)
        .await?
        .ok_or_else(|| ApiError(StatusCode::NOT_FOUND, "Canal não encontrado.".into()))?;
    match channel.server_id {
        Some(server) => require_member(db, server, user).await?,
        None => {
            dms::require_participant(db, channel.id, user).await?;
        }
    }
    if !kind_allows(kind, &channel.kind) {
        return Err(ApiError::bad(
            "Este tipo de canal não suporta esta operação.",
        ));
    }
    Ok(channel)
}

/// The server of a channel that must belong to one (anything but a DM).
fn server_of(channel: &channel::Model) -> ApiResult<Uuid> {
    channel
        .server_id
        .ok_or_else(|| ApiError::bad("Este tipo de canal não suporta esta operação."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_own_view_carries_the_email() {
        let user = UserView {
            id: Uuid::nil(),
            email: "ana@example.com".into(),
            name: "Ana".into(),
            ..Default::default()
        };
        let public = serde_json::to_value(&user).unwrap();
        assert!(public.get("email").is_none(), "{public}");
        assert_eq!(public["name"], "Ana");
        let own = serde_json::to_value(OwnUserView::from(user)).unwrap();
        assert_eq!(own["email"], "ana@example.com");
        assert_eq!(own["name"], "Ana");
    }

    #[tokio::test]
    async fn rejections_do_not_leak_details() {
        use axum::body::Body;
        use tower::ServiceExt;
        let state = AppState::new(
            DatabaseConnection::Disconnected,
            "https://noxxie.example".into(),
            google::GoogleConfig {
                desktop: None,
                web: None,
                token_url: String::new(),
            },
        );
        let app = router(state, vec![]);
        let cases = [
            // Malformed JSON, a missing field, the wrong content type, a bad
            // UUID in the path and a body over the limit.
            (
                "/api/auth/google",
                "application/json",
                "{".to_owned(),
                StatusCode::BAD_REQUEST,
            ),
            (
                "/api/auth/google",
                "application/json",
                "{}".to_owned(),
                StatusCode::UNPROCESSABLE_ENTITY,
            ),
            (
                "/api/auth/google",
                "text/plain",
                "oi".to_owned(),
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
            ),
            (
                "/api/files/nao-e-uuid/a.png",
                "",
                String::new(),
                StatusCode::BAD_REQUEST,
            ),
            (
                "/api/auth/google",
                "application/json",
                "x".repeat(20 * 1024),
                StatusCode::PAYLOAD_TOO_LARGE,
            ),
        ];
        for (path, kind, body, expected) in cases {
            let method = if path.starts_with("/api/files") {
                "GET"
            } else {
                "POST"
            };
            let mut request = Request::builder().method(method).uri(path);
            if !kind.is_empty() {
                request = request.header(header::CONTENT_TYPE, kind);
            }
            let response = app
                .clone()
                .oneshot(request.body(Body::from(body)).unwrap())
                .await
                .unwrap();
            assert_eq!(response.status(), expected, "{path} {kind}");
            assert_eq!(
                response.headers()[header::CONTENT_TYPE],
                "application/json",
                "{path} {kind}"
            );
            let body = axum::body::to_bytes(response.into_body(), 4096)
                .await
                .unwrap();
            let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
            let error = json["error"].as_str().unwrap();
            for leak in ["deserialize", "field", "UUID", "line", "length limit"] {
                assert!(!error.contains(leak), "{path}: {error}");
            }
        }
    }
}
