use scraper::{Html, Selector};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::RwLock;

use crate::error::{Result, ShioriError};
use crate::sources::browser_rpc::{
    self, BrowserRpc,
};
use crate::sources::cache::cache_get_or_fetch;
use crate::sources::{Chapter, ContentType, Page, SearchResult, Source, SourceError, SourceHealth, SourceMeta};

#[cfg(target_os = "android")]
use tauri_plugin_android_saf::AndroidSafExt;

const BASE_URL: &str = "https://www.manhwaread.com";
const MANGA_PATH: &str = "webtoons";

/// How long search/browse results are served from the in-memory cache.
const SEARCH_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
/// How long chapter lists are served from the in-memory cache.
const CHAPTERS_CACHE_TTL: Duration = Duration::from_secs(30 * 60);

/// Init script for the persistent RPC webview (Slice 1): bootstraps the
/// chunk protocol, waits out Cloudflare, then signals ready. ManhwaRead
/// pages are server-rendered, so requests run as same-origin fetches inside
/// this webview — no per-call webview spin-up, no navigation.
pub fn manhwaread_rpc_init_js() -> String {
    browser_rpc::cf_wait_init_js(5)
}

// Rotate through realistic Chrome user-agents to reduce fingerprinting
#[allow(dead_code)]
const USER_AGENTS: &[&str] = &[
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36 Edg/123.0.0.0",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
];

// Selectors for ManhwaRead theme
const SEARCH_ITEM_SELECTOR: &str = "div.manga-item";
const SEARCH_TITLE_LINK_SELECTOR: &str = "a.manga-item__link";
const SEARCH_IMAGE_SELECTOR: &str = "img.manga-item__img-inner";
const CHAPTER_LIST_SELECTOR: &str = "a.chapter-item";
const PAGE_BREAK_SELECTOR: &str = "div.page-break img, .reading-content img, #chapter-images img, .chapter-image img, img.wp-manga-chapter-img";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ManhwaReadConfig {
    /// Optional cf_clearance cookie value obtained from a browser after solving Cloudflare
    pub cf_clearance: Option<String>,
    /// Optional FlareSolverr URL for automated Cloudflare bypass (e.g. http://localhost:8191)
    pub flaresolverr_url: Option<String>,
}

pub struct ManhwaReadSource {
    config: RwLock<ManhwaReadConfig>,
    app_handle: RwLock<Option<tauri::AppHandle>>,
    eval_lock: tokio::sync::Mutex<()>,
    /// Persistent warm RPC webview (Slice 1). When attached, page fetches run
    /// as same-origin fetches inside it instead of per-call webviews.
    browser_rpc: RwLock<Option<Arc<BrowserRpc>>>,
    /// `query|page` / `browse|mode|page|genres` -> (cached_at, results).
    search_cache: Mutex<HashMap<String, (Instant, Vec<SearchResult>)>>,
    /// content_id -> (cached_at, chapters).
    chapters_cache: Mutex<HashMap<String, (Instant, Vec<Chapter>)>>,
}

impl ManhwaReadSource {
    pub fn new() -> Result<Self> {
        Ok(Self {
            config: RwLock::new(ManhwaReadConfig::default()),
            app_handle: RwLock::new(None),
            eval_lock: tokio::sync::Mutex::new(()),
            browser_rpc: RwLock::new(None),
            search_cache: Mutex::new(HashMap::new()),
            chapters_cache: Mutex::new(HashMap::new()),
        })
    }

    #[allow(dead_code)]
    pub async fn set_app_handle(&self, app_handle: tauri::AppHandle) {
        *self.app_handle.write().await = Some(app_handle);
    }

    /// Attach the persistent RPC webview (Slice 1).
    pub async fn set_browser_rpc(&self, rpc: Arc<BrowserRpc>) {
        self.browser_rpc.write().await.get_or_insert(rpc);
    }

    pub async fn get_or_create_browser_rpc(&self, app: tauri::AppHandle) -> Result<Arc<BrowserRpc>> {
        let mut slot = self.browser_rpc.write().await;
        if let Some(rpc) = slot.as_ref() {
            return Ok(rpc.clone());
        }
        let rpc = Arc::new(BrowserRpc::new(
            "shiori-rpc-manhwaread",
            &format!("{}/home/", BASE_URL),
            manhwaread_rpc_init_js(),
        )?);
        rpc.attach(app);
        *slot = Some(rpc.clone());
        Ok(rpc)
    }

