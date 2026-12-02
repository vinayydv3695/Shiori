//! Persistent hidden-webview RPC service (online performance plan, Slice 1).
//!
//! Cloudflare-protected sources (MangaFire, ...) only answer their JSON API
//! from inside a real browser session. The old approach spun up a fresh
//! hidden webview per request (uuid label, navigate, wait for `extendClient`,
//! run JS, stream the result back via `document.title` chunks, close) —
//! 5–8s of spin-up per call, serialized by a global lock. A 6-page chapter
//! list cost ~40s.
//!
//! This service keeps ONE hidden webview per source alive, routes concurrent
//! requests to it by id, and respawns it when it dies. Spin-up cost is paid
//! once at startup (warm-up), not per request.
//!
//! Protocol (all via `document.title`, WebKitGTK-safe chunked handshake):
//! - `SHIORI_READY|`               — page loaded, init script finished
//! - `SHIORI_CHUNK|<id>|<urlenc>`  — result chunk for request <id>
//! - `SHIORI_DONE|<id>`            — result complete (chunks reassembled)
//! - `SHIORI_ERROR|<id>|<urlenc>`  — JS threw for request <id>
//! - `SHIORI_INIT_ERROR|<urlenc>`  — init script failed (no request routed)
//! - ACK: Rust evals `window.__SHIORI_ACK = <id>;` after each chunk.
//!
//! `RPC_BOOTSTRAP` defines `window.__shioriExec` / `window.__shioriReady`;
//! source init scripts run it first, then set up their own bridge
//! (`extendClient` + `myAxios` for MangaFire) and finish with
//! `window.__shioriReady()`.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

use crate::error::{Result, ShioriError};
use crate::sources::{challenge, SourceError};

pub(crate) fn is_cloudflare_title(title: &str) -> bool {
    let lower = title.to_ascii_lowercase();
    lower.contains("just a moment")
        || lower.contains("cloudflare")
        || lower.contains("attention required")
}

/// Shared desktop init script for server-rendered Cloudflare-protected sources:
/// bootstraps RPC, waits boundedly for non-interactive CF clearance, and fails
/// with a structured Turnstile message well inside `WARM_TIMEOUT` if user verification is needed.
pub(crate) fn cf_wait_init_js(max_wait_secs: u32) -> String {
    format!(
        "{}{}{}{}",
        RPC_BOOTSTRAP,
        r#"(async () => {
            try {
                if (window.top !== window.self) return;
                const isCfActive = () => {
                    const t = (document.title || '').toLowerCase();
                    if (t.includes('just a moment') || t.includes('cloudflare') || t.includes('attention required')) return true;
                    if (window._cf_chl_opt) return true;
                    return Boolean(document.querySelector('#challenge-form, #cf-please-wait, #turnstile-wrapper, iframe[src*="challenges.cloudflare.com"]'));
                };
                if (document.readyState === 'loading') {
                    await new Promise(resolve => {
                        let settled = false;
                        const finish = () => {
                            if (settled) return;
                            settled = true;
                            clearInterval(poll);
                            clearTimeout(cap);
                            resolve();
                        };
                        document.addEventListener('DOMContentLoaded', finish, { once: true });
                        const poll = setInterval(() => { if (isCfActive()) finish(); }, 200);
                        const cap = setTimeout(finish, 6000);
                    });
                }
                let cfAttempts = 0;
                while (true) {
                    if (isCfActive()) {
                        cfAttempts++;
                        if (cfAttempts > "#,
        max_wait_secs,
        r#") {
                            throw new Error("Cloudflare Turnstile challenge pending - please solve via Settings or retry");
                        }
                        await new Promise(resolve => setTimeout(resolve, 1000));
                        continue;
                    }
                    break;
                }
                window.__shioriReady();
            } catch (e) {
                document.title = 'SHIORI_INIT_ERROR|' + encodeURIComponent(String((e && e.message) || e));
            }
        })();"#
    )
}

pub(crate) fn relative_path_and_query(parsed: &url::Url) -> String {
    match parsed.query() {
        Some(q) => format!("{}?{}", parsed.path(), q),
        None => parsed.path().to_string(),
    }
}

pub(crate) fn map_cf_rpc_error(e: ShioriError) -> ShioriError {
    let lower = e.to_string().to_ascii_lowercase();
    if lower.contains("turnstile")
        || lower.contains("cloudflare")
        || lower.contains("challenge pending")
    {
        return SourceError::CloudflareChallenge.into();
    }
    e
}

