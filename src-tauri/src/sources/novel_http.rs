use super::{serial::SerialChapterRef, Chapter, SearchResult, SourceError};
#[cfg(not(target_os = "android"))]
use super::browser_rpc::{self, BrowserRpc};
#[cfg(not(target_os = "android"))]
use crate::cloudflare::session::CfSession;
use crate::{
    cloudflare::client::CfClient,
    error::{Result, ShioriError},
};
use scraper::{Html, Selector};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
};
#[cfg(not(target_os = "android"))]
use std::sync::OnceLock;
#[cfg(not(target_os = "android"))]
use tokio::sync::RwLock;

pub struct NovelTransport {
    origin: &'static str,
    source_name: &'static str,
    #[cfg(not(target_os = "android"))]
    rpc_label: &'static str,
    #[cfg(not(target_os = "android"))]
    allowed_hosts: &'static [&'static str],
    #[cfg(not(target_os = "android"))]
    verify_probe: &'static str,
    #[cfg(not(target_os = "android"))]
    verify_validate: fn(&str) -> bool,
    cf: Arc<CfClient>,
    #[cfg(not(target_os = "android"))]
    app_handle: OnceLock<tauri::AppHandle>,
    #[cfg(not(target_os = "android"))]
    browser_rpc: RwLock<Option<Arc<BrowserRpc>>>,
}

