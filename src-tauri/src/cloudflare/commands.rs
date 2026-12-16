/// Tauri commands for the Cloudflare session management system.
///
/// Exposed to the frontend so the UI can:
///  - Show CF session status (valid / expired / absent).
///  - Manually trigger a solve (open the browser and solve the challenge).
///  - Clear / invalidate sessions.
///  - Proxy manga images (with CF cookies injected).
use std::sync::Arc;

use serde::Serialize;
#[cfg(not(target_os = "android"))]
use tauri::Manager;
use tauri::State;

use crate::cloudflare::{
    browser::{solve, validate_solver_url, BrowserConfig},
    client::CfClient,
    session::SessionStore,
};
use crate::error::{Result, ShioriError};

// ─── App state ────────────────────────────────────────────────────────────────

/// Managed state registered in `main.rs`.
pub struct CloudflareState {
    pub store: Arc<SessionStore>,
}

// ─── DTOs ─────────────────────────────────────────────────────────────────────

/// Result of the network diagnostics probe for Cloudflare Turnstile.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NetworkDiagnostics {
    pub has_global_ipv6: bool,
    pub attestation_reachable: bool,
    pub suggestions: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CfSessionStatus {
    pub host: String,
    pub has_session: bool,
    pub has_clearance: bool,
    pub is_expired: bool,
    pub captured_at: Option<String>,
    pub user_agent: Option<String>,
    pub cookie_count: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SolveResult {
    pub success: bool,
    pub host: String,
    pub cookie_count: usize,
    pub user_agent: String,
    pub message: String,
}

// ─── Commands ─────────────────────────────────────────────────────────────────

/// Return the session status for a given URL / host.
#[tauri::command]
pub async fn cf_session_status(
    cf_state: State<'_, CloudflareState>,
    url: String,
) -> Result<CfSessionStatus> {
    let raw_host = host_from_url(&url);
    let host = canonical_cf_host(&raw_host);
    let session = cf_state
        .store
        .get(&host)
        .or_else(|| (raw_host != host).then(|| cf_state.store.get(&raw_host)).flatten());

    Ok(match session {
        Some(sess) => CfSessionStatus {
            host: host.clone(),
            has_session: true,
            has_clearance: sess.has_valid_clearance(),
            is_expired: sess.is_expired(),
            captured_at: Some(sess.captured_at.to_rfc3339()),
            user_agent: Some(sess.user_agent.clone()),
            cookie_count: sess.cookies.len(),
        },
        None => CfSessionStatus {
            host,
            has_session: false,
            has_clearance: false,
            is_expired: false,
            captured_at: None,
            user_agent: None,
            cookie_count: 0,
        },
    })
}

/// Launch the Playwright browser to solve the CF challenge for `url`.
/// User-initiated (Settings → Verify): opens a VISIBLE browser with no
/// automation — the user completes any verification themselves.
#[tauri::command]
pub async fn cf_solve(
    app: tauri::AppHandle,
    cf_state: State<'_, CloudflareState>,
    url: String,
    _headless_only: Option<bool>, // kept for frontend compat; no headless mode exists
) -> Result<SolveResult> {
    // Reject non-http(s)/empty-host URLs before any browser work.
    validate_solver_url(&url)?;

    let raw_host = host_from_url(&url);
    let host = canonical_cf_host(&raw_host);

    let cfg = BrowserConfig::default();

    #[cfg(not(target_os = "android"))]
    let (session, used_browser_rpc) = match browser_verify_target(&host) {
        Some(BrowserVerifyTarget::MangaFire) => {
            let source = app.try_state::<Arc<crate::sources::mangafire::MangaFireSource>>()
                .ok_or_else(|| ShioriError::Other("MangaFire source state not attached".into()))?;
            (source.verify_browser_session(app.clone(), &host).await?, true)
        }
        Some(BrowserVerifyTarget::ManhwaRead) => {
            let source = app.try_state::<Arc<crate::sources::manhwaread::ManhwaReadSource>>()
                .ok_or_else(|| ShioriError::Other("ManhwaRead source state not attached".into()))?;
            (source.verify_browser_session(app.clone(), &host).await?, true)
        }
        Some(BrowserVerifyTarget::ToonGod) => {
            let source = app.try_state::<Arc<crate::sources::toongod::ToonGodSource>>()
                .ok_or_else(|| ShioriError::Other("ToonGod source state not attached".into()))?;
            (source.verify_browser_session(app.clone(), &host).await?, true)
        }
        Some(BrowserVerifyTarget::RoyalRoad) => {
            let source = app.try_state::<Arc<crate::sources::royalroad::RoyalRoad>>()
                .ok_or_else(|| ShioriError::Other("RoyalRoad source state not attached".into()))?;
            (source.verify_browser_session(app.clone(), &host).await?, true)
        }
        Some(BrowserVerifyTarget::ScribbleHub) => {
            let source = app.try_state::<Arc<crate::sources::scribblehub::ScribbleHub>>()
                .ok_or_else(|| ShioriError::Other("ScribbleHub source state not attached".into()))?;
            (source.verify_browser_session(app.clone(), &host).await?, true)
        }
        None => (
            solve(&url, &host, &cfg, Some(&app)).await
                .map_err(|e| ShioriError::Other(format!("CF solve failed: {e}")))?,
            false,
        ),
    };
    #[cfg(target_os = "android")]
    let (session, used_browser_rpc) = (
        solve(&url, &host, &cfg, Some(&app))
            .await
            .map_err(|e| ShioriError::Other(format!("CF solve failed: {e}")))?,
        false,
    );

    let cookie_count = session.cookies.len();
    let user_agent = session.user_agent.clone();

    cf_state.store.save(session)?;

    #[cfg(not(target_os = "android"))]
    if !used_browser_rpc && matches!(host.as_str(), "toongod.org" | "www.toongod.org") {
        let state = app.try_state::<crate::AppState>()
            .ok_or_else(|| ShioriError::Other("ToonGod source is not ready yet".into()))?;
        let source = state.plugin_registry.read().await.get("toongod")
            .ok_or_else(|| ShioriError::Other("ToonGod source is unavailable".into()))?;
        if let Err(err) = require_source_acceptance(source.health_check().await?) {
            cf_state.store.invalidate(&host);
            if raw_host != host {
                cf_state.store.invalidate(&raw_host);
            }
            return Err(err);
        }
    }
    #[cfg(target_os = "android")]
    let _ = used_browser_rpc;

    Ok(SolveResult {
        success: true,
        host,
        cookie_count,
        user_agent,
        message: "Browser session verified successfully.".to_string(),
    })
}

/// Invalidate the stored session for a host (forces re-solve on next request).
#[tauri::command]
pub async fn cf_invalidate_session(
    cf_state: State<'_, CloudflareState>,
    url: String,
) -> Result<String> {
    let raw_host = host_from_url(&url);
    let host = canonical_cf_host(&raw_host);
    cf_state.store.invalidate(&host);
    if raw_host != host {
        cf_state.store.invalidate(&raw_host);
    }
    Ok(format!("Session for {host} invalidated."))
}

/// Clear ALL stored CF sessions.
#[tauri::command]
pub async fn cf_clear_all_sessions(cf_state: State<'_, CloudflareState>) -> Result<String> {
    cf_state.store.clear_all()?;
    Ok("All Cloudflare sessions cleared.".to_string())
}

/// Diagnose why Cloudflare verification may be failing on this machine:
/// reports whether a global IPv6 address exists and whether Cloudflare's
/// Turnstile attestation host is reachable, plus ordered fix suggestions.
/// Pure diagnostics — never bypasses or automates verification.
#[tauri::command]
pub async fn network_ipv6_diagnostics() -> NetworkDiagnostics {
    let has_ipv6 = crate::sources::source_error::has_global_ipv6();

    // `brunhild.challenges.cloudflare.com` is AAAA-only; without global IPv6
    // there is no route at all, so skip the probe.
    let attestation_reachable = if !has_ipv6 {
        false
    } else {
        match tokio::time::timeout(
            std::time::Duration::from_secs(5),
            tokio::net::TcpStream::connect("[2606:4700::6812:1092]:443"),
        )
        .await
        {
            Ok(Ok(_)) => true,
            _ => false,
        }
    };

    NetworkDiagnostics {
        has_global_ipv6: has_ipv6,
        attestation_reachable,
        suggestions: build_suggestions(has_ipv6, attestation_reachable),
    }
}

/// List all hosts with a stored session.
#[tauri::command]
pub async fn cf_list_sessions(
    cf_state: State<'_, CloudflareState>,
) -> Result<Vec<CfSessionStatus>> {
    let hosts = cf_state.store.list_hosts();
    let mut statuses = Vec::new();
    for host in hosts {
        let _fake_url = format!("https://{host}");
        let session = cf_state.store.get(&host);
        let status = match session {
            Some(sess) => CfSessionStatus {
                host: host.clone(),
                has_session: true,
                has_clearance: sess.has_valid_clearance(),
                is_expired: sess.is_expired(),
                captured_at: Some(sess.captured_at.to_rfc3339()),
                user_agent: Some(sess.user_agent.clone()),
                cookie_count: sess.cookies.len(),
            },
            None => CfSessionStatus {
                host,
                has_session: false,
                has_clearance: false,
                is_expired: false,
                captured_at: None,
                user_agent: None,
                cookie_count: 0,
            },
        };
        statuses.push(status);
    }
    Ok(statuses)
}

/// Proxy a manga image URL through CF-authenticated reqwest.
/// Used so the frontend can display images from CF-protected sources.
#[tauri::command]
pub async fn cf_proxy_image(
    app: tauri::AppHandle,
    cf_state: State<'_, CloudflareState>,
    image_url: String,
    source_base_url: String,
) -> Result<Vec<u8>> {
    // SSRF guard: the image host must equal the source host (or be a subdomain
    // of it) and the URL must pass the safe-URL checks. This also guarantees
    // session cookies are never attached to a foreign host.
    let image_host = host_from_url(&image_url);
    let base_host = host_from_url(&source_base_url);
    if !crate::cloudflare::client::host_matches(&image_host, &base_host) {
        return Err(ShioriError::Other(format!(
            "Image host {} is not {} or a subdomain of it",
            image_host, base_host
        )));
    }
    crate::validate_fetch_url(&image_url)?;

    let client = CfClient::new(&source_base_url, cf_state.store.inner_arc())?.with_app_handle(app);
    client.get_image(&image_url).await
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/// Ordered, user-facing fix suggestions for the given diagnostic state.
fn build_suggestions(has_ipv6: bool, reachable: bool) -> Vec<String> {
    match (has_ipv6, reachable) {
        (false, _) => vec![
            "Enable IPv6 on your router (look for DHCPv6 / IPv6-PD settings — your ISP IP appears public, so 6in4 tunnels are also an option).".to_string(),
            "USB-tether your Android phone — mobile networks almost always include IPv6.".to_string(),
            "Use a VPN with IPv6 support (e.g. Mullvad, Proton).".to_string(),
        ],
        (true, false) => vec![
            "IPv6 is present but Cloudflare's verification server is unreachable — check your firewall or ISP IPv6 routing.".to_string(),
        ],
        (true, true) => vec![],
    }
}

#[cfg(any(not(target_os = "android"), test))]
fn require_source_acceptance(health: crate::sources::SourceHealth) -> Result<()> {
    match health {
        crate::sources::SourceHealth::Available => Ok(()),
        crate::sources::SourceHealth::RateLimited => Err(ShioriError::Other(
            "Browser verification finished, but ToonGod is rate-limiting requests. Retry later.".into(),
        )),
        _ => Err(ShioriError::Other(
            "Browser verification finished, but ToonGod did not accept the saved session. Verification is not complete.".into(),
        )),
    }
}

pub(crate) fn canonical_cf_host(host: &str) -> String {
    let lower = host.to_ascii_lowercase();
    match lower.as_str() {
        "toongod.org" | "www.toongod.org" => "www.toongod.org".to_string(),
        "manhwaread.com" | "www.manhwaread.com" => "www.manhwaread.com".to_string(),
        "royalroad.com" | "www.royalroad.com" => "www.royalroad.com".to_string(),
        "scribblehub.com" | "www.scribblehub.com" => "www.scribblehub.com".to_string(),
        "mangafire.to" | "www.mangafire.to" => "mangafire.to".to_string(),
        "toonily.com" | "www.toonily.com" => "toonily.com".to_string(),
        "libgen.li" | "www.libgen.li" => "libgen.li".to_string(),
        _ => lower,
    }
}

fn host_from_url(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| url.to_string())
}

#[cfg(any(not(target_os = "android"), test))]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum BrowserVerifyTarget {
    MangaFire,
    ManhwaRead,
    ToonGod,
    RoyalRoad,
    ScribbleHub,
}