pub(crate) fn parse_rpc_html_envelope(source_name: &str, response: &str) -> Result<String> {
    #[derive(serde::Deserialize)]
    struct Response {
        status: u16,
        html: String,
    }
    let response: Response = serde_json::from_str(response)
        .map_err(|e| ShioriError::Other(format!("Invalid {source_name} browser response: {e}")))?;
    let status = reqwest::StatusCode::from_u16(response.status)
        .map_err(|e| ShioriError::Other(e.to_string()))?;
    if let Some(err) = challenge::detect_challenge(status, &response.html) {
        return Err(err.into());
    }
    if !status.is_success() {
        return Err(ShioriError::Other(format!(
            "{source_name} returned HTTP {status}"
        )));
    }
    if response.html.trim().is_empty() {
        return Err(SourceError::CloudflareChallenge.into());
    }
    Ok(response.html)
}

#[cfg(not(target_os = "android"))]
pub(crate) async fn fetch_html(
    rpc: &Arc<BrowserRpc>,
    source_name: &str,
    allowed_hosts: &[&str],
    method: &str,
    url: &str,
    body: Option<&str>,
) -> Result<String> {
    let parsed = url::Url::parse(url)
        .map_err(|e| ShioriError::Other(format!("Invalid {source_name} URL: {e}")))?;
    let host_ok = parsed
        .host_str()
        .is_some_and(|host| allowed_hosts.iter().any(|allowed| host.eq_ignore_ascii_case(allowed)));
    if !host_ok {
        return Err(ShioriError::Other(format!("Blocked non-{source_name} RPC URL")));
    }
    let target = relative_path_and_query(&parsed);
    let target_json =
        serde_json::to_string(&target).map_err(|e| ShioriError::Other(e.to_string()))?;
    let method_json =
        serde_json::to_string(method).map_err(|e| ShioriError::Other(e.to_string()))?;
    let body_js = match body {
        Some(raw) => {
            let body_json =
                serde_json::to_string(raw).map_err(|e| ShioriError::Other(e.to_string()))?;
            format!(
                ", headers: {{ 'X-Requested-With': 'XMLHttpRequest', 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' }}, body: {body_json}"
            )
        }
        None => String::new(),
    };
    let js = format!(
        "const r = await fetch({target_json}, {{ method: {method_json}, credentials: 'include'{body_js} }}); const text = await r.text(); return JSON.stringify({{ status: r.status, html: text }});"
    );
    let raw = rpc.call(&js).await.map_err(map_cf_rpc_error)?;
    parse_rpc_html_envelope(source_name, &raw)
}

/// Max concurrent JS executions on one webview (each is an async task in the
/// page; the webview is single-threaded but network fetches interleave).
const MAX_IN_FLIGHT: usize = 8;
/// Per-call timeout on an already-warmed RPC page.
const CALL_TIMEOUT: Duration = Duration::from_secs(35);
/// How long `warm()` / `call()` waits for the page to become ready.
const WARM_TIMEOUT: Duration = Duration::from_secs(20);
/// Consecutive failures before the webview is recreated.
const RESPAWN_THRESHOLD: u32 = 2;
/// Minimum time between respawns (bounds churn).
const RESPAWN_COOLDOWN: Duration = Duration::from_secs(20);
/// JS injected into every page of the RPC webview. Defines the request
/// executor + ready signal; source init scripts call `__shioriReady()` once
/// their own bridge (extendClient/myAxios) is up.
pub const RPC_BOOTSTRAP: &str = r#"
window.__shioriAck = window.__shioriAck || {};
window.__shioriTx = window.__shioriTx || Promise.resolve();
window.__shioriReady = () => { document.title = 'SHIORI_READY|'; };
window.__shioriSendTitle = (task) => {
  const next = window.__shioriTx.then(task, task);
  window.__shioriTx = next.catch(() => {});
  return next;
};
window.__shioriExec = (id, fn) => {
  (async () => {
    try {
      const raw = await fn();
      const result = (typeof raw === 'string') ? raw : JSON.stringify(raw);
      await window.__shioriSendTitle(async () => {
        for (let i = 0; i < result.length; i += 512) {
          window.__shioriAck[id] = false;
          document.title = 'SHIORI_CHUNK|' + id + '|' + encodeURIComponent(result.slice(i, i + 512));
          while (!window.__shioriAck[id]) { await new Promise(r => setTimeout(r, 2)); }
        }
        delete window.__shioriAck[id];
        document.title = 'SHIORI_DONE|' + id;
      });
    } catch (e) {
      await window.__shioriSendTitle(async () => {
        delete window.__shioriAck[id];
        document.title = 'SHIORI_ERROR|' + id + '|' + encodeURIComponent(String((e && e.message) || e));
      });
    }
  })();
};
"#;