    #[cfg(not(target_os = "android"))]
    pub async fn verify_browser_session(
        &self,
        app: tauri::AppHandle,
        host: &str,
    ) -> Result<crate::cloudflare::session::CfSession> {
        if !matches!(host, "manhwaread.com" | "www.manhwaread.com") {
            return Err(ShioriError::Other(
                "Unexpected ManhwaRead verification host".into(),
            ));
        }
        self.get_or_create_browser_rpc(app)
            .await?
            .verify_browser_session(
                host,
                "const r = await fetch('/home/?m_orderby=trending', { credentials: 'include' }); const text = await r.text(); return JSON.stringify({ status: r.status, html: text });",
                verification_probe_valid,
            )
            .await
    }

    pub async fn set_config(&self, config: ManhwaReadConfig) {
        let mut guard = self.config.write().await;
        *guard = config;
    }

    #[allow(dead_code)]
    pub async fn get_config(&self) -> ManhwaReadConfig {
        self.config.read().await.clone()
    }

    fn detect_cloudflare_block(status: reqwest::StatusCode, html: &str) -> bool {
        crate::sources::challenge::detect_challenge(status, html)
            == Some(crate::sources::SourceError::CloudflareChallenge)
    }

    fn cloudflare_error(context: &str) -> ShioriError {
        ShioriError::Other(format!(
            "ManhwaRead {} requires verification. Open Settings → Online Sources → ManhwaRead and verify access, then retry.",
            context
        ))
    }

    fn absolute_url(href: &str) -> String {
        if href.starts_with("http://") || href.starts_with("https://") {
            href.to_string()
        } else if href.starts_with("//") {
            format!("https:{}", href)
        } else if href.starts_with('/') {
            format!("{}{}", BASE_URL, href)
        } else {
            format!("{}/{}", BASE_URL, href)
        }
    }

    fn extract_chapter_number(text: &str) -> f32 {
        let text_lower = text.to_lowercase();

        let patterns = ["chapter ", "ch.", "ch ", "ep.", "ep ", "episode "];
        for pattern in patterns {
            if let Some(idx) = text_lower.find(pattern) {
                let after = &text[idx + pattern.len()..];
                if let Some(num) = Self::parse_number_from_start(after.trim()) {
                    return num;
                }
            }
        }

        Self::parse_number_from_start(text).unwrap_or(0.0)
    }

    fn parse_number_from_start(s: &str) -> Option<f32> {
        let mut buf = String::new();
        let mut has_dot = false;

        for c in s.chars() {
            if c.is_ascii_digit() {
                buf.push(c);
            } else if c == '.' && !has_dot {
                buf.push(c);
                has_dot = true;
            } else if !buf.is_empty() {
                break;
            }
        }

        if buf.is_empty() || buf == "." {
            None
        } else {
            buf.parse::<f32>().ok()
        }
    }

    fn extract_slug_from_url(url: &str) -> String {
        url.split(['?', '#'])
            .next()
            .unwrap_or(url)
            .trim_end_matches('/')
            .split('/')
            .filter(|s| !s.is_empty())
            .last()
            .unwrap_or("")
            .to_string()
    }

