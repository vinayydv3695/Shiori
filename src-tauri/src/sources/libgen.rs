use std::collections::HashMap;
use std::sync::{Arc, OnceLock};

use scraper::{Html, Selector};

use crate::cloudflare::session::SessionStore;
use crate::error::{Result, ShioriError};
use crate::sources::{
    Chapter, ContentType, Page, SearchResponse, SearchResult, Source, SourceMeta,
};

const LIBGEN_BASE_URL: &str = "https://libgen.li";

/// Extract an md5 hash from a LibGen URL. Handles every mirror shape found in
/// the wild: `md5=` query params (`ads.php?md5=...`, `get.php?md5=...`),
/// `/main/<md5>` path segments (`http://62.182.86.140/main/123/<md5>/file.pdf`)
/// and bare path forms. Returns `None` when the URL carries no md5.
fn extract_md5_from_url(url: &str) -> Option<String> {
    // 1. md5= query parameter anywhere in the URL (?md5= or &md5=).
    //    The trailing (?:[^a-f0-9]|$) boundary rejects partial matches of
    //    longer hex runs (the regex crate has no look-around).
    if let Ok(re) = regex::Regex::new(r"(?i)[?&]md5=([a-f0-9]{32})(?:[^a-f0-9]|$)") {
        if let Some(caps) = re.captures(url) {
            return Some(caps.get(1).unwrap().as_str().to_ascii_lowercase());
        }
    }
    // 2. /main/<md5> path segment, optionally with a numeric id prefix
    //    (`/main/<id>/<md5>/<filename>` — the id prefix would otherwise break
    //    the 32-char run because it is also hex and ends at a `/`).
    if let Ok(re) = regex::Regex::new(r"(?i)/main/(?:[0-9]+/)?([a-f0-9]{32})(?:[^a-f0-9]|$)") {
        if let Some(caps) = re.captures(url) {
            return Some(caps.get(1).unwrap().as_str().to_ascii_lowercase());
        }
    }
    None
}
const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
const MAX_LIMIT: u32 = 75;

pub struct LibgenSource {
    session_store: OnceLock<Arc<SessionStore>>,
}

impl LibgenSource {
    pub fn new() -> Result<Self> {
        Ok(Self {
            session_store: OnceLock::new(),
        })
    }

    pub fn set_session_store(&self, store: Arc<SessionStore>) {
        let _ = self.session_store.set(store);
    }

    fn request_headers(
        &self,
        url: &reqwest::Url,
        fallback_cookie: Option<&str>,
    ) -> (String, Option<String>) {
        if url.scheme() != "https" || url.host_str() != Some("libgen.li") {
            return (USER_AGENT.to_owned(), None);
        }
        if let Some(session) = self
            .session_store
            .get()
            .and_then(|store| store.get("libgen.li"))
            .filter(|session| session.host == "libgen.li" && session.has_valid_clearance())
        {
            return (session.user_agent.clone(), Some(session.cookie_header()));
        }
        (USER_AGENT.to_owned(), fallback_cookie.map(str::to_owned))
    }

    fn parse_size_to_bytes(size: &str) -> Option<i64> {
        let cleaned = size.trim().to_ascii_lowercase();
        if cleaned.is_empty() {
            return None;
        }

        let re = regex::Regex::new(r"(?i)^\s*(\d+(?:\.\d+)?)\s*([kmgt]?b)\s*$").ok()?;
        let caps = re.captures(&cleaned)?;
        let value = caps.get(1)?.as_str().parse::<f64>().ok()?;
        let unit = caps.get(2)?.as_str().to_ascii_lowercase();

        let multiplier = match unit.as_str() {
            "kb" => 1024.0,
            "mb" => 1024.0 * 1024.0,
            "gb" => 1024.0 * 1024.0 * 1024.0,
            "tb" => 1024.0 * 1024.0 * 1024.0 * 1024.0,
            _ => 1.0,
        };

        Some((value * multiplier).round() as i64)
    }