/// Parsed `document.title` protocol event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TitleEvent {
    Ready,
    Chunk { id: u64, payload: String },
    Done { id: u64 },
    Error { id: u64, message: String },
    InitError { message: String },
    Other(String),
}

/// Parse a title write into a [`TitleEvent`]. Pure fn — unit-testable.
pub fn parse_title(title: &str) -> TitleEvent {
    if title == "SHIORI_READY|" {
        return TitleEvent::Ready;
    }
    if let Some(rest) = title.strip_prefix("SHIORI_CHUNK|") {
        if let Some((id_s, payload)) = rest.split_once('|') {
            if let Ok(id) = id_s.parse::<u64>() {
                let decoded = urlencoding::decode(payload)
                    .unwrap_or(std::borrow::Cow::Borrowed(payload))
                    .into_owned();
                return TitleEvent::Chunk { id, payload: decoded };
            }
        }
    }
    if let Some(rest) = title.strip_prefix("SHIORI_DONE|") {
        if let Ok(id) = rest.parse::<u64>() {
            return TitleEvent::Done { id };
        }
    }
    if let Some(rest) = title.strip_prefix("SHIORI_ERROR|") {
        if let Some((id_s, msg)) = rest.split_once('|') {
            if let Ok(id) = id_s.parse::<u64>() {
                let decoded = urlencoding::decode(msg)
                    .unwrap_or(std::borrow::Cow::Borrowed(msg))
                    .into_owned();
                return TitleEvent::Error { id, message: decoded };
            }
        }
    }
    if let Some(msg) = title.strip_prefix("SHIORI_INIT_ERROR|") {
        let decoded = urlencoding::decode(msg)
            .unwrap_or(std::borrow::Cow::Borrowed(msg))
            .into_owned();
        return TitleEvent::InitError { message: decoded };
    }
    TitleEvent::Other(title.to_string())
}

