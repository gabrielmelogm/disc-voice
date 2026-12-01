//! Plugins: services that third parties run on their own infrastructure and
//! that talk to the API. A plugin is not a bot: it has no account, is not a
//! member and has no roles. Its manifest declares the features it uses (see
//! [`features`]); a server approves them when installing it, and the plugin
//! API (`/plugin/v1`, see [`api`]) refuses anything else.
//!
//! Each installation has its own token, which the API delivers to the
//! plugin's endpoint, so a plugin only reaches the servers it is installed on.
//! Deliveries are signed: `X-Noxxie-Signature` is `sha256=` and the hex
//! HMAC-SHA256 of `{X-Noxxie-Timestamp}.{body}`, keyed with the hex SHA-256
//! of the plugin's secret.

pub(crate) mod api;
pub(crate) mod features;
pub(crate) mod manifest;

use super::*;
use crate::entities::{plugin, plugin_installation};
use axum::body::Bytes;
use features::{Feature, Risk};
use hmac::{Hmac, Mac};
use manifest::PluginManifest;
use std::{
    collections::BTreeSet,
    net::{IpAddr, SocketAddr},
};

/// Largest manifest accepted: 25 commands with 10 options each fit.
pub(crate) const MAX_MANIFEST_BYTES: usize = 64 * 1024;
/// Most plugins one person may register.
const MAX_PLUGINS_PER_OWNER: u64 = 20;
/// Prefix of installation tokens, so they are never confused with sessions.
const TOKEN_PREFIX: &str = "nxp_";
const SECRET_PREFIX: &str = "nxs_";

fn random_key(prefix: &str) -> String {
    format!(
        "{prefix}{}{}",
        Uuid::new_v4().simple(),
        Uuid::new_v4().simple()
    )
}

fn plugin_missing() -> ApiError {
    ApiError(StatusCode::NOT_FOUND, "Plugin não encontrado.".into())
}

fn not_installed() -> ApiError {
    ApiError(
        StatusCode::NOT_FOUND,
        "Este plugin não está instalado neste servidor.".into(),
    )
}

/// The stored manifest, which passed [`PluginManifest::validate`].
fn stored_manifest(plugin: &plugin::Model) -> ApiResult<PluginManifest> {
    serde_json::from_value(plugin.manifest.clone()).map_err(ApiError::internal)
}

/// The features an installation may use: those approved that the current
/// manifest still declares.
fn granted(
    installation: &plugin_installation::Model,
    manifest: &PluginManifest,
) -> BTreeSet<Feature> {
    let approved: BTreeSet<Feature> =
        serde_json::from_value(installation.granted_features.clone()).unwrap_or_default();
    manifest
        .features
        .keys()
        .into_iter()
        .filter(|f| approved.contains(f))
        .collect()
}

/// A feature as the consent screen shows it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct FeatureView {
    key: Feature,
    label: &'static str,
    risk: Risk,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
    /// Realtime events the plugin receives with it.
    events: &'static [&'static str],
}

/// The declared features, riskiest first.
fn consent(manifest: &PluginManifest) -> Vec<FeatureView> {
    let mut features: Vec<FeatureView> = manifest
        .features
        .declared()
        .into_iter()
        .map(|(key, reason)| FeatureView {
            key,
            label: key.label(),
            risk: key.risk(),
            reason: reason.map(str::to_owned),
            events: key.events(),
        })
        .collect();
    features.sort_by_key(|f| std::cmp::Reverse(f.risk));
    features
}

/// What anyone about to install a plugin sees.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PluginView {
    id: Uuid,
    slug: String,
    name: String,
    version: String,
    description: String,
    author: manifest::Author,
    icon: Option<String>,
    features: Vec<FeatureView>,
}

fn view(plugin: &plugin::Model) -> ApiResult<PluginView> {
    let manifest = stored_manifest(plugin)?;
    Ok(PluginView {
        id: plugin.id,
        slug: plugin.slug.clone(),
        name: plugin.name.clone(),
        icon: plugin.icon_url.clone(),
        features: consent(&manifest),
        version: manifest.version,
        description: manifest.description,
        author: manifest.author,
    })
}

/// A plugin as the person who develops it sees it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct OwnPluginView {
    id: Uuid,
    icon: Option<String>,
    manifest: PluginManifest,
    /// Servers where it is installed.
    installations: u64,
    created_at: chrono::DateTime<Utc>,
    updated_at: chrono::DateTime<Utc>,
    /// Only when it is created or the secret changes: it is never shown again.
    #[serde(skip_serializing_if = "Option::is_none")]
    secret: Option<String>,
}