#[cfg(any(not(target_os = "android"), test))]
fn browser_verify_target(host: &str) -> Option<BrowserVerifyTarget> {
    match host.to_ascii_lowercase().as_str() {
        "mangafire.to" | "www.mangafire.to" => Some(BrowserVerifyTarget::MangaFire),
        "manhwaread.com" | "www.manhwaread.com" => Some(BrowserVerifyTarget::ManhwaRead),
        "toongod.org" | "www.toongod.org" => Some(BrowserVerifyTarget::ToonGod),
        "royalroad.com" | "www.royalroad.com" => Some(BrowserVerifyTarget::RoyalRoad),
        "scribblehub.com" | "www.scribblehub.com" => Some(BrowserVerifyTarget::ScribbleHub),
        _ => None,
    }
}

#[cfg(test)]
fn is_mangafire_host(host: &str) -> bool {
    browser_verify_target(host) == Some(BrowserVerifyTarget::MangaFire)
}

/// Returns `(User-Agent, Cookie)` headers from a stored CF session only when
/// `image_url`'s host matches the canonical domain for `source_id`.
pub(crate) fn session_headers_for_image(
    store: &SessionStore,
    source_id: &str,
    image_url: &str,
) -> Option<(String, String)> {
    let base_domain = match source_id {
        "mangafire" => "mangafire.to",
        "manhwaread" => "manhwaread.com",
        "royalroad" => "royalroad.com",
        "scribblehub" => "scribblehub.com",
        "toongod" => "toongod.org",
        "toonily" => "toonily.com",
        _ => return None,
    };
    let image_host = host_from_url(image_url);
    if !crate::cloudflare::client::host_matches(&image_host, base_domain) {
        return None;
    }
    let session = store
        .get(&image_host)
        .or_else(|| store.get(&format!("www.{base_domain}")))
        .or_else(|| store.get(base_domain))?;
    let cookie_header = session.cookie_header();
    if cookie_header.is_empty() {
        return None;
    }
    Some((session.user_agent, cookie_header))
}

