//! Weebrook.com source plugin for Shiori.
//!
//! freeonlinek.top/manhwa/ and freeonlinek.top/manhwa18/ are iframe wrappers
//! around weebrook.com, which is a standard Madara-theme WordPress manga site.
//!
//! Two `Source` implementations are exposed:
//!  - `WeebrookManhwaSource`  – SFW manhwa (id: "weebrook")
//!  - `WeebrookManhwa18Source` – NSFW manhwa18 (id: "weebrook18")
//!
//! Both share the same parsing engine via `WeebrookEngine`.

use scraper::{Html, Selector};
use std::collections::HashMap;
use std::time::Duration;

use crate::error::{Result, ShioriError};
use crate::sources::{
    safe_redirect_policy, Chapter, ContentType, Page, SearchResponse, SearchResult, Source,
    SourceError, SourceHealth, SourceMeta,
};

// ─── Constants ─────────────────────────────────────────────────────────────────

const BASE_URL: &str = "https://weebrook.com";
/// The Madara post-type slug used in URLs and search queries.
const TOON_PATH: &str = "toon";

fn response_error(status: u16, body: &str) -> Option<SourceError> {
    match status {
        525 | 526 => Some(SourceError::Network),
        429 => Some(SourceError::RateLimited),
        404 => Some(SourceError::NotFound),
        _ if body.contains("cf-browser-verification")
            || body.contains("Just a moment...")
            || body.contains("Checking your browser") =>
        {
            Some(SourceError::CloudflareChallenge)
        }
        403 => Some(SourceError::AccessDenied),
        200..=299 => None,
        _ => Some(SourceError::Network),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_http_fixtures_without_masking_origin_failures() {
        for (status, body, expected) in [
            (525, "", Some(SourceError::Network)),
            (526, "Just a moment...", Some(SourceError::Network)),
            (
                403,
                "Just a moment...",
                Some(SourceError::CloudflareChallenge),
            ),
            (403, "Forbidden", Some(SourceError::AccessDenied)),
            (429, "Just a moment...", Some(SourceError::RateLimited)),
            (404, "Not found", Some(SourceError::NotFound)),
            (200, "<html>toon</html>", None),
        ] {
            assert_eq!(response_error(status, body), expected, "HTTP {status}");
        }
    }

    #[test]
    fn validate_weebrook_url_blocks_ssrf_and_foreign_hosts() {
        assert!(WeebrookEngine::validate_weebrook_url("https://weebrook.com/toon/solo").is_ok());
        assert!(WeebrookEngine::validate_weebrook_url("https://www.weebrook.com/toon/solo").is_ok());
        assert!(WeebrookEngine::validate_weebrook_url("https://evil.com/toon/solo").is_err());
        assert!(WeebrookEngine::validate_weebrook_url("https://127.0.0.1/toon/solo").is_err());
        assert!(WeebrookEngine::validate_weebrook_url("http://weebrook.com/toon/solo").is_err());
    }
}

/// Rotate browser-like User-Agents to avoid simple fingerprint blocks.
const USER_AGENTS: &[&str] = &[
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
];

// ─── CSS Selectors (Madara theme) ──────────────────────────────────────────────

/// Listing & search result cards
const SEL_ITEM: &str = "div.page-item-detail, div.c-tabs-item__content";
const SEL_TITLE_LINK: &str = ".post-title a, h3 a, h4 a";
const SEL_COVER_IMG: &str = "img";

/// Chapter list on manga detail page
const SEL_CHAPTER_LI: &str = "li.wp-manga-chapter";
const SEL_CHAPTER_LINK: &str = "a";
const SEL_CHAPTER_DATE: &str = ".chapter-release-date i, .chapter-release-date a";

/// manga-page data-id attribute (for AJAX chapter loading)
const SEL_MANGA_DATA_ID: &str =
    "div#manga-chapters-holder[data-id], div.manga-chapters-holder[data-id]";

/// Reader page images
const SEL_PAGE_IMG: &str = "div.page-break img, .reading-content img, .text-left img";

// ─── Shared Engine ─────────────────────────────────────────────────────────────

/// Core scraping engine shared between the SFW and NSFW source instances.
struct WeebrookEngine {
    client: reqwest::Client,
    /// Category slug used to filter browse/search results.
    /// - `"manhwa"` for the SFW source
    /// - `"manhwa18"` for the NSFW source
    category: &'static str,
}

impl WeebrookEngine {
    fn new(category: &'static str) -> Result<Self> {
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENTS[0])
            .timeout(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(10))
            .redirect(safe_redirect_policy())
            .cookie_store(true)
            .build()
            .map_err(|e| ShioriError::Other(format!("Failed to build Weebrook client: {}", e)))?;

        Ok(Self { client, category })
    }

    // ── HTTP helpers ──────────────────────────────────────────────────────────

    fn browser_headers(referer: Option<&str>) -> reqwest::header::HeaderMap {
        let mut h = reqwest::header::HeaderMap::new();
        h.insert(
            reqwest::header::ACCEPT,
            reqwest::header::HeaderValue::from_static(
                "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
            ),
        );
        h.insert(
            reqwest::header::ACCEPT_LANGUAGE,
            reqwest::header::HeaderValue::from_static("en-US,en;q=0.9"),
        );
        h.insert(
            "upgrade-insecure-requests",
            reqwest::header::HeaderValue::from_static("1"),
        );
        if let Some(ref_url) = referer {
            if let Ok(v) = reqwest::header::HeaderValue::from_str(ref_url) {
                h.insert(reqwest::header::REFERER, v);
            }
        }
        h
    }

    fn validate_weebrook_url(url: &str) -> Result<()> {
        crate::validate_fetch_url(url)?;
        let parsed = reqwest::Url::parse(url)
            .map_err(|e| ShioriError::Validation(format!("Invalid Weebrook URL: {e}")))?;
        let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
        if !matches!(host.as_str(), "weebrook.com" | "www.weebrook.com") {
            return Err(ShioriError::Validation(format!(
                "Blocked URL outside weebrook.com: {}",
                host
            )));
        }
        Ok(())
    }

    async fn fetch(&self, url: &str) -> Result<String> {
        // SSRF guard: never fetch unvalidated or off-domain URLs.
        Self::validate_weebrook_url(url)?;
        let headers = Self::browser_headers(Some(BASE_URL));
        let resp = self
            .client
            .get(url)
            .headers(headers)
            .send()
            .await
            .map_err(|e| {
                eprintln!("Weebrook request failed for {url}: {e}");
                ShioriError::Source(SourceError::Network)
            })?;

        Self::read_response(resp).await
    }

    async fn read_response(resp: reqwest::Response) -> Result<String> {
        let status = resp.status().as_u16();
        let url = resp.url().clone();
        if matches!(status, 525 | 526) {
            eprintln!("Weebrook HTTP {status} from {url}: origin TLS failure");
            return Err(ShioriError::Source(SourceError::Network));
        }
        let text = resp.text().await.map_err(|e| {
            eprintln!("Weebrook HTTP {status} from {url}: {e}");
            ShioriError::Source(SourceError::Network)
        })?;
        if let Some(error) = response_error(status, &text) {
            eprintln!("Weebrook HTTP {status} from {url}: {error}");
            return Err(ShioriError::Source(error));
        }
        Ok(text)
    }

    // ── URL helpers ───────────────────────────────────────────────────────────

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

    fn slug_from_url(url: &str) -> String {
        url.trim_end_matches('/')
            .split('/')
            .filter(|s| !s.is_empty())
            .last()
            .unwrap_or("")
            .to_string()
    }

    // ── Chapter-number extractor ──────────────────────────────────────────────

    fn chapter_number(text: &str) -> f32 {
        let lower = text.to_lowercase();
        for pat in &["chapter ", "ch.", "ch ", "ep.", "ep ", "episode "] {
            if let Some(idx) = lower.find(pat) {
                let after = text[idx + pat.len()..].trim();
                if let Some(n) = Self::parse_f32(after) {
                    return n;
                }
            }
        }
        Self::parse_f32(text).unwrap_or(0.0)
    }

    fn parse_f32(s: &str) -> Option<f32> {
        let mut buf = String::new();
        let mut dot = false;
        for c in s.chars() {
            if c.is_ascii_digit() {
                buf.push(c);
            } else if c == '.' && !dot {
                buf.push(c);
                dot = true;
            } else if !buf.is_empty() {
                break;
            }
        }
        if buf.is_empty() || buf == "." {
            None
        } else {
            buf.parse().ok()
        }
    }

    // ── HTML parsing ──────────────────────────────────────────────────────────

    /// Parse manga cards from a Madara listing page.
    fn parse_cards(&self, html: &str, source_id: &str) -> Vec<SearchResult> {
        let doc = Html::parse_document(html);
        let item_sel = match Selector::parse(SEL_ITEM) {
            Ok(s) => s,
            Err(_) => return vec![],
        };
        let title_sel = Selector::parse(SEL_TITLE_LINK).unwrap();
        let img_sel = Selector::parse(SEL_COVER_IMG).unwrap();

        let mut results = Vec::new();
        let mut seen = std::collections::HashSet::new();

        for item in doc.select(&item_sel) {
            let title_el = match item.select(&title_sel).next() {
                Some(el) => el,
                None => continue,
            };

            let href = match title_el.value().attr("href") {
                Some(h) => Self::absolute_url(h),
                None => continue,
            };

            let id = Self::slug_from_url(&href);
            if id.is_empty() || seen.contains(&id) {
                continue;
            }
            seen.insert(id.clone());

            let title = title_el.text().collect::<String>().trim().to_string();
            if title.is_empty() {
                continue;
            }

            let cover_url = item
                .select(&img_sel)
                .next()
                .and_then(|img| {
                    img.value()
                        .attr("data-src")
                        .or_else(|| img.value().attr("src"))
                        .or_else(|| img.value().attr("data-lazy-src"))
                })
                .filter(|s| !s.contains("data:image"))
                .map(|s| Self::absolute_url(s));

            results.push(SearchResult {
                id: id.clone(),
                title,
                cover_url,
                description: None,
                source_id: source_id.to_string(),
                extra: HashMap::from([("url".to_string(), href)]),
            });
        }

        results
    }

    // ── Source operations ─────────────────────────────────────────────────────

    /// Search for manga by title. Uses Madara's built-in WordPress search.
    async fn search(&self, query: &str, page: u32, source_id: &str) -> Result<Vec<SearchResult>> {
        let page_segment = if page > 1 {
            format!("page/{}/", page)
        } else {
            String::new()
        };

        let url = format!(
            "{}/{}?s={}&post_type=wp-manga",
            BASE_URL,
            page_segment,
            urlencoding::encode(query)
        );

        let html = self.fetch(&url).await?;

        // Check if this is an empty search result page
        if html.contains("No Results Found") || html.contains("nothing found") {
            return Ok(vec![]);
        }

        Ok(self.parse_cards(&html, source_id))
    }

    /// Browse by mode (latest, popular, new).
    async fn browse(
        &self,
        mode: &str,
        page: u32,
        _limit: u32,
        _genres: Option<Vec<String>>,
        _types: Option<Vec<String>>,
        source_id: &str,
    ) -> Result<Vec<SearchResult>> {
        let order_param = match mode {
            "latest" | "Updated" => "m_orderby=latest",
            "popular" | "trending" => "m_orderby=views",
            "top-rated" | "rating" => "m_orderby=rating",
            "new" | "recent" | "Added" | "Newest" => "m_orderby=new-manga",
            "alphabetic" | "az" => "m_orderby=alphabet",
            "Random" | "random" => "m_orderby=random",
            _ => "m_orderby=latest",
        };

        let page_segment = if page > 1 {
            format!("page/{}/", page)
        } else {
            String::new()
        };

        // Filter by category: manhwa or manhwa18
        let mut genre_params = String::new();
        let mut genre_idx = 0;

        genre_params.push_str(&format!("&genre[{}]={}", genre_idx, self.category));
        genre_idx += 1;

        if let Some(genres) = _genres {
            for genre in genres {
                let slug = genre.to_lowercase().replace(" ", "-");
                genre_params.push_str(&format!("&genre[{}]={}", genre_idx, slug));
                genre_idx += 1;
            }
        }

        if let Some(types) = _types {
            for t in types {
                let slug = t.to_lowercase().replace(" ", "-");
                genre_params.push_str(&format!("&genre[{}]={}", genre_idx, slug));
                genre_idx += 1;
            }
        }

        let url = format!(
            "{}/{}/{}?{}{}",
            BASE_URL, TOON_PATH, page_segment, order_param, genre_params
        );

        let html = self.fetch(&url).await?;

        Ok(self.parse_cards(&html, source_id))
    }

    /// Fetch chapters for a manga.  `content_id` is either the slug or a full URL.
    async fn get_chapters(&self, content_id: &str, source_id: &str) -> Result<Vec<Chapter>> {
        let manga_url = if content_id.starts_with("http") {
            content_id.to_string()
        } else {
            format!("{}/{}/{}/", BASE_URL, TOON_PATH, content_id)
        };

        let html = self.fetch(&manga_url).await?;

        // Try the modern AJAX endpoint that Madara uses to lazy-load chapters
        let chapter_html = self
            .try_ajax_chapters(&html, &manga_url)
            .await?
            .unwrap_or(html.clone());

        let doc = Html::parse_document(&chapter_html);
        let ch_sel = Selector::parse(SEL_CHAPTER_LI)
            .map_err(|e| ShioriError::Other(format!("Selector error: {:?}", e)))?;
        let link_sel = Selector::parse(SEL_CHAPTER_LINK)
            .map_err(|e| ShioriError::Other(format!("Selector error: {:?}", e)))?;
        let date_sel = Selector::parse(SEL_CHAPTER_DATE).ok();

        let mut chapters = Vec::new();

        for li in doc.select(&ch_sel) {
            let link = match li.select(&link_sel).next() {
                Some(a) => a,
                None => continue,
            };

            let href = match link.value().attr("href") {
                Some(h) => Self::absolute_url(h),
                None => continue,
            };

            let raw_title = link.text().collect::<String>().trim().to_string();
            let number = Self::chapter_number(&raw_title);
            let title = if raw_title.is_empty() {
                format!("Chapter {}", number)
            } else {
                raw_title.clone()
            };

            let uploaded_at = date_sel.as_ref().and_then(|ds| {
                li.select(ds)
                    .next()
                    .map(|el| el.text().collect::<String>().trim().to_string())
            });

            chapters.push(Chapter {
                id: href.clone(),
                title,
                number,
                volume: None,
                uploaded_at,
                source_id: source_id.to_string(),
                content_id: content_id.to_string(),
            });
        }

        // Reverse to chronological order if newest-first
        if chapters.len() > 1 {
            let first = chapters.first().map(|c| c.number).unwrap_or(0.0);
            let last = chapters.last().map(|c| c.number).unwrap_or(0.0);
            if first > last {
                chapters.reverse();
            }
        }

        Ok(chapters)
    }

    /// Try to load the chapter list via Madara's AJAX endpoint.
    /// Returns `Some(html)` if successful, `None` if the chapters are already in the page.
    async fn try_ajax_chapters(&self, page_html: &str, manga_url: &str) -> Result<Option<String>> {
        // Extract the manga data-id BEFORE any .await so the non-Send `Html`
        // doc is fully dropped before we cross the async boundary.
        let manga_id: Option<String> = {
            let doc = Html::parse_document(page_html);
            Selector::parse(SEL_MANGA_DATA_ID).ok().and_then(|s| {
                doc.select(&s)
                    .next()
                    .and_then(|el| el.value().attr("data-id"))
                    .map(String::from)
            })
        }; // `doc` is dropped here

        // 1. Try the per-manga /ajax/chapters/ endpoint (newer Madara)
        let ajax_url = format!("{}/ajax/chapters/", manga_url.trim_end_matches('/'));
        Self::validate_weebrook_url(&ajax_url)?;
        let ajax_resp = self
            .client
            .post(&ajax_url)
            .header("X-Requested-With", "XMLHttpRequest")
            .header(reqwest::header::REFERER, manga_url)
            .header(
                reqwest::header::ACCEPT,
                "application/json, text/javascript, */*; q=0.01",
            )
            .send()
            .await;

        let response = ajax_resp.map_err(|e| {
            eprintln!("Weebrook request failed for {ajax_url}: {e}");
            ShioriError::Source(SourceError::Network)
        })?;
        match Self::read_response(response).await {
            Ok(html) if html.contains("wp-manga-chapter") => return Ok(Some(html)),
            Ok(_) | Err(ShioriError::Source(SourceError::NotFound)) => {}
            Err(error) => return Err(error),
        }

        // 2. Try the global admin-ajax.php endpoint (older Madara)
        if let Some(ref mid) = manga_id {
            let admin_ajax = format!("{}/wp-admin/admin-ajax.php", BASE_URL);
            Self::validate_weebrook_url(&admin_ajax)?;
            let form = [("action", "manga_get_chapters"), ("manga", mid.as_str())];

            let r = self
                .client
                .post(&admin_ajax)
                .header("X-Requested-With", "XMLHttpRequest")
                .header(reqwest::header::REFERER, manga_url)
                .form(&form)
                .send()
                .await;

            let response = r.map_err(|e| {
                eprintln!("Weebrook request failed for {admin_ajax}: {e}");
                ShioriError::Source(SourceError::Network)
            })?;
            match Self::read_response(response).await {
                Ok(html) if html.contains("wp-manga-chapter") => return Ok(Some(html)),
                Ok(_) | Err(ShioriError::Source(SourceError::NotFound)) => {}
                Err(error) => return Err(error),
            }
        }

        Ok(None)
    }

    /// Fetch all reader images for a chapter.  `chapter_id` is a full URL.
    async fn get_pages(&self, chapter_id: &str) -> Result<Vec<Page>> {
        // Madara's list-mode URL renders all pages inline (no pagination required)
        let chapter_url = if chapter_id.starts_with("http") {
            if chapter_id.contains('?') {
                format!("{}&style=list", chapter_id)
            } else {
                format!("{}?style=list", chapter_id.trim_end_matches('/'))
            }
        } else {
            Self::absolute_url(chapter_id)
        };

        let html = self.fetch(&chapter_url).await?;

        let doc = Html::parse_document(&html);
        let img_sel = Selector::parse(SEL_PAGE_IMG)
            .map_err(|e| ShioriError::Other(format!("Selector error: {:?}", e)))?;

        let mut pages = Vec::new();
        let mut seen = std::collections::HashSet::new();

        for img in doc.select(&img_sel) {
            let url_str = img
                .value()
                .attr("data-src")
                .or_else(|| img.value().attr("src"))
                .or_else(|| img.value().attr("data-lazy-src"))
                .filter(|s| !s.contains("data:image") && !s.is_empty())
                .map(|s| s.trim().to_string());

            if let Some(mut u) = url_str {
                // Strip WordPress thumbnail dimensions like "-175x238" from the end of the filename
                lazy_static::lazy_static! {
                    static ref RE_WP_THUMB: regex::Regex = regex::Regex::new(r"-\d+x\d+(\.(?:jpg|jpeg|png|webp|gif)(?:\?|$))").unwrap();
                }
                u = RE_WP_THUMB.replace(&u, "${1}").to_string();

                let abs = Self::absolute_url(&u);
                if seen.insert(abs.clone()) {
                    pages.push(abs);
                }
            }
        }

        if pages.is_empty() {
            return Err(ShioriError::Other(
                "Weebrook: no page images found. The chapter URL may be incorrect.".to_string(),
            ));
        }

        Ok(pages
            .into_iter()
            .enumerate()
            .map(|(i, url)| Page {
                index: i as u32,
                url,
            })
            .collect())
    }
}