async fn own_view(
    db: &DatabaseConnection,
    plugin: plugin::Model,
    secret: Option<String>,
) -> ApiResult<OwnPluginView> {
    use sea_orm::PaginatorTrait;
    let installations = plugin_installation::Entity::find()
        .filter(plugin_installation::Column::PluginId.eq(plugin.id))
        .count(db)
        .await?;
    Ok(OwnPluginView {
        id: plugin.id,
        manifest: stored_manifest(&plugin)?,
        icon: plugin.icon_url,
        installations,
        created_at: plugin.created_at,
        updated_at: plugin.updated_at,
        secret,
    })
}

fn read_manifest(body: &[u8]) -> ApiResult<PluginManifest> {
    let manifest = manifest::parse(body).map_err(|e| ApiError(StatusCode::BAD_REQUEST, e))?;
    manifest
        .validate()
        .map_err(|e| ApiError(StatusCode::BAD_REQUEST, e))?;
    Ok(manifest)
}

/// A plugin that `user` develops; `403` for anyone else.
async fn owned(db: &DatabaseConnection, id: Uuid, user: Uuid) -> ApiResult<plugin::Model> {
    let plugin = plugin::Entity::find_by_id(id)
        .one(db)
        .await?
        .ok_or_else(plugin_missing)?;
    if plugin.owner_id != user {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Só quem desenvolve o plugin pode alterá-lo.".into(),
        ));
    }
    Ok(plugin)
}

/// The URL of the manifest's icon. A new image leaves the developer's gallery
/// (like a server icon); the same one as before stays.
async fn icon_url(
    tx: &sea_orm::DatabaseTransaction,
    owner: Uuid,
    manifest: &PluginManifest,
    before: Option<(&PluginManifest, Option<String>)>,
) -> ApiResult<Option<String>> {
    match (manifest.icon, before) {
        (None, _) => Ok(None),
        (Some(icon), Some((previous, url))) if previous.icon == Some(icon) => Ok(url),
        (Some(icon), _) => {
            let file = crate::servers::icon_file(tx, owner, icon).await?;
            Ok(Some(files::url(file.id, &file.name)))
        }
    }
}

fn slug_taken(slug: &str) -> ApiError {
    ApiError(
        StatusCode::CONFLICT,
        format!("Já existe um plugin com o id `{slug}`. Escolha outro."),
    )
}

/// `POST /plugins`: registers a plugin from its manifest. The answer carries
/// the secret, which is shown only this once.
pub(crate) async fn create(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    body: Bytes,
) -> ApiResult<(StatusCode, Json<OwnPluginView>)> {
    use sea_orm::PaginatorTrait;
    let manifest = read_manifest(&body)?;
    let count = plugin::Entity::find()
        .filter(plugin::Column::OwnerId.eq(user.id))
        .count(&state.db)
        .await?;
    if count >= MAX_PLUGINS_PER_OWNER {
        return Err(ApiError::bad(
            "Você já tem o máximo de 20 plugins. Exclua um para criar outro.",
        ));
    }
    if plugin::Entity::find()
        .filter(plugin::Column::Slug.eq(&manifest.id))
        .one(&state.db)
        .await?
        .is_some()
    {
        return Err(slug_taken(&manifest.id));
    }
    let secret = random_key(SECRET_PREFIX);
    let tx = state.db.begin().await?;
    let icon = icon_url(&tx, user.id, &manifest, None).await?;
    let now = Utc::now();
    let row = plugin::ActiveModel {
        id: Set(Uuid::new_v4()),
        owner_id: Set(user.id),
        slug: Set(manifest.id.clone()),
        name: Set(manifest.name.trim().into()),
        icon_url: Set(icon),
        manifest: Set(serde_json::to_value(&manifest).map_err(ApiError::internal)?),
        manifest_version: Set(manifest.manifest_version.into()),
        secret_hash: Set(token_hash(&secret)),
        created_at: Set(now),
        updated_at: Set(now),
    }
    .insert(&tx)
    .await
    .map_err(|e| match e.sql_err() {
        Some(SqlErr::UniqueConstraintViolation(_)) => slug_taken(&manifest.id),
        _ => e.into(),
    })?;
    tx.commit().await?;
    Ok((
        StatusCode::CREATED,
        Json(own_view(&state.db, row, Some(secret)).await?),
    ))
}