    async fn evaluate_js(&self, url: &str, js_script: &str) -> Result<String> {
        crate::validate_fetch_url(url)?;
        let parsed = url::Url::parse(url)
            .map_err(|e| ShioriError::Other(format!("Invalid ManhwaRead URL: {e}")))?;
        if !matches!(
            parsed.host_str(),
            Some("manhwaread.com" | "www.manhwaread.com")
        ) {
            return Err(ShioriError::Other("Blocked non-ManhwaRead page URL".into()));
        }
        if js_script.contains("outerHTML") {
            #[cfg(not(target_os = "android"))]
            {
                // Drop the read guard before lazy initialization takes the write lock.
                let existing = self.browser_rpc.read().await.clone();
                let rpc = match existing {
                    Some(rpc) => Some(rpc),
                    None => match self.app_handle.read().await.as_ref().cloned() {
                        Some(app) => self.get_or_create_browser_rpc(app).await.ok(),
                        None => None,
                    },
                };
                if let Some(rpc) = rpc {
                    // Use relative path+query inside same-origin BrowserRpc so `www.` vs non-`www.`
                    // redirects in the webview never trigger CORS `fetch` errors.
                    let fetch_target = browser_rpc::relative_path_and_query(&parsed);
                    let js = format!(
                        r#"
                        const r = await fetch({target}, {{
                            credentials: 'include'
                        }});
                        const text = await r.text();
                        return JSON.stringify({{ status: r.status, html: text }});
                        "#,
                        target = serde_json::to_string(&fetch_target)
                            .map_err(|e| ShioriError::Other(e.to_string()))?
                    );
                    let response = rpc.call(&js).await.map_err(browser_rpc::map_cf_rpc_error)?;
                    return Self::rpc_html(&response);
                }
            }
        }

        let _lock = self.eval_lock.lock().await;

        let guard = self.app_handle.read().await;
        let app = guard.as_ref().ok_or_else(|| {
            ShioriError::Other("ManhwaRead source app_handle not initialized".into())
        })?;

        #[cfg(not(target_os = "android"))]
        {
            let window_label = format!("tg-eval-{}", uuid::Uuid::new_v4().simple());
            let (tx, rx) = tokio::sync::oneshot::channel();
            let tx = std::sync::Arc::new(std::sync::Mutex::new(Some(tx)));
            let html_buffer = std::sync::Arc::new(std::sync::Mutex::new(String::new()));

            let js = format!(
                r#"(async () => {{
                    try {{
                        if (window.top !== window.self) return; // Prevent iframe execution
                        if (document.readyState === 'loading') {{
                            await new Promise(resolve => document.addEventListener('DOMContentLoaded', resolve));
                        }}
                        let cfAttempts = 0;
                        while (true) {{
                            const title = document.title.toLowerCase();
                            if (title.includes('just a moment') || title.includes('cloudflare') || title.includes('attention required')) {{
                                cfAttempts++;
                                if (cfAttempts > 15) {{
                                    throw new Error("Cloudflare Turnstile challenge pending - please verify via Settings or retry");
                                }}
                                await new Promise(resolve => setTimeout(resolve, 1000));
                                continue;
                            }}
                            break;
                        }}
                        await new Promise(resolve => setTimeout(resolve, 1500));
                        const raw_result = await (async () => {{ {} }})();
                        const result = (typeof raw_result === 'string') ? raw_result : JSON.stringify(raw_result);
                        const chunkSize = 16384;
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
                js_script
            );

            let tx_clone = std::sync::Arc::clone(&tx);
            let app_clone = app.clone();
            let window_label_clone = window_label.clone();
            let html_buffer_clone = std::sync::Arc::clone(&html_buffer);

            use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};

            let parsed_url: tauri::Url = url
                .parse()
                .map_err(|e| ShioriError::Other(format!("Invalid ManhwaRead URL {url}: {e}")))?;

            let _window = WebviewWindowBuilder::new(
                app,
                &window_label,
                WebviewUrl::External(parsed_url),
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
                            let _ = sender.send(format!("SHIORI_RESULT|{}", buf));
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
                            let _ = sender.send(title.clone());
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
            .map_err(|e| ShioriError::Other(format!("Failed to build eval webview: {}", e)))?;

            let result = match tokio::time::timeout(std::time::Duration::from_secs(45), rx).await {
                Ok(Ok(res)) => {
                    if res.starts_with("SHIORI_RESULT|") {
                        res.trim_start_matches("SHIORI_RESULT|").to_string()
                    } else if res.starts_with("SHIORI_ERROR|") {
                        return Err(browser_rpc::map_cf_rpc_error(ShioriError::Other(format!(
                            "ManhwaRead JS Error: {}",
                            res.trim_start_matches("SHIORI_ERROR|")
                        ))));
                    } else {
                        return Err(ShioriError::Other(format!(
                            "ManhwaRead unexpected eval result: {}",
                            res
                        )));
                    }
                }
                _ => {
                    // Timeout or error receiving, ensure we clean up the window!
                    let w_label = window_label.clone();
                    let a = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if let Some(w) = a.get_webview_window(&w_label) {
                            let _ = w.close();
                        }
                    });
                    return Err(ShioriError::Other(
                        "ManhwaRead evaluate_js timed out".into(),
                    ));
                }
            };
            Ok(result)
        }

        #[cfg(target_os = "android")]
        {
            let js = format!(
                r#"(async () => {{
                    try {{
                        const raw_result = await (async () => {{ {} }})();
                        return (typeof raw_result === 'string') ? raw_result : JSON.stringify(raw_result);
                    }} catch (e) {{
                        return JSON.stringify({{ error: e.message }});
                    }}
                }})()"#,
                js_script
            );

            let result = app
                .android_saf()
                .evaluate_javascript(url.to_string(), js, None)
                .map_err(|e| {
                    browser_rpc::map_cf_rpc_error(ShioriError::Other(format!(
                        "Android evaluateJavascript failed: {}",
                        e
                    )))
                })?;

            if let Ok(v) = serde_json::from_str::<serde_json::Value>(&result) {
                if let Some(err_msg) = v.get("error").and_then(|e| e.as_str()) {
                    return Err(browser_rpc::map_cf_rpc_error(ShioriError::Other(format!(
                        "ManhwaRead JS Error: {}",
                        err_msg
                    ))));
                }
            }
            Ok(result)
        }
    }

    async fn fetch_with_referer(
        &self,
        url: &str,
        _referer: Option<&str>,
    ) -> Result<(reqwest::StatusCode, String)> {
        let js = r#"return document.documentElement.outerHTML;"#;
        let html = self.evaluate_js(url, js).await?;
        if html.trim().is_empty() || Self::detect_cloudflare_block(reqwest::StatusCode::OK, &html) {
            return Err(Self::cloudflare_error("browser response"));
        }
        Ok((reqwest::StatusCode::OK, html))
    }

    fn rpc_html(response: &str) -> Result<String> {
        browser_rpc::parse_rpc_html_envelope("ManhwaRead", response)
    }

    async fn try_ajax_chapters(&self, _manga_id: &str, _manga_url: &str) -> Result<Option<String>> {
        // ManhwaRead includes chapters in the initial HTML, no AJAX needed
        Ok(None)
    }
}