    fn normalize_href(href: &str) -> String {
        reqwest::Url::parse(LIBGEN_BASE_URL)
            .and_then(|base| base.join(href.trim()))
            .map(|url| url.to_string())
            .unwrap_or_default()
    }

    pub(crate) fn validate_md5(md5: &str) -> Result<()> {
        if md5.len() != 32 || !md5.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err(ShioriError::Validation("Invalid LibGen MD5".into()));
        }
        Ok(())
    }

    fn is_trusted_host(host: &str) -> bool {
        let host = host.to_ascii_lowercase();
        matches!(
            host.as_str(),
            "libgen.li"
                | "libgen.is"
                | "libgen.rs"
                | "libgen.la"
                | "libgen.bz"
                | "libgen.gl"
                | "libgen.gs"
                | "libgen.vg"
                | "libgen.lc"
                | "library.lol"
                | "download.library.lol"
                | "62.182.86.140"
                | "62.182.86.141"
        ) || matches!(host.as_str(), "booksdl.org" | "booksdl.lc")
            || host.ends_with(".booksdl.org")
            || host.ends_with(".booksdl.lc")
    }

    pub(crate) fn trusted_download_url(url: &reqwest::Url) -> bool {
        if !matches!(url.scheme(), "http" | "https")
            || !url.username().is_empty()
            || url.password().is_some()
            || !matches!(url.port_or_known_default(), Some(80 | 443))
            || !url.host_str().is_some_and(Self::is_trusted_host)
        {
            return false;
        }
        if url.scheme() == "https" {
            crate::is_safe_url(url.as_str())
        } else {
            // `crate::is_safe_url` requires HTTPS; normalize scheme on already
            // allowlisted plain-HTTP mirrors so IP/host SSRF guards still apply.
            let mut normalized = url.clone();
            let _ = normalized.set_scheme("https");
            let _ = normalized.set_port(None);
            crate::is_safe_url(normalized.as_str())
        }
    }

    async fn send_trusted_http_get<F>(
        parsed: &reqwest::Url,
        streaming: bool,
        configure: F,
    ) -> Result<reqwest::Response>
    where
        F: FnOnce(reqwest::RequestBuilder) -> reqwest::RequestBuilder,
    {
        let host = parsed
            .host_str()
            .ok_or_else(|| ShioriError::Other("Missing LibGen host".into()))?;
        let port = parsed.port_or_known_default().unwrap_or(80);
        let addrs: Vec<std::net::SocketAddr> = if let Ok(ip) = host.parse::<std::net::IpAddr>() {
            if !crate::is_public_ip(&ip) {
                return Err(ShioriError::Other(
                    "Blocked unsafe IP address in LibGen URL".into(),
                ));
            }
            vec![std::net::SocketAddr::new(ip, port)]
        } else {
            let resolved: Vec<std::net::SocketAddr> = tokio::net::lookup_host((host, port))
                .await
                .map_err(|e| ShioriError::Other(format!("DNS resolution failed for {host}: {e}")))?
                .collect();
            if resolved.is_empty() || resolved.iter().any(|a| !crate::is_public_ip(&a.ip())) {
                return Err(ShioriError::Other(
                    "Blocked non-public IP in LibGen DNS resolution".into(),
                ));
            }
            resolved
        };

        let mut builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .no_proxy()
            .connect_timeout(std::time::Duration::from_secs(15));
        if !streaming {
            builder = builder.timeout(std::time::Duration::from_secs(30));
        } else {
            builder = builder.read_timeout(std::time::Duration::from_secs(60));
        }
        if host.parse::<std::net::IpAddr>().is_err() {
            builder = builder.resolve_to_addrs(host, &addrs);
        }
        let client = builder
            .build()
            .map_err(|e| ShioriError::Other(format!("Failed to build LibGen HTTP client: {e}")))?;
        configure(client.get(parsed.as_str()))
            .send()
            .await
            .map_err(|e| ShioriError::Other(format!("LibGen HTTP request failed: {e}")))
    }

    fn download_links(base: &str, html: &str) -> Result<Vec<String>> {
        let base = reqwest::Url::parse(base)
            .map_err(|e| ShioriError::Other(format!("Invalid LibGen response URL: {e}")))?;
        let doc = Html::parse_document(html);
        let selector = Selector::parse("a[href]").unwrap();
        let mut links = Vec::new();
        for anchor in doc.select(&selector) {
            let href = anchor.value().attr("href").unwrap_or_default();
            let Ok(url) = base.join(href.trim()) else {
                continue;
            };
            let path = url.path().to_ascii_lowercase();
            let label = anchor
                .text()
                .collect::<String>()
                .trim()
                .to_ascii_lowercase();
            if Self::trusted_download_url(&url)
                && (path.ends_with("/get.php")
                    || path.starts_with("/main/")
                    || path.starts_with("/fiction/")
                    || path.starts_with("/file/")
                    || path.starts_with("/download/")
                    || path.ends_with(".epub")
                    || path.ends_with(".pdf")
                    || label == "get"
                    || label == "download")
                && !links.contains(&url.to_string())
            {
                links.push(url.to_string());
            }
        }
        if links.is_empty() {
            return Err(ShioriError::Other(
                "LibGen returned no trusted download candidates; verification may be required"
                    .into(),
            ));
        }
        Ok(links)
    }

    async fn fetch(
        &self,
        url: &str,
        referer: &str,
        cookie: Option<&str>,
    ) -> Result<reqwest::Response> {
        self.fetch_inner(url, referer, cookie, None, false).await
    }

    async fn fetch_stream(
        &self,
        url: &str,
        referer: &str,
        cookie: Option<&str>,
    ) -> Result<reqwest::Response> {
        self.fetch_inner(url, referer, cookie, None, true).await
    }

    pub(crate) async fn fetch_stream_range(
        &self,
        url: &str,
        referer: &str,
        cookie: Option<&str>,
        offset: u64,
    ) -> Result<reqwest::Response> {
        self.fetch_inner(url, referer, cookie, Some(offset), true)
            .await
    }

    async fn fetch_inner(
        &self,
        url: &str,
        referer: &str,
        cookie: Option<&str>,
        range_start: Option<u64>,
        streaming: bool,
    ) -> Result<reqwest::Response> {
        let mut parsed = reqwest::Url::parse(url)
            .map_err(|e| ShioriError::Validation(format!("Invalid LibGen URL: {e}")))?;
        let mut referer = referer.to_owned();
        for _ in 0..10 {
            if !Self::trusted_download_url(&parsed) {
                return Err(ShioriError::Validation(
                    "Untrusted LibGen download URL".into(),
                ));
            }
            let (user_agent, cookie) = self.request_headers(&parsed, cookie);
            // Rebuild headers on each pinned hop so the verified UA/cookie stay on their host.
            let configure = |request: reqwest::RequestBuilder| {
                let request = request
                    .header(reqwest::header::USER_AGENT, user_agent)
                    .header(reqwest::header::REFERER, &referer);
                let request = if let Some(offset) = range_start {
                    request
                        .header(reqwest::header::RANGE, format!("bytes={offset}-"))
                        .header(reqwest::header::ACCEPT_ENCODING, "identity")
                } else {
                    request
                };
                if let Some(cookie) = cookie {
                    request.header(reqwest::header::COOKIE, cookie)
                } else {
                    request
                }
            };
            let response = if parsed.scheme() == "http" {
                Self::send_trusted_http_get(&parsed, streaming, configure).await?
            } else if streaming {
                crate::guarded_request_stream_with(reqwest::Method::GET, parsed.as_str(), false, configure).await?
            } else {
                crate::guarded_request_with(reqwest::Method::GET, parsed.as_str(), false, configure).await?
            };
            if response.status().is_redirection() {
                let location = response
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|value| value.to_str().ok())
                    .ok_or_else(|| {
                        ShioriError::Other("LibGen redirect has no valid Location".into())
                    })?;
                let next = parsed
                    .join(location)
                    .map_err(|e| ShioriError::Other(format!("Invalid LibGen redirect: {e}")))?;
                referer = parsed.to_string();
                parsed = next;
                continue;
            }
            return Self::check_status(response);
        }
        Err(ShioriError::Other("Too many LibGen redirects".into()))
    }

    fn check_status(response: reqwest::Response) -> Result<reqwest::Response> {
        if !response.status().is_success() {
            return Err(ShioriError::Other(format!(
                "LibGen request failed (HTTP {}); verification may be required",
                response.status()
            )));
        }
        Ok(response)
    }

    async fn read_metadata(mut response: reqwest::Response) -> Result<String> {
        let mut body = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| ShioriError::Other(format!("LibGen metadata read failed: {e}")))?
        {
            if body.len() + chunk.len() > 2 * 1024 * 1024 {
                return Err(ShioriError::Other("LibGen metadata exceeds 2 MiB".into()));
            }
            body.extend_from_slice(&chunk);
        }
        Ok(String::from_utf8_lossy(&body).into_owned())
    }

    fn is_placeholder(html: &str) -> bool {
        html.to_ascii_lowercase().contains("<title>welcome to nginx!</title>")
    }

    fn check_catalog(html: &str) -> Result<()> {
        if Self::is_placeholder(html) {
            return Err(ShioriError::Other(
                "LibGen is serving a server setup page. Try another source or retry later.".into(),
            ));
        }
        Ok(())
    }

    pub(crate) async fn resolve_download(
        &self,
        md5: &str,
        cookie: Option<&str>,
    ) -> Result<reqwest::Response> {
        Self::validate_md5(md5)?;
        let detail = format!("{LIBGEN_BASE_URL}/ads.php?md5={md5}");
        // Follow links supplied by the catalog. The old unconditional library.lol
        // fallback masked catalog failures with unrelated TLS errors.
        let mut pending = std::collections::VecDeque::from([
            (detail, LIBGEN_BASE_URL.to_string(), 0),
        ]);
        let mut seen = std::collections::HashSet::new();
        let mut last_error = "No usable LibGen download candidate".to_string();
        while let Some((url, referer, depth)) = pending.pop_front() {
            if !seen.insert(url.clone()) {
                continue;
            }
            if seen.len() > 12 {
                break;
            }
            let response = match self.fetch_stream(&url, &referer, cookie).await {
                Ok(response) => response,
                Err(error) => {
                    last_error = error.to_string();
                    continue;
                }
            };
            let is_html = response
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|value| value.to_str().ok())
                .is_some_and(|value| {
                    value.contains("text/html") || value.contains("application/xhtml")
                });
            if !is_html {
                return Ok(response);
            }
            let base = response.url().to_string();
            let html = match tokio::time::timeout(
                std::time::Duration::from_secs(30),
                Self::read_metadata(response),
            ).await {
                Ok(Ok(html)) => html,
                Ok(Err(error)) => {
                    last_error = error.to_string();
                    continue;
                }
                Err(_) => {
                    last_error = "LibGen metadata read timed out".into();
                    continue;
                }
            };
            if let Err(error) = Self::check_catalog(&html) {
                if depth == 0 {
                    return Err(error);
                }
                last_error = error.to_string();
                continue;
            }
            match Self::download_links(&base, &html) {
                Ok(links) if depth < 3 => {
                    for link in links.into_iter().rev() {
                        pending.push_front((link, base.clone(), depth + 1));
                    }
                }
                _ => last_error = "LibGen returned HTML instead of a book; complete source verification and retry".into(),
            }
        }
        Err(ShioriError::Other(format!(
            "LibGen download resolution failed: {last_error}"
        )))
    }

    fn extract_mirror_links(cell_html: &Html, link_selector: &Selector) -> Vec<String> {
        cell_html
            .select(link_selector)
            .filter_map(|a| a.value().attr("href"))
            .map(Self::normalize_href)
            .collect()
    }

    fn map_result_row(
        row: scraper::element_ref::ElementRef<'_>,
        cell_selector: &Selector,
        link_selector: &Selector,
    ) -> Option<SearchResult> {
        let cells = row.select(cell_selector).collect::<Vec<_>>();
        if cells.len() < 9 {
            return None;
        }

        let title = cells
            .first()
            .and_then(|c| {
                if let Ok(a_sel) = Selector::parse("a") {
                    c.select(&a_sel)
                        .next()
                        .map(|a| a.text().collect::<String>().trim().to_string())
                } else {
                    None
                }
            })
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| {
                cells
                    .first()
                    .and_then(|c| {
                        c.text()
                            .find(|t| !t.trim().is_empty())
                            .map(|t| t.trim().to_string())
                    })
                    .unwrap_or_default()
            });

        if title.is_empty() {
            return None;
        }

        let author = cells
            .get(1)
            .map(|c| c.text().collect::<String>().trim().to_string())
            .filter(|v| !v.is_empty());
        let publisher = cells
            .get(2)
            .map(|c| c.text().collect::<String>().trim().to_string())
            .filter(|v| !v.is_empty());
        let year = cells
            .get(3)
            .map(|c| c.text().collect::<String>().trim().to_string())
            .filter(|v| !v.is_empty());
        let language = cells
            .get(4)
            .map(|c| c.text().collect::<String>().trim().to_string())
            .filter(|v| !v.is_empty());
        let extension = cells
            .get(7)
            .map(|c| c.text().collect::<String>().trim().to_string())
            .filter(|v| !v.is_empty());
        let size = cells
            .get(6)
            .map(|c| c.text().collect::<String>().trim().to_string())
            .filter(|v| !v.is_empty());

        let mirror_cell = cells.get(8)?;
        let mirror_html = Html::parse_fragment(&mirror_cell.html());
        let mirror_links = Self::extract_mirror_links(&mirror_html, link_selector);
        if mirror_links.is_empty() {
            return None;
        }

        let detail_id = mirror_links
            .iter()
            .find_map(|url| extract_md5_from_url(url))
            .unwrap_or_else(|| format!("libgen-{}", uuid::Uuid::new_v4()));

        let mut extra = HashMap::new();
        extra.insert("title".to_string(), title.clone());
        if let Some(v) = author.clone() {
            extra.insert("author".to_string(), v);
        }
        if let Some(v) = publisher.clone() {
            extra.insert("publisher".to_string(), v);
        }
        if let Some(v) = year.clone() {
            extra.insert("year".to_string(), v);
        }
        if let Some(v) = language.clone() {
            extra.insert("language".to_string(), v);
        }
        if let Some(v) = extension.clone() {
            extra.insert("format".to_string(), v.to_ascii_uppercase());
        }
        if let Some(v) = size.clone() {
            extra.insert("file_size".to_string(), v.clone());
            if let Some(bytes) = Self::parse_size_to_bytes(&v) {
                extra.insert("file_size_bytes".to_string(), bytes.to_string());
            }
        }
        if let Some(primary) = mirror_links.first() {
            extra.insert("url".to_string(), primary.clone());
            extra.insert("detail_url".to_string(), primary.clone());
        }

        for (idx, link) in mirror_links.iter().enumerate() {
            extra.insert(format!("mirror_{}", idx + 1), link.clone());
        }

        let mut libgen_id = None;
        let mut cover_type = "covers";
        if let Some(first_cell) = cells.first() {
            if let Ok(span_selector) = Selector::parse("span") {
                for span in first_cell.select(&span_selector) {
                    let text = span.text().collect::<String>().trim().to_string();
                    if text.starts_with("l ") {
                        if let Ok(id) = text[2..].trim().parse::<u32>() {
                            libgen_id = Some(id);
                            cover_type = "covers";
                            break;
                        }
                    } else if text.starts_with("f ") {
                        if let Ok(id) = text[2..].trim().parse::<u32>() {
                            libgen_id = Some(id);
                            cover_type = "fictioncovers";
                            break;
                        }
                    }
                }
            }
        }

        let cover_url = libgen_id.map(|id| {
            format!(
                "{}/{}/{}/{}.jpg",
                LIBGEN_BASE_URL,
                cover_type,
                (id / 1000) * 1000,
                detail_id
            )
        });

        let description = [author, publisher, year, language]
            .into_iter()
            .flatten()
            .collect::<Vec<_>>()
            .join(" • ");

        Some(SearchResult {
            id: detail_id,
            title,
            cover_url,
            description: if description.is_empty() {
                None
            } else {
                Some(description)
            },
            source_id: "libgen".to_string(),
            extra,
        })
    }

    async fn search_internal(&self, query: &str, page: u32, limit: u32) -> Result<SearchResponse> {
        let safe_page = page.max(1);
        let safe_limit = limit.max(1).min(MAX_LIMIT);

        let url = format!(
            "{}/index.php?req={}&columns%5B%5D=def&objects%5B%5D=f&topics%5B%5D=l&res={}&page={}",
            LIBGEN_BASE_URL,
            urlencoding::encode(query),
            safe_limit,
            safe_page
        );

        let html = Self::read_metadata(self.fetch(&url, LIBGEN_BASE_URL, None).await?).await?;

        Self::check_catalog(&html)?;
        let doc = Html::parse_document(&html);
        let row_selector = Selector::parse("#tablelibgen tbody tr").map_err(|e| {
            ShioriError::Other(format!("Libgen row selector parse failed: {:?}", e))
        })?;
        let cell_selector = Selector::parse("td").map_err(|e| {
            ShioriError::Other(format!("Libgen cell selector parse failed: {:?}", e))
        })?;
        let link_selector = Selector::parse("a[href]").map_err(|e| {
            ShioriError::Other(format!("Libgen link selector parse failed: {:?}", e))
        })?;

        let mut items = Vec::new();
        for row in doc.select(&row_selector) {
            if let Some(mapped) = Self::map_result_row(row, &cell_selector, &link_selector) {
                items.push(mapped);
            }
            if items.len() >= safe_limit as usize {
                break;
            }
        }

        Ok(SearchResponse {
            items,
            total: None,
            offset: Some((safe_page - 1) * safe_limit),
            limit: Some(safe_limit),
            diagnostics: None,
        })
    }
}