/// Respawn budget check — pure fn for tests.
fn respawn_allowed(last: Option<Instant>, now: Instant) -> bool {
    match last {
        Some(t) => now.duration_since(t) >= RESPAWN_COOLDOWN,
        None => true,
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum RpcNavDecision {
    /// Verified source host (or its `www.` alias) — resets document readiness until `init_js` completes.
    AllowDocument,
    /// Auxiliary / Cloudflare Turnstile challenge frames (`challenges.cloudflare.com`, `about:`, `blob:`, `data:`) — keep parent readiness intact.
    AllowAuxiliary,
    /// Untrusted external origin or scheme.
    Block,
}

fn host_without_www(host: &str) -> &str {
    host.strip_prefix("www.")
        .or_else(|| host.strip_prefix("WWW."))
        .unwrap_or(host)
}

fn is_cloudflare_challenge_host(host: &str) -> bool {
    let lower = host.to_ascii_lowercase();
    lower == "challenges.cloudflare.com" || lower.ends_with(".challenges.cloudflare.com")
}

fn classify_rpc_navigation(base: &url::Url, target: &url::Url) -> RpcNavDecision {
    match target.scheme() {
        "about" | "blob" | "data" => return RpcNavDecision::AllowAuxiliary,
        "https" => {
            if let Some(host) = target.host_str() {
                if is_cloudflare_challenge_host(host) {
                    return RpcNavDecision::AllowAuxiliary;
                }
            }
        }
        _ => {}
    }

    if base.origin() == target.origin() {
        return RpcNavDecision::AllowDocument;
    }

    if base.scheme() == target.scheme()
        && base.port_or_known_default() == target.port_or_known_default()
    {
        if let (Some(base_host), Some(target_host)) = (base.host_str(), target.host_str()) {
            if host_without_www(base_host).eq_ignore_ascii_case(host_without_www(target_host)) {
                return RpcNavDecision::AllowDocument;
            }
        }
    }

    RpcNavDecision::Block
}

#[cfg(test)]
fn same_rpc_origin(base: &url::Url, target: &url::Url) -> bool {
    classify_rpc_navigation(base, target) == RpcNavDecision::AllowDocument
}

pub struct BrowserRpc {
    label: String,
    base_url: url::Url,
    /// Bootstrap + source init script, run on every page load.
    init_js: String,
    app: OnceLock<tauri::AppHandle>,
    is_ready: AtomicBool,
    ready_notify: tokio::sync::Notify,
    next_id: AtomicU64,
    pending: Mutex<HashMap<u64, tokio::sync::oneshot::Sender<Result<String>>>>,
    chunk_buffers: Mutex<HashMap<u64, String>>,
    consecutive_failures: Mutex<u32>,
    last_respawn: Mutex<Option<Instant>>,
    init_error: Mutex<Option<String>>,
    last_title: Mutex<Option<String>>,
    manual_verify: AtomicBool,
    ensure_lock: tokio::sync::Mutex<()>,
}

impl BrowserRpc {
    /// `base_url` is where the hidden webview navigates (the source's page
    /// that carries its JS bridge). `init_js` must start with [`RPC_BOOTSTRAP`]
    /// and end with `window.__shioriReady()` once ready.
    pub fn new(label: impl Into<String>, base_url: &str, init_js: String) -> Result<Self> {
        let base_url = url::Url::parse(base_url)
            .map_err(|e| ShioriError::Other(format!("BrowserRpc invalid base_url: {e}")))?;
        Ok(Self {
            label: label.into(),
            base_url,
            init_js,
            app: OnceLock::new(),
            is_ready: AtomicBool::new(false),
            ready_notify: tokio::sync::Notify::new(),
            next_id: AtomicU64::new(1),
            pending: Mutex::new(HashMap::new()),
            chunk_buffers: Mutex::new(HashMap::new()),
            consecutive_failures: Mutex::new(0),
            last_respawn: Mutex::new(None),
            init_error: Mutex::new(None),
            last_title: Mutex::new(None),
            manual_verify: AtomicBool::new(false),
            ensure_lock: tokio::sync::Mutex::new(()),
        })
    }

    /// Attach the app handle (available once Tauri setup runs). Idempotent.
    pub fn attach(&self, app: tauri::AppHandle) {
        let _ = self.app.set(app);
    }

    /// Whether a webview exists and reported ready.
    pub fn is_warm(&self) -> bool {
        self.is_ready.load(Ordering::SeqCst)
    }

    /// Spawn the webview (if missing) and wait until it reports ready.
    pub async fn warm(self: &Arc<Self>) -> Result<()> {
        let app = self
            .app
            .get()
            .ok_or_else(|| ShioriError::Other("BrowserRpc not attached".into()))?;
        self.ensure_webview(app).await
    }

    #[cfg(not(target_os = "android"))]
    async fn collect_verified_session(
        self: &Arc<Self>,
        window: tauri::WebviewWindow,
        host: &str,
    ) -> Result<crate::cloudflare::session::CfSession> {
        use crate::cloudflare::session::{CfSession, StoredCookie};
        let user_agent = self.call("return navigator.userAgent;").await?;
        let cookie_url = self.base_url.clone();
        // Tauri's synchronous cookie API must not block the UI thread.
        let cookies = tauri::async_runtime::spawn_blocking(move || window.cookies_for_url(cookie_url))
            .await.map_err(|e| ShioriError::Other(e.to_string()))?
            .map_err(|e| ShioriError::Other(e.to_string()))?;
        let cookies = cookies.into_iter().filter(|c| cookie_matches_host(c.domain().unwrap_or(host), host))
            .map(|c| StoredCookie {
                name: c.name().to_owned(), value: c.value().to_owned(),
                domain: c.domain().unwrap_or(host).to_owned(),
                path: c.path().unwrap_or("/").to_owned(),
                expires: c.expires_datetime().map(|t| t.unix_timestamp()).unwrap_or(0),
                http_only: c.http_only().unwrap_or(false), secure: c.secure().unwrap_or(false),
                same_site: c.same_site().map(|s| s.to_string()),
            }).collect();
        Ok(CfSession::new(host, cookies, user_agent))
    }

    fn clear_load_state(&self) {
        self.is_ready.store(false, Ordering::SeqCst);
        if let Ok(mut err) = self.init_error.lock() {
            *err = None;
        }
        if let Ok(mut last) = self.last_title.lock() {
            *last = None;
        }
    }

    #[cfg(not(target_os = "android"))]
    fn reset_and_reload_for_verify(&self, window: &tauri::WebviewWindow) {
        self.clear_load_state();
        if let Ok(target_json) = serde_json::to_string(self.base_url.as_str()) {
            let _ = window.eval(format!("window.location.href = {};", target_json));
        }
    }

    /// Verify in the API's own window; never replace its profile or User-Agent.
    #[cfg(not(target_os = "android"))]
    pub async fn verify_browser_session(
        self: &Arc<Self>,
        host: &str,
        probe: &str,
        validate: fn(&str) -> bool,
    ) -> Result<crate::cloudflare::session::CfSession> {
        if self.manual_verify.swap(true, Ordering::SeqCst) {
            return Err(ShioriError::Other("Browser verification already in progress".into()));
        }
        struct Reset<'a>(&'a AtomicBool);
        impl Drop for Reset<'_> {
            fn drop(&mut self) { self.0.store(false, Ordering::SeqCst); }
        }
        let _reset = Reset(&self.manual_verify);
        let app = self.app.get().ok_or_else(|| ShioriError::Other("BrowserRpc not attached".into()))?;
        if let Some(existing) = app.get_webview_window(&self.label) {
            // If an existing session already passes `probe`, return without forcing a reload;
            // otherwise navigate back to `base_url` so Cloudflare presents a fresh challenge.
            if self.is_warm() {
                if let Ok(raw) = self.call(probe).await {
                    if validate(&raw) {
                        return self.collect_verified_session(existing, host).await;
                    }
                }
            }
            self.reset_and_reload_for_verify(&existing);
        } else {
            self.clear_load_state();
            self.spawn_webview(app)?;
        }
        let window = app.get_webview_window(&self.label)
            .ok_or_else(|| ShioriError::Other("Verification window closed".into()))?;
        window.show().map_err(|e| ShioriError::Other(e.to_string()))?;
        let result = tokio::time::timeout(Duration::from_secs(180), async {
            window.set_focus().map_err(|e| ShioriError::Other(e.to_string()))?;
            loop {
                if app.get_webview_window(&self.label).is_none() {
                    return Err(ShioriError::Other("Verification window closed".into()));
                }
                if self.is_warm() {
                    if let Ok(raw) = self.call(probe).await {
                        if validate(&raw) { break; }
                    }
                } else {
                    let retry = self.init_error.lock().unwrap_or_else(|p| p.into_inner()).take().is_some();
                    if retry {
                        // The page can clear its challenge without navigating after init timed out.
                        window.eval(&self.init_js)
                            .map_err(|e| ShioriError::Other(e.to_string()))?;
                    }
                }
                tokio::time::sleep(Duration::from_secs(1)).await;
            }
            self.collect_verified_session(window.clone(), host).await
        }).await.unwrap_or_else(|_| Err(ShioriError::Other("Browser verification timed out".into())));
        let _ = window.hide();
        result
    }

    /// Run `script` (an async JS function body returning a JSON-able value)
    /// in the persistent webview. Concurrent calls are allowed and routed by
    /// id. Errors map through the caller's own error mapping.
    pub async fn call(self: &Arc<Self>, script: &str) -> Result<String> {
        match self.call_once(script).await {
            Err(err) if err.to_string() == "BrowserRpc webview respawned" => {
                // Retry once on the fresh webview if a sibling failure triggered a respawn.
                self.call_once(script).await
            }
            other => other,
        }
    }

    async fn call_once(self: &Arc<Self>, script: &str) -> Result<String> {
        let app = self
            .app
            .get()
            .ok_or_else(|| ShioriError::Other("BrowserRpc not attached".into()))?;
        self.ensure_webview(app).await?;

        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        if id == 0 {
            // Wrapped: 0 is reserved (init errors use it as "no id").
            let _ = self
                .next_id
                .compare_exchange(0, 1, Ordering::Relaxed, Ordering::Relaxed);
            return Err(ShioriError::Other(
                "BrowserRpc id space exhausted".into(),
            ));
        }

        let (tx, rx) = tokio::sync::oneshot::channel();
        {
            let mut pending = self.pending.lock().unwrap_or_else(|p| p.into_inner());
            if pending.len() >= MAX_IN_FLIGHT {
                return Err(ShioriError::Other(format!(
                    "BrowserRpc busy ({} calls in flight)",
                    pending.len()
                )));
            }
            pending.insert(id, tx);
        }

        let js = format!("window.__shioriExec({}, async () => {{ {} }});", id, script);
        let window = app.get_webview_window(&self.label).ok_or_else(|| {
            ShioriError::Other("BrowserRpc webview vanished".into())
        })?;
        if let Err(e) = window.eval(&js) {
            self.drop_pending(id);
            return Err(ShioriError::Other(format!(
                "BrowserRpc eval failed: {}",
                e
            )));
        }

        match tokio::time::timeout(CALL_TIMEOUT, rx).await {
            Ok(Ok(res)) => {
                if let Ok(mut f) = self.consecutive_failures.lock() {
                    *f = 0;
                }
                res
            }
            Ok(Err(_)) => {
                // Sender dropped: webview went away mid-call.
                self.record_failure(app);
                Err(ShioriError::Other(
                    "BrowserRpc webview closed during call".into(),
                ))
            }
            Err(_) => {
                self.drop_pending(id);
                self.record_failure(app);
                Err(ShioriError::Other("BrowserRpc call timed out".into()))
            }
        }
    }

    /// Handle a `document.title` write from the RPC webview (sync; called
    /// from the webview's title-changed callback).
    fn handle_title(&self, window: &tauri::WebviewWindow, title: &str) {
        match parse_title(title) {
            TitleEvent::Ready => {
                if let Ok(mut e) = self.init_error.lock() {
                    *e = None;
                }
                self.is_ready.store(true, Ordering::SeqCst);
                self.ready_notify.notify_waiters();
            }
            TitleEvent::Chunk { id, payload } => {
                if id == 0 {
                    return;
                }
                self.chunk_buffers
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .entry(id)
                    .or_default()
                    .push_str(&payload);
                let _ = window.eval(format!(
                    "window.__shioriAck = window.__shioriAck || {{}}; window.__shioriAck[{}] = true;",
                    id
                ));
            }
            TitleEvent::Done { id } => {
                let buf = self
                    .chunk_buffers
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .remove(&id);
                if let Some(buf) = buf {
                    if let Some(tx) = self
                        .pending
                        .lock()
                        .unwrap_or_else(|p| p.into_inner())
                        .remove(&id)
                    {
                        let _ = tx.send(Ok(buf));
                    }
                }
            }
            TitleEvent::Error { id, message } => {
                self.chunk_buffers
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .remove(&id);
                if let Some(tx) = self
                    .pending
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .remove(&id)
                {
                    let _ = tx.send(Err(ShioriError::Other(message)));
                }
            }
            TitleEvent::InitError { message } => {
                self.is_ready.store(false, Ordering::SeqCst);
                let log_msg = message.clone();
                if let Ok(mut e) = self.init_error.lock() {
                    *e = Some(message);
                }
                self.ready_notify.notify_waiters();
                log::warn!("[browser_rpc:{}] init script failed: {}", self.label, log_msg);
            }
            TitleEvent::Other(title) => {
                if let Ok(mut last) = self.last_title.lock() {
                    *last = Some(title);
                }
            }
        }
    }

    async fn ensure_webview(self: &Arc<Self>, app: &tauri::AppHandle) -> Result<()> {
        if self.is_ready.load(Ordering::SeqCst) && app.get_webview_window(&self.label).is_some() {
            return Ok(());
        }

        let _guard = self.ensure_lock.lock().await;
        if self.is_ready.load(Ordering::SeqCst) && app.get_webview_window(&self.label).is_some() {
            return Ok(());
        }

        if app.get_webview_window(&self.label).is_none() {
            if self.manual_verify.load(Ordering::SeqCst) {
                return Err(ShioriError::Other("Verification window closed".into()));
            }
            self.clear_load_state();
            self.spawn_webview(app)?;
        } else if !self.manual_verify.load(Ordering::SeqCst) {
            // If an unready hidden webview remained after an earlier init error,
            // close and respawn it so retries start cleanly instead of wedging.
            let had_error = self
                .init_error
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .take()
                .is_some();
            if had_error {
                if let Some(w) = app.get_webview_window(&self.label) {
                    let _ = w.close();
                }
                self.is_ready.store(false, Ordering::SeqCst);
                self.spawn_webview(app)?;
            }
        }

        match self.wait_ready().await {
            Ok(()) => Ok(()),
            Err(e) => {
                if !self.manual_verify.load(Ordering::SeqCst) && !self.is_ready.load(Ordering::SeqCst) {
                    // Tear down the stalled/failed hidden webview so the next attempt can respawn.
                    if let Some(w) = app.get_webview_window(&self.label) {
                        let _ = w.close();
                    }
                    if let Ok(mut err) = self.init_error.lock() {
                        *err = None;
                    }
                }
                Err(e)
            }
        }
    }

    fn spawn_webview(self: &Arc<Self>, app: &tauri::AppHandle) -> Result<()> {
        if app.get_webview_window(&self.label).is_some() {
            return Ok(());
        }
        let this = Arc::clone(self);
        let label = self.label.clone();
        let init_js = self.init_js.clone();
        let base_url = self.base_url.clone();
        let navigation_rpc = Arc::clone(self);
        let _window = WebviewWindowBuilder::new(
            app,
            &label,
            WebviewUrl::External(base_url),
        )
        .visible(false)
        .initialization_script(&init_js)
        .on_navigation(move |url| {
            match classify_rpc_navigation(&navigation_rpc.base_url, url) {
                RpcNavDecision::AllowDocument => {
                    navigation_rpc.clear_load_state();
                    true
                }
                RpcNavDecision::AllowAuxiliary => true,
                RpcNavDecision::Block => false,
            }
        })
        .on_document_title_changed(move |window, title| {
            this.handle_title(&window, &title);
        })
        .build()
        .map_err(|e| ShioriError::Other(format!("Failed to build RPC webview: {}", e)))?;
        log::info!("[browser_rpc:{}] webview created", self.label);
        Ok(())
    }

    async fn wait_ready(&self) -> Result<()> {
        let deadline = Instant::now() + WARM_TIMEOUT;
        loop {
            if self.is_ready.load(Ordering::SeqCst) {
                return Ok(());
            }
            if let Some(msg) = self
                .init_error
                .lock()
                .unwrap_or_else(|p| p.into_inner())
                .clone()
            {
                return Err(ShioriError::Other(format!(
                    "BrowserRPC init failed: {}",
                    msg
                )));
            }
            if Instant::now() >= deadline {
                let last_title = self
                    .last_title
                    .lock()
                    .unwrap_or_else(|p| p.into_inner())
                    .clone();
                log::warn!(
                    "[browser_rpc:{}] wait_ready timed out (last_title={:?})",
                    self.label,
                    last_title
                );
                if last_title.as_deref().is_some_and(is_cloudflare_title) {
                    return Err(ShioriError::Other(
                        "Cloudflare Turnstile challenge pending - please solve via Settings or retry"
                            .into(),
                    ));
                }
                return Err(ShioriError::Other(
                    "BrowserRPC webview not ready (timeout)".into(),
                ));
            }
            tokio::select! {
                _ = self.ready_notify.notified() => {}
                _ = tokio::time::sleep(Duration::from_millis(200)) => {}
            }
        }
    }

    fn drop_pending(&self, id: u64) {
        self.pending
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&id);
        self.chunk_buffers
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .remove(&id);
    }

    fn record_failure(self: &Arc<Self>, app: &tauri::AppHandle) {
        if self.manual_verify.load(Ordering::SeqCst) { return; }
        let respawn = {
            let mut f = self
                .consecutive_failures
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            *f += 1;
            if *f >= RESPAWN_THRESHOLD {
                *f = 0;
                true
            } else {
                false
            }
        };
        if respawn {
            let this = Arc::clone(self);
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let _ = this.respawn(&app).await;
            });
        }
    }

    async fn respawn(self: &Arc<Self>, app: &tauri::AppHandle) -> Result<()> {
        if self.manual_verify.load(Ordering::SeqCst) {
            return Err(ShioriError::Other("Manual verification in progress".into()));
        }
        {
            let mut last = self
                .last_respawn
                .lock()
                .unwrap_or_else(|p| p.into_inner());
            if !respawn_allowed(*last, Instant::now()) {
                return Err(ShioriError::Other(
                    "BrowserRpc respawn cooling down".into(),
                ));
            }
            *last = Some(Instant::now());
        }
        log::warn!("[browser_rpc:{}] respawning webview", self.label);
        // Fail every in-flight request: the old webview is gone. Collect the
        // senders first so no lock is held across an await.
        let senders: Vec<_> = {
            let mut pending = self.pending.lock().unwrap_or_else(|p| p.into_inner());
            pending.drain().map(|(_, tx)| tx).collect()
        };
        for tx in senders {
            let _ = tx.send(Err(ShioriError::Other(
                "BrowserRpc webview respawned".into(),
            )));
        }
        self.chunk_buffers
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .clear();
        if let Some(w) = app.get_webview_window(&self.label) {
            let _ = w.close();
        }
        self.is_ready.store(false, Ordering::SeqCst);
        self.spawn_webview(app)?;
        self.wait_ready().await
    }
}