fn verification_probe_valid(raw: &str) -> bool {
    let Ok(html) = ManhwaReadSource::rpc_html(raw) else {
        return false;
    };
    let Ok(sel) = Selector::parse(SEARCH_ITEM_SELECTOR) else {
        return false;
    };
    Html::parse_document(&html).select(&sel).next().is_some()
}

#[async_trait::async_trait]
impl Source for ManhwaReadSource {
    fn as_any(&self) -> &dyn std::any::Any {
        self
    }

    fn meta(&self) -> SourceMeta {
        SourceMeta {
            id: "manhwaread".to_string(),
            name: "ManhwaRead".to_string(),
            base_url: BASE_URL.to_string(),
            version: "2.1.0".to_string(),
            content_type: ContentType::Manga,
            supports_search: true,
            supports_download: true,
            requires_api_key: false,
            nsfw: true,
        }
    }

    async fn health_check(&self) -> Result<SourceHealth> {
        #[cfg(target_os = "android")]
        {
            use tauri::Manager;
            let has_cf_session = {
                let guard = self.app_handle.read().await;
                guard.as_ref().is_some_and(|app| {
                    app.try_state::<crate::cloudflare::commands::CloudflareState>()
                        .is_some_and(|cf| {
                            cf.store.get("www.manhwaread.com").is_some()
                                || cf.store.get("manhwaread.com").is_some()
                        })
                })
            };
            if has_cf_session {
                let probe_url = format!("{}/home/?m_orderby=trending", BASE_URL);
                return match self.fetch_with_referer(&probe_url, Some(BASE_URL)).await {
                    Ok((_, html)) => {
                        if crate::sources::challenge::detect_challenge(
                            reqwest::StatusCode::OK,
                            &html,
                        )
                        .is_some()
                        {
                            Ok(SourceHealth::Blocked)
                        } else {
                            Ok(SourceHealth::Available)
                        }
                    }
                    Err(e) => Ok(crate::sources::health_from_error(&e)),
                };
            }
        }

        let existing = self.browser_rpc.read().await.clone();
        if let Some(rpc) = existing {
            if rpc.is_warm() {
                if let Ok(raw) = rpc
                    .call("const r = await fetch('/home/?m_orderby=trending', { credentials: 'include' }); const text = await r.text(); return JSON.stringify({ status: r.status, html: text });")
                    .await
                {
                    if verification_probe_valid(&raw) {
                        return Ok(SourceHealth::Available);
                    }
                    if let Err(err) = Self::rpc_html(&raw) {
                        if err.to_string() == SourceError::CloudflareChallenge.user_message() {
                            return Ok(SourceHealth::Blocked);
                        }
                    }
                }
            }
        }
        let probe_url = format!("{}/home/?m_orderby=trending", BASE_URL);
        match crate::guarded_request_with(reqwest::Method::GET, &probe_url, true, |req| req).await {
            Ok(resp) => {
                let status = resp.status();
                let html = resp.text().await.unwrap_or_default();
                if crate::sources::challenge::detect_challenge(status, &html).is_some() {
                    Ok(SourceHealth::Blocked)
                } else if status.is_success() {
                    Ok(SourceHealth::Available)
                } else {
                    Ok(SourceHealth::Unavailable)
                }
            }
            Err(_) => Ok(SourceHealth::Unavailable),
        }
    }

