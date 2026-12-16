/// Cloudflare-aware HTTP client wrapper.
///
/// Wraps `reqwest::Client` and:
///  1. Injects the stored user-solved cookies + User-Agent on every request.
///  2. Detects CF blocks in responses and FAILS GRACEFULLY — no automatic
///     solving, no retry loops against the challenge. The user solves in
///     their own browser via Settings → Verify (`cf_solve`).
///  3. Applies configurable rate-limiting / backoff between retries.
///
/// ## Usage
///
/// ```rust,ignore
/// let cf = CfClient::new(store, app_data_dir).await?;
/// let html = cf.get_html("https://www.toongod.org/webtoons/some-manga/").await?;
/// ```
use std::sync::{Arc, Mutex};
use std::time::Duration;

use reqwest::header;
use tokio::sync::Semaphore;
use tokio::time::sleep;

use crate::cloudflare::{
    browser::BrowserConfig,
    detector,
    session::{CfSession, SessionStore},
};
use crate::error::{Result, ShioriError};

// ─── Rate-limiting constants ──────────────────────────────────────────────────

/// Maximum concurrent in-flight requests to a single host.
const MAX_CONCURRENCY: usize = 3;

/// Base backoff delay between retries (exponential: n^2 * BASE_MS).
const BASE_BACKOFF_MS: u64 = 300;

/// Maximum number of automatic retries (not counting the initial attempt).
const MAX_RETRIES: u32 = 3;

// ─── CfClient ────────────────────────────────────────────────────────────────

pub struct CfResponse {
    pub status: reqwest::StatusCode,
    pub final_url: String,
    pub retry_after: Option<String>,
    pub body: Vec<u8>,
}

/// A Cloudflare-aware HTTP client.  Create one per host.
pub struct CfClient {
    host: String,
    base_url: String,
    store: Arc<SessionStore>,
    browser_cfg: BrowserConfig,
    /// Inner reqwest client — used for all actual HTTP traffic.
    http: reqwest::Client,
    /// Per-request timeout (default 45s), overridable via [`CfClient::set_timeout`].
    timeout: Mutex<Duration>,
    /// Semaphore prevents too many simultaneous requests to the same host.
    concurrency: Arc<Semaphore>,
    /// Lock that serialises browser-solver invocations (only one solve at a time).
    solve_lock: Arc<tokio::sync::Mutex<()>>,
    /// Tauri AppHandle to call Android SAF plugins if needed
    app_handle: Option<tauri::AppHandle>,
}

