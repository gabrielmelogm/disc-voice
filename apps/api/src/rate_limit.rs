//! Per-client request limits for the routes that cost money, reach other
//! services or fan out to other people (sign-in, messages, uploads, GIFs,
//! search, friend requests…).
//!
//! Signed-in requests are counted per account; the rest per client IP. The API
//! only listens behind Caddy, so for a peer on a private or loopback address
//! (the proxy) the client is the last `X-Forwarded-For` entry, the one Caddy
//! appended; a public peer is the client itself and its header is ignored.

use crate::UserView;
use axum::{
    extract::{ConnectInfo, MatchedPath, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    Json,
};
use std::{
    collections::HashMap,
    net::{IpAddr, SocketAddr},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use uuid::Uuid;

/// At most `max` requests per `window` for one client on one route.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rule {
    pub max: u32,
    pub window: Duration,
}

/// Set by the plugin API's authentication: the request counts against the
/// installation (each plugin on each server), not a person or an IP.
#[derive(Clone, Copy, Debug)]
pub struct PluginInstallation(pub Uuid);

const fn per(max: u32, seconds: u64) -> Option<Rule> {
    Some(Rule {
        max,
        window: Duration::from_secs(seconds),
    })
}

/// The limit for a route, by method and route template (without `/api`).
pub fn rule(method: &Method, path: &str) -> Option<Rule> {
    let path = path.strip_prefix("/api").unwrap_or(path);
    match (method.as_str(), path) {
        // Each sign-in calls Google or Discord; `start` also holds a pending flow.
        ("POST", "/auth/google" | "/auth/discord/start" | "/auth/discord") => per(10, 60),
        ("POST", "/channels/{id}/messages") => per(10, 10),
        ("PATCH", "/channels/{id}/messages/{message}") => per(20, 60),
        ("PUT" | "DELETE", "/channels/{id}/messages/{message}/reactions/{emoji}") => per(30, 10),
        // Renaming or deleting a channel reaches every member of the server.
        ("PATCH" | "DELETE", "/channels/{id}") => per(10, 60),
        ("POST", "/files") => per(20, 60),
        // Each search spends the paid Klipy quota.
        ("GET", "/gifs") => per(30, 60),
        ("GET", "/search") => per(30, 60),
        // Chat cards fetch previews automatically; also prevents invite enumeration.
        ("GET", "/invites/{code}") => per(60, 60),
        (
            "POST",
            "/friends/requests"
            | "/dms"
            | "/servers"
            | "/servers/{id}/channels"
            | "/servers/{id}/invites"
            | "/invites/{code}/join"
            | "/discord/link",
        ) => per(10, 60),
        // Each one calls Discord, and an import creates a server and copies
        // its history.
        // Makes an invite when the user has none that still works.
        ("GET", "/servers/{id}/invite") => per(30, 60),
        ("DELETE", "/servers/{id}/invites/{code}") => per(20, 60),
        ("GET", "/discord/guilds") => per(10, 60),
        ("POST", "/discord/guilds/{guild}/import" | "/servers/{id}/discord/imports") => per(3, 60),
        (
            "POST",
            "/servers/{id}/discord/install"
            | "/discord/imports/{channel}/retry"
            | "/discord/imports/{channel}/finish",
        ) => per(10, 60),
        ("GET" | "POST", "/discord/callback") => per(20, 60),
        // Each one may ask Cloudflare for TURN credentials.
        ("GET", "/voice/config") => per(30, 60),
        // These reach every member of a server (or everyone who sees the user).
        ("PATCH", "/me" | "/servers/{id}") => per(10, 60),
        // Leaving may post a notice and hand the server to someone else.
        ("POST", "/servers/{id}/leave") => per(10, 60),
        ("POST" | "PUT", "/servers/{id}/roles") => per(10, 60),
        ("PATCH" | "DELETE", "/servers/{id}/roles/{role}") => per(20, 60),
        (
            "PUT" | "DELETE",
            "/servers/{id}/members/{user}/roles/{role}" | "/servers/{id}/bans/{user}",
        ) => per(30, 60),
        ("DELETE", "/channels/{id}/messages/{message}") => per(30, 60),
        ("PUT" | "DELETE", "/channels/{id}/messages/{message}/pin") => per(20, 10),
        ("POST", "/channels/{id}/read") => per(120, 60),
        // A guessed bearer token would publish a fake update notice.
        ("POST", "/releases/notify") => per(5, 60),
        // Each connection subscribes to every event; reconnecting backs off.
        ("GET", "/realtime") => per(30, 60),
        // Creating a plugin, a new secret and installing (which calls the
        // plugin's endpoint); deleting reaches every server it is on.
        ("POST", "/plugins" | "/plugins/{id}/secret" | "/servers/{id}/plugins/{plugin}") => {
            per(10, 60)
        }
        ("PUT" | "DELETE", "/plugins/{id}") => per(10, 60),
        ("DELETE", "/servers/{id}/plugins/{plugin}") => per(10, 60),
        // Plugins, counted per installation.
        ("POST", "/plugin/v1/channels/{id}/messages") => per(10, 10),
        ("PATCH", "/plugin/v1/channels/{id}/messages/{message}") => per(20, 60),
        ("DELETE", "/plugin/v1/channels/{id}/messages/{message}") => per(30, 60),
        ("GET", "/plugin/v1/channels" | "/plugin/v1/channels/{id}/messages") => per(60, 60),
        _ => None,
    }
}

/// Above this many tracked clients, expired windows are dropped.
const PRUNE_AT: usize = 10_000;

#[derive(Default)]
pub struct Limiter {
    windows: Mutex<HashMap<(String, String), (Instant, u32)>>,
}

impl Limiter {
    pub fn new() -> Self {
        Self::default()
    }

    /// Counts a request; `Err` holds how long until the client may try again.
    fn hit(&self, route: &str, client: String, rule: Rule, now: Instant) -> Result<(), Duration> {
        let mut windows = self.windows.lock().unwrap_or_else(|e| e.into_inner());
        if windows.len() >= PRUNE_AT {
            // Every rule's window is at most a minute.
            windows.retain(|_, (start, _)| now.duration_since(*start) < Duration::from_secs(60));
        }
        let (start, count) = windows
            .entry((route.to_owned(), client))
            .or_insert((now, 0));
        if now.duration_since(*start) >= rule.window {
            *start = now;
            *count = 0;
        }
        if *count >= rule.max {
            return Err(rule.window.saturating_sub(now.duration_since(*start)));
        }
        *count += 1;
        Ok(())
    }
}

fn private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => ip.is_loopback() || ip.is_private() || ip.is_link_local(),
        IpAddr::V6(ip) => {
            ip.is_loopback()
                || (ip.segments()[0] & 0xfe00) == 0xfc00
                || ip
                    .to_ipv4_mapped()
                    .is_some_and(|v4| private(IpAddr::V4(v4)))
        }
    }
}