fn cookie_matches_host(domain: &str, host: &str) -> bool {
    let domain = domain.trim_start_matches('.');
    host.eq_ignore_ascii_case(domain)
        || host.to_ascii_lowercase().ends_with(&format!(".{}", domain.to_ascii_lowercase()))
}

impl std::fmt::Debug for BrowserRpc {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("BrowserRpc")
            .field("label", &self.label)
            .field("base_url", &self.base_url)
            .field("is_ready", &self.is_ready.load(Ordering::SeqCst))
            .finish()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_title_ready() {
        assert_eq!(parse_title("SHIORI_READY|"), TitleEvent::Ready);
    }

    #[test]
    fn cookie_host_policy() {
        assert!(cookie_matches_host(".mangafire.to", "www.mangafire.to"));
        assert!(cookie_matches_host("mangafire.to", "mangafire.to"));
        assert!(!cookie_matches_host("evil.to", "mangafire.to"));
        assert!(!cookie_matches_host("mangafire.to", "notmangafire.to"));
    }

    #[test]
    fn rpc_origin_requires_scheme_host_and_port() {
        let base = url::Url::parse("https://mangafire.to/filter").unwrap();
        assert!(same_rpc_origin(&base, &url::Url::parse("https://mangafire.to/other").unwrap()));
        assert!(same_rpc_origin(&base, &url::Url::parse("https://www.mangafire.to/other").unwrap()));
        for target in [
            "http://mangafire.to",
            "https://mangafire.to:444",
            "https://mangafire.to.evil",
            "https://sub.mangafire.to",
        ] {
            assert!(!same_rpc_origin(&base, &url::Url::parse(target).unwrap()));
        }
    }