impl CfClient {
    /// Create a new `CfClient` for `base_url` (e.g. `https://www.toongod.org`).
    pub fn new(base_url: impl Into<String>, store: Arc<SessionStore>) -> Result<Self> {
        let base_url = base_url.into();
        let host = extract_host(&base_url);

        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(45))
            .connect_timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::limited(10))
            .cookie_store(true)
            .gzip(true)
            .build()
            .map_err(|e| ShioriError::Other(format!("Failed to build HTTP client: {e}")))?;

        Ok(Self {
            host,
            base_url,
            store,
            browser_cfg: BrowserConfig::default(),
            http,
            timeout: Mutex::new(Duration::from_secs(45)),
            concurrency: Arc::new(Semaphore::new(MAX_CONCURRENCY)),
            solve_lock: Arc::new(tokio::sync::Mutex::new(())),
            app_handle: None,
        })
    }

    /// Override the per-request timeout (default 45s). Applied to every
    /// request built after the call (both browser-style and XHR requests).
    pub fn set_timeout(&self, d: Duration) {
        *self.timeout.lock().unwrap_or_else(|p| p.into_inner()) = d;
    }

    /// Set the Tauri AppHandle (needed for Android Cloudflare bypass).
    pub fn with_app_handle(mut self, app: tauri::AppHandle) -> Self {
        self.app_handle = Some(app);
        self
    }

    /// Override the browser configuration (useful for testing or CI).
    #[allow(dead_code)]
    pub fn with_browser_config(mut self, cfg: BrowserConfig) -> Self {
        self.browser_cfg = cfg;
        self
    }

    // ── High-level helpers ────────────────────────────────────────────────────

    /// Fetch a URL and return the response body as a UTF-8 string.
    /// Auto-solves CF challenges and retries.
    pub async fn get_html(&self, url: &str) -> Result<String> {
        let bytes = self.get_bytes(url, Some("text/html")).await?;
        String::from_utf8(bytes)
            .map_err(|e| ShioriError::Other(format!("Response is not UTF-8: {e}")))
    }

    /// Get the active User-Agent from the session (if any).
    pub async fn user_agent(&self) -> Option<String> {
        self.get_session().map(|s| s.user_agent)
    }

    /// The base URL this client was created for.
    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    /// Whether a stored session (cf_clearance cookies) exists for this host.
    pub fn has_session(&self) -> bool {
        self.get_session().is_some()
    }

    fn get_session(&self) -> Option<CfSession> {
        self.store.get(&self.host).or_else(|| {
            www_alias_host(&self.host).and_then(|alias| self.store.get(&alias))
        })
    }

    /// Fetch a URL and return the raw response bytes (images, binary files).
    pub async fn get_image(&self, url: &str) -> Result<Vec<u8>> {
        // SSRF guard (defense-in-depth): never send session cookies to a host
        // that isn't this client's host (or a subdomain of it).
        let url_host = extract_host(url);
        if !host_matches(&url_host, &self.host) {
            return Err(ShioriError::Other(format!(
                "Blocked image URL: host {} is not {} or a subdomain of it",
                url_host, self.host
            )));
        }
        crate::validate_fetch_url(url)?;
        self.get_bytes(url, Some("image/*")).await
    }

    pub async fn get_bytes(&self, url: &str, accept: Option<&str>) -> Result<Vec<u8>> {
        self.request_bytes(reqwest::Method::GET, url, accept, None).await
    }

    /// Fetch a URL with POST and return the response body as a UTF-8 string.
    pub async fn post_html(&self, url: &str, accept: Option<&str>, body: String) -> Result<String> {
        let bytes = self.request_bytes(reqwest::Method::POST, url, accept, Some(body)).await?;
        String::from_utf8(bytes)
            .map_err(|e| ShioriError::Other(format!("Response is not UTF-8: {e}")))
    }

    /// Low-level request with CF handling, retries, and rate-limiting.
    /// Bounded, SSRF-guarded fetch without retries or automatic challenge handling.
    pub async fn request_bounded(
        &self,
        mut method: reqwest::Method,
        url: &str,
        accept: Option<&str>,
        mut body: Option<String>,
        max_bytes: usize,
    ) -> Result<CfResponse> {
        // Reject invalid limits rather than allocating caller-controlled capacity.
        if max_bytes == 0 || max_bytes > 64 * 1024 * 1024 {
            return Err(ShioriError::Other("Body limit must be 1..=64 MiB".into()));
        }
        let _permit = self.concurrency.acquire().await
            .map_err(|e| ShioriError::Other(format!("Request semaphore closed: {e}")))?;
        let base = url::Url::parse(&self.base_url)
            .map_err(|e| ShioriError::Other(format!("Invalid source URL: {e}")))?;
        let mut next = base.join(url)
            .map_err(|e| ShioriError::Other(format!("Invalid request URL: {e}")))?;
        let timeout = *self.timeout.lock().unwrap_or_else(|p| p.into_inner());
        let operation = async {
            for hop in 0..=10 {
                validate_source_target(&base, &next)?;
                // Reuse legacy header construction, never its redirecting transport.
                let template = self.build_request(
                    method.clone(), next.as_str(), accept.unwrap_or("text/html,*/*;q=0.8"), body.clone(),
                ).await?.build()
                    .map_err(|e| ShioriError::Other(format!("Invalid request: {e}")))?;
                let mut headers = template.headers().clone();
                if next.origin() != base.origin() {
                    headers.remove(header::COOKIE);
                    headers.remove(header::REFERER);
                }
                let request_body = body.clone();
                let mut response = crate::guarded_request_with(
                    method.clone(), next.as_str(), false, |req| {
                        let req = req.timeout(timeout).headers(headers);
                        if let Some(body) = request_body { req.body(body) } else { req }
                    },
                ).await?;
                let status = response.status();
                if matches!(status.as_u16(), 301 | 302 | 303 | 307 | 308) {
                    if let Some(location) = response.headers().get(header::LOCATION) {
                        if hop == 10 {
                            return Err(ShioriError::Other("Too many redirects".into()));
                        }
                        let location = location.to_str()
                            .map_err(|e| ShioriError::Other(format!("Invalid redirect: {e}")))?;
                        next = next.join(location)
                            .map_err(|e| ShioriError::Other(format!("Invalid redirect URL: {e}")))?;
                        validate_source_target(&base, &next)?;
                        if (status == reqwest::StatusCode::SEE_OTHER && method != reqwest::Method::HEAD)
                            || (matches!(status.as_u16(), 301 | 302) && method == reqwest::Method::POST)
                        {
                            method = reqwest::Method::GET;
                            body = None;
                        }
                        continue;
                    }
                }
                let retry_after = response.headers().get(header::RETRY_AFTER)
                    .and_then(|v| v.to_str().ok()).map(str::to_owned);
                let mut bytes = Vec::new();
                while let Some(chunk) = response.chunk().await
                    .map_err(|e| ShioriError::Other(format!("Response read failed: {e}")))?
                {
                    append_bounded(&mut bytes, &chunk, max_bytes)?;
                }
                return Ok(CfResponse {
                    status, final_url: next.to_string(), retry_after, body: bytes,
                });
            }
            Err(ShioriError::Other("Too many redirects".into()))
        };
        tokio::time::timeout(timeout, operation).await
            .map_err(|_| ShioriError::Other("Bounded request timed out".into()))?
    }

    pub async fn request_bytes(&self, method: reqwest::Method, url: &str, accept: Option<&str>, body: Option<String>) -> Result<Vec<u8>> {
        let _permit = self.concurrency.acquire().await;

        let accept_val = accept.unwrap_or(
            "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        );

        let mut attempt = 0u32;
        let mut session_refreshed = false;

        loop {
            // Back-off on retries.
            if attempt > 0 {
                let delay_ms = BASE_BACKOFF_MS * (attempt as u64).pow(2);
                sleep(Duration::from_millis(delay_ms)).await;
                log::debug!("[CfClient] retry {attempt} for {url}");
            }

            let sent_captured_at = self.get_session().map(|s| s.captured_at);
            // Build request with current session cookies.
            let req = self.build_request(method.clone(), url, accept_val, body.clone()).await?;

            let resp = match req.send().await {
                Ok(r) => r,
                Err(e) => {
                    if attempt >= MAX_RETRIES {
                        return Err(ShioriError::Other(format!(
                            "Request failed after {MAX_RETRIES} retries: {e}"
                        )));
                    }
                    attempt += 1;
                    continue;
                }
            };

            let status = resp.status();
            let cf_mitigated = has_cf_mitigated_header(resp.headers());
            let bytes = resp.bytes().await.unwrap_or_default();

            if is_cf_blocked_response(status, cf_mitigated, &bytes) {
                if sent_captured_at.is_some()
                    && self.get_session().map(|s| s.captured_at) == sent_captured_at
                {
                    self.invalidate_session();
                }
                if session_refreshed || attempt >= MAX_RETRIES {
                    return Err(ShioriError::Other(format!(
                        "Cloudflare is blocking access to {url}. \
                         Shiori cannot bypass it automatically — use Verify in Settings \
                         after solving the challenge in your browser."
                    )));
                }
                log::warn!("[CfClient] CF block detected at {url} (attempt {attempt}) — refreshing session");
                self.refresh_session(url).await?;
                session_refreshed = true;
                attempt += 1;
                continue;
            }

            // Success.
            if status.is_success() {
                return Ok(bytes.to_vec());
            }

            // Fail immediately on non-retryable 4xx (e.g. 404 AJAX probes or 401/403 non-CF)
            // instead of burning quadratic retry backoff.
            if !is_retryable_status(status) {
                return Err(ShioriError::Other(format!("HTTP {status} from {url}")));
            }

            // Transient HTTP error.
            if attempt >= MAX_RETRIES {
                return Err(ShioriError::Other(format!(
                    "HTTP {status} from {url} after {MAX_RETRIES} retries"
                )));
            }
            attempt += 1;
        }
    }

    // ── Session management ────────────────────────────────────────────────────

    /// Ensure a valid session exists for this host.  If not, launch the browser
    /// solver.  Returns the session.
    #[allow(dead_code)]
    pub async fn ensure_session(&self) -> Result<CfSession> {
        if let Some(sess) = self.get_session() {
            return Ok(sess);
        }
        self.refresh_session(&self.base_url).await?;
        self.get_session()
            .ok_or_else(|| ShioriError::Other("Session was not saved after solving".to_string()))
    }

    /// Force-refresh the CF session.
    ///
    /// NEVER launches any solver automatically — the only solve path is the
    /// user-initiated visible `cf_solve` command. If the stored session is
    /// already valid, this is a no-op; otherwise it fails so the caller
    /// surfaces the Cloudflare block gracefully.
    pub async fn refresh_session(&self, url: &str) -> Result<()> {
        let _lock = self.solve_lock.lock().await;

        // Double-check: another task may have refreshed while we were waiting.
        if let Some(sess) = self.get_session() {
            if sess.has_valid_clearance() {
                log::info!(
                    "[CfClient] Session already refreshed by another task — skipping"
                );
                return Ok(());
            }
        }

        log::warn!("[CfClient] No valid session and auto-solve is disabled — blocking at {url}");
        Err(ShioriError::Other(format!(
            "Cloudflare is blocking access to {url}. Open Settings → Verify and solve the challenge in your browser to continue."
        )))
    }

    /// Invalidate the current session (next request will re-solve).
    #[allow(dead_code)]
    pub fn invalidate_session(&self) {
        self.store.invalidate(&self.host);
        if let Some(alias) = www_alias_host(&self.host) {
            self.store.invalidate(&alias);
        }
    }

    // ── Internal helpers ──────────────────────────────────────────────────────

    /// Resolve a possibly-relative URL against the client's base URL.
    /// Sources (e.g. mangafire) pass API paths like `/api/titles?...`;
    /// reqwest cannot build a request from a relative URL.
    fn resolve_url(&self, url: &str) -> String {
        if url.starts_with('/') {
            format!("{}{}", self.base_url.trim_end_matches('/'), url)
        } else {
            url.to_string()
        }
    }

    async fn build_request(&self, method: reqwest::Method, url: &str, accept: &str, body: Option<String>) -> Result<reqwest::RequestBuilder> {
        let timeout = *self.timeout.lock().unwrap_or_else(|p| p.into_inner());
        let mut req = self
            .http
            .request(method.clone(), self.resolve_url(url))
            .timeout(timeout)
            .header(header::ACCEPT, accept)
            .header(header::ACCEPT_LANGUAGE, "en-US,en;q=0.9")
            .header("sec-fetch-dest", "document")
            .header("sec-fetch-mode", "navigate")
            .header("sec-fetch-site", "same-origin")
            .header("sec-fetch-user", "?1")
            .header("upgrade-insecure-requests", "1");

        // WP-style manga themes (toongod) require the XHR marker on POSTs.
        if method == reqwest::Method::POST {
            req = req.header("X-Requested-With", "XMLHttpRequest");
        }

        // Inject session cookies + User-Agent if we have a session.
        if let Some(session) = self.get_session() {
            req = req
                .header(header::USER_AGENT, &session.user_agent)
                .header(header::COOKIE, session.cookie_header())
                .header(header::REFERER, &self.base_url);
        } else {
            // No session yet — use a realistic platform browser UA as fallback.
            req = req.header(header::USER_AGENT, default_fallback_ua());
        }

        if let Some(b) = body {
            req = req.body(b);
            req = req.header(header::CONTENT_TYPE, "application/x-www-form-urlencoded; charset=UTF-8");
        }

        Ok(req)
    }

    /// Build a request with XHR/AJAX headers instead of browser navigation headers.
    /// MangaFire's API requires X-Requested-With: XMLHttpRequest and CORS sec-fetch headers.
    async fn build_xhr_request(&self, url: &str, accept: &str) -> Result<reqwest::RequestBuilder> {
        let timeout = *self.timeout.lock().unwrap_or_else(|p| p.into_inner());
        let mut req = self
            .http
            .get(self.resolve_url(url))
            .timeout(timeout)
            .header(header::ACCEPT, accept)
            .header(header::ACCEPT_LANGUAGE, "en-US,en;q=0.9")
            .header("X-Requested-With", "XMLHttpRequest")
            .header("sec-fetch-dest", "empty")
            .header("sec-fetch-mode", "cors")
            .header("sec-fetch-site", "same-origin");

        if let Some(session) = self.get_session() {
            req = req
                .header(header::USER_AGENT, &session.user_agent)
                .header(header::COOKIE, session.cookie_header())
                .header(header::REFERER, &self.base_url);
        } else {
            req = req.header(header::USER_AGENT, default_fallback_ua());
        }

        Ok(req)
    }

    /// Fetch a URL as an XHR/AJAX request and return the response body as UTF-8 string.
    /// Use this for JSON API endpoints that require X-Requested-With headers.
    pub async fn get_xhr(&self, url: &str, accept: &str) -> Result<String> {
        let _permit = self.concurrency.acquire().await;

        let mut attempt = 0u32;
        let mut session_refreshed = false;

        loop {
            if attempt > 0 {
                let delay_ms = BASE_BACKOFF_MS * (attempt as u64).pow(2);
                sleep(Duration::from_millis(delay_ms)).await;
            }

            let sent_captured_at = self.get_session().map(|s| s.captured_at);
            let req = self.build_xhr_request(url, accept).await?;
            let resp = match req.send().await {
                Ok(r) => r,
                Err(e) => {
                    if attempt >= MAX_RETRIES {
                        return Err(ShioriError::Other(format!("XHR request failed: {e}")));
                    }
                    attempt += 1;
                    continue;
                }
            };

            let status = resp.status();
            let cf_mitigated = has_cf_mitigated_header(resp.headers());
            let bytes = resp.bytes().await.unwrap_or_default();

            if is_cf_blocked_response(status, cf_mitigated, &bytes) {
                if sent_captured_at.is_some()
                    && self.get_session().map(|s| s.captured_at) == sent_captured_at
                {
                    self.invalidate_session();
                }
                if session_refreshed || attempt >= MAX_RETRIES {
                    return Err(ShioriError::Other(format!(
                        "Cloudflare is blocking access to {url}. Shiori cannot bypass it automatically — use Verify in Settings after solving the challenge in your browser."
                    )));
                }
                log::warn!("[CfClient] CF block on XHR {url} — refreshing session");
                self.refresh_session(url).await?;
                session_refreshed = true;
                attempt += 1;
                continue;
            }

            if status.is_success() {
                return String::from_utf8(bytes.to_vec())
                    .map_err(|e| ShioriError::Other(format!("XHR response not UTF-8: {e}")));
            }

            if !is_retryable_status(status) {
                return Err(ShioriError::Other(format!("HTTP {status} from XHR {url}")));
            }

            if attempt >= MAX_RETRIES {
                return Err(ShioriError::Other(format!("HTTP {status} from XHR {url}")));
            }
            attempt += 1;
        }
    }

}

