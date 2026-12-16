use async_trait::async_trait;
use futures::future::BoxFuture;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

#[cfg(target_os = "android")]
use tauri_plugin_android_saf::AndroidSafExt;

use crate::cloudflare::client::CfClient;
use crate::error::{Result, ShioriError};
use crate::sources::browser_rpc::BrowserRpc;
use crate::sources::cache::cache_get_or_fetch;
use crate::sources::{Chapter, ContentType, Page, SearchResult, Source, SourceError, SourceHealth, SourceMeta};

const BASE_URL: &str = "https://mangafire.to";

/// How long chapter lists are served from the in-memory cache before a refresh.
const CHAPTER_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
/// How long chapter page lists are served from the in-memory cache before a refresh.
const PAGES_CACHE_TTL: Duration = Duration::from_secs(30 * 60);
/// Max number of chapter-list pages fetched concurrently by the legacy
/// per-page loop. Every page is a network round trip; the batched fetch
/// (Slice 2) replaces this for the persistent-webview path.
const PAGE_FETCH_CONCURRENCY: usize = 4;

// Use the site's current session/VRF implementation, never a captured session key.
const MF_CLIENT_BRIDGE_JS: &str = r#"
window.__shioriResolveClient = async () => {
    if (location.origin !== 'https://mangafire.to') throw new Error('Unexpected MangaFire origin');
    const main = [...document.querySelectorAll('script[type="module"][src]')]
        .map(node => new URL(node.src, location.href))
        .find(url => url.origin === 'https://s.mfcdn.nl'
            && /^\/build\/mf24\/assets\/main-[\w-]+\.js$/.test(url.pathname));
    if (!main || !window.__config || !window.__build)
        throw new Error('MangaFire API bootstrap unsupported: current mf24 page configuration missing');
    if (window.myAxios?.__shioriMf24 === main.href) return;
    const mainResponse = await fetch(main.href);
    if (!mainResponse.ok) throw new Error('MangaFire API bootstrap unsupported: page module unavailable');
    const source = await mainResponse.text();
    const polyfill = source.match(/from\s*["'`]\.\/(polyfill-[\w-]+\.js)["'`]/);
    if (!polyfill) throw new Error('MangaFire API bootstrap unsupported: signing module missing');
    const module = await import(new URL(polyfill[1], main).href);
    // shortcut: mf24's public a/c/r/i/o/s exports are build-specific, recheck on a module contract change.
    if (typeof module.c?.create !== 'function' || ['a', 'r', 'i', 'o', 's'].some(key => typeof module[key] !== 'function'))
        throw new Error('MangaFire API bootstrap unsupported: request/token module changed');
    const client = module.c.create({baseURL: '/api/v2', withCredentials: true,
        headers: {Accept: 'application/json', 'Content-Type': 'application/json'},
        adapter: async request => {
            const uri = new URL(client.getUri(request), location.origin);
            if (uri.origin !== location.origin || !uri.pathname.startsWith('/api/v2/'))
                throw new Error('Unexpected MangaFire signed API URL');
            const response = await fetch(uri, {method: 'GET', credentials: 'include',
                headers: typeof request.headers.toJSON === 'function' ? request.headers.toJSON() : request.headers});
            const isBinary = request.responseType === 'arraybuffer'
                || response.headers?.get?.('x-enc') === '1'
                || (response.headers?.get?.('content-type') || '').toLowerCase().includes('octet-stream');
            let data;
            let rawText = null;
            if (isBinary) {
                data = await response.arrayBuffer();
            } else {
                rawText = await response.text();
                try { data = JSON.parse(rawText); } catch { data = rawText; }
            }
            const headersObj = typeof response.headers?.entries === 'function'
                ? Object.fromEntries(response.headers.entries())
                : {};
            const result = {data, status: response.status, statusText: response.statusText || '',
                headers: headersObj, config: request};
            if (!response.ok) {
                if (response.status === 429)
                    throw new module.s('MangaFire HTTP 429: rate limited; retry later', undefined, request, undefined, result);
                if (response.status === 401 || response.status === 419)
                    throw new module.s('MangaFire session expired; verify the source in-app', undefined, request, undefined, result);
                if (rawText && rawText.trimStart().startsWith('<') && /just a moment|challenge-platform|cf-chl-|turnstile/i.test(rawText))
                    throw new module.s('Cloudflare verification required for MangaFire', undefined, request, undefined, result);
                throw new module.s('MangaFire HTTP ' + response.status, undefined, request, undefined, result);
            }
            return result;
        }});
    client.interceptors.request.use(request => module.a(request, value => client.getUri(value)));
    client.interceptors.response.use(async response => {
        const next = await module.r(response);
        const resolved = next ?? response;
        const payload = resolved ? resolved.data : undefined;
        if (payload instanceof ArrayBuffer || ArrayBuffer.isView(payload)) {
            if (typeof TextDecoder === 'function') {
                const text = new TextDecoder().decode(payload);
                resolved.data = await window.__shioriReadResponse({
                    ok: true,
                    status: resolved.status || 200,
                    text: async () => text,
                });
                return resolved;
            }
            throw new Error('MangaFire API contract changed: expected JSON');
        }
        if (typeof payload === 'string') {
            resolved.data = await window.__shioriReadResponse({
                ok: true,
                status: resolved.status || 200,
                text: async () => payload,
            });
            return resolved;
        }
        if (payload === undefined || payload === null) {
            throw new Error('MangaFire returned an empty API response');
        }
        return resolved;
    }, error => {
        if (error?.response?.data instanceof ArrayBuffer && typeof TextDecoder === 'function') {
            try { error.response.data = JSON.parse(new TextDecoder().decode(error.response.data)); } catch {}
        }
        module.i(error);
        module.o(error);
        return Promise.reject(error);
    });
    window.myAxios = {
        __shioriMf24: main.href,
        get: async (path, config = {}) => {
            const url = new URL(path, location.origin);
            if (url.origin !== location.origin || !url.pathname.startsWith('/api/v2/'))
                throw new Error('Unexpected MangaFire API URL');
            const request = () => client.get(url.pathname.slice('/api/v2'.length) + url.search, {params: config.params || {}});
            try { return await request(); }
            catch (error) {
                if (error.response?.data?.code === 'token_expired') return request();
                throw error;
            }
        }
    };
};
window.__shioriReadResponse = async response => {
    const text = await response.text();
    if (response.status === 429) throw new Error('MangaFire HTTP 429: rate limited; retry later');
    if (response.status === 401 || response.status === 419)
        throw new Error('MangaFire session expired; verify the source in-app');
    if (text.trimStart().startsWith('<') && /just a moment|challenge-platform|cf-chl-|turnstile/i.test(text))
        throw new Error('Cloudflare verification required for MangaFire');
    if (!response.ok) throw new Error('MangaFire HTTP ' + response.status);
    if (!text.trim()) throw new Error('MangaFire returned an empty API response');
    try { return JSON.parse(text); }
    catch { throw new Error('MangaFire API contract changed: expected JSON'); }
};
"#;

/// Init script for the persistent RPC webview (Slice 1): bootstraps the
/// chunk protocol, waits out Cloudflare, wires the current page-aware API /
/// `myAxios` bridge, then signals ready. Runs once per webview load — the
/// webview itself is reused for every subsequent call.
pub fn mangafire_rpc_init_js() -> String {
    format!(
        "{}{}{}",
        crate::sources::browser_rpc::RPC_BOOTSTRAP,
        MF_CLIENT_BRIDGE_JS,
        r#"(async () => {
        try {
            if (window.top !== window.self) return;
            if (document.readyState === 'loading') {
                await new Promise(resolve => {
                    const ready = () => Boolean(
                        document.body && (
                            (window.__config && window.__build)
                            || /just a moment|cloudflare|attention required/i.test(document.title)
                        )
                    );
                    if (ready()) { resolve(); return; }
                    const done = () => { clearInterval(poll); clearTimeout(cap); resolve(); };
                    document.addEventListener('DOMContentLoaded', done, { once: true });
                    const poll = setInterval(() => { if (ready()) done(); }, 50);
                    const cap = setTimeout(done, 8000);
                });
            }
            let cfAttempts = 0;
            while (true) {
                const title = (document.title || '').toLowerCase();
                if (title.includes('just a moment') || title.includes('cloudflare') || title.includes('attention required') || Boolean(window._cf_chl_opt) || Boolean(document.querySelector('#challenge-form, #cf-please-wait, #turnstile-wrapper, iframe[src*="challenges.cloudflare.com"]'))) {
                    cfAttempts++;
                    if (cfAttempts > 6) {
                        throw new Error("Cloudflare Turnstile challenge pending - please solve via Settings or retry");
                    }
                    await new Promise(resolve => setTimeout(resolve, 1000));
                    continue;
                }
                break;
            }

            await window.__shioriResolveClient();
            let attempts = 0;
            while (!window.myAxios && attempts < 25) {
                await new Promise(r => setTimeout(r, 400));
                attempts++;
            }
            if (!window.myAxios) throw new Error("MangaFire API bootstrap unavailable");


            window.__shioriReady();
        } catch (e) {
            document.title = 'SHIORI_INIT_ERROR|' + encodeURIComponent(String((e && e.message) || e));
        }
    })();"#
    )
}