/// `GET /plugins`: the plugins the user develops.
pub(crate) async fn mine(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
) -> ApiResult<Json<Vec<OwnPluginView>>> {
    let rows = plugin::Entity::find()
        .filter(plugin::Column::OwnerId.eq(user.id))
        .order_by_asc(plugin::Column::CreatedAt)
        .all(&state.db)
        .await?;
    let mut views = Vec::with_capacity(rows.len());
    for row in rows {
        views.push(own_view(&state.db, row, None).await?);
    }
    Ok(Json(views))
}

/// `GET /plugins/{id}`: what the consent screen shows before installing.
pub(crate) async fn show(
    State(state): State<AppState>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<PluginView>> {
    let plugin = plugin::Entity::find_by_id(id)
        .one(&state.db)
        .await?
        .ok_or_else(plugin_missing)?;
    Ok(Json(view(&plugin)?))
}

/// `PUT /plugins/{id}`: a new version of the manifest. Features it no longer
/// declares stop working at once; new ones wait for each server to approve
/// them again.
pub(crate) async fn update(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
    body: Bytes,
) -> ApiResult<Json<OwnPluginView>> {
    let plugin = owned(&state.db, id, user.id).await?;
    let manifest = read_manifest(&body)?;
    if manifest.id != plugin.slug {
        return Err(ApiError::bad(
            "O `id` do manifesto não pode mudar. Crie outro plugin para usar um id novo.",
        ));
    }
    let previous = stored_manifest(&plugin)?;
    let declared: BTreeSet<Feature> = manifest.features.keys().into_iter().collect();
    let tx = state.db.begin().await?;
    let icon = icon_url(
        &tx,
        user.id,
        &manifest,
        Some((&previous, plugin.icon_url.clone())),
    )
    .await?;
    let replaced = plugin
        .icon_url
        .as_deref()
        .filter(|old| icon.as_deref() != Some(*old))
        .and_then(files::stored_id);
    // Approvals of removed features go, so declaring them again asks anew.
    let installations = plugin_installation::Entity::find()
        .filter(plugin_installation::Column::PluginId.eq(plugin.id))
        .all(&tx)
        .await?;
    for installation in installations {
        let approved: BTreeSet<Feature> =
            serde_json::from_value(installation.granted_features.clone()).unwrap_or_default();
        let kept: BTreeSet<Feature> = approved.intersection(&declared).copied().collect();
        if kept != approved {
            let mut active: plugin_installation::ActiveModel = installation.into();
            active.granted_features = Set(serde_json::to_value(&kept).map_err(ApiError::internal)?);
            active.update(&tx).await?;
        }
    }
    let mut active: plugin::ActiveModel = plugin.into();
    active.name = Set(manifest.name.trim().into());
    active.icon_url = Set(icon);
    active.manifest = Set(serde_json::to_value(&manifest).map_err(ApiError::internal)?);
    active.manifest_version = Set(manifest.manifest_version.into());
    active.updated_at = Set(Utc::now());
    let row = active.update(&tx).await?;
    tx.commit().await?;
    if let Some(old) = replaced {
        files::discard(&state, old).await;
    }
    Ok(Json(own_view(&state.db, row, None).await?))
}

/// `POST /plugins/{id}/secret`: replaces the secret; the old one stops
/// signing deliveries.
pub(crate) async fn rotate_secret(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<OwnPluginView>> {
    let plugin = owned(&state.db, id, user.id).await?;
    let secret = random_key(SECRET_PREFIX);
    let mut active: plugin::ActiveModel = plugin.into();
    active.secret_hash = Set(token_hash(&secret));
    active.updated_at = Set(Utc::now());
    let row = active.update(&state.db).await?;
    Ok(Json(own_view(&state.db, row, Some(secret)).await?))
}

/// `DELETE /plugins/{id}`: removes the plugin from every server, with the
/// messages it sent.
pub(crate) async fn remove(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
) -> ApiResult<StatusCode> {
    let plugin = owned(&state.db, id, user.id).await?;
    plugin::Entity::delete_by_id(plugin.id)
        .exec(&state.db)
        .await?;
    if let Some(icon) = plugin.icon_url.as_deref().and_then(files::stored_id) {
        files::discard(&state, icon).await;
    }
    Ok(StatusCode::NO_CONTENT)
}

/// A plugin installed on a server, as whoever manages the server sees it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct InstallationView {
    id: Uuid,
    plugin: PluginView,
    installed_by: Option<Uuid>,
    created_at: chrono::DateTime<Utc>,
    approved_version: String,
    /// What the plugin may do on the server.
    granted: Vec<Feature>,
    /// Declared after the approval: the server sees "Este plugin pede novas
    /// permissões" until it approves them by installing again.
    pending: Vec<Feature>,
}

fn installation_view(
    installation: &plugin_installation::Model,
    plugin: &plugin::Model,
) -> ApiResult<InstallationView> {
    let manifest = stored_manifest(plugin)?;
    let granted = granted(installation, &manifest);
    Ok(InstallationView {
        id: installation.id,
        plugin: view(plugin)?,
        installed_by: installation.installed_by,
        created_at: installation.created_at,
        approved_version: installation.approved_version.clone(),
        pending: manifest
            .features
            .keys()
            .into_iter()
            .filter(|f| !granted.contains(f))
            .collect(),
        granted: granted.into_iter().collect(),
    })
}

/// Who may install and remove plugins: whoever has Gerenciar servidor.
async fn manager(
    db: &DatabaseConnection,
    server: Uuid,
    user: Uuid,
) -> ApiResult<(server::Model, roles::Access)> {
    let server = roles::find_server(db, server).await?;
    let access = roles::access(db, &server, user).await?;
    if !access.has(roles::Permission::ManageServer) {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            "Você precisa da permissão Gerenciar servidor para cuidar dos plugins.".into(),
        ));
    }
    Ok((server, access))
}