// ─── Helpers ─────────────────────────────────────────────────────────────────

fn www_alias_host(host: &str) -> Option<String> {
    let lower = host.to_ascii_lowercase();
    if let Some(stripped) = lower.strip_prefix("www.") {
        Some(stripped.to_string())
    } else if !lower.is_empty() {
        Some(format!("www.{lower}"))
    } else {
        None
    }
}

fn extract_host(url: &str) -> String {
    url::Url::parse(url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_string))
        .unwrap_or_else(|| url.to_string())
}

fn validate_source_target(base: &url::Url, target: &url::Url) -> Result<()> {
    crate::validate_fetch_url(target.as_str())?;
    let base_host = base.host_str().unwrap_or_default();
    let host = target.host_str().unwrap_or_default();
    let www_alias = (host.strip_prefix("www.") == Some(base_host)
        || base_host.strip_prefix("www.") == Some(host))
        && (host_matches(host, base_host) || host_matches(base_host, host));
    if target.scheme() != base.scheme()
        || target.port_or_known_default() != base.port_or_known_default()
        || (host != base_host && !www_alias)
        || !target.username().is_empty() || target.password().is_some()
    {
        return Err(ShioriError::Other("Blocked URL outside source origin".into()));
    }
    Ok(())
}

fn append_bounded(body: &mut Vec<u8>, chunk: &[u8], max_bytes: usize) -> Result<()> {
    if chunk.len() > max_bytes.saturating_sub(body.len()) {
        return Err(ShioriError::Other("Response exceeds body limit".into()));
    }
    body.extend_from_slice(chunk);
    Ok(())
}

