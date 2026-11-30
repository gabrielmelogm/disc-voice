use disc_api::{
    discord::DiscordConfig, google::GoogleConfig, klipy::KlipyConfig, migration::Migrator, router,
    storage::BucketConfig, turn::CloudflareTurnConfig, AppState,
};
use sea_orm::{ConnectOptions, Database};
use sea_orm_migration::MigratorTrait;
use std::{env, path::PathBuf, time::Duration};
use tower_http::services::{ServeDir, ServeFile};

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    dotenvy::dotenv().ok();
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "disc_api=info,tower_http=info".into()),
        )
        .init();
    let database_url = env::var("DATABASE_URL").map_err(|_| {
        "DATABASE_URL não está definida. Copie .env.example para .env na raiz do projeto."
    })?;
    let mut options = ConnectOptions::new(database_url);
    options
        .max_connections(10)
        .connect_timeout(Duration::from_secs(10))
        .sqlx_logging(false);
    let db = Database::connect(options).await.map_err(|error| {
        format!(
            "Não foi possível conectar ao PostgreSQL ({error}). \
             Inicie o banco com `npm run db:up` e confira se DATABASE_URL e \
             POSTGRES_PORT no .env apontam para a mesma porta."
        )
    })?;
    Migrator::up(&db, None).await.map_err(|error| {
        format!("Conectou ao PostgreSQL, mas não foi possível aplicar as migrações: {error}")
    })?;
    let web_url = env::var("PUBLIC_WEB_URL").unwrap_or_else(|_| "http://localhost:3001".into());
    let url = axum::http::Uri::try_from(&web_url)?;
    if !matches!(url.scheme_str(), Some("http" | "https"))
        || url.authority().is_none()
        || url.path() != "/"
        || url.query().is_some()
    {
        return Err("PUBLIC_WEB_URL deve ser uma origem HTTP(S), sem caminho ou query.".into());
    }
    let web_url = web_url.trim_end_matches('/').to_owned();
    let configured = env::var("CORS_ORIGINS")
        .ok()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| "http://localhost:1420,http://127.0.0.1:1420,https://tauri.localhost,http://tauri.localhost,tauri://localhost".into());
    // The public web origin always serves the bundled client, so it must be
    // accepted by CORS and by the realtime WebSocket origin check.
    let origins: Vec<axum::http::HeaderValue> = std::iter::once(web_url.as_str())
        .chain(configured.split(','))
        .map(|s| s.trim().trim_end_matches('/'))
        .filter(|s| !s.is_empty())
        .map(str::parse)
        .collect::<Result<_, _>>()?;
    let dist = PathBuf::from(env::var("WEB_DIST").unwrap_or_else(|_| "apps/desktop/dist".into()));
    let google = GoogleConfig::from_env();
    if google.desktop.is_none() && google.web.is_none() {
        tracing::warn!(
            "Login com Google desativado: defina GOOGLE_DESKTOP_CLIENT_ID/SECRET e GOOGLE_WEB_CLIENT_ID/SECRET."
        );
    }
    let mut state = AppState::new(db, web_url, google)
        .with_rate_limits()
        .with_uploads(env::var("UPLOADS_DIR").unwrap_or_else(|_| "data/uploads".into()));
    match DiscordConfig::from_env() {
        Some(config) => {
            // Discord only accepts redirects registered exactly as sent.
            tracing::info!(
                redirect = %format!("{}{}", state.web_url, disc_api::discord::CALLBACK_PATH),
                "Integração com o Discord ativa: cadastre este redirect em OAuth2 > Redirects no Developer Portal"
            );
            state = state.with_discord(config);
            disc_api::discord::spawn(&state);
        }
        None => tracing::warn!(
            "Integração com o Discord desativada: defina DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET e DISCORD_BOT_TOKEN."
        ),
    }
    match CloudflareTurnConfig::from_env() {
        Some(config) => {
            tracing::info!("TURN da Cloudflare ativo para chamadas de voz");
            state = state.with_cloudflare_turn(config);
        }
        None if env::var("TURN_URLS").is_ok_and(|urls| !urls.trim().is_empty()) => {}
        None => tracing::warn!(
            "Nenhum TURN configurado: a voz só conecta quando os participantes alcançam um ao outro direto. \
             Defina CLOUDFLARE_TURN_KEY_ID/CLOUDFLARE_TURN_API_TOKEN ou TURN_URLS/TURN_SECRET."
        ),
    }
    match BucketConfig::from_env() {
        Some(config) => {
            tracing::info!(bucket = %config.bucket, "Arquivos dos chats no bucket S3");
            state = state.with_bucket(config);
        }
        None => tracing::warn!(
            "Arquivos dos chats no disco da API: defina FILES_BUCKET, FILES_REGION, FILES_ACCESS_KEY_ID e FILES_SECRET_ACCESS_KEY para usar o bucket."
        ),
    }
    match KlipyConfig::from_env() {
        Some(config) => {
            tracing::info!("GIFs do Klipy ativos");
            state = state.with_klipy(config);
        }
        None => tracing::warn!("GIFs desativados: defina KLIPY_TOKEN com a chave da API do Klipy."),
    }
    match env::var("RELEASE_NOTIFY_TOKEN") {
        Ok(token) if !token.trim().is_empty() => {
            tracing::info!("Aviso de nova versão do app ativo em /api/releases/notify");
            state = state.with_release_token(token);
        }
        _ => tracing::warn!(
            "Aviso de nova versão desativado: defina RELEASE_NOTIFY_TOKEN (o mesmo secret do workflow desktop.yml)."
        ),
    }
    let app = router(state, origins).fallback_service(
        ServeDir::new(&dist).not_found_service(ServeFile::new(dist.join("index.html"))),
    );
    let listener = tokio::net::TcpListener::bind(
        env::var("API_BIND").unwrap_or_else(|_| "127.0.0.1:3001".into()),
    )
    .await?;
    tracing::info!(address = %listener.local_addr()?, "Disc Voice API iniciada");
    // The peer address tells the request limits whether to trust X-Forwarded-For.
    axum::serve(
        listener,
        app.into_make_service_with_connect_info::<std::net::SocketAddr>(),
    )
    .with_graceful_shutdown(async {
        let _ = tokio::signal::ctrl_c().await;
    })
    .await?;
    Ok(())
}