/// `GET /servers/{id}/plugins`.
pub(crate) async fn installed(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path(id): Path<Uuid>,
) -> ApiResult<Json<Vec<InstallationView>>> {
    manager(&state.db, id, user.id).await?;
    let rows = plugin_installation::Entity::find()
        .filter(plugin_installation::Column::ServerId.eq(id))
        .order_by_asc(plugin_installation::Column::CreatedAt)
        .all(&state.db)
        .await?;
    let plugins: std::collections::HashMap<Uuid, plugin::Model> = plugin::Entity::find()
        .filter(plugin::Column::Id.is_in(rows.iter().map(|r| r.plugin_id)))
        .all(&state.db)
        .await?
        .into_iter()
        .map(|p| (p.id, p))
        .collect();
    let mut views = Vec::with_capacity(rows.len());
    for row in &rows {
        if let Some(plugin) = plugins.get(&row.plugin_id) {
            views.push(installation_view(row, plugin)?);
        }
    }
    Ok(Json(views))
}

/// What the consent screen approved.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Approval {
    /// Every feature the manifest declares, as shown to the person: if the
    /// plugin changed since, the installation is refused.
    features: Vec<Feature>,
}

/// `POST /servers/{id}/plugins/{plugin}`: installs the plugin with the
/// features the person approved, or approves the new features of one already
/// installed. A new installation's token goes to the plugin's endpoint.
pub(crate) async fn install(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path((id, plugin_id)): Path<(Uuid, Uuid)>,
    Json(input): Json<Approval>,
) -> ApiResult<(StatusCode, Json<InstallationView>)> {
    if input.features.len() > Feature::ALL.len() {
        return Err(ApiError::bad("Lista de permissões inválida."));
    }
    let (server, access) = manager(&state.db, id, user.id).await?;
    let plugin = plugin::Entity::find_by_id(plugin_id)
        .one(&state.db)
        .await?
        .ok_or_else(plugin_missing)?;
    let manifest = stored_manifest(&plugin)?;
    let declared: BTreeSet<Feature> = manifest.features.keys().into_iter().collect();
    let approved: BTreeSet<Feature> = input.features.into_iter().collect();
    if approved != declared {
        return Err(ApiError(
            StatusCode::CONFLICT,
            "As permissões do plugin mudaram. Revise a lista e aprove de novo.".into(),
        ));
    }
    let high: Vec<&str> = declared
        .iter()
        .filter(|f| f.risk() == Risk::High)
        .map(|f| f.label())
        .collect();
    if !high.is_empty() && !access.owner {
        return Err(ApiError(
            StatusCode::FORBIDDEN,
            format!(
                "Só o dono do servidor pode conceder: {}.",
                high.join("; ").to_lowercase()
            ),
        ));
    }
    let granted_json = serde_json::to_value(&declared).map_err(ApiError::internal)?;
    let existing = plugin_installation::Entity::find()
        .filter(plugin_installation::Column::PluginId.eq(plugin.id))
        .filter(plugin_installation::Column::ServerId.eq(server.id))
        .one(&state.db)
        .await?;
    if let Some(existing) = existing {
        let mut active: plugin_installation::ActiveModel = existing.into();
        active.granted_features = Set(granted_json);
        active.approved_version = Set(manifest.version.clone());
        let row = active.update(&state.db).await?;
        return Ok((StatusCode::OK, Json(installation_view(&row, &plugin)?)));
    }

    let token = random_key(TOKEN_PREFIX);
    let installation_id = Uuid::new_v4();
    let delivery = serde_json::json!({
        "type": "installation.created",
        "installationId": installation_id,
        "serverId": server.id,
        "serverName": server.name,
        "features": declared,
        "token": token,
    });
    // The plugin must confirm it got the token; otherwise nothing is kept.
    if let Err(error) = deliver(&state, &plugin, &manifest.endpoint, &delivery).await {
        tracing::warn!(plugin = %plugin.id, %error, "O plugin não recebeu a instalação");
        return Err(ApiError(
            StatusCode::BAD_GATEWAY,
            "O plugin não confirmou a instalação. Tente de novo mais tarde.".into(),
        ));
    }
    let row = plugin_installation::ActiveModel {
        id: Set(installation_id),
        plugin_id: Set(plugin.id),
        server_id: Set(server.id),
        installed_by: Set(Some(user.id)),
        granted_features: Set(granted_json),
        approved_version: Set(manifest.version.clone()),
        token_hash: Set(token_hash(&token)),
        created_at: Set(Utc::now()),
    }
    .insert(&state.db)
    .await
    .map_err(|e| match e.sql_err() {
        Some(SqlErr::UniqueConstraintViolation(_)) => ApiError(
            StatusCode::CONFLICT,
            "Este plugin já está instalado neste servidor.".into(),
        ),
        _ => e.into(),
    })?;
    Ok((StatusCode::CREATED, Json(installation_view(&row, &plugin)?)))
}