    async fn search(&self, query: &str, page: u32) -> Result<Vec<SearchResult>> {
        let cache_key = format!("search|{}|{}", query, page);
        cache_get_or_fetch(&self.search_cache, &cache_key, SEARCH_CACHE_TTL, async {
            let page_path = if page > 1 {
                format!("page/{}/", page)
            } else {
                String::new()
            };
            let url = format!(
                "{}/{}?s={}&post_type=wp-manga",
                BASE_URL,
                page_path,
                urlencoding::encode(query)
            );

            let (status, html) = self.fetch_with_referer(&url, Some(BASE_URL)).await?;

            if Self::detect_cloudflare_block(status, &html) {
                return Err(Self::cloudflare_error("search"));
            }

            let doc = Html::parse_document(&html);
            let item_sel = Selector::parse(SEARCH_ITEM_SELECTOR)
                .map_err(|e| ShioriError::Other(format!("Selector error: {:?}", e)))?;
            let title_sel = Selector::parse(SEARCH_TITLE_LINK_SELECTOR)
                .map_err(|e| ShioriError::Other(format!("Selector error: {:?}", e)))?;
            let image_sel = Selector::parse(SEARCH_IMAGE_SELECTOR)
                .map_err(|e| ShioriError::Other(format!("Selector error: {:?}", e)))?;

            let mut results = Vec::new();
            let mut seen_ids = std::collections::HashSet::new();

            for item in doc.select(&item_sel) {
                let title_link = match item.select(&title_sel).next() {
                    Some(el) => el,
                    None => continue,
                };

                let href = match title_link.value().attr("href") {
                    Some(h) => Self::absolute_url(h),
                    None => continue,
                };

                let id = Self::extract_slug_from_url(&href);
                if id.is_empty() || seen_ids.contains(&id) {
                    continue;
                }
                seen_ids.insert(id.clone());

                let title = title_link.text().collect::<String>().trim().to_string();
                if title.is_empty() {
                    continue;
                }

                let cover_url = item
                    .select(&image_sel)
                    .next()
                    .and_then(|img| {
                        img.value()
                            .attr("data-src")
                            .or_else(|| img.value().attr("src"))
                            .or_else(|| img.value().attr("data-lazy-src"))
                    })
                    .map(|s| s.split_whitespace().next().unwrap_or(s))
                    .filter(|s| !s.contains("data:image"))
                    .map(Self::absolute_url);

                results.push(SearchResult {
                    id,
                    title,
                    cover_url,
                    description: Some(href.clone()),
                    source_id: "manhwaread".to_string(),
                    extra: HashMap::from([("url".to_string(), href)]),
                });
            }

            Ok(results)
        })
        .await
    }