    #[test]
    fn rpc_navigation_allows_turnstile_frames_without_blocking() {
        let base = url::Url::parse("https://www.manhwaread.com/home/").unwrap();
        assert_eq!(
            classify_rpc_navigation(&base, &url::Url::parse("https://manhwaread.com/home/").unwrap()),
            RpcNavDecision::AllowDocument
        );
        for aux in [
            "https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rch/12345",
            "https://sub.challenges.cloudflare.com/foo",
            "about:blank",
            "about:srcdoc",
            "blob:https://www.manhwaread.com/1234",
            "data:text/html,<html></html>",
        ] {
            assert_eq!(
                classify_rpc_navigation(&base, &url::Url::parse(aux).unwrap()),
                RpcNavDecision::AllowAuxiliary,
                "expected AllowAuxiliary for {aux}"
            );
        }
        for blocked in [
            "http://challenges.cloudflare.com/",
            "https://evil.challenges.cloudflare.com.attacker.test/",
            "https://evil.example.com/",
        ] {
            assert_eq!(
                classify_rpc_navigation(&base, &url::Url::parse(blocked).unwrap()),
                RpcNavDecision::Block,
                "expected Block for {blocked}"
            );
        }
    }

    #[test]
    fn parse_title_chunk_decodes_payload() {
        let encoded = urlencoding::encode("hello world");
        let title = format!("SHIORI_CHUNK|7|{}", encoded);
        assert_eq!(
            parse_title(&title),
            TitleEvent::Chunk {
                id: 7,
                payload: "hello world".into()
            }
        );
    }