/// `DELETE /servers/{id}/plugins/{plugin}`: revokes the installation's token.
pub(crate) async fn uninstall(
    State(state): State<AppState>,
    Extension(user): Extension<UserView>,
    Path((id, plugin_id)): Path<(Uuid, Uuid)>,
) -> ApiResult<StatusCode> {
    manager(&state.db, id, user.id).await?;
    let installation = plugin_installation::Entity::find()
        .filter(plugin_installation::Column::PluginId.eq(plugin_id))
        .filter(plugin_installation::Column::ServerId.eq(id))
        .one(&state.db)
        .await?
        .ok_or_else(not_installed)?;
    plugin_installation::Entity::delete_by_id(installation.id)
        .exec(&state.db)
        .await?;
    // Telling the plugin is a courtesy: the token already stopped working.
    if let Some(plugin) = plugin::Entity::find_by_id(plugin_id).one(&state.db).await? {
        if let Ok(manifest) = stored_manifest(&plugin) {
            let state = state.clone();
            tokio::spawn(async move {
                let delivery = serde_json::json!({
                    "type": "installation.deleted",
                    "installationId": installation.id,
                    "serverId": installation.server_id,
                });
                if let Err(error) = deliver(&state, &plugin, &manifest.endpoint, &delivery).await {
                    tracing::debug!(plugin = %plugin.id, %error, "Aviso de remoção não entregue");
                }
            });
        }
    }
    Ok(StatusCode::NO_CONTENT)
}

/// Addresses on the public internet; the API never calls anything else on a
/// plugin's behalf.
fn public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, ..] = ip.octets();
            !(ip.is_loopback()
                || ip.is_private()
                || ip.is_link_local()
                || ip.is_unspecified()
                || ip.is_broadcast()
                || ip.is_multicast()
                || ip.is_documentation()
                || a == 0
                // Carrier-grade NAT (100.64.0.0/10).
                || (a == 100 && (64..128).contains(&b)))
        }
        IpAddr::V6(ip) => match ip.to_ipv4_mapped() {
            Some(v4) => public_ip(IpAddr::V4(v4)),
            None => {
                let first = ip.segments()[0];
                !(ip.is_loopback()
                    || ip.is_unspecified()
                    || ip.is_multicast()
                    || (first & 0xfe00) == 0xfc00
                    || (first & 0xffc0) == 0xfe80)
            }
        },
    }
}