// ─── WeebrookManhwaSource (SFW) ────────────────────────────────────────────────

/// Source for freeonlinek.top/manhwa/ → weebrook.com (SFW manhwa).
pub struct WeebrookManhwaSource {
    engine: WeebrookEngine,
}

impl WeebrookManhwaSource {
    pub fn new() -> Result<Self> {
        Ok(Self {
            engine: WeebrookEngine::new("manhwa")?,
        })
    }
}

#[async_trait::async_trait]
impl Source for WeebrookManhwaSource {
    async fn health_check(&self) -> Result<SourceHealth> {
        Ok(match self.engine.fetch(BASE_URL).await {
            Ok(_) => SourceHealth::Available,
            Err(ShioriError::Source(SourceError::CloudflareChallenge)) => SourceHealth::Blocked,
            Err(ShioriError::Source(SourceError::RateLimited)) => SourceHealth::RateLimited,
            Err(_) => SourceHealth::Unavailable,
        })
    }

    fn as_any(&self) -> &dyn std::any::Any {
        self
    }

    fn meta(&self) -> SourceMeta {
        SourceMeta {
            id: "weebrook".to_string(),
            name: "Weebrook (Manhwa)".to_string(),
            base_url: format!("{}/{}", BASE_URL, TOON_PATH),
            version: "1.0.0".to_string(),
            content_type: ContentType::Manga,
            supports_search: true,
            supports_download: true,
            requires_api_key: false,
            nsfw: false,
        }
    }

    async fn search(&self, query: &str, page: u32) -> Result<Vec<SearchResult>> {
        self.engine.search(query, page, "weebrook").await
    }

    async fn search_with_meta(&self, query: &str, page: u32, limit: u32) -> Result<SearchResponse> {
        let items = self.engine.search(query, page, "weebrook").await?;
        Ok(SearchResponse {
            items,
            total: None,
            offset: None,
            limit: Some(limit),
            diagnostics: None,
        })
    }

    async fn browse(
        &self,
        mode: &str,
        page: u32,
        limit: u32,
        _genres: Option<Vec<String>>,
        _types: Option<Vec<String>>,
    ) -> Result<Vec<SearchResult>> {
        self.engine
            .browse(mode, page, limit, _genres, _types, "weebrook")
            .await
    }

    async fn get_chapters(&self, content_id: &str) -> Result<Vec<Chapter>> {
        self.engine.get_chapters(content_id, "weebrook").await
    }

    async fn get_pages(&self, chapter_id: &str) -> Result<Vec<Page>> {
        self.engine.get_pages(chapter_id).await
    }
}