    #[test]
    fn parse_title_done_and_error() {
        assert_eq!(parse_title("SHIORI_DONE|42"), TitleEvent::Done { id: 42 });
        let msg = urlencoding::encode("boom: it broke");
        let title = format!("SHIORI_ERROR|3|{}", msg);
        assert_eq!(
            parse_title(&title),
            TitleEvent::Error {
                id: 3,
                message: "boom: it broke".into()
            }
        );
    }

    #[test]
    fn parse_title_init_error() {
        let msg = urlencoding::encode("extendClient not found");
        assert_eq!(
            parse_title(&format!("SHIORI_INIT_ERROR|{}", msg)),
            TitleEvent::InitError {
                message: "extendClient not found".into()
            }
        );
    }

    #[test]
    fn parse_title_malformed_falls_through() {
        assert_eq!(
            parse_title("SHIORI_CHUNK|nope|data"),
            TitleEvent::Other("SHIORI_CHUNK|nope|data".into())
        );
        assert_eq!(parse_title("MangaFire"), TitleEvent::Other("MangaFire".into()));
    }

    #[test]
    fn respawn_budget_respects_cooldown() {
        let now = Instant::now();
        assert!(respawn_allowed(None, now));
        assert!(!respawn_allowed(
            Some(now - RESPAWN_COOLDOWN + Duration::from_secs(1)),
            now
        ));
        assert!(respawn_allowed(
            Some(now - RESPAWN_COOLDOWN - Duration::from_secs(1)),
            now
        ));
    }