#[async_trait::async_trait]
impl Source for LibgenSource {
    fn as_any(&self) -> &dyn std::any::Any {
        self
    }

    fn meta(&self) -> SourceMeta {
        SourceMeta {
            id: "libgen".to_string(),
            name: "LibGen".to_string(),
            base_url: LIBGEN_BASE_URL.to_string(),
            version: "1.0.0".to_string(),
            content_type: ContentType::Book,
            supports_search: true,
            supports_download: true,
            requires_api_key: false,
            nsfw: false,
        }
    }

    async fn search(&self, query: &str, page: u32) -> Result<Vec<SearchResult>> {
        Ok(self.search_internal(query, page, 20).await?.items)
    }

    async fn search_with_meta(&self, query: &str, page: u32, limit: u32) -> Result<SearchResponse> {
        self.search_internal(query, page, limit).await
    }

    async fn get_chapters(&self, content_id: &str) -> Result<Vec<Chapter>> {
        Ok(vec![Chapter {
            id: content_id.to_string(),
            title: "Download Links".to_string(),
            number: 1.0,
            volume: None,
            uploaded_at: None,
            source_id: "libgen".to_string(),
            content_id: content_id.to_string(),
        }])
    }

    async fn get_pages(&self, chapter_id: &str) -> Result<Vec<Page>> {
        Self::validate_md5(chapter_id)?;
        let detail_url = format!("{}/ads.php?md5={}", LIBGEN_BASE_URL, chapter_id);
        let response = self.fetch(&detail_url, LIBGEN_BASE_URL, None).await?;
        let base = response.url().to_string();
        let html = Self::read_metadata(response).await?;

        let doc = Html::parse_document(&html);
        let link_selector = Selector::parse("a[href]").map_err(|e| {
            ShioriError::Other(format!("Libgen detail link selector parse failed: {:?}", e))
        })?;

        let mut links: HashMap<String, String> = HashMap::new();
        for url in Self::download_links(&base, &html)? {
            links.insert(url, "direct".into());
        }
        for a in doc.select(&link_selector) {
            if let Some(href) = a.value().attr("href") {
                let normalized = Self::normalize_href(href);
                let lower = normalized.to_ascii_lowercase();

                if lower.starts_with("magnet:") {
                    links.insert(normalized, "magnet".to_string());
                    continue;
                }

                if lower.contains(".torrent") || lower.contains("/torrent") {
                    links.insert(normalized, "torrent".to_string());
                    continue;
                }
            }
        }

        let mut cover_url = None;
        let img_selector = Selector::parse("img[src]").map_err(|e| {
            ShioriError::Other(format!("Libgen cover img selector parse failed: {:?}", e))
        })?;
        for img in doc.select(&img_selector) {
            if let Some(src) = img.value().attr("src") {
                if src.contains("/covers/") {
                    cover_url = Some(Self::normalize_href(src));
                    break;
                }
            }
        }

        if links.is_empty() {
            return Err(ShioriError::Other(
                "No download links found for this LibGen entry".to_string(),
            ));
        }

        let mut pages = Vec::new();
        let mut candidates = Vec::new();

        for link in links.keys() {
            candidates.push(link.clone());
        }
        candidates.sort();
        candidates.dedup();

        let mut index = 0;

        // Add cover first if available
        if let Some(url) = cover_url {
            pages.push(Page {
                index,
                url: format!("cover|{}", url),
            });
            index += 1;
        }

        for link in candidates {
            let lower = link.to_ascii_lowercase();
            let prefixed = if lower.starts_with("magnet:") {
                format!("magnet|{}", link)
            } else if lower.contains(".torrent") || lower.contains("/torrent") {
                format!("torrent|{}", link)
            } else {
                format!("direct|{}", link)
            };

            pages.push(Page {
                index,
                url: prefixed,
            });
            index += 1;
        }

        Ok(pages)
    }