impl NovelTransport {
    pub fn new(
        origin: &'static str,
        source_name: &'static str,
        rpc_label: &'static str,
        allowed_hosts: &'static [&'static str],
        verify_probe: &'static str,
        verify_validate: fn(&str) -> bool,
        cf: Arc<CfClient>,
    ) -> Result<Self> {
        url(origin, cf.base_url())?;
        #[cfg(target_os = "android")]
        let _ = (rpc_label, allowed_hosts, verify_probe, verify_validate);
        Ok(Self {
            origin,
            source_name,
            #[cfg(not(target_os = "android"))]
            rpc_label,
            #[cfg(not(target_os = "android"))]
            allowed_hosts,
            #[cfg(not(target_os = "android"))]
            verify_probe,
            #[cfg(not(target_os = "android"))]
            verify_validate,
            cf,
            #[cfg(not(target_os = "android"))]
            app_handle: OnceLock::new(),
            #[cfg(not(target_os = "android"))]
            browser_rpc: RwLock::new(None),
        })
    }

    pub fn with_app_handle(self, app: tauri::AppHandle) -> Self {
        #[cfg(not(target_os = "android"))]
        let _ = self.app_handle.set(app);
        #[cfg(target_os = "android")]
        let _ = app;
        self
    }

    #[cfg(not(target_os = "android"))]
    pub async fn get_or_create_browser_rpc(&self, app: tauri::AppHandle) -> Result<Arc<BrowserRpc>> {
        let mut slot = self.browser_rpc.write().await;
        if let Some(rpc) = slot.as_ref() {
            return Ok(rpc.clone());
        }
        let init_url = format!("{}/", self.origin.trim_end_matches('/'));
        let rpc = Arc::new(BrowserRpc::new(
            self.rpc_label,
            &init_url,
            browser_rpc::cf_wait_init_js(5),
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
    ) -> Result<CfSession> {
        let allowed = self
            .allowed_hosts
            .iter()
            .any(|expected| host.eq_ignore_ascii_case(expected));
        if !allowed {
            return Err(ShioriError::Other(format!(
                "Unexpected {} verification host",
                self.source_name
            )));
        }
        self.get_or_create_browser_rpc(app)
            .await?
            .verify_browser_session(host, self.verify_probe, self.verify_validate)
            .await
    }

    pub async fn fetch_path(&self, path: &str, body: Option<String>) -> Result<String> {
        let target = url(self.origin, path)?;

        #[cfg(not(target_os = "android"))]
        let method = if body.is_some() { "POST" } else { "GET" };

        #[cfg(not(target_os = "android"))]
        if target.starts_with("https://") {
            if let Some(rpc) = self.browser_rpc.read().await.as_ref().cloned() {
                if rpc.is_warm() {
                    return browser_rpc::fetch_html(
                        &rpc,
                        self.source_name,
                        self.allowed_hosts,
                        method,
                        &target,
                        body.as_deref(),
                    )
                    .await;
                }
            }
        }

        match fetch(&self.cf, self.origin, path, body.clone()).await {
            Ok(html) => Ok(html),
            Err(err) => {
                #[cfg(not(target_os = "android"))]
                if matches!(err, ShioriError::Source(SourceError::CloudflareChallenge))
                    && target.starts_with("https://")
                {
                    if let Some(app) = self.app_handle.get().cloned() {
                        let rpc = self.get_or_create_browser_rpc(app).await?;
                        return browser_rpc::fetch_html(
                            &rpc,
                            self.source_name,
                            self.allowed_hosts,
                            method,
                            &target,
                            body.as_deref(),
                        )
                        .await;
                    }
                }
                #[cfg(target_os = "android")]
                let _ = (&self.source_name, &target);
                Err(err)
            }
        }
    }
}

pub fn selector(s: &str) -> Selector {
    Selector::parse(s).expect("static novel selector")
}
pub fn text(doc: &Html, s: &str) -> String {
    doc.select(&selector(s))
        .next()
        .map(|e| e.text().collect::<String>().trim().to_owned())
        .unwrap_or_default()
}
pub fn url(origin: &str, value: &str) -> Result<String> {
    let base = url::Url::parse(origin).map_err(|_| SourceError::InvalidResponse)?;
    let mut u = base.join(value).map_err(|_| SourceError::InvalidResponse)?;
    if u.scheme() != "https"
        || u.host_str() != base.host_str()
        || u.port_or_known_default() != Some(443)
        || !u.username().is_empty()
        || u.password().is_some()
    {
        return Err(SourceError::AccessDenied.into());
    }
    u.set_fragment(None);
    Ok(u.into())
}
pub async fn fetch(
    cf: &Arc<CfClient>,
    origin: &str,
    path: &str,
    body: Option<String>,
) -> Result<String> {
    let target = url(origin, path)?;
    let method = if body.is_some() {
        reqwest::Method::POST
    } else {
        reqwest::Method::GET
    };
    let r = cf
        .request_bounded(method, &target, Some("text/html"), body, 8 * 1024 * 1024)
        .await?;
    url(origin, &r.final_url)?;
    let html = String::from_utf8(r.body).map_err(|_| SourceError::InvalidResponse)?;
    if let Some(error) = super::challenge::detect_challenge(r.status, &html) {
        return Err(error.into());
    }
    match r.status.as_u16() {
        200..=299 => {}
        401 | 403 => return Err(SourceError::AccessDenied.into()),
        404 | 410 => return Err(SourceError::NotFound.into()),
        429 => return Err(SourceError::RateLimited.into()),
        _ => return Err(SourceError::Network.into()),
    }
    Ok(html)
}
pub fn search(
    html: &str,
    origin: &str,
    source: &str,
    links: &str,
    marker: &str,
) -> Result<Vec<SearchResult>> {
    let doc = Html::parse_document(html);
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for a in doc.select(&selector(links)) {
        let Some(href) = a.value().attr("href") else {
            continue;
        };
        let Ok(absolute) = url(origin, href) else {
            continue;
        };
        let Ok(parsed) = url::Url::parse(&absolute) else {
            continue;
        };
        let Some(parts) = parsed.path_segments().map(|s| s.collect::<Vec<_>>()) else {
            continue;
        };
        if parts.first() != Some(&marker) {
            continue;
        }
        let Some(id) = parts
            .get(1)
            .filter(|id| id.chars().all(|c| c.is_ascii_digit()) && !id.is_empty())
        else {
            continue;
        };
        let title = a.text().collect::<String>().trim().to_owned();
        if title.is_empty() || !seen.insert(id.to_string()) {
            continue;
        }
        out.push(SearchResult {
            id: id.to_string(),
            title,
            cover_url: search_cover(origin, a),
            description: None,
            source_id: source.into(),
            extra: HashMap::from([("downloadMode".into(), "serialEpub".into())]),
        });
    }
    Ok(out)
}

fn search_cover(origin: &str, title: scraper::ElementRef<'_>) -> Option<String> {
    let card = title.ancestors().take(7).filter_map(scraper::ElementRef::wrap).find(|node| {
        node.value().name() == "article" || node.value().classes().any(|class| matches!(class,
            "fiction-list-item" | "search_main_box" | "search_body" | "series-card" | "wi_fic_wrap"))
    })?;
    for image in card.select(&selector("img")) {
        for attribute in ["data-src", "data-original", "src"] {
            let Some(value) = image.value().attr(attribute) else { continue; };
            let Some(url) = url::Url::parse(origin).ok()?.join(value.trim()).ok() else { continue; };
            if matches!(url.scheme(), "http" | "https") && url.username().is_empty()
                && url.password().is_none() && crate::is_safe_url(url.as_str()) {
                return Some(url.into());
            }
        }
    }
    None
}
pub fn numeric(id: &str) -> Result<&str> {
    if id.is_empty() || !id.bytes().all(|b| b.is_ascii_digit()) {
        Err(SourceError::InvalidResponse.into())
    } else {
        Ok(id)
    }
}
pub fn chapters(source: &str, content: &str, refs: Vec<SerialChapterRef>) -> Vec<Chapter> {
    refs.into_iter()
        .map(|c| Chapter {
            id: c.id,
            title: c.title,
            number: c.ordinal as f32,
            volume: None,
            uploaded_at: None,
            source_id: source.into(),
            content_id: content.into(),
        })
        .collect()
}
pub fn body(html: &str, css: &str) -> Result<String> {
    let doc = Html::parse_document(html);
    let node = doc
        .select(&selector(css))
        .next()
        .ok_or(SourceError::AccessDenied)?;
    if node.text().collect::<String>().trim().is_empty()
        && node
            .select(&selector("img[src], img[data-src], img[srcset]"))
            .next()
            .is_none()
    {
        return Err(SourceError::InvalidResponse.into());
    }
    let mut clean = ammonia::Builder::default();
    clean.rm_tags(&["script", "style", "nav", "iframe"]);
    clean.add_clean_content_tags(&["script", "style", "nav", "iframe"]);
    clean.add_tag_attributes("img", &["data-src", "srcset"]);
    let mut content = node.inner_html();
    // Remove only source UI/ad wrappers; keep illustrations and author prose.
    let excluded = if css == "#chp_raw" {
        ".wi_authornotes .wi_authornotes_title, .adsbygoogle, .ad-placement, .chapter-nav, .chp_nav, nav, script, iframe"
    } else {
        ".adsbygoogle, .ad-container, .chapter-nav, .portlet-footer, nav, script, iframe"
    };
    for element in node.select(&selector(excluded)) {
        content = content.replace(&element.html(), "");
    }
    let safe = clean.clean(&content).to_string();
    let sanitized = Html::parse_fragment(&safe);
    if sanitized
        .root_element()
        .text()
        .collect::<String>()
        .trim()
        .is_empty()
        && sanitized
            .select(&selector("img[src], img[data-src], img[srcset]"))
            .next()
            .is_none()
    {
        return Err(SourceError::InvalidResponse.into());
    }
    // Keep lazy resource attributes until the download worker stages and rewrites them.
    Ok(safe)
}
pub fn unsupported() -> ShioriError {
    ShioriError::UnsupportedFeature("Serial novels contain text, not image pages".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_keeps_each_books_lazy_cdn_cover() {
        let html = "<img src='https://example.com/logo.png'><article><img src='data:image/gif;base64,x' data-src='//www.royalroadcdn.com/one.jpg'><h3><a href='/fiction/1/first'>First</a></h3></article><article><img data-src='http://127.0.0.1/private.png' src='/two.jpg'><h3><a href='/fiction/2/second'>Second</a></h3></article>";
        let books = search(html, "https://www.royalroad.com", "royalroad", "h3 a", "fiction").unwrap();
        assert_eq!(books[0].cover_url.as_deref(), Some("https://www.royalroadcdn.com/one.jpg"));
        assert_eq!(books[1].cover_url.as_deref(), Some("https://www.royalroad.com/two.jpg"));
    }
    #[test]
    fn rejects_unsafe_urls_and_empty_content() {
        for value in [
            "file:///etc/passwd",
            "https://evil.test/",
            "//127.0.0.1/",
            "https://www.royalroad.com:444/",
        ] {
            assert!(url("https://www.royalroad.com", value).is_err());
        }
        assert!(body("<div id='chp_raw'> </div>", "#chp_raw").is_err());
        assert!(body("<form><input type=password></form>", "#chp_raw").is_err());
        let illustrated = body(
            "<div id='chp_raw'><img data-src='/art.png'></div>",
            "#chp_raw",
        )
        .unwrap();
        assert!(illustrated.contains("data-src=\"/art.png\""));
    }
    #[test]
    fn source_search_cards_and_content_filters() {
        let rr = search(
            include_str!("fixtures/novel-search.html"),
            "https://www.royalroad.com",
            "royalroad",
            "h2 a",
            "fiction",
        )
        .unwrap();
        assert_eq!(rr.len(), 1);
        assert_eq!(rr[0].id, "42");
        let sh = search(
            include_str!("fixtures/novel-search.html"),
            "https://www.scribblehub.com",
            "scribblehub",
            ".search_title a",
            "series",
        )
        .unwrap();
        assert_eq!(sh[0].title, "雪 & Fire");
        for css in ["#chp_raw", ".chapter-content"] {
            let clean = body(include_str!("fixtures/novel-search.html"), css).unwrap();
            assert!(clean.contains("Prose"));
            assert!(clean.contains("illustration.jpg"));
            assert!(!clean.contains("BUY NOW"));
            assert!(!clean.contains("NEXT PAGE"));
        }
    }
    #[test]
    fn search_skips_off_origin_heading_links() {
        let html = r#"
            <h2><a href="https://facebook.com/royalroadl">Follow Us</a></h2>
            <article><h2><a href="/fiction/42/clean-title">Clean Title</a></h2></article>
            <h3><a href="mailto:help@example.org">Contact</a></h3>
        "#;
        let books = search(html, "https://www.royalroad.com", "royalroad", "h2 a[href], h3 a[href]", "fiction").unwrap();
        assert_eq!(books.len(), 1);
        assert_eq!(books[0].id, "42");
    }
}