/// True if `host` equals `base` or is a subdomain of it (e.g. `img.host.com`
/// for `host.com`). Used to ensure cookies only ever attach to matching hosts.
pub(crate) fn host_matches(host: &str, base: &str) -> bool {
    if host.eq_ignore_ascii_case(base) {
        return true;
    }
    let host = host.to_ascii_lowercase();
    let base = base.to_ascii_lowercase();
    host.len() > base.len() && host.ends_with(&format!(".{base}"))
}

#[cfg(test)]
mod tests {
    use super::host_matches;

    #[test]
    fn bounded_source_policy_rejects_cross_origin_before_credentials() {
        let base = url::Url::parse("https://example.com/").unwrap();
        for target in ["https://evil.com/", "https://img.example.com/", "https://example.com:444/", "http://example.com/", "https://user@example.com/", "https://127.0.0.1/"] {
            assert!(super::validate_source_target(&base, &base.join(target).unwrap()).is_err());
        }
        assert!(super::validate_source_target(&base, &base.join("/chapter").unwrap()).is_ok());
        let alias = base.join("https://www.example.com/").unwrap();
        assert!(super::validate_source_target(&base, &alias).is_ok());
        assert_ne!(base.origin(), alias.origin(), "alias must not receive source cookies");
    }

    #[test]
    fn bounded_chunks_reject_overflow_without_partial_append() {
        let mut bytes = Vec::new();
        super::append_bounded(&mut bytes, b"ab", 3).unwrap();
        assert!(super::append_bounded(&mut bytes, b"cd", 3).is_err());
        assert_eq!(bytes, b"ab");
        super::append_bounded(&mut bytes, b"c", 3).unwrap();
        assert_eq!(bytes, b"abc");
        assert!(super::append_bounded(&mut Vec::new(), b"a", 0).is_err());
    }