/// The client's IP: the connection's peer, or behind the proxy the address
/// the proxy appended to `X-Forwarded-For`.
pub fn client_ip(peer: Option<IpAddr>, headers: &HeaderMap) -> Option<IpAddr> {
    let forwarded = || {
        headers
            .get_all("x-forwarded-for")
            .iter()
            .filter_map(|value| value.to_str().ok())
            .flat_map(|value| value.split(','))
            .last()
            .and_then(|ip| ip.trim().parse().ok())
    };
    match peer {
        Some(ip) if !private(ip) => Some(ip),
        Some(ip) => forwarded().or(Some(ip)),
        None => forwarded(),
    }
}

pub async fn limit(State(limiter): State<Arc<Limiter>>, request: Request, next: Next) -> Response {
    let Some(path) = request.extensions().get::<MatchedPath>() else {
        return next.run(request).await;
    };
    let Some(rule) = rule(request.method(), path.as_str()) else {
        return next.run(request).await;
    };
    let route = format!("{} {}", request.method(), path.as_str());
    let installation = request.extensions().get::<PluginInstallation>();
    let client = match (installation, request.extensions().get::<UserView>()) {
        (Some(installation), _) => format!("installation:{}", installation.0),
        (None, Some(user)) => format!("user:{}", user.id),
        (None, None) => {
            let peer = request
                .extensions()
                .get::<ConnectInfo<SocketAddr>>()
                .map(|info| info.0.ip());
            match client_ip(peer, request.headers()) {
                Some(ip) => format!("ip:{ip}"),
                None => "ip:unknown".into(),
            }
        }
    };
    match limiter.hit(&route, client, rule, Instant::now()) {
        Ok(()) => next.run(request).await,
        Err(wait) => {
            let seconds = wait.as_secs().max(1);
            let mut response = (
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({
                    "error": "Muitas tentativas seguidas. Espere um pouco e tente de novo."
                })),
            )
                .into_response();
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from(seconds));
            response
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::Body, middleware, routing::post, Router};
    use tower::ServiceExt;

    fn app(limiter: Arc<Limiter>) -> Router {
        Router::new()
            .route("/api/auth/google", post(|| async { "ok" }))
            .route("/api/health", post(|| async { "ok" }))
            .route_layer(middleware::from_fn_with_state(limiter, limit))
    }

    async fn status(app: &Router, path: &str, forwarded: &str) -> StatusCode {
        let request = Request::post(path)
            .header("x-forwarded-for", forwarded)
            .extension(ConnectInfo(SocketAddr::from(([172, 18, 0, 3], 40000))))
            .body(Body::empty())
            .unwrap();
        app.clone().oneshot(request).await.unwrap().status()
    }

    #[tokio::test]
    async fn limits_each_client_per_route() {
        let app = app(Arc::new(Limiter::new()));
        for _ in 0..10 {
            assert_eq!(
                status(&app, "/api/auth/google", "203.0.113.7").await,
                StatusCode::OK
            );
        }
        assert_eq!(
            status(&app, "/api/auth/google", "203.0.113.7").await,
            StatusCode::TOO_MANY_REQUESTS
        );
        // Another client, and routes without a rule, are not affected.
        assert_eq!(
            status(&app, "/api/auth/google", "203.0.113.8").await,
            StatusCode::OK
        );
        for _ in 0..20 {
            assert_eq!(
                status(&app, "/api/health", "203.0.113.7").await,
                StatusCode::OK
            );
        }
    }

    #[tokio::test]
    async fn the_api_router_limits_sign_in() {
        let state = crate::AppState::new(
            sea_orm::DatabaseConnection::Disconnected,
            "https://noxxie.example".into(),
            crate::google::GoogleConfig {
                desktop: None,
                web: None,
                token_url: String::new(),
            },
        )
        .with_rate_limits();
        let app = crate::router(state, vec![]);
        let mut last = StatusCode::OK;
        for _ in 0..11 {
            // An invalid body never reaches the database.
            let request = Request::post("/api/auth/google")
                .header("content-type", "application/json")
                .extension(ConnectInfo(SocketAddr::from(([198, 51, 100, 9], 1))))
                .body(Body::from("{}"))
                .unwrap();
            last = app.clone().oneshot(request).await.unwrap().status();
            if last == StatusCode::TOO_MANY_REQUESTS {
                break;
            }
            assert!(last.is_client_error(), "{last}");
        }
        assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
    }

    #[test]
    fn window_resets() {
        let limiter = Limiter::new();
        let rule = Rule {
            max: 2,
            window: Duration::from_secs(10),
        };
        let start = Instant::now();
        assert!(limiter.hit("r", "c".into(), rule, start).is_ok());
        assert!(limiter.hit("r", "c".into(), rule, start).is_ok());
        let wait = limiter
            .hit("r", "c".into(), rule, start + Duration::from_secs(4))
            .unwrap_err();
        assert_eq!(wait, Duration::from_secs(6));
        assert!(limiter
            .hit("r", "c".into(), rule, start + Duration::from_secs(10))
            .is_ok());
    }

    #[test]
    fn trusts_forwarded_only_from_the_proxy() {
        let mut headers = HeaderMap::new();
        headers.append("x-forwarded-for", "1.1.1.1, 203.0.113.7".parse().unwrap());
        let proxy: IpAddr = "172.18.0.3".parse().unwrap();
        let public: IpAddr = "198.51.100.4".parse().unwrap();
        // Caddy appends the real client last; earlier entries are the client's own.
        assert_eq!(client_ip(Some(proxy), &headers), "203.0.113.7".parse().ok());
        // A client reaching the API directly cannot pick its key.
        assert_eq!(client_ip(Some(public), &headers), Some(public));
        assert_eq!(client_ip(Some(proxy), &HeaderMap::new()), Some(proxy));
    }

    #[test]
    fn rules_cover_costly_routes() {
        assert!(rule(&Method::POST, "/api/channels/{id}/messages").is_some());
        assert!(rule(&Method::GET, "/api/gifs").is_some());
        assert!(rule(&Method::GET, "/api/channels/{id}/messages").is_none());
        for (method, path) in [
            (Method::GET, "/api/discord/guilds"),
            (Method::POST, "/api/discord/guilds/{guild}/import"),
            (Method::POST, "/api/servers/{id}/discord/imports"),
            (Method::POST, "/api/discord/imports/{channel}/retry"),
            (Method::GET, "/api/discord/callback"),
            (Method::GET, "/api/voice/config"),
            (Method::GET, "/api/invites/{code}"),
            (Method::GET, "/api/servers/{id}/invite"),
            (Method::POST, "/api/servers/{id}/invites"),
            (Method::DELETE, "/api/servers/{id}/invites/{code}"),
            (Method::PATCH, "/api/me"),
            (Method::POST, "/api/servers/{id}/roles"),
            (Method::PUT, "/api/servers/{id}/bans/{user}"),
            (Method::POST, "/api/servers/{id}/leave"),
            (Method::DELETE, "/api/channels/{id}/messages/{message}"),
            (Method::PUT, "/api/channels/{id}/messages/{message}/pin"),
            (Method::POST, "/api/channels/{id}/read"),
            (Method::POST, "/api/releases/notify"),
            (Method::GET, "/api/realtime"),
            (Method::POST, "/api/plugins"),
            (Method::PUT, "/api/plugins/{id}"),
            (Method::DELETE, "/api/plugins/{id}"),
            (Method::POST, "/api/plugins/{id}/secret"),
            (Method::POST, "/api/servers/{id}/plugins/{plugin}"),
            (Method::DELETE, "/api/servers/{id}/plugins/{plugin}"),
            (Method::GET, "/api/plugin/v1/channels"),
            (Method::GET, "/api/plugin/v1/channels/{id}/messages"),
            (Method::POST, "/api/plugin/v1/channels/{id}/messages"),
            (
                Method::PATCH,
                "/api/plugin/v1/channels/{id}/messages/{message}",
            ),
            (
                Method::DELETE,
                "/api/plugin/v1/channels/{id}/messages/{message}",
            ),
        ] {
            assert!(rule(&method, path).is_some(), "{method} {path}");
        }
    }

    #[tokio::test]
    async fn the_api_router_limits_public_routes() {
        let state = crate::AppState::new(
            sea_orm::DatabaseConnection::Disconnected,
            "https://noxxie.example".into(),
            crate::google::GoogleConfig {
                desktop: None,
                web: None,
                token_url: String::new(),
            },
        )
        .with_rate_limits();
        let app = crate::router(state, vec![]);
        let mut statuses = Vec::new();
        for _ in 0..6 {
            // The invalid body never reaches the token check, but still counts.
            let request = Request::post("/api/releases/notify")
                .header("content-type", "application/json")
                .extension(ConnectInfo(SocketAddr::from(([198, 51, 100, 10], 1))))
                .body(Body::from("{}"))
                .unwrap();
            statuses.push(app.clone().oneshot(request).await.unwrap().status());
        }
        assert_eq!(
            statuses.last(),
            Some(&StatusCode::TOO_MANY_REQUESTS),
            "{statuses:?}"
        );
    }
}