    async fn browse(
        &self,
        mode: &str,
        page: u32,
        _limit: u32,
        genres: Option<Vec<String>>,
        _types: Option<Vec<String>>,
    ) -> Result<Vec<SearchResult>> {
        let cache_key = format!(
            "browse|{}|{}|{}",
            mode,
            page,
            genres.clone().unwrap_or_default().join(",")
        );
        cache_get_or_fetch(&self.search_cache, &cache_key, SEARCH_CACHE_TTL, async {
            let order = match mode.to_lowercase().as_str() {
                "newest" | "added" => "new-manga",
                "updated" => "latest",
                "trending" | "popular" => "trending",
                _ => "latest",
            };

            let page_path = if page > 1 {
                format!("page/{}/", page)
            } else {
                String::new()
            };

            let mut genre_query = String::new();
            let mut genre_idx = 0;

            if let Some(genres) = genres {
                for genre in genres {
                    let slug = genre.to_lowercase().replace(" ", "-");
                    genre_query.push_str(&format!("&genre[{}]={}", genre_idx, slug));
                    genre_idx += 1;
                }
            }

            let url = format!(
                "{}/home/{}?m_orderby={}{}",
                BASE_URL, page_path, order, genre_query
            );

            let (status, html) = self.fetch_with_referer(&url, Some(BASE_URL)).await?;

            if Self::detect_cloudflare_block(status, &html) {
                return Err(Self::cloudflare_error("browse"));
            }

            let doc = Html::parse_document(&html);
            let item_sel = Selector::parse(SEARCH_ITEM_SELECTOR)
                .map_err(|e| ShioriError::Other(format!("Selector error: {:?}", e)))?;
            let title_sel = Selector::parse(SEARCH_TITLE_LINK_SELECTOR)
                .map_err(|e| ShioriError::Other(format!("Selector error: {:?}", e)))?;
            let image_sel = Selector::parse(SEARCH_IMAGE_SELECTOR)
                .map_err(|e| ShioriError::Other(format!("Selector error: {:?}", e)))?;

            let mut results = Vec::new();
            let mut seen_ids = std::collections::HashSet::new();

            for item in doc.select(&item_sel) {
                let title_link = match item.select(&title_sel).next() {
                    Some(el) => el,
                    None => continue,
                };

                let href = match title_link.value().attr("href") {
                    Some(h) => Self::absolute_url(h),
                    None => continue,
                };

                let id = Self::extract_slug_from_url(&href);
                if id.is_empty() || seen_ids.contains(&id) {
                    continue;
                }
                seen_ids.insert(id.clone());

                let title = title_link.text().collect::<String>().trim().to_string();
                if title.is_empty() {
                    continue;
                }

                let cover_url = item
                    .select(&image_sel)
                    .next()
                    .and_then(|img| {
                        img.value()
                            .attr("data-src")
                            .or_else(|| img.value().attr("src"))
                            .or_else(|| img.value().attr("data-lazy-src"))
                    })
                    .map(|s| s.split_whitespace().next().unwrap_or(s))
                    .filter(|s| !s.contains("data:image"))
                    .map(Self::absolute_url);

                results.push(SearchResult {
                    id,
                    title,
                    cover_url,
                    description: Some(href.clone()),
                    source_id: "manhwaread".to_string(),
                    extra: HashMap::from([("url".to_string(), href)]),
                });
            }

            Ok(results)
        })
        .await
    }

    async fn get_chapters(&self, content_id: &str) -> Result<Vec<Chapter>> {
        let cache_key = content_id.to_string();
        cache_get_or_fetch(
            &self.chapters_cache,
            &cache_key,
            CHAPTERS_CACHE_TTL,
            async {
                let manga_url = if content_id.starts_with("http") {
                    content_id.to_string()
                } else {
                    format!("{}/{}/{}/", BASE_URL, MANGA_PATH, content_id)
                };

                let (status, html) = self.fetch_with_referer(&manga_url, Some(BASE_URL)).await?;

                if Self::detect_cloudflare_block(status, &html) {
                    return Err(Self::cloudflare_error("chapter list"));
                }

                let manga_id = {
                    let doc = Html::parse_document(&html);
                    doc.select(&Selector::parse("div.manga-page, div[data-id]").unwrap())
                        .next()
                        .and_then(|el| el.value().attr("data-id"))
                        .map(String::from)
                };

                let chapter_html = if let Some(ref mid) = manga_id {
                    self.try_ajax_chapters(mid, &manga_url)
                        .await?
                        .unwrap_or(html.clone())
                } else {
                    html.clone()
                };

                Self::parse_chapters(&chapter_html, &manga_url, content_id)
            },
        )
        .await
    }