    async fn health_check(&self) -> Result<crate::sources::SourceHealth> {
        let probe_url = format!("{}/", LIBGEN_BASE_URL);
        match crate::guarded_request_with(reqwest::Method::GET, &probe_url, true, |req| {
            req.header(reqwest::header::USER_AGENT, USER_AGENT)
        })
        .await
        {
            Ok(resp) => {
                let status = resp.status();
                let body = resp.text().await.unwrap_or_default();
                if let Some(err) = crate::sources::challenge::detect_challenge(status, &body) {
                    return Ok(crate::sources::health_from_error(&ShioriError::Source(err)));
                }
                Ok(if status.is_success() && !Self::is_placeholder(&body) {
                    crate::sources::SourceHealth::Available
                } else {
                    crate::sources::SourceHealth::Unavailable
                })
            }
            Err(e) => Ok(crate::sources::health_from_error(&e)),
        }
    }
}

#[cfg(test)]
#[path = "libgen_download_tests.rs"]
mod download_tests;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extract_md5_from_query_param() {
        assert_eq!(
            extract_md5_from_url("https://libgen.li/ads.php?md5=1c135c86623d4e6e2af8d7fa0d44d3c4"),
            Some("1c135c86623d4e6e2af8d7fa0d44d3c4".to_string())
        );
    }

    #[test]
    fn extract_md5_from_get_php() {
        assert_eq!(
            extract_md5_from_url("https://libgen.li/get.php?md5=5369befdffea0a854262e22c9d616dde&key=BZUS555TSDVXZI7E"),
            Some("5369befdffea0a854262e22c9d616dde".to_string())
        );
    }

    #[test]
    fn extract_md5_from_main_path() {
        // Direct file mirror without any query params
        assert_eq!(
            extract_md5_from_url("http://62.182.86.140/main/89000/ebdc52b16339ea134fbc27279d1a0d0f/The_History_of_the_Hobbit.azw3"),
            Some("ebdc52b16339ea134fbc27279d1a0d0f".to_string())
        );
        // /main/ path with a query string appended
        assert_eq!(
            extract_md5_from_url("http://62.182.86.140/main/89000/ebdc52b16339ea134fbc27279d1a0d0f/book.mobi?download=1"),
            Some("ebdc52b16339ea134fbc27279d1a0d0f".to_string())
        );
    }

    #[test]
    fn extract_md5_uppercase_hex() {
        assert_eq!(
            extract_md5_from_url("https://libgen.li/get.php?md5=1C135C86623D4E6E2AF8D7FA0D44D3C4"),
            Some("1c135c86623d4e6e2af8d7fa0d44d3c4".to_string())
        );
    }

    #[test]
    fn extract_md5_returns_none_without_md5() {
        assert_eq!(
            extract_md5_from_url("https://randombook.org/book/12345"),
            None
        );
        assert_eq!(
            extract_md5_from_url("https://libgen.li/ads.php?id=42"),
            None
        );
        assert_eq!(
            extract_md5_from_url("https://libgen.li/main/89000/nothex/book.pdf"),
            None
        );
        assert_eq!(extract_md5_from_url(""), None);
    }

    #[test]
    fn extract_md5_rejects_short_or_long_hex() {
        // 31 hex chars — too short
        assert_eq!(
            extract_md5_from_url("https://libgen.li/ads.php?md5=1c135c86623d4e6e2af8d7fa0d44d3c"),
            None
        );
        // 33 hex chars — too long
        assert_eq!(
            extract_md5_from_url("https://libgen.li/ads.php?md5=1c135c86623d4e6e2af8d7fa0d44d3c4a"),
            None
        );
    }

    #[test]
    fn normalize_href_forms() {
        assert_eq!(
            LibgenSource::normalize_href("/ads.php?md5=abc"),
            "https://libgen.li/ads.php?md5=abc"
        );
        assert_eq!(
            LibgenSource::normalize_href("ads.php?md5=abc"),
            "https://libgen.li/ads.php?md5=abc"
        );
        assert_eq!(
            LibgenSource::normalize_href("http://62.182.86.140/main/1/abc/book.pdf"),
            "http://62.182.86.140/main/1/abc/book.pdf"
        );
    }

    #[test]
    fn parse_size_to_bytes_units() {
        assert_eq!(LibgenSource::parse_size_to_bytes("1.5 MB"), Some(1572864));
        assert_eq!(LibgenSource::parse_size_to_bytes("512 KB"), Some(524288));
        assert_eq!(LibgenSource::parse_size_to_bytes("2 GB"), Some(2147483648));
        assert_eq!(LibgenSource::parse_size_to_bytes(""), None);
        assert_eq!(LibgenSource::parse_size_to_bytes("n/a"), None);
    }

    #[test]
    fn trusted_download_url_allows_public_http_mirrors_and_blocks_private_ips() {
        let public_mirror = reqwest::Url::parse("http://62.182.86.140/main/1/abc/book.pdf").unwrap();
        assert!(LibgenSource::trusted_download_url(&public_mirror));
        let loopback = reqwest::Url::parse("http://127.0.0.1/main/1/abc/book.pdf").unwrap();
        assert!(!LibgenSource::trusted_download_url(&loopback));
        let evil = reqwest::Url::parse("http://evil.com/main/1/abc/book.pdf").unwrap();
        assert!(!LibgenSource::trusted_download_url(&evil));
    }
}