/// Single choke point mapping RPC errors to structured [`SourceError`]s.
///
/// The RPC JS throws "Cloudflare Turnstile challenge pending..." when the
/// challenge page never resolves; a challenge page can also surface through
/// other messages containing "Cloudflare". Both become
/// [`SourceError::CloudflareChallenge`] so the frontend shows the Verify hint.
fn map_rpc_error(e: ShioriError) -> ShioriError {
    let msg = e.to_string();
    if msg.contains("Turnstile") || msg.contains("Cloudflare") {
        return SourceError::CloudflareChallenge.into();
    }
    e
}

fn parse_api_response<T: serde::de::DeserializeOwned>(json: &str) -> Result<T> {
    let lower = json.to_ascii_lowercase();
    if json.trim_start().starts_with('<') && (lower.contains("just a moment") || lower.contains("challenge-platform")
        || lower.contains("cf-chl-") || lower.contains("turnstile"))
    {
        return Err(SourceError::CloudflareChallenge.into());
    }
    let value: serde_json::Value = serde_json::from_str(json)
        .map_err(|_| ShioriError::Other("Invalid or empty MangaFire API response".into()))?;
    for envelope in value.as_array().map(Vec::as_slice).unwrap_or(std::slice::from_ref(&value)) {
        if let Some(error) = envelope.get("error").and_then(|v| v.as_str()) {
            return Err(map_rpc_error(ShioriError::Other(format!("MangaFire: {error}"))));
        }
        if envelope.get("success").and_then(|v| v.as_bool()) == Some(false)
            || envelope.get("status").and_then(|v| v.as_u64()).is_some_and(|s| s >= 400)
        {
            return Err(ShioriError::Other("MangaFire rejected the request; verify the source in-app or retry later".into()));
        }
    }
    serde_json::from_value(value)
        .map_err(|e| ShioriError::Other(format!("MangaFire API response contract changed: {e}")))
}

fn normalize_image_url(raw: &str) -> Result<String> {
    if raw.trim().is_empty() {
        return Err(ShioriError::Other("Empty MangaFire image URL".into()));
    }
    let base = reqwest::Url::parse(BASE_URL).expect("constant source URL");
    let url = base.join(raw.trim())
        .map_err(|_| ShioriError::Other("Invalid MangaFire image URL".into()))?;
    if !matches!(url.scheme(), "https" | "http") || url.host_str().is_none()
        || !url.username().is_empty() || url.password().is_some()
    {
        return Err(ShioriError::Other("Invalid MangaFire image URL".into()));
    }
    // Host/IP trust checks remain in the shared image/download boundary.
    Ok(url.to_string())
}

fn search_url(query: &str, page: u32) -> String {
    format!("/api/v2/titles?keyword={}&page={}&limit=50&with_total=1&content_ratings[]=safe&content_ratings[]=suggestive&types[]=manga&types[]=manhwa&types[]=manhua&types[]=other", urlencoding::encode(query), page.max(1))
}

fn validate_api_id(id: &str) -> Result<()> {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_')) {
        return Err(ShioriError::Other("Invalid MangaFire API identifier".into()));
    }
    Ok(())
}

fn parse_pages(json: &str) -> Result<Vec<Page>> {
    let res: MfPageResponse = parse_api_response(json)?;
    let items = match res.data.pages {
        MfPageList::Current { items } | MfPageList::Legacy(items) => items,
    };
    if items.is_empty() {
        return Err(ShioriError::Other("MangaFire returned no chapter images; verify the source in-app".into()));
    }
    items.into_iter().enumerate().map(|(index, page)| {
        Ok(Page { index: index as u32, url: normalize_image_url(&page.url)? })
    }).collect()
}

pub struct MangaFireSource {
    cf_client: RwLock<Option<Arc<CfClient>>>,
    app_handle: RwLock<Option<tauri::AppHandle>>,
    rpc_lock: tokio::sync::Mutex<()>,
    /// Persistent warm RPC webview (Slice 1). When attached, every JS call
    /// rides the same hidden webview instead of creating one per request.
    browser_rpc: RwLock<Option<Arc<BrowserRpc>>>,
    /// content_id -> (cached_at, chapters); TTL [`CHAPTER_CACHE_TTL`].
    chapter_cache: Mutex<HashMap<String, (Instant, Vec<Chapter>)>>,
    /// chapter_id -> (cached_at, pages); TTL [`PAGES_CACHE_TTL`].
    pages_cache: Mutex<HashMap<String, (Instant, Vec<Page>)>>,
}

#[cfg(any(target_os = "android", test))]
fn build_android_fetch_js(url: &str) -> Result<String> {
    let url_json = serde_json::to_string(url)
        .map_err(|e| ShioriError::Other(format!("Invalid MangaFire URL: {e}")))?;
    Ok(format!(
        r#"(async () => {{
            {bridge}
            try {{
                if (window.top !== window.self) return JSON.stringify({{ error: "Not top frame" }});
                if (document.readyState === 'loading') {{
                    await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve, {{ once: true }}));
                }}
                await window.__shioriResolveClient();
                let attempts = 0;
                while (!window.myAxios && attempts < 25) {{
                    await new Promise(r => setTimeout(r, 400));
                    attempts++;
                }}
                if (!window.myAxios) throw new Error("MangaFire API bootstrap unavailable");

                let res = await window.myAxios.get({url_json});
                return JSON.stringify(res.data);
            }} catch (e) {{
                return JSON.stringify({{ error: e?.message || String(e) }});
            }}
        }})()"#,
        bridge = MF_CLIENT_BRIDGE_JS,
        url_json = url_json
    ))
}

impl MangaFireSource {
    pub fn new() -> Self {
        Self {
            cf_client: RwLock::new(None),
            app_handle: RwLock::new(None),
            rpc_lock: tokio::sync::Mutex::new(()),
            browser_rpc: RwLock::new(None),
            chapter_cache: Mutex::new(HashMap::new()),
            pages_cache: Mutex::new(HashMap::new()),
        }
    }
    pub async fn set_cf_client(&self, cf: Arc<CfClient>, app_handle: tauri::AppHandle) {
        *self.cf_client.write().await = Some(cf);
        *self.app_handle.write().await = Some(app_handle);
    }

    /// Attach the persistent RPC webview (Slice 1).
    pub async fn set_browser_rpc(&self, rpc: Arc<BrowserRpc>) {
        self.browser_rpc.write().await.get_or_insert(rpc);
    }

    pub async fn get_or_create_browser_rpc(&self, app: tauri::AppHandle) -> Result<Arc<BrowserRpc>> {
        let mut slot = self.browser_rpc.write().await;
        if let Some(rpc) = slot.as_ref() { return Ok(rpc.clone()); }
        let rpc = Arc::new(BrowserRpc::new(
            "shiori-rpc-mangafire", "https://mangafire.to/filter", mangafire_rpc_init_js(),
        )?);
        rpc.attach(app);
        *slot = Some(rpc.clone());
        Ok(rpc)
    }