    #[test]
    fn test_host_matches() {
        // Exact match
        assert!(host_matches("host.com", "host.com"));
        assert!(host_matches("Host.com", "host.com"));
        // Subdomain match
        assert!(host_matches("img.host.com", "host.com"));
        assert!(host_matches("a.b.host.com", "host.com"));
        // Foreign host / suffix spoofing rejected
        assert!(!host_matches("evil.com", "host.com"));
        assert!(!host_matches("nothost.com", "host.com"));
        assert!(!host_matches("host.com.evil.com", "host.com"));
    }

    #[tokio::test]
    async fn cf_block_invalidates_stale_session_without_retrying_dead_cookies() {
        use wiremock::matchers::method;
        use wiremock::{Mock, MockServer, ResponseTemplate};
        use crate::cloudflare::session::{CfSession, SessionStore, StoredCookie};

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(
                ResponseTemplate::new(403)
                    .insert_header("cf-mitigated", "challenge")
                    .set_body_string("   \n<!-- cf -->\n<!DOCTYPE html><html><title>Just a moment...</title></html>"),
            )
            .expect(1)
            .mount(&server)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let store = SessionStore::new(dir.path().to_path_buf()).unwrap();
        let host = super::extract_host(&server.uri());
        store
            .save(CfSession::new(
                &host,
                vec![StoredCookie {
                    name: "cf_clearance".into(),
                    value: "stale-token".into(),
                    domain: host.clone(),
                    path: "/".into(),
                    expires: 0,
                    http_only: true,
                    secure: false,
                    same_site: None,
                }],
                "Mozilla/5.0",
            ))
            .unwrap();

        let client = super::CfClient::new(server.uri(), store).unwrap();
        assert!(client.has_session());

        let err = client.get_html(&server.uri()).await.unwrap_err().to_string();
        assert!(err.contains("Cloudflare is blocking access"), "unexpected err: {err}");
        assert!(!client.has_session(), "rejected session must be invalidated");
    }