    #[test]
    fn ids_never_zero_and_monotonic() {
        let rpc = BrowserRpc::new(
            "test",
            "https://example.com",
            RPC_BOOTSTRAP.to_string(),
        )
        .unwrap();
        let a = rpc.next_id.fetch_add(1, Ordering::Relaxed);
        assert!(a >= 1);
        let b = rpc.next_id.fetch_add(1, Ordering::Relaxed);
        assert!(b > a);
    }

    #[test]
    fn cloudflare_title_and_bounded_init_script() {
        assert!(is_cloudflare_title("Just a moment..."));
        assert!(is_cloudflare_title("Attention Required! | Cloudflare"));
        assert!(!is_cloudflare_title("ToonGod - Read Free Webtoons"));
        let js = cf_wait_init_js(5);
        assert!(js.contains("_cf_chl_opt"));
        assert!(js.contains("cfAttempts > 5"));
        assert!(js.contains("setTimeout(finish, 6000)"));
    }

    #[test]
    fn rpc_bootstrap_serializes_title_chunks_with_per_id_ack() {
        assert!(RPC_BOOTSTRAP.contains("window.__shioriAck[id]"));
        assert!(RPC_BOOTSTRAP.contains("window.__shioriSendTitle"));
        assert!(!RPC_BOOTSTRAP.contains("window.__SHIORI_ACK"));
    }
}