/// POSTs a signed event to the plugin's endpoint and waits for a `2xx`.
/// The address is resolved and checked first, and the request goes to that
/// address (no redirects), so a plugin can't point the API at the internal
/// network. The error is only for the log.
async fn deliver(
    state: &AppState,
    plugin: &plugin::Model,
    endpoint: &str,
    body: &serde_json::Value,
) -> Result<(), String> {
    let mut url = manifest::endpoint(endpoint)?;
    let host = url.host_str().ok_or("sem host")?.to_owned();
    let port = url.port_or_known_default().ok_or("sem porta")?;
    let address = if state.local_plugin_endpoints {
        url.set_scheme("http").map_err(|_| "esquema")?;
        SocketAddr::from(([127, 0, 0, 1], port))
    } else {
        let addresses: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), port))
            .await
            .map_err(|e| format!("DNS: {e}"))?
            .collect();
        if addresses.is_empty() || !addresses.iter().all(|a| public_ip(a.ip())) {
            return Err(format!("{host} não aponta para um endereço público"));
        }
        addresses[0]
    };
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .resolve(&host, address)
        .build()
        .map_err(|e| e.to_string())?;
    let body = body.to_string();
    let timestamp = Utc::now().timestamp().to_string();
    let mut mac = Hmac::<Sha256>::new_from_slice(plugin.secret_hash.as_bytes())
        .expect("HMAC accepts any key length");
    mac.update(format!("{timestamp}.{body}").as_bytes());
    let signature: String = mac
        .finalize()
        .into_bytes()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    let response = client
        .post(url)
        .header(header::CONTENT_TYPE, "application/json")
        .header("X-Noxxie-Timestamp", timestamp)
        .header("X-Noxxie-Signature", format!("sha256={signature}"))
        .body(body)
        .send()
        .await
        .map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("respondeu {}", response.status()));
    }
    Ok(())
}

/// The installation behind a plugin API request.
#[derive(Clone, Debug)]
pub(crate) struct Installation {
    pub plugin: Uuid,
    pub server: Uuid,
    pub features: BTreeSet<Feature>,
}

impl Installation {
    /// `403` unless the server granted this feature.
    pub fn require(&self, feature: Feature) -> ApiResult<()> {
        if !self.features.contains(&feature) {
            return Err(ApiError(
                StatusCode::FORBIDDEN,
                format!(
                    "Este plugin não tem a permissão “{}” neste servidor.",
                    feature.label()
                ),
            ));
        }
        Ok(())
    }
}

fn invalid_token() -> ApiError {
    ApiError(
        StatusCode::UNAUTHORIZED,
        "Token de plugin inválido ou revogado.".into(),
    )
}

/// Resolves the installation token of `/plugin/v1` requests. Requests then
/// count against the installation's limits.
pub(crate) async fn authenticate(
    State(state): State<AppState>,
    mut request: Request,
    next: Next,
) -> ApiResult<Response> {
    let token = request
        .headers()
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "))
        .filter(|s| s.starts_with(TOKEN_PREFIX) && s.len() == TOKEN_PREFIX.len() + 64)
        .ok_or_else(invalid_token)?;
    let installation = plugin_installation::Entity::find()
        .filter(plugin_installation::Column::TokenHash.eq(token_hash(token)))
        .one(&state.db)
        .await?
        .ok_or_else(invalid_token)?;
    let plugin = plugin::Entity::find_by_id(installation.plugin_id)
        .one(&state.db)
        .await?
        .ok_or_else(invalid_token)?;
    let manifest = stored_manifest(&plugin)?;
    request
        .extensions_mut()
        .insert(rate_limit::PluginInstallation(installation.id));
    request.extensions_mut().insert(Installation {
        plugin: plugin.id,
        server: installation.server_id,
        features: granted(&installation, &manifest),
    });
    Ok(next.run(request).await)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_public_addresses_are_called() {
        for ip in [
            "127.0.0.1",
            "10.1.2.3",
            "172.18.0.3",
            "192.168.0.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "::1",
            "fd00::1",
            "fe80::1",
            "::ffff:127.0.0.1",
        ] {
            assert!(!public_ip(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111"] {
            assert!(public_ip(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn keys_do_not_look_like_sessions() {
        let token = random_key(TOKEN_PREFIX);
        assert!(token.starts_with("nxp_"));
        assert_eq!(token.len(), TOKEN_PREFIX.len() + 64);
        assert_ne!(token, random_key(TOKEN_PREFIX));
    }
}