    #[cfg(not(target_os = "android"))]
    pub async fn verify_browser_session(&self, app: tauri::AppHandle, host: &str) -> Result<crate::cloudflare::session::CfSession> {
        if !matches!(host, "mangafire.to" | "www.mangafire.to") {
            return Err(ShioriError::Other("Unexpected MangaFire verification host".into()));
        }
        self.get_or_create_browser_rpc(app).await?.verify_browser_session(
            host,
            "const res = await window.myAxios.get('/api/v2/titles', {params: {keyword: 'naruto', page: 1, limit: 1, with_total: 1}}); return res.data;",
            verification_probe_valid,
        ).await
    }

    async fn wait_for_init(&self) -> Result<()> {
        for _ in 0..50 {
            {
                let cf_ready = self.cf_client.read().await.is_some();
                let app_ready = self.app_handle.read().await.is_some();
                if cf_ready && app_ready {
                    return Ok(());
                }
            }
            tokio::time::sleep(tokio::time::Duration::from_millis(100)).await;
        }
        Err(ShioriError::Other(
            "MangaFire source client not initialized (timeout)".into(),
        ))
    }

    async fn evaluate_js_on_site(&self, js_script: &str) -> Result<String> {
        // Once attached, keep API calls in the same context the user verified.
        if let Some(rpc) = self.browser_rpc.read().await.as_ref() {
            return rpc.call(js_script).await.map_err(map_rpc_error);
        }

        self.wait_for_init().await?;
        let app = self.app_handle.read().await.as_ref().cloned();
        if let Some(app) = app {
            // If MangaFire is opened before startup warm-up attaches BrowserRpc,
            // create/reuse the persistent webview immediately rather than spinning up
            // a redundant per-call hidden webview.
            if let Ok(rpc) = self.get_or_create_browser_rpc(app.clone()).await {
                return rpc.call(js_script).await.map_err(map_rpc_error);
            }

            // rpc_lock is held across the whole legacy call: the per-call RPC
            // webviews are hidden and share the session, so only one may run at a
            // time.
            let _lock = self.rpc_lock.lock().await;
            // Single attempt, no automated Turnstile retry. A challenge is
            // surfaced as `SourceError::CloudflareChallenge` — the user solves
            // it manually via Settings → Verify in the persistent RPC window.
            return match self.run_rpc_once(&app, js_script).await {
                Ok(res) => Ok(res),
                Err(e) => Err(map_rpc_error(e)),
            };
        }
        Err(ShioriError::Other(
            "Browser RPC not initialized for MangaFire".into(),
        ))
    }

    /// Runs one hidden-webview RPC attempt against mangafire.to/filter.
    async fn run_rpc_once(&self, app: &tauri::AppHandle, js_script: &str) -> Result<String> {
        let window_label = format!("mf-rpc-{}", uuid::Uuid::new_v4().simple());
            let (tx, rx) = tokio::sync::oneshot::channel();
            let tx = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
            let html_buffer = std::sync::Arc::new(std::sync::Mutex::new(String::new()));

            let js = format!(
                r#"{}(async () => {{
                    try {{
                        if (window.top !== window.self) return;
                        if (document.readyState === 'loading') {{
                            await new Promise(resolve => {{
                                const ready = () => Boolean(
                                    document.body && (
                                        (window.__config && window.__build)
                                        || /just a moment|cloudflare|attention required/i.test(document.title)
                                    )
                                );
                                if (ready()) {{ resolve(); return; }}
                                const done = () => {{ clearInterval(poll); resolve(); }};
                                document.addEventListener('DOMContentLoaded', done, {{ once: true }});
                                const poll = setInterval(() => {{ if (ready()) done(); }}, 50);
                            }});
                        }}
                        let cfAttempts = 0;
                        while (true) {{
                            const title = document.title.toLowerCase();
                            if (title.includes('just a moment') || title.includes('cloudflare') || title.includes('attention required')) {{
                                cfAttempts++;
                                if (cfAttempts > 10) {{
                                    throw new Error("Cloudflare Turnstile challenge pending - please solve via Settings or retry");
                                }}
                                await new Promise(resolve => setTimeout(resolve, 1000));
                                continue;
                            }}
                            break;
                        }}
                        
                        await window.__shioriResolveClient();
                        let attempts = 0;
                        while (!window.myAxios && attempts < 25) {{
                            await new Promise(r => setTimeout(r, 400));
                            attempts++;
                        }}
                        if (!window.myAxios) throw new Error("MangaFire API bootstrap unavailable");


                        const raw_result = await (async () => {{ {} }})();
                        const result = (typeof raw_result === 'string') ? raw_result : JSON.stringify(raw_result);
                        // Keep chunks small: WebKitGTK coalesces/caps rapid or oversized
                        // document.title writes, which would stall the ACK handshake
                        // and hit the 60s timeout. 512 chars is the proven value.
                        const chunkSize = 512;
                        window.__CHUNK_ACK = true;
                        for (let i = 0; i < result.length; i += chunkSize) {{
                            const chunk = result.slice(i, i + chunkSize);
                            window.__CHUNK_ACK = false;
                            document.title = 'SHIORI_CHUNK|' + encodeURIComponent(chunk);
                            while (!window.__CHUNK_ACK) {{
                                await new Promise(r => setTimeout(r, 10));
                            }}
                        }}
                        document.title = 'SHIORI_DONE|';
                    }} catch (e) {{
                        document.title = 'SHIORI_ERROR|' + e.message;
                    }}
                }})();"#,
                MF_CLIENT_BRIDGE_JS, js_script
            );

            let tx_clone = std::sync::Arc::clone(&tx);
            let app_clone = app.clone();
            let window_label_clone = window_label.clone();
            let html_buffer_clone = std::sync::Arc::clone(&html_buffer);

            use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

            let _window = WebviewWindowBuilder::new(
                app,
                &window_label,
                WebviewUrl::External("https://mangafire.to/filter".parse().unwrap()),
            )
            .visible(false)
            .initialization_script(&js)
            .on_document_title_changed(move |window, title| {
                if title.starts_with("SHIORI_CHUNK|") {
                    if let Ok(mut buf) = html_buffer_clone.lock() {
                        let raw = title.trim_start_matches("SHIORI_CHUNK|");
                        let decoded =
                            urlencoding::decode(raw).unwrap_or(std::borrow::Cow::Borrowed(raw));
                        buf.push_str(&decoded);
                    }
                    let _ = window.eval("window.__CHUNK_ACK = true;");
                } else if title.starts_with("SHIORI_DONE|") {
                    if let Ok(mut lock) = tx_clone.lock() {
                        if let Some(sender) = lock.take() {
                            let buf = html_buffer_clone.lock().unwrap().clone();
                            let _ = sender.send(Ok(buf));
                        }
                    }
                    let w_label = window_label_clone.clone();
                    let a = app_clone.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(w) = a.get_webview_window(&w_label) {
                            let _ = w.close();
                        }
                    });
                } else if title.starts_with("SHIORI_ERROR|") {
                    if let Ok(mut lock) = tx_clone.lock() {
                        if let Some(sender) = lock.take() {
                            let err = title.trim_start_matches("SHIORI_ERROR|").to_string();
                            let _ = sender.send(Err(err));
                        }
                    }
                    let w_label = window_label_clone.clone();
                    let a = app_clone.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(w) = a.get_webview_window(&w_label) {
                            let _ = w.close();
                        }
                    });
                }
            })
            .build()
            .map_err(|e| ShioriError::Other(format!("Failed to build rpc webview: {}", e)))?;

            let result = match tokio::time::timeout(std::time::Duration::from_secs(60), rx).await {
                Ok(Ok(Ok(res))) => res,
                Ok(Ok(Err(err))) => {
                    return Err(ShioriError::Other(format!(
                        "MangaFire RPC JS error: {}",
                        err
                    )));
                }
                _ => {
                    let w_label = window_label.clone();
                    let a = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(w) = a.get_webview_window(&w_label) {
                            let _ = w.close();
                        }
                    });
                    return Err(ShioriError::Other("MangaFire RPC timed out".to_string()));
                }
            };

            Ok(result)
    }

    async fn fetch_direct_api(&self, path: &str) -> Result<String> {
        if !path.starts_with("/api/v2/") {
            return Err(ShioriError::Other("Invalid MangaFire API path".into()));
        }
        let cf = self
            .cf_client
            .read()
            .await
            .clone()
            .ok_or_else(|| ShioriError::Other("MangaFire HTTP client not initialized".into()))?;
        let url = format!("{}{}", cf.base_url().trim_end_matches('/'), path);
        let body = cf.get_xhr(&url, "application/json").await?;
        let _: serde_json::Value = parse_api_response(&body)?;
        Ok(body)
    }

    async fn fetch_rpc(&self, url: &str) -> Result<String> {
        self.wait_for_init().await?;

        #[cfg(target_os = "android")]
        {
            let guard = self.app_handle.read().await;
            if let Some(app) = guard.as_ref() {
                let js = build_android_fetch_js(url)?;
                let user_agent = {
                    let guard = self.cf_client.read().await;
                    if let Some(cf) = guard.as_ref() {
                        cf.user_agent().await
                    } else {
                        None
                    }
                };

                let res = app
                    .android_saf()
                    .evaluate_javascript(format!("{}/filter", BASE_URL), js, user_agent)
                    .map_err(|e| map_rpc_error(ShioriError::Other(e.to_string())))?;

                // Check if the response is an error JSON from our catch block
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&res) {
                    if let Some(err_msg) = v.get("error").and_then(|e| e.as_str()) {
                        return Err(map_rpc_error(ShioriError::Other(format!(
                            "MangaFire JS error: {}",
                            err_msg
                        ))));
                    }
                }
                return Ok(res);
            }
        }

        #[cfg(not(target_os = "android"))]
        {
            // When persistent BrowserRpc is already warm, route straight through the
            // signed/decrypting myAxios client; otherwise try direct HTTP first so cold
            // starts don't block on WebView spin-up if endpoints are open.
            let rpc_warm = self
                .browser_rpc
                .read()
                .await
                .as_ref()
                .is_some_and(|r| r.is_warm());
            if !rpc_warm {
                match tokio::time::timeout(Duration::from_secs(5), self.fetch_direct_api(url)).await {
                    Ok(Ok(body)) => return Ok(body),
                    Ok(Err(e)) => {
                        log::debug!(
                            "[source:mangafire] direct /api/v2/ HTTP failed ({}), falling back to BrowserRpc: {}",
                            url,
                            e
                        );
                    }
                    Err(_) => {
                        log::debug!(
                            "[source:mangafire] direct /api/v2/ HTTP timed out ({}), falling back to BrowserRpc",
                            url
                        );
                    }
                }
            }

            let url_json = serde_json::to_string(url)
                .map_err(|e| ShioriError::Other(format!("Invalid MangaFire URL: {e}")))?;
            let js = format!(
                r#"
                let res = await window.myAxios.get({});
                return res.data;
            "#,
                url_json
            );
            return self.evaluate_js_on_site(&js).await;
        }

        #[allow(unreachable_code)]
        Err(ShioriError::Other(
            "Browser RPC not initialized for MangaFire".into(),
        ))
    }

    /// Chapter items for a title (Slice 2). Prefers the batched single-RPC
    /// fetch: one round trip through the persistent webview fetches every
    /// paginated API page, because the webview is same-origin with the API.
    /// Falls back to the legacy per-page loop when the persistent webview is
    /// not attached or the batch fails.
    async fn fetch_chapter_items(&self, hid: &str) -> Result<Vec<MfChapterItem>> {
        validate_api_id(hid)?;
        if self.browser_rpc.read().await.as_ref().is_some_and(|r| r.is_warm()) {
            match self.fetch_all_chapter_items_batched(hid).await {
                Ok(items) if !items.is_empty() => return Ok(items),
                Ok(_) => log::warn!(
                    "[source:mangafire] batched chapter fetch returned no items, falling back to per-page"
                ),
                Err(e) if e.to_string() == SourceError::CloudflareChallenge.user_message() => return Err(e),
                Err(e) if e.to_string().contains("HTTP 429") || e.to_string().contains("session expired") => return Err(e),
                Err(e) => log::warn!(
                    "[source:mangafire] batched chapter fetch failed ({}), falling back to per-page",
                    e
                ),
            }
        }
        fetch_all_chapter_items(|page| {
            let url = format!(
                "/api/v2/titles/{}/chapters?language=en&order=desc&page={}&limit=200&with_total=1",
                hid, page
            );
            Box::pin(async move { self.fetch_rpc(&url).await })
        })
        .await
    }

    /// Fetches every chapter page inside ONE JS execution on the persistent
    /// RPC webview. Page 1's `meta.lastPage` reveals the page count; the loop
    /// then fetches the rest sequentially inside the page (each `myAxios`
    /// call is a same-origin fetch — no webview spin-up, no RPC handshake
    /// per page).
    async fn fetch_all_chapter_items_batched(&self, hid: &str) -> Result<Vec<MfChapterItem>> {
        let js = format!(
            r#"
            const pages = [];
            let page = 1;
            let lastPage = 1;
            do {{
                const res = await window.myAxios.get(
                    '/api/v2/titles/{hid}/chapters?language=en&order=desc&page=' + page + '&limit=200&with_total=1',
                    {{}}
                );
                const data = res && res.data ? res.data : res;
                pages.push(data);
                if (data && data.meta) {{ const lp = Number(data.meta.lastPage ?? data.meta.last_page ?? 1); if (lp > 0) lastPage = lp; }}
                page += 1;
            }} while (page <= lastPage && page <= {max_pages});
            return pages;
            "#,
            hid = hid,
            max_pages = BATCHED_MAX_PAGES,
        );
        let json_str = self.evaluate_js_on_site(&js).await?;
        parse_batched_chapter_items(&json_str)
    }
}