    async fn get_pages(&self, chapter_id: &str) -> Result<Vec<Page>> {
        let mut chapter_url = url::Url::parse(&Self::absolute_url(chapter_id))
            .map_err(|e| ShioriError::Other(format!("Invalid chapter URL: {e}")))?;
        chapter_url.set_fragment(None);
        chapter_url.query_pairs_mut().append_pair("style", "list");
        let chapter_url = chapter_url.to_string();
        let (_, html) = self
            .fetch_with_referer(&chapter_url, Some(BASE_URL))
            .await?;
        Self::parse_pages(&html, &chapter_url)
    }
}

impl ManhwaReadSource {
    fn parse_chapters(
        chapter_html: &str,
        manga_url: &str,
        content_id: &str,
    ) -> Result<Vec<Chapter>> {
        let chapter_doc = Html::parse_document(chapter_html);
        let chapter_sel = Selector::parse(CHAPTER_LIST_SELECTOR)
            .map_err(|e| ShioriError::Other(format!("Invalid chapter selector: {:?}", e)))?;

        let mut chapters = Vec::new();

        for li in chapter_doc.select(&chapter_sel) {
            let href = match li.value().attr("href") {
                Some(h) => url::Url::parse(&manga_url)
                    .and_then(|base| base.join(h.trim()))
                    .map(|url| url.to_string())
                    .map_err(|e| ShioriError::Other(format!("Invalid chapter URL: {e}")))?,
                None => continue,
            };

            // Look for the title inside the chapter item
            let name_sel = Selector::parse(".chapter-name, .chapter-item__name").unwrap();
            let title = if let Some(span) = li.select(&name_sel).next() {
                span.text().collect::<String>().trim().to_string()
            } else {
                li.text().collect::<String>().trim().to_string()
            };
            let number = Self::extract_chapter_number(&title);

            chapters.push(Chapter {
                id: href.clone(),
                title: if title.is_empty() {
                    format!("Chapter {}", number)
                } else {
                    title
                },
                number,
                volume: None,
                uploaded_at: None,
                source_id: "manhwaread".to_string(),
                content_id: content_id.to_string(),
            });
        }

        chapters.sort_by(|a, b| a.number.total_cmp(&b.number));
        let mut seen = std::collections::HashSet::new();
        chapters.retain(|chapter| seen.insert(chapter.id.clone()));
        if chapters.is_empty() {
            return Err(ShioriError::Other(
                "ManhwaRead returned no chapters; verify access or retry later.".into(),
            ));
        }

        Ok(chapters)
    }
    fn parse_pages(html: &str, chapter_url: &str) -> Result<Vec<Page>> {
        let doc = Html::parse_document(html);
        let img_sel = Selector::parse(PAGE_BREAK_SELECTOR)
            .map_err(|e| ShioriError::Other(format!("Selector error: {:?}", e)))?;

        let mut pages = Vec::new();
        let mut seen_urls = std::collections::HashSet::new();

        for (index, img) in doc.select(&img_sel).enumerate() {
            if img
                .value()
                .classes()
                .any(|class| matches!(class, "avatar" | "advertisement"))
            {
                continue;
            }
            let url = ["data-src", "data-lazy-src", "data-srcset", "srcset", "src"]
                .iter()
                .filter_map(|attr| img.value().attr(attr))
                .map(|s| {
                    s.split_whitespace()
                        .next()
                        .unwrap_or("")
                        .trim_end_matches(',')
                })
                .find(|s| !s.is_empty() && !s.starts_with("data:"));

            if let Some(u) = url {
                let abs_url = url::Url::parse(&chapter_url)
                    .and_then(|base| base.join(u.trim_end_matches(',')))
                    .map_err(|e| ShioriError::Other(format!("Invalid page URL: {e}")))?;
                if !matches!(abs_url.scheme(), "http" | "https") {
                    continue;
                }
                let abs_url = abs_url.to_string();
                if !seen_urls.contains(&abs_url) {
                    seen_urls.insert(abs_url.clone());
                    pages.push(Page {
                        index: index as u32,
                        url: abs_url,
                    });
                }
            }
        }

        // Re-index pages sequentially
        for (i, page) in pages.iter_mut().enumerate() {
            page.index = i as u32;
        }

        if pages.is_empty() {
            return Err(ShioriError::Other(
                "No pages found. Verify ManhwaRead access in Settings, then retry.".to_string(),
            ));
        }

        Ok(pages)
    }
}