    #[tokio::test]
    async fn non_retryable_404_fails_without_retrying() {
        use wiremock::matchers::method;
        use wiremock::{Mock, MockServer, ResponseTemplate};
        use crate::cloudflare::session::SessionStore;

        let server = MockServer::start().await;
        Mock::given(method("GET"))
            .respond_with(ResponseTemplate::new(404).set_body_string("Not found"))
            .expect(1)
            .mount(&server)
            .await;

        let dir = tempfile::tempdir().unwrap();
        let store = SessionStore::new(dir.path().to_path_buf()).unwrap();
        let client = super::CfClient::new(server.uri(), store).unwrap();

        let err = client.get_html(&server.uri()).await.unwrap_err().to_string();
        assert!(err.contains("404"), "unexpected err: {err}");
    }

    #[test]
    fn cf_client_resolves_and_invalidates_www_alias_sessions() {
        use crate::cloudflare::session::{CfSession, SessionStore, StoredCookie};
        let dir = tempfile::tempdir().unwrap();
        let store = SessionStore::new(dir.path().to_path_buf()).unwrap();
        store
            .save(CfSession::new(
                "toongod.org",
                vec![StoredCookie {
                    name: "cf_clearance".into(),
                    value: "abc".into(),
                    domain: ".toongod.org".into(),
                    path: "/".into(),
                    expires: 0,
                    http_only: true,
                    secure: true,
                    same_site: None,
                }],
                "Mozilla/5.0 Android",
            ))
            .unwrap();

        let client = super::CfClient::new("https://www.toongod.org", store.clone()).unwrap();
        assert!(client.has_session());
        client.invalidate_session();
        assert!(!client.has_session());
        assert!(store.get("toongod.org").is_none());
    }
}