// ─── Tests ────────────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::build_suggestions;

    #[test]
    fn mangafire_route_is_exact() {
        assert!(super::is_mangafire_host("mangafire.to"));
        assert!(super::is_mangafire_host("www.mangafire.to"));
        for host in ["evil.mangafire.to", "mangafire.to.evil", "www.toongod.org"] {
            assert!(!super::is_mangafire_host(host));
        }
        assert_eq!(
            super::browser_verify_target("www.manhwaread.com"),
            Some(super::BrowserVerifyTarget::ManhwaRead)
        );
        assert_eq!(
            super::browser_verify_target("manhwaread.com"),
            Some(super::BrowserVerifyTarget::ManhwaRead)
        );
        assert_eq!(
            super::browser_verify_target("www.toongod.org"),
            Some(super::BrowserVerifyTarget::ToonGod)
        );
        assert_eq!(
            super::browser_verify_target("www.royalroad.com"),
            Some(super::BrowserVerifyTarget::RoyalRoad)
        );
        assert_eq!(
            super::browser_verify_target("royalroad.com"),
            Some(super::BrowserVerifyTarget::RoyalRoad)
        );
        assert_eq!(
            super::browser_verify_target("www.scribblehub.com"),
            Some(super::BrowserVerifyTarget::ScribbleHub)
        );
        assert_eq!(
            super::browser_verify_target("scribblehub.com"),
            Some(super::BrowserVerifyTarget::ScribbleHub)
        );
        assert_eq!(super::browser_verify_target("evil.toongod.org"), None);
        assert_eq!(super::browser_verify_target("evil.royalroad.com"), None);
        assert_eq!(super::browser_verify_target("evil.scribblehub.com"), None);
    }

    #[test]
    fn session_headers_for_image_supports_royalroad_and_scribblehub_and_blocks_foreign() {
        use crate::cloudflare::session::{CfSession, SessionStore, StoredCookie};

        let dir = std::env::temp_dir().join(format!(
            "shiori_cf_img_headers_{}",
            std::process::id()
        ));
        let store = SessionStore::new(&dir).expect("temp session store");
        let make_cookie = |domain: &str| StoredCookie {
            name: "cf_clearance".to_string(),
            value: "token123".to_string(),
            domain: domain.to_string(),
            path: "/".to_string(),
            expires: 0,
            http_only: true,
            secure: true,
            same_site: None,
        };
        store
            .save(CfSession::new(
                "www.scribblehub.com",
                vec![make_cookie(".scribblehub.com")],
                "Mozilla/5.0 TestUA",
            ))
            .expect("save scribblehub session");
        store
            .save(CfSession::new(
                "www.royalroad.com",
                vec![make_cookie(".royalroad.com")],
                "Mozilla/5.0 TestUA",
            ))
            .expect("save royalroad session");

        let sh_headers = super::session_headers_for_image(
            &store,
            "scribblehub",
            "https://cdn.scribblehub.com/images/cover.jpg",
        );
        assert_eq!(
            sh_headers,
            Some((
                "Mozilla/5.0 TestUA".to_string(),
                "cf_clearance=token123".to_string()
            ))
        );

        let rr_headers = super::session_headers_for_image(
            &store,
            "royalroad",
            "https://www.royalroad.com/covers/book.jpg",
        );
        assert_eq!(
            rr_headers,
            Some((
                "Mozilla/5.0 TestUA".to_string(),
                "cf_clearance=token123".to_string()
            ))
        );

        assert_eq!(
            super::session_headers_for_image(
                &store,
                "scribblehub",
                "https://evil.com/cover.jpg",
            ),
            None
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn verified_browser_requires_source_acceptance() {
        use crate::sources::SourceHealth;
        assert!(super::require_source_acceptance(SourceHealth::Available).is_ok());
        for health in [SourceHealth::Blocked, SourceHealth::RateLimited,
            SourceHealth::Unavailable, SourceHealth::Unknown] {
            assert!(super::require_source_acceptance(health).is_err());
        }
    }

    #[test]
    fn suggestions_no_global_ipv6() {
        let s = build_suggestions(false, false);
        assert!(s.iter().any(|x| x.contains("router")), "router suggestion missing");
        assert!(s.iter().any(|x| x.contains("USB-tether")), "USB-tether suggestion missing");
        assert!(s.iter().any(|x| x.contains("VPN")), "VPN suggestion missing");
        assert_eq!(s.len(), 3);
    }

    #[test]
    fn suggestions_unreachable_with_ipv6() {
        let s = build_suggestions(true, false);
        assert!(s.iter().any(|x| x.contains("firewall")), "firewall suggestion missing");
        assert_eq!(s.len(), 1);
    }

    #[test]
    fn suggestions_all_ok() {
        assert!(build_suggestions(true, true).is_empty());
    }

    #[test]
    fn solver_url_validation_rejects_non_web_schemes() {
        // The browser gate: only http(s) with a non-empty host may reach Chromium.
        assert!(super::validate_solver_url("https://example.com").is_ok());
        assert!(super::validate_solver_url("http://example.com/path").is_ok());
        assert!(super::validate_solver_url("file:///etc/passwd").is_err());
        assert!(super::validate_solver_url("about:blank").is_err());
        assert!(super::validate_solver_url("data:text/html,hi").is_err());
        assert!(super::validate_solver_url("https://").is_err()); // empty host
        assert!(super::validate_solver_url("not a url").is_err());
        // Loopback/private hosts stay allowed (local testing); see helper docs.
        assert!(super::validate_solver_url("http://127.0.0.1:8000").is_ok());
    }

    #[test]
    fn canonical_cf_host_normalizes_toongod_and_preserves_unknown_hosts() {
        assert_eq!(super::canonical_cf_host("toongod.org"), "www.toongod.org");
        assert_eq!(super::canonical_cf_host("WWW.TOONGOD.ORG"), "www.toongod.org");
        assert_eq!(super::canonical_cf_host("manhwaread.com"), "www.manhwaread.com");
        assert_eq!(super::canonical_cf_host("www.mangafire.to"), "mangafire.to");
        assert_eq!(super::canonical_cf_host("example.org"), "example.org");
    }
}