impl Default for MangaFireSource {
    fn default() -> Self {
        Self::new()
    }
}

#[derive(Debug, Deserialize)]
struct MfSearchResponse {
    #[serde(alias = "data")]
    items: Vec<MfSearchItem>,
}

#[test]
fn current_v2_contract_preserves_ids_covers_chapters_and_page_order() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!("fixtures/mangafire/current-api.json")).unwrap();
    for kind in ["browse", "search"] {
        let raw = fixture[kind].to_string();
        assert!(verification_probe_valid(&raw));
        let response: MfSearchResponse = parse_api_response(&raw).unwrap();
        assert_eq!(response.items[0].hid, "42");
        assert_eq!(response.items[0].slug, "fixture-title");
        assert_eq!(response.items[0].poster.as_ref().unwrap().large.as_deref(), Some("https://s.mfcdn.nl/fixture.jpg"));
    }
    assert!(!verification_probe_valid(r#"{"items":[{"hid":"42","slug":"old","title":"Old"}]}"#));
    let response: MfChaptersResponse = parse_api_response(&fixture["chapters"].to_string()).unwrap();
    assert_eq!(response.meta.unwrap().last_page, 1);
    let chapters = build_chapters("42", response.items);
    assert_eq!(chapters.iter().map(|chapter| chapter.id.as_str()).collect::<Vec<_>>(), ["102", "101"]);
    let pages = parse_pages(&fixture["pages"].to_string()).unwrap();
    assert_eq!(pages[0].url, "https://s.mfcdn.nl/first.jpg");
    assert_eq!(pages[1].index, 1);
    assert_eq!(pages[1].url, "https://s.mfcdn.nl/second.jpg");
    assert!(parse_pages(r#"{"data":{"pages":[["https://s.mfcdn.nl/not-the-current-contract.jpg",800,1200,1]]}}"#).is_err());
}

fn verification_probe_valid(raw: &str) -> bool {
    serde_json::from_str::<serde_json::Value>(raw)
        .and_then(|value| serde_json::from_value::<MfSearchResponse>(value.clone()).map(|response| (value, response)))
        .map(|(value, response)| value.get("data").is_some() && !response.items.is_empty())
        .unwrap_or(false)
}

#[cfg(test)]
#[test]
fn verification_requires_catalog_schema() {
    assert!(verification_probe_valid(r#"{"data":[{"id":1,"slug":"test","title":"Test","poster":{"large":"https://static.mangafire.to/test.jpg"}}]}"#));
    for raw in ["<html>challenge</html>", r#"{"status":401}"#, r#"{"items":[]}"#, r#"{"items":[{}]}"#] {
        assert!(!verification_probe_valid(raw));
    }
}

#[derive(Debug, Deserialize)]
struct MfSearchItem {
    #[serde(alias = "id", deserialize_with = "deserialize_api_id")]
    hid: String,
    slug: String,
    title: String,
    poster: Option<MfPoster>,
}

fn deserialize_api_id<'de, D: serde::Deserializer<'de>>(deserializer: D) -> std::result::Result<String, D::Error> {
    match serde_json::Value::deserialize(deserializer)? {
        serde_json::Value::String(value) if !value.trim().is_empty() => Ok(value),
        serde_json::Value::Number(value) if value.is_u64() => Ok(value.to_string()),
        _ => Err(serde::de::Error::custom("invalid MangaFire API ID")),
    }
}

#[derive(Debug, Deserialize)]
struct MfPoster {
    large: Option<String>,
    medium: Option<String>,
    small: Option<String>,
}

fn best_poster_url(poster: Option<MfPoster>) -> Result<Option<String>> {
    poster
        .and_then(|p| p.large.or(p.medium).or(p.small))
        .map(|url| normalize_image_url(&url))
        .transpose()
}

#[derive(Debug, Deserialize)]
#[allow(dead_code)]
struct MfChaptersResponse {
    #[serde(alias = "data")]
    items: Vec<MfChapterItem>,
    meta: Option<MfMeta>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code)]
struct MfMeta {
    #[serde(alias = "last_page")]
    last_page: u32,
}

#[derive(Debug, Deserialize)]
struct MfChapterItem {
    #[serde(deserialize_with = "deserialize_api_id")]
    id: String,
    number: f32,
    #[serde(default, deserialize_with = "deserialize_chapter_name")]
    name: String,
    language: String,
}

fn deserialize_chapter_name<'de, D: serde::Deserializer<'de>>(deserializer: D) -> std::result::Result<String, D::Error> {
    Ok(Option::<String>::deserialize(deserializer)?.unwrap_or_default())
}

#[derive(Debug, Deserialize)]
struct MfPageResponse {
    data: MfPageData,
}

#[derive(Debug, Deserialize)]
struct MfPageData {
    pages: MfPageList,
}

#[derive(Debug, Deserialize)]
#[serde(untagged)]
enum MfPageList {
    Current { items: Vec<MfPageItem> },
    Legacy(Vec<MfPageItem>),
}

#[derive(Debug, Deserialize)]
struct MfPageItem {
    url: String,
}

/// Max chapter pages fetched in one batched RPC (~4000 chapters) — runaway
/// guard; real series stay well under this.
const BATCHED_MAX_PAGES: u32 = 20;

/// Parse the batched response (JSON array of chapter-list pages) into flat
/// chapter items. Pure fn — unit-testable without a webview.
fn parse_batched_chapter_items(json: &str) -> Result<Vec<MfChapterItem>> {
    let responses: Vec<MfChaptersResponse> = parse_api_response(json)?;
    if responses.is_empty() {
        return Err(ShioriError::Other("Empty MangaFire chapter batch".into()));
    }
    let expected = responses[0].meta.as_ref().map(|m| m.last_page).unwrap_or(1).max(1);
    if responses.len() != expected as usize {
        return Err(ShioriError::Other("Incomplete MangaFire chapter batch".into()));
    }
    let mut items = Vec::new();
    for res in responses {
        items.extend(res.items);
    }
    Ok(items)
}

/// Fetches every chapter page for a title by calling `fetch_one(page)`.
///
/// Page 1 is fetched first because its `meta.lastPage` reveals the page count;
/// the remaining pages are then fetched concurrently in chunks of
/// [`PAGE_FETCH_CONCURRENCY`], preserving page order. A failed page must not
/// become a successfully cached, incomplete chapter list.
async fn fetch_all_chapter_items<'a, F>(fetch_one: F) -> Result<Vec<MfChapterItem>>
where
    F: Fn(u32) -> BoxFuture<'a, Result<String>> + 'a,
{
    let first_json = fetch_one(1).await?;
    let first: MfChaptersResponse = parse_api_response(&first_json)?;

    let mut all_items = first.items;
    let last_page = first.meta.as_ref().map(|m| m.last_page).unwrap_or(1).max(1);
    if last_page <= 1 {
        return Ok(all_items);
    }

    let pages: Vec<u32> = (2..=last_page).collect();
    for chunk in pages.chunks(PAGE_FETCH_CONCURRENCY) {
        let futs: Vec<BoxFuture<'a, Result<String>>> =
            chunk.iter().map(|&p| fetch_one(p)).collect();
        let results = futures::future::join_all(futs).await;
        for result in results {
            let json = result?;
            let res: MfChaptersResponse = parse_api_response(&json)?;
            all_items.extend(res.items);
        }
    }

    Ok(all_items)
}

/// Converts raw chapter items into `Chapter`s (EN-only, deduplicated by number).
fn build_chapters(content_id: &str, items: Vec<MfChapterItem>) -> Vec<Chapter> {
    let mut chapters = Vec::new();
    for item in items {
        if item.language != "en" {
            continue;
        }

        let chap_id = item.id;
        let title = if item.name.trim().is_empty() {
            format!("Chapter {}", item.number)
        } else {
            item.name
        };

        chapters.push(Chapter {
            id: chap_id,
            title,
            number: item.number,
            volume: None,
            uploaded_at: None, // Could parse if needed, but not critical
            source_id: "mangafire".to_string(),
            content_id: content_id.to_string(),
        });
    }

    // Return deduplicated chapters (sometimes multiple groups upload same number)
    let mut unique_chapters: Vec<Chapter> = Vec::new();
    let mut seen_numbers = std::collections::HashSet::new();
    for ch in chapters {
        let num_str = ch.number.to_string();
        if !seen_numbers.contains(&num_str) {
            seen_numbers.insert(num_str);
            unique_chapters.push(ch);
        }
    }

    unique_chapters
}

#[async_trait]
impl Source for MangaFireSource {
    fn as_any(&self) -> &dyn std::any::Any {
        self
    }

    fn meta(&self) -> SourceMeta {
        SourceMeta {
            id: "mangafire".to_string(),
            name: "MangaFire".to_string(),
            base_url: BASE_URL.to_string(),
            version: "1.0.0".to_string(),
            content_type: ContentType::Manga,
            supports_search: true,
            supports_download: true,
            requires_api_key: false,
            nsfw: false,
        }
    }

    /// Cheap reachability probe: no session in the CfClient store → `Unknown`
    /// (badge must not claim availability before Verify). Otherwise one XHR
    /// against the API root; the 15s command timeout in `source_health`
    /// already wraps this call, so no extra timeout machinery here.
    async fn health_check(&self) -> Result<SourceHealth> {
        #[cfg(target_os = "android")]
        {
            let has_session = match self.cf_client.read().await.as_ref() {
                Some(cf) => cf.has_session().await,
                None => false,
            };
            if !has_session {
                return Ok(SourceHealth::Unknown);
            }
            let probe = "/api/v2/titles?keyword=health-check&page=1&limit=1&with_total=1";
            return match self.fetch_rpc(probe).await {
                Ok(body) => match parse_api_response::<MfSearchResponse>(&body) {
                    Ok(_) => Ok(SourceHealth::Available),
                    Err(_) => Ok(SourceHealth::Unknown),
                },
                Err(e) => {
                    let msg = e.to_string();
                    if msg == SourceError::CloudflareChallenge.user_message()
                        || msg.contains("Cloudflare")
                        || msg.contains("blocking")
                    {
                        Ok(SourceHealth::Blocked)
                    } else if msg.contains("429") || msg.contains("rate limit") {
                        Ok(SourceHealth::RateLimited)
                    } else {
                        Ok(SourceHealth::Unknown)
                    }
                }
            };
        }

        #[cfg(not(target_os = "android"))]
        {
            if let Some(rpc) = self.browser_rpc.read().await.as_ref().cloned() {
                if rpc.is_warm() {
                    if let Ok(raw) = rpc
                        .call("const res = await window.myAxios.get('/api/v2/titles', {params: {keyword: 'health-check', page: 1, limit: 1, with_total: 1}}); return res.data;")
                        .await
                    {
                        if parse_api_response::<MfSearchResponse>(&raw).is_ok() {
                            return Ok(SourceHealth::Available);
                        }
                    }
                }
            }
            let cf = match self.cf_client.read().await.as_ref() {
                Some(c) => c.clone(),
                None => return Ok(SourceHealth::Unknown),
            };
            let url = format!("{}/api/v2/titles?keyword=health-check&page=1&limit=1&with_total=1", cf.base_url());
            match cf.get_xhr(&url, "application/json").await {
                Ok(body) => match parse_api_response::<MfSearchResponse>(&body) {
                    Ok(_) => Ok(SourceHealth::Available),
                    Err(_) => Ok(SourceHealth::Unknown),
                },
                Err(e) => {
                    let msg = e.to_string();
                    if msg.contains("Cloudflare") || msg.contains("blocking") {
                        Ok(SourceHealth::Blocked)
                    } else if msg.contains("403") || msg.contains("401") {
                        // Unsigned direct API rejects with 403 missing_token until BrowserRpc signs.
                        Ok(SourceHealth::Unknown)
                    } else {
                        Ok(SourceHealth::Unavailable)
                    }
                }
            }
        }
    }

    async fn search(&self, query: &str, page: u32) -> Result<Vec<SearchResult>> {
        log::info!("[source:mangafire] search started (query={})", query);
        // URL encode the query
        let url = search_url(query, page);

        let json_str = match self.fetch_rpc(&url).await {
            Ok(s) => s,
            Err(e) => {
                log::warn!("[source:mangafire] search failed: {e}");
                return Err(e);
            }
        };
        let res: MfSearchResponse = parse_api_response(&json_str)?;

        let mut results = Vec::new();
        for item in res.items {
            let cover_url = best_poster_url(item.poster)?;
            // We encode hid and slug in the ID so we can use it in get_chapters
            let id = format!("{}|{}", item.hid, item.slug);

            results.push(SearchResult {
                id,
                title: item.title,
                cover_url,
                description: None,
                source_id: "mangafire".to_string(),
                extra: HashMap::new(),
            });
        }

        log::info!("[source:mangafire] search completed ({} results)", results.len());
        Ok(results)
    }

    async fn browse(
        &self,
        mode: &str,
        page: u32,
        _limit: u32,
        _genres: Option<Vec<String>>,
        _types: Option<Vec<String>>,
    ) -> Result<Vec<SearchResult>> {
        let kind = if mode == "popular" { "popular" } else { "latest" };
        // shortcut: top exposes a fixed 50-title list, upgrade if a paginated top contract is published.
        let mut base_url = format!("/api/v2/titles/top?type={kind}&days=7&limit=50&content_ratings[]=safe&content_ratings[]=suggestive");

        if let Some(genres) = _genres {
            if !genres.is_empty() {
                return Err(ShioriError::Other("MangaFire browse genre inclusion is not supported by the verified current API contract".into()));
            }
        }

        if let Some(types) = _types {
            if !types.is_empty() {
                let slugs: Vec<String> = types
                    .into_iter()
                    .map(|t| t.to_lowercase().replace(" ", "-"))
                    .collect();
                for kind in slugs {
                    base_url.push_str(&format!("&types[]={}", urlencoding::encode(&kind)));
                }
            }
        }

        let url = base_url;

        let json_str = match self.fetch_rpc(&url).await {
            Ok(s) => s,
            Err(e) => {
                log::warn!("[source:mangafire] browse failed: {e}");
                return Err(e);
            }
        };
        let res: MfSearchResponse = parse_api_response(&json_str)?;

        let mut results = Vec::new();
        for item in res.items.into_iter().skip(page.saturating_sub(1) as usize * 30).take(30) {
            let cover_url = best_poster_url(item.poster)?;
            let id = format!("{}|{}", item.hid, item.slug);

            results.push(SearchResult {
                id,
                title: item.title,
                cover_url,
                description: None,
                source_id: "mangafire".to_string(),
                extra: HashMap::new(),
            });
        }

        log::info!("[source:mangafire] browse completed ({} results)", results.len());
        Ok(results)
    }

    async fn get_chapters(&self, content_id: &str) -> Result<Vec<Chapter>> {
        log::info!("[source:mangafire] get_chapters started (content={})", content_id);
        let parts: Vec<&str> = content_id.split('|').collect();
        if parts.len() != 2 {
            return Err(ShioriError::Other(
                "Invalid MangaFire content ID".to_string(),
            ));
        }
        let hid = parts[0].to_string();

        cache_get_or_fetch(&self.chapter_cache, content_id, CHAPTER_CACHE_TTL, async {
            let items = self.fetch_chapter_items(&hid).await.map_err(|e| {
                log::warn!("[source:mangafire] get_chapters failed: {e}");
                e
            })?;
            Ok(build_chapters(content_id, items))
        })
        .await
        .map(|chapters| {
            log::info!("[source:mangafire] get_chapters completed ({} chapters)", chapters.len());
            chapters
        })
    }

    async fn get_pages(&self, chapter_id: &str) -> Result<Vec<Page>> {
        validate_api_id(chapter_id)?;
        log::info!("[source:mangafire] get_pages started (chapter={})", chapter_id);
        cache_get_or_fetch(&self.pages_cache, chapter_id, PAGES_CACHE_TTL, async {
            // chapter_id is just the id (e.g., 7285952)
            let url = format!("/api/v2/chapters/{}", chapter_id);

            let json_str = match self.fetch_rpc(&url).await {
                Ok(s) => s,
                Err(e) => {
                    log::warn!("[source:mangafire] get_pages failed: {e}");
                    return Err(e);
                }
            };
            parse_pages(&json_str)
        })
        .await
        .map(|pages| {
            log::info!("[source:mangafire] get_pages completed ({} pages)", pages.len());
            pages
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sources::cache::{evict_oldest_if_over_cap, CACHE_MAX_ENTRIES};
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn search_route_preserves_page_and_encodes_query() {
        let url = search_url("one piece & 'title'", 3);
        let url = reqwest::Url::parse(&format!("{BASE_URL}{url}")).unwrap();
        let pairs: HashMap<_, _> = url.query_pairs().into_owned().collect();
        assert_eq!(url.path(), "/api/v2/titles");
        assert_eq!(pairs["keyword"], "one piece & 'title'");
        assert_eq!(pairs["page"], "3");
    }

    #[test]
    fn api_rejects_shell_challenge_errors_and_expired_session() {
        let shell = include_str!("fixtures/mangafire/filter-shell.html");
        assert!(parse_api_response::<MfSearchResponse>(shell).is_err());
        for response in ["", "null", "<html>Just a moment</html>",
            r#"{"items":[],"success":false}"#,
            r#"{"items":[],"status":429}"#,
            r#"{"items":[],"error":"session expired; verify in-app"}"#]
        {
            assert!(parse_api_response::<MfSearchResponse>(response).is_err());
        }
        assert!(parse_api_response::<MfSearchResponse>(r#"{"items":[]}"#).is_ok());
    }

    #[test]
    fn page_contract_normalizes_urls_and_rejects_decode_failures() {
        let pages = parse_pages(r#"{"data":{"pages":[{"url":"//cdn.example/1.jpg?token=a%2Fb"},{"url":"/2.jpg"}]}}"#).unwrap();
        assert_eq!(pages[0].url, "https://cdn.example/1.jpg?token=a%2Fb");
        assert_eq!(pages[1].url, "https://mangafire.to/2.jpg");
        assert_eq!(pages[1].index, 1);
        for response in [r#"{"data":{"pages":[]}}"#, r#"{"data":{"pages":[{"url":""}]}}"#,
            r#"{"data":{"pages":[{"url":"javascript:alert(1)"}]}}"#,
            r#"{"data":{"pages":[{"url":"https://user:pass@cdn.example/a"}]}}"#,
            r#"{"data":{"pages":"encrypted-or-changed"}}"#]
        {
            assert!(parse_pages(response).is_err());
        }
    }

    #[test]
    fn chapter_batches_must_be_complete_and_ids_cannot_inject_script() {
        assert!(parse_batched_chapter_items("[]").is_err());
        assert!(parse_batched_chapter_items(r#"[{"items":[],"error":"session expired"}]"#).is_err());
        assert!(parse_batched_chapter_items(r#"[{"items":[],"status":429}]"#).is_err());
        assert!(parse_batched_chapter_items(&format!("[{}]", page_json(&[("1", 1.0)], Some(2)))).is_err());
        for id in ["", "../account", "x';fetch('/account');//", "https://elsewhere"] {
            assert!(validate_api_id(id).is_err());
        }
        assert!(validate_api_id("title-123_abc").is_ok());
    }

    /// A JSON chapter-list page in the shape the batched RPC returns.
    fn page_json(items: &[(&str, f32)], last_page: Option<u32>) -> String {
        let items_json: Vec<String> = items
            .iter()
            .map(|(id, num)| {
                format!(
                    r#"{{"id":{},"number":{},"name":"","language":"en"}}"#,
                    id, num
                )
            })
            .collect();
        let meta = match last_page {
            Some(n) => format!(r#","meta":{{"lastPage":{}}}"#, n),
            None => String::new(),
        };
        format!(r#"{{"items":[{}]{}}}"#, items_json.join(","), meta)
    }

    #[test]
    fn parse_batched_chapter_items_flattens_pages_in_order() {
        let json = format!(
            "[{},{}]",
            page_json(&[("1", 1.0), ("2", 2.0)], Some(2)),
            page_json(&[("3", 3.0)], Some(2))
        );
        let items = parse_batched_chapter_items(&json).unwrap();
        let ids: Vec<&str> = items.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, vec!["1", "2", "3"]);
    }

    #[test]
    fn chapter_items_accept_string_and_numeric_ids() {
        let raw = r#"{
            "data": [
                {"id": "4n0zqp7", "number": 42, "name": "Live String", "language": "en"},
                {"id": 101, "number": 41, "name": null, "language": "en"}
            ],
            "meta": {"lastPage": 1}
        }"#;
        let parsed: MfChaptersResponse = parse_api_response(raw).unwrap();
        let chapters = build_chapters("ro8ro|one-piece", parsed.items);
        assert_eq!(chapters.len(), 2);
        assert_eq!(chapters[0].id, "4n0zqp7");
        assert_eq!(chapters[0].title, "Live String");
        assert_eq!(chapters[1].id, "101");
        assert_eq!(chapters[1].title, "Chapter 41");
    }

    #[test]
    fn poster_falls_back_from_large_to_medium_to_small() {
        let poster = MfPoster {
            large: None,
            medium: None,
            small: Some("/thumb/small.jpg".into()),
        };
        assert_eq!(
            best_poster_url(Some(poster)).unwrap().as_deref(),
            Some("https://mangafire.to/thumb/small.jpg")
        );
    }

    #[test]
    fn parse_batched_chapter_items_rejects_garbage() {
        assert!(parse_batched_chapter_items("<html>challenge</html>").is_err());
        assert!(parse_batched_chapter_items("{\"items\":[]}").is_err());
    }

    #[test]
    fn batched_js_embeds_hid_and_max_pages() {
        // The JS template is a plain string built from hid + BATCHED_MAX_PAGES;
        // assert both show up (guards against template regressions).
        let src = std::fs::read_to_string("src/sources/mangafire.rs").unwrap();
        assert!(src.contains("/api/v2/titles/{hid}/chapters"));
        assert!(src.contains("page <= lastPage && page <= {max_pages}"));
        assert!(src.contains("BATCHED_MAX_PAGES"));
    }

    #[test]
    fn rpc_turnstile_error_maps_to_cloudflare_challenge() {
        let e = ShioriError::Other(
            "MangaFire RPC JS error: Cloudflare Turnstile challenge pending - please solve via Settings or retry"
                .into(),
        );
        let mapped = map_rpc_error(e);
        assert_eq!(
            mapped.to_string(),
            SourceError::CloudflareChallenge.user_message()
        );
    }

    #[test]
    fn rpc_cloudflare_message_maps_to_cloudflare_challenge() {
        let e = ShioriError::Other("MangaFire RPC JS error: Cloudflare block".into());
        let mapped = map_rpc_error(e);
        assert_eq!(
            mapped.to_string(),
            SourceError::CloudflareChallenge.user_message()
        );
    }

    #[test]
    fn rpc_unrelated_errors_pass_through() {
        let original = "MangaFire RPC timed out";
        let mapped = map_rpc_error(ShioriError::Other(original.into()));
        assert_eq!(mapped.to_string(), format!("{}", original));

        let original2 = "extendClient not found";
        let mapped2 = map_rpc_error(ShioriError::Other(original2.into()));
        assert_eq!(mapped2.to_string(), format!("{}", original2));
    }

    fn chapter(id: &str, title: &str) -> Chapter {
        Chapter {
            id: id.to_string(),
            title: title.to_string(),
            number: 1.0,
            volume: None,
            uploaded_at: None,
            source_id: "mangafire".to_string(),
            content_id: "hid|slug".to_string(),
        }
    }

    fn page_body(page: u32, last_page: Option<u32>) -> String {
        match last_page {
            Some(lp) => format!(
                r#"{{"items":[{{"id":{},"number":{},"name":"ch{}","language":"en"}}],"meta":{{"lastPage":{}}}}}"#,
                page, page, page, lp
            ),
            None => format!(
                r#"{{"items":[{{"id":{},"number":{},"name":"ch{}","language":"en"}}]}}"#,
                page, page, page
            ),
        }
    }

    #[tokio::test]
    async fn fetch_all_chapter_items_fetches_all_pages_in_order() {
        let items = fetch_all_chapter_items(|page| {
            let body = page_body(page, Some(3));
            Box::pin(async move { Ok(body) })
        })
        .await
        .unwrap();

        let ids: Vec<&str> = items.iter().map(|i| i.id.as_str()).collect();
        assert_eq!(ids, vec!["1", "2", "3"]);
    }

    #[tokio::test]
    async fn fetch_all_chapter_items_fetches_pages_concurrently() {
        let in_flight = Arc::new(AtomicUsize::new(0));
        let max_in_flight = Arc::new(AtomicUsize::new(0));

        let items = fetch_all_chapter_items(|page| {
            let in_flight = in_flight.clone();
            let max_in_flight = max_in_flight.clone();
            Box::pin(async move {
                let now = in_flight.fetch_add(1, Ordering::SeqCst) + 1;
                max_in_flight.fetch_max(now, Ordering::SeqCst);
                tokio::time::sleep(Duration::from_millis(30)).await;
                in_flight.fetch_sub(1, Ordering::SeqCst);
                Ok(page_body(page, Some(4)))
            })
        })
        .await
        .unwrap();

        assert_eq!(items.len(), 4);
        assert!(
            max_in_flight.load(Ordering::SeqCst) >= 2,
            "expected concurrent page fetches, max in-flight was {}",
            max_in_flight.load(Ordering::SeqCst)
        );
    }

    #[tokio::test]
    async fn fetch_all_chapter_items_page_one_error_is_fatal() {
        let res = fetch_all_chapter_items(|page| {
            Box::pin(async move {
                if page == 1 {
                    Err(ShioriError::Other("boom".into()))
                } else {
                    Ok(page_body(page, Some(2)))
                }
            })
        })
        .await;

        assert!(res.is_err());
    }

    #[tokio::test]
    async fn fetch_all_chapter_items_later_page_error_is_not_cached_as_success() {
        let result = fetch_all_chapter_items(|page| {
            Box::pin(async move {
                match page {
                    1 => Ok(page_body(1, Some(3))),
                    2 => Ok(page_body(2, Some(3))),
                    _ => Err(ShioriError::Other("later page failed".into())),
                }
            })
        })
        .await;
        assert!(result.is_err());
    }

    #[tokio::test]
    async fn fetch_all_chapter_items_single_page_when_meta_missing() {
        let pages_fetched = Arc::new(AtomicUsize::new(0));

        let items = fetch_all_chapter_items(|page| {
            let pages_fetched = pages_fetched.clone();
            Box::pin(async move {
                pages_fetched.fetch_add(1, Ordering::SeqCst);
                Ok(page_body(page, None))
            })
        })
        .await
        .unwrap();

        assert_eq!(items.len(), 1);
        assert_eq!(pages_fetched.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn cache_fresh_hit_returns_cached_without_refetch() {
        let cache: Mutex<HashMap<String, (Instant, Vec<Chapter>)>> = Mutex::new(HashMap::new());
        let fetch_calls = Arc::new(AtomicUsize::new(0));

        let calls = fetch_calls.clone();
        let v = cache_get_or_fetch(&cache, "a", CHAPTER_CACHE_TTL, async move {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(vec![chapter("1", "One")])
        })
        .await
        .unwrap();
        assert_eq!(v.len(), 1);

        // Second call within TTL must hit the cache, not refetch.
        let calls = fetch_calls.clone();
        let v2 = cache_get_or_fetch(&cache, "a", CHAPTER_CACHE_TTL, async move {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(vec![])
        })
        .await
        .unwrap();

        assert_eq!(v2.len(), 1, "stale fetch must not run on a fresh cache hit");
        assert_eq!(v2[0].title, "One");
        assert_eq!(fetch_calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn cache_expired_entry_is_refetched() {
        let cache: Mutex<HashMap<String, (Instant, Vec<Chapter>)>> = Mutex::new(HashMap::new());
        cache.lock().unwrap().insert(
            "a".to_string(),
            (
                Instant::now() - CHAPTER_CACHE_TTL - Duration::from_secs(1),
                vec![chapter("1", "Stale")],
            ),
        );

        let fetch_calls = Arc::new(AtomicUsize::new(0));
        let calls = fetch_calls.clone();
        let v = cache_get_or_fetch(&cache, "a", CHAPTER_CACHE_TTL, async move {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(vec![chapter("2", "Fresh")])
        })
        .await
        .unwrap();

        assert_eq!(
            fetch_calls.load(Ordering::SeqCst),
            1,
            "expired entry must refetch"
        );
        assert_eq!(v[0].title, "Fresh");

        // And the refreshed value is now served from cache.
        let calls = fetch_calls.clone();
        let v2 = cache_get_or_fetch(&cache, "a", CHAPTER_CACHE_TTL, async move {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(vec![])
        })
        .await
        .unwrap();
        assert_eq!(v2[0].title, "Fresh");
        assert_eq!(fetch_calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn cache_keys_do_not_collide() {
        let cache: Mutex<HashMap<String, (Instant, Vec<Chapter>)>> = Mutex::new(HashMap::new());

        let v = cache_get_or_fetch(&cache, "id-a", CHAPTER_CACHE_TTL, async {
            Ok(vec![chapter("1", "A")])
        })
        .await
        .unwrap();
        assert_eq!(v[0].title, "A");

        // Different key must fetch its own value, not see "id-a"'s entry.
        let v_b = cache_get_or_fetch(&cache, "id-b", CHAPTER_CACHE_TTL, async {
            Ok(vec![chapter("2", "B")])
        })
        .await
        .unwrap();
        assert_eq!(v_b[0].title, "B");

        // "id-a" is still cached under its own key.
        let fetch_calls = Arc::new(AtomicUsize::new(0));
        let calls = fetch_calls.clone();
        let v_a_again = cache_get_or_fetch(&cache, "id-a", CHAPTER_CACHE_TTL, async move {
            calls.fetch_add(1, Ordering::SeqCst);
            Ok(vec![])
        })
        .await
        .unwrap();
        assert_eq!(v_a_again[0].title, "A");
        assert_eq!(fetch_calls.load(Ordering::SeqCst), 0);
    }

    #[tokio::test]
    async fn cache_errors_are_not_cached() {
        let cache: Mutex<HashMap<String, (Instant, Vec<Chapter>)>> = Mutex::new(HashMap::new());

        let res = cache_get_or_fetch(&cache, "a", CHAPTER_CACHE_TTL, async {
            Err(ShioriError::Other("fetch failed".into()))
        })
        .await;
        assert!(res.is_err());
        assert!(
            cache.lock().unwrap().is_empty(),
            "failed fetches must not be cached"
        );
    }

    #[test]
    fn evict_oldest_removes_only_the_oldest_entry_when_over_cap() {
        // Seed exactly at the cap, with distinct ages (older = smaller i).
        let mut cache: HashMap<String, (Instant, Vec<Chapter>)> = HashMap::new();
        for i in 0..CACHE_MAX_ENTRIES {
            cache.insert(
                format!("k{}", i),
                (
                    Instant::now() - Duration::from_secs((CACHE_MAX_ENTRIES - i) as u64),
                    vec![],
                ),
            );
        }
        assert_eq!(
            evict_oldest_if_over_cap(&mut cache),
            0,
            "at cap: nothing evicted"
        );

        // One more insert pushes it over — the OLDEST (k0) must go.
        cache.insert("newest".to_string(), (Instant::now(), vec![]));
        assert_eq!(evict_oldest_if_over_cap(&mut cache), 1);
        assert_eq!(cache.len(), CACHE_MAX_ENTRIES);
        assert!(!cache.contains_key("k0"), "oldest entry must be evicted");
        assert!(cache.contains_key("k1"), "second-oldest survives");
        assert!(cache.contains_key("newest"), "newest entry survives");
    }

    #[test]
    fn evict_oldest_leaves_entries_within_cap_untouched() {
        let mut cache: HashMap<String, (Instant, Vec<Chapter>)> = HashMap::new();
        for i in 0..CACHE_MAX_ENTRIES - 1 {
            cache.insert(
                format!("k{}", i),
                (Instant::now() - Duration::from_secs(i as u64), vec![]),
            );
        }
        let snapshot: Vec<String> = cache.keys().cloned().collect();

        assert_eq!(evict_oldest_if_over_cap(&mut cache), 0);
        assert_eq!(cache.len(), CACHE_MAX_ENTRIES - 1);
        for k in &snapshot {
            assert!(cache.contains_key(k), "entry {} must be untouched", k);
        }
    }

    #[tokio::test]
    async fn cache_over_cap_evicts_oldest_and_keeps_newest() {
        let cache: Mutex<HashMap<String, (Instant, Vec<Chapter>)>> = Mutex::new(HashMap::new());
        {
            let mut guard = cache.lock().unwrap();
            // Pre-seed at the cap with distinct ages (k0 oldest … k49 newest).
            for i in 0..CACHE_MAX_ENTRIES {
                guard.insert(
                    format!("k{}", i),
                    (
                        Instant::now() - Duration::from_secs((CACHE_MAX_ENTRIES - i) as u64),
                        vec![chapter(&i.to_string(), "Seed")],
                    ),
                );
            }
        }

        let v = cache_get_or_fetch(&cache, "fresh", CHAPTER_CACHE_TTL, async {
            Ok(vec![chapter("99", "Fresh")])
        })
        .await
        .unwrap();
        assert_eq!(v[0].title, "Fresh");

        let guard = cache.lock().unwrap();
        assert_eq!(guard.len(), CACHE_MAX_ENTRIES, "cache must stay at the cap");
        assert!(!guard.contains_key("k0"), "oldest seeded entry evicted");
        assert!(guard.contains_key("k49"), "newest seeded entry retained");
        assert!(guard.contains_key("fresh"), "newly inserted entry retained");
    }

    #[test]
    fn android_fetch_js_puts_bridge_inside_iife_and_escapes_url() {
        let evil_url = "/api/v2/titles?keyword=it's%20\"quoted\"\\x&page=1";
        let js = build_android_fetch_js(evil_url).unwrap();
        let trimmed = js.trim();
        assert!(
            trimmed.starts_with("(async () => {"),
            "Android evaluate_javascript wraps JS in `let res = await ($js);`, so script must start with an IIFE expression: got {}",
            &trimmed[..trimmed.len().min(80)]
        );
        assert!(
            trimmed.ends_with("})()"),
            "Android script must end with IIFE invocation"
        );
        let bridge_idx = trimmed.find("window.__shioriResolveClient").unwrap();
        let try_idx = trimmed.find("try {").unwrap();
        assert!(
            bridge_idx < try_idx && bridge_idx > "(async () => {".len(),
            "MF_CLIENT_BRIDGE_JS must live inside the IIFE before try"
        );
        let expected_arg = serde_json::to_string(evil_url).unwrap();
        assert!(
            trimmed.contains(&format!("window.myAxios.get({})", expected_arg)),
            "URL must be JSON-escaped rather than raw-quoted"
        );
        assert!(!trimmed.contains("window.myAxios.get('"));
    }
}