fn default_fallback_ua() -> &'static str {
    #[cfg(target_os = "android")]
    {
        "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 \
         (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36"
    }
    #[cfg(not(target_os = "android"))]
    {
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 \
         (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
    }
}

fn has_cf_mitigated_header(headers: &header::HeaderMap) -> bool {
    headers
        .get("cf-mitigated")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.to_ascii_lowercase().contains("challenge"))
}

fn is_cf_blocked_response(status: reqwest::StatusCode, cf_mitigated: bool, bytes: &[u8]) -> bool {
    if cf_mitigated {
        return true;
    }
    if !matches!(status.as_u16(), 403 | 503) && !looks_like_html(bytes) {
        return false;
    }
    let body_str = String::from_utf8_lossy(bytes);
    detector::is_blocked(status, &body_str)
}

fn is_retryable_status(status: reqwest::StatusCode) -> bool {
    !status.is_client_error() || matches!(status.as_u16(), 408 | 429)
}

fn looks_like_html(bytes: &[u8]) -> bool {
    if bytes.len() < 5 {
        return false;
    }
    let prefix = &bytes[..bytes.len().min(512)];
    let s = String::from_utf8_lossy(prefix).to_ascii_lowercase();
    let trimmed = s.trim_start();
    trimmed.starts_with("<!doc")
        || trimmed.starts_with("<html")
        || trimmed.starts_with("<!--")
        || s.contains("<html")
        || s.contains("<!doc")
        || s.contains("just a moment")
}