#[cfg(test)]
mod regression_tests {
    use super::*;

    #[test]
    fn reader_relative_lazy_srcset_preserves_filenames_and_excludes_unrelated_images() {
        let pages = ManhwaReadSource::parse_pages(
            include_str!("manhwaread/fixtures/reader-edge-cases.html"),
            "https://www.manhwaread.com/webtoons/example/chapter-1/",
        )
        .unwrap();
        assert_eq!(pages.len(), 2);
        assert_eq!(
            pages[0].url,
            "https://www.manhwaread.com/webtoons/example/images/001-175x238.jpg"
        );
        assert_eq!(pages[1].url, "https://cdn.example.org/002.jpg");
        assert_eq!(pages[1].index, 1);
    }

    #[test]
    fn rpc_actual_status_and_recorded_challenge_propagate() {
        let body = include_str!("manhwaread/fixtures/challenge.html");
        for status in [200, 403, 429, 503] {
            let response = serde_json::json!({"status": status, "html": body}).to_string();
            assert!(ManhwaReadSource::rpc_html(&response).is_err());
        }
        assert!(ManhwaReadSource::rpc_html(r#"{"status":200,"html":""}"#).is_err());
        assert!(ManhwaReadSource::rpc_html(r#"{"status":404,"html":"not found"}"#).is_err());
        assert_eq!(
            ManhwaReadSource::rpc_html(r#"{"status":200,"html":"<p>cloudflare CDN credit</p>"}"#)
                .unwrap(),
            "<p>cloudflare CDN credit</p>"
        );
    }

    #[test]
    fn chapter_relative_links_sort_deduplicate_and_empty_is_error() {
        // Synthetic legacy-theme response: live content is currently challenged.
        let html = r#"<a class="chapter-item" href="chapter-2/">Chapter 2</a><a class="chapter-item" href="chapter-1/">Chapter 1</a><a class="chapter-item" href="chapter-2/">Chapter 2</a>"#;
        let chapters = ManhwaReadSource::parse_chapters(
            html,
            "https://www.manhwaread.com/webtoons/example/",
            "example",
        )
        .unwrap();
        assert_eq!(chapters.len(), 2);
        assert_eq!(chapters[0].number, 1.0);
        assert_eq!(
            chapters[0].id,
            "https://www.manhwaread.com/webtoons/example/chapter-1/"
        );
        assert!(ManhwaReadSource::parse_chapters("", BASE_URL, "example").is_err());
    }

    #[test]
    fn rpc_relative_path_and_challenge_error_mapping() {
        let url = url::Url::parse("https://www.manhwaread.com/home/?m_orderby=trending").unwrap();
        assert_eq!(browser_rpc::relative_path_and_query(&url), "/home/?m_orderby=trending");
        let no_query = url::Url::parse("https://www.manhwaread.com/webtoons/solo/").unwrap();
        assert_eq!(browser_rpc::relative_path_and_query(&no_query), "/webtoons/solo/");

        let mapped = browser_rpc::map_cf_rpc_error(ShioriError::Other(
            "BrowserRPC init failed: Cloudflare Turnstile challenge pending - please solve via Settings or retry".into(),
        ));
        assert_eq!(mapped.to_string(), SourceError::CloudflareChallenge.user_message());
    }

    #[test]
    fn verification_probe_requires_catalog_cards_not_challenge_html() {
        let challenge = serde_json::json!({
            "status": 403,
            "html": include_str!("manhwaread/fixtures/challenge.html")
        })
        .to_string();
        assert!(!verification_probe_valid(&challenge));
        let valid = serde_json::json!({
            "status": 200,
            "html": r#"<div class="manga-item"><a class="manga-item__link" href="/webtoons/test/">Test</a></div>"#
        })
        .to_string();
        assert!(verification_probe_valid(&valid));
    }
}
