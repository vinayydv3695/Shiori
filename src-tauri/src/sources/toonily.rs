//! Toonily.com source plugin for Shiori.
//!
//! ManhwaHub (toonily.com) source plugin for Shiori
//! around toonily.com, which is a standard Madara-theme WordPress manga site.
//!
//! Two `Source` implementations are exposed:
//!  - `ToonilyManhwaSource`  – SFW manhwa (id: "toonily")
//!  - `ToonilyManhwa18Source` – NSFW manhwa18 (id: "toonily18")
//!
//! Both share the same parsing engine via `ToonilyEngine`.

use scraper::{Html, Selector};
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use crate::cloudflare::client::CfClient;
use crate::error::{Result, ShioriError};
use crate::sources::{
    health_from_error, Chapter, ContentType, Page, SearchResponse, SearchResult, Source,
    SourceHealth, SourceMeta,
};

// ─── Constants ─────────────────────────────────────────────────────────────────

const BASE_URL: &str = "https://toonily.com";
/// The Madara post-type slug used in URLs and search queries.
const TOON_PATH: &str = "serie";

/// Rotate browser-like User-Agents to avoid simple fingerprint blocks.
const USER_AGENTS: &[&str] = &[
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
];

// ─── CSS Selectors (Madara theme) ──────────────────────────────────────────────

/// Selectors for listing pages (browse/search)
const SEL_MANGA_ITEM: &str = "div.page-item-detail, div.c-tabs-item__content, .item";
const SEL_MANGA_TITLE: &str = ".post-title a, h3 a, h4 a, .info-item .line-2 a";
const SEL_MANGA_IMAGE: &str = "img";

// Selectors for details page
const SEL_CHAPTER_LI: &str = "li.wp-manga-chapter";
const SEL_CHAPTER_LINK: &str = "a";
const SEL_CHAPTER_DATE: &str = ".chapter-release-date i";

// Selectors for chapter reading page
const SEL_MANGA_DATA_ID: &str =
    "div#manga-chapters-holder[data-id], div.manga-chapters-holder[data-id]";

/// Reader page images
const SEL_PAGE_IMG: &str = "div.page-break img, .reading-content img, img.wp-manga-chapter-img";

// ─── Shared Engine ─────────────────────────────────────────────────────────────

/// Core scraping engine shared between the SFW and NSFW source instances.
struct ToonilyEngine {
    client: reqwest::Client,
    cf_client: OnceLock<Arc<CfClient>>,
    /// Category slug used to filter browse/search results.
    /// - `"manhwa"` for the SFW source
    /// - `"manhwa18"` for the NSFW source
    category: &'static str,
}

impl ToonilyEngine {
    fn new(category: &'static str) -> Result<Self> {
        let client = reqwest::Client::builder()
            .user_agent(USER_AGENTS[0])
            .timeout(Duration::from_secs(30))
            .connect_timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.previous().len() >= 8 {
                    return attempt.error("Too many Toonily redirects");
                }
                if let Err(error) = Self::validate_origin(attempt.url().as_str()) {
                    return attempt.error(error.to_string());
                }
                attempt.follow()
            }))
            .cookie_store(true)
            .build()
            .map_err(|e| ShioriError::Other(format!("Failed to build Toonily client: {}", e)))?;

        Ok(Self {
            client,
            category,
            cf_client: OnceLock::new(),
        })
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

    async fn fetch(&self, url: &str) -> Result<String> {
        let (status, html) = self.request(reqwest::Method::GET, url, None).await?;
        if let Some(err) = crate::sources::challenge::detect_challenge(status, &html) {
            return Err(err.into());
        }
        if !status.is_success() {
            return Err(ShioriError::Other(format!(
                "Toonily returned HTTP {status}"
            )));
        }
        Ok(html)
    }

    fn validate_origin(url: &str) -> Result<()> {
        crate::validate_fetch_url(url)?;
        let parsed = url::Url::parse(url)
            .map_err(|e| ShioriError::Other(format!("Invalid Toonily URL: {e}")))?;
        if parsed.origin().ascii_serialization() != BASE_URL
            || !parsed.username().is_empty()
            || parsed.password().is_some()
        {
            return Err(ShioriError::Other("Blocked non-Toonily source URL".into()));
        }
        Ok(())
    }

    async fn request(
        &self,
        method: reqwest::Method,
        url: &str,
        body: Option<String>,
    ) -> Result<(reqwest::StatusCode, String)> {
        const MAX_HTML_BYTES: usize = 8 * 1024 * 1024;
        Self::validate_origin(url)?;
        let accept = if method == reqwest::Method::POST {
            "text/html, application/json, */*;q=0.8"
        } else {
            "text/html,application/xhtml+xml"
        };
        if let Some(cf) = self.cf_client.get() {
            Self::validate_origin(cf.base_url())?;
            let response = cf
                .request_bounded(method, url, Some(accept), body, MAX_HTML_BYTES)
                .await?;
            Self::validate_origin(&response.final_url)?;
            return Ok((
                response.status,
                String::from_utf8_lossy(&response.body).into_owned(),
            ));
        }
        let mut request = self
            .client
            .request(method.clone(), url)
            .headers(Self::browser_headers(Some(BASE_URL)))
            .header(reqwest::header::ACCEPT, accept);
        if method == reqwest::Method::POST {
            request = request.header("X-Requested-With", "XMLHttpRequest").header(
                reqwest::header::CONTENT_TYPE,
                "application/x-www-form-urlencoded; charset=UTF-8",
            );
        }
        if let Some(body) = body {
            request = request.body(body);
        }
        let mut response = request
            .send()
            .await
            .map_err(|e| ShioriError::Other(format!("Toonily fetch failed: {e}")))?;
        Self::validate_origin(response.url().as_str())?;
        let status = response.status();
        let mut bytes = Vec::new();
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|e| ShioriError::Other(e.to_string()))?
        {
            if chunk.len() > MAX_HTML_BYTES - bytes.len() {
                return Err(ShioriError::Other(
                    "Toonily HTML exceeds 8 MiB limit".into(),
                ));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok((status, String::from_utf8_lossy(&bytes).into_owned()))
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
        let item_sel = match Selector::parse(SEL_MANGA_ITEM) {
            Ok(s) => s,
            Err(_) => return vec![],
        };
        let title_sel = Selector::parse(SEL_MANGA_TITLE).unwrap();
        let img_sel = Selector::parse(SEL_MANGA_IMAGE).unwrap();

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

    /// Search for manga by title or URL. Uses Madara's built-in WordPress search.
    async fn search(&self, query: &str, page: u32, source_id: &str) -> Result<Vec<SearchResult>> {
        // Intercept direct URLs only when origin matches Toonily
        if query.starts_with("http") && Self::validate_origin(query).is_ok() {
            let html = self.fetch(query).await?;

            let doc = Html::parse_document(&html);
            let title_sel = Selector::parse(".post-title h1, .post-title h3").unwrap();
            let img_sel = Selector::parse(".summary_image img").unwrap();

            let title = doc
                .select(&title_sel)
                .next()
                .map(|el| el.text().collect::<String>().trim().to_string())
                .unwrap_or_else(|| "Unknown Title".to_string());

            let cover_url = doc
                .select(&img_sel)
                .next()
                .and_then(|img| {
                    img.value()
                        .attr("data-src")
                        .or_else(|| img.value().attr("src"))
                        .or_else(|| img.value().attr("data-lazy-src"))
                })
                .map(|s| Self::absolute_url(s));

            let id = Self::slug_from_url(query);

            return Ok(vec![SearchResult {
                id,
                title,
                cover_url,
                description: None,
                source_id: source_id.to_string(),
                extra: HashMap::from([("url".to_string(), query.to_string())]),
            }]);
        }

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

        let html = match self.fetch(&url).await {
            Ok(h) => h,
            Err(e) => {
                if matches!(e, ShioriError::Source(_)) {
                    return Err(e);
                }
                // If search API is broken (500), fallback to guessing the webtoon URL
                let slug = query
                    .to_lowercase()
                    .replace(' ', "-")
                    .replace(|c: char| !c.is_ascii_alphanumeric() && c != '-', "");
                let fallback_url = format!("{}/{}/{}", BASE_URL, TOON_PATH, slug);
                match self.fetch(&fallback_url).await {
                    Ok(fallback_html) => {
                        // The user found an exact match via slug! Return it immediately
                        let doc = Html::parse_document(&fallback_html);
                        let title_sel = Selector::parse(".post-title h1, .post-title h3").unwrap();
                        let img_sel = Selector::parse(".summary_image img").unwrap();

                        let title = doc
                            .select(&title_sel)
                            .next()
                            .map(|el| el.text().collect::<String>().trim().to_string())
                            .unwrap_or_else(|| query.to_string());

                        let cover_url = doc
                            .select(&img_sel)
                            .next()
                            .and_then(|img| {
                                img.value()
                                    .attr("data-src")
                                    .or_else(|| img.value().attr("src"))
                                    .or_else(|| img.value().attr("data-lazy-src"))
                            })
                            .map(|s| Self::absolute_url(s));

                        return Ok(vec![SearchResult {
                            id: slug,
                            title,
                            cover_url,
                            description: None,
                            source_id: source_id.to_string(),
                            extra: HashMap::from([("url".to_string(), fallback_url)]),
                        }]);
                    }
                    Err(_) => {
                        return Err(e);
                    }
                }
            }
        };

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
        genres: Option<Vec<String>>,
        types: Option<Vec<String>>,
        source_id: &str,
    ) -> Result<Vec<SearchResult>> {
        let order_param = match mode {
            "latest" | "Newest" => "m_orderby=latest",
            "popular" | "trending" => "m_orderby=views",
            "top-rated" | "rating" => "m_orderby=rating",
            "new" | "recent" | "Added" => "m_orderby=new-manga",
            "alphabetic" | "az" => "m_orderby=alphabet",
            "Updated" => "m_orderby=latest",
            "random" | "Random" => "m_orderby=random",
            _ => "m_orderby=latest",
        };

        let page_segment = if page > 1 {
            format!("page/{}/", page)
        } else {
            String::new()
        };

        let mut url = format!("{}/{}/{}?{}", BASE_URL, TOON_PATH, page_segment, order_param);

        let mut filter_index = 0;

        // Add default category first
        if self.category == "manhwa" {
            // For Toonily, we don't always need to pass manhwa explicitly if we have other genres,
            // but the existing logic passed it. Let's append it if no types are provided.
        }

        // Handle Types (map them to genre[] for Madara themes)
        if let Some(t_list) = types {
            for t in t_list {
                url.push_str(&format!(
                    "&genre%5B{}%5D={}",
                    filter_index,
                    t.to_lowercase()
                ));
                filter_index += 1;
            }
        } else {
            // Fallback to default category
            url.push_str(&format!("&genre%5B{}%5D={}", filter_index, self.category));
            filter_index += 1;
        }

        // Handle Genres
        if let Some(g_list) = genres {
            for g in g_list {
                let slug = g.to_lowercase().replace(" ", "-");
                url.push_str(&format!("&genre%5B{}%5D={}", filter_index, slug));
                filter_index += 1;
            }
        }

        // Fall back to unfiltered if genre filtering fails
        let html = match self.fetch(&url).await {
            Ok(h) => h,
            Err(e) => {
                if matches!(e, ShioriError::Source(_)) {
                    return Err(e);
                }
                let fallback = format!("{}/{}/{}?{}", BASE_URL, TOON_PATH, page_segment, order_param);
                match self.fetch(&fallback).await {
                    Ok(fb) => fb,
                    Err(fb_err) => {
                        return Err(ShioriError::Other(format!(
                            "Toonily browse failed. URL: {} (Err: {}). Fallback: {} (Err: {})",
                            url, e, fallback, fb_err
                        )))
                    }
                }
            }
        };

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
        let has_chapters = Html::parse_document(&html)
            .select(&Selector::parse("li.wp-manga-chapter a[href]").unwrap())
            .next()
            .is_some();
        let chapter_html = if has_chapters {
            html.clone()
        } else {
            self.try_ajax_chapters(&html, &manga_url)
                .await?
                .unwrap_or(html.clone())
        };

        Self::parse_chapters(&chapter_html, &manga_url, content_id, source_id)
    }

    fn parse_chapters(
        chapter_html: &str,
        manga_url: &str,
        content_id: &str,
        source_id: &str,
    ) -> Result<Vec<Chapter>> {
        let doc = Html::parse_document(chapter_html);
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
                Some(h) => url::Url::parse(&manga_url)
                    .and_then(|base| base.join(h.trim()))
                    .map(|url| url.to_string())
                    .map_err(|e| ShioriError::Other(format!("Invalid chapter URL: {e}")))?,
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

        chapters.sort_by(|a, b| a.number.total_cmp(&b.number));
        let mut seen = std::collections::HashSet::new();
        chapters.retain(|chapter| seen.insert(chapter.id.clone()));
        if chapters.is_empty() {
            return Err(ShioriError::Other(
                "Toonily returned no chapters (including AJAX); verify the session or retry later."
                    .into(),
            ));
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
        let mut ajax_url =
            url::Url::parse(manga_url).map_err(|e| ShioriError::Other(e.to_string()))?;
        ajax_url.set_query(None);
        ajax_url.set_fragment(None);
        ajax_url.set_path(&format!(
            "{}/ajax/chapters/",
            ajax_url.path().trim_end_matches('/')
        ));
        let (status, html) = self
            .request(
                reqwest::Method::POST,
                ajax_url.as_str(),
                Some(String::new()),
            )
            .await?;
        if let Some(html) = Self::ajax_html(status, html)? {
            return Ok(Some(html));
        }

        // 2. Try the global admin-ajax.php endpoint (older Madara)
        if let Some(ref mid) = manga_id {
            let admin_ajax = format!("{}/wp-admin/admin-ajax.php", BASE_URL);
            let form = url::form_urlencoded::Serializer::new(String::new())
                .append_pair("action", "manga_get_chapters")
                .append_pair("manga", mid)
                .finish();
            let (status, html) = self
                .request(reqwest::Method::POST, &admin_ajax, Some(form))
                .await?;
            return Self::ajax_html(status, html);
        }

        Ok(None)
    }

    fn ajax_html(status: reqwest::StatusCode, html: String) -> Result<Option<String>> {
        if status == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if let Some(err) = crate::sources::challenge::detect_challenge(status, &html) {
            return Err(err.into());
        }
        if !status.is_success() {
            return Err(ShioriError::Other(format!(
                "Toonily chapter AJAX HTTP {status}"
            )));
        }
        let has_chapters = Html::parse_document(&html)
            .select(&Selector::parse("li.wp-manga-chapter a[href]").unwrap())
            .next()
            .is_some();
        Ok(has_chapters.then_some(html))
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

        Self::parse_pages(&html, &chapter_url)
    }
}

impl ToonilyEngine {
    fn parse_pages(html: &str, chapter_url: &str) -> Result<Vec<Page>> {
        let doc = Html::parse_document(html);
        let img_sel = Selector::parse(SEL_PAGE_IMG)
            .map_err(|e| ShioriError::Other(format!("Selector error: {:?}", e)))?;

        let mut pages = Vec::new();
        let mut seen = std::collections::HashSet::new();

        for img in doc.select(&img_sel) {
            if img
                .value()
                .classes()
                .any(|class| matches!(class, "avatar" | "advertisement"))
            {
                continue;
            }
            let url_str = ["data-src", "data-lazy-src", "data-srcset", "srcset", "src"]
                .iter()
                .filter_map(|attr| img.value().attr(attr))
                .map(|s| {
                    s.split_whitespace()
                        .next()
                        .unwrap_or("")
                        .trim_end_matches(',')
                })
                .find(|s| !s.is_empty() && !s.starts_with("data:"));

            if let Some(u) = url_str {
                let abs = url::Url::parse(&chapter_url)
                    .and_then(|base| base.join(&u))
                    .map_err(|e| ShioriError::Other(format!("Invalid page URL: {e}")))?;
                if !matches!(abs.scheme(), "http" | "https") {
                    continue;
                }
                let abs = abs.to_string();
                if seen.insert(abs.clone()) {
                    pages.push(abs);
                }
            }
        }

        if pages.is_empty() {
            return Err(ShioriError::Other(
                "Toonily: no page images found. The chapter URL may be incorrect.".to_string(),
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

    async fn health_check(&self) -> Result<SourceHealth> {
        let url = format!("{}/{}/", BASE_URL, TOON_PATH);
        match self.fetch(&url).await {
            Ok(_) => Ok(SourceHealth::Available),
            Err(e) => Ok(health_from_error(&e)),
        }
    }
}

// ─── ToonilySource (SFW) ────────────────────────────────────────────────

/// Source for ManhwaHub (toonily.com) source plugin for Shiori.
pub struct ToonilySource {
    engine: ToonilyEngine,
}

impl ToonilySource {
    pub fn set_cf_client(&self, cf: Arc<CfClient>) {
        let _ = self.engine.cf_client.set(cf);
    }

    pub fn new() -> Result<Self> {
        Ok(Self {
            engine: ToonilyEngine::new("manhwa")?,
        })
    }
}

#[async_trait::async_trait]
impl Source for ToonilySource {
    fn as_any(&self) -> &dyn std::any::Any {
        self
    }

    fn meta(&self) -> SourceMeta {
        SourceMeta {
            id: "toonily".to_string(),
            name: "Toonily".to_string(),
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
        self.engine.search(query, page, "toonily").await
    }

    async fn search_with_meta(&self, query: &str, page: u32, limit: u32) -> Result<SearchResponse> {
        let items = self.engine.search(query, page, "toonily").await?;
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
        genres: Option<Vec<String>>,
        types: Option<Vec<String>>,
    ) -> Result<Vec<SearchResult>> {
        self.engine
            .browse(mode, page, limit, genres, types, "toonily")
            .await
    }

    async fn get_chapters(&self, content_id: &str) -> Result<Vec<Chapter>> {
        self.engine.get_chapters(content_id, "toonily").await
    }

    async fn get_pages(&self, chapter_id: &str) -> Result<Vec<Page>> {
        self.engine.get_pages(chapter_id).await
    }

    async fn health_check(&self) -> Result<SourceHealth> {
        self.engine.health_check().await
    }
}

#[cfg(test)]
mod regression_tests {
    use super::*;

    #[test]
    fn injected_session_client_is_retained_without_weakening_origin_guard() {
        let directory = tempfile::tempdir().unwrap();
        let store = crate::cloudflare::session::SessionStore::new(directory.path()).unwrap();
        let cf = Arc::new(CfClient::new(BASE_URL, store).unwrap());
        let source = ToonilySource::new().unwrap();
        assert!(source.engine.cf_client.get().is_none());
        source.set_cf_client(Arc::clone(&cf));
        assert!(Arc::ptr_eq(source.engine.cf_client.get().unwrap(), &cf));
        assert!(ToonilyEngine::validate_origin("https://toonily.com/serie/example/").is_ok());
        for url in [
            "http://toonily.com/",
            "https://toonily.com.evil.example/",
            "https://127.0.0.1/",
            "https://toonily.com:8443/",
            "https://user@toonily.com/",
        ] {
            assert!(ToonilyEngine::validate_origin(url).is_err(), "{url}");
        }
    }

    #[test]
    fn recorded_listing_and_detail_keep_current_series_ids() {
        let engine = ToonilyEngine::new("manhwa").unwrap();
        let cards = engine.parse_cards(include_str!("toonily/fixtures/listing.html"), "toonily");
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].id, "the-beginning-after-the-end-54f5cb7c");
        assert!(cards[0].extra["url"].contains("/serie/"));
        let base = &cards[0].extra["url"];
        let detail = include_str!("toonily/fixtures/detail.html");
        let chapters =
            ToonilyEngine::parse_chapters(detail, base, &cards[0].id, "toonily").unwrap();
        assert_eq!(
            chapters.iter().map(|ch| ch.number).collect::<Vec<_>>(),
            vec![258.0, 259.0]
        );
        assert_eq!(chapters[0].uploaded_at.as_deref(), Some("Oct 23, 26"));
        let relative = detail.replace(&format!("{base}chapter-258/"), "chapter-258/");
        assert_eq!(
            ToonilyEngine::parse_chapters(&relative, base, "id", "toonily").unwrap()[0].id,
            chapters[0].id
        );
        assert_eq!(
            ToonilyEngine::slug_from_url(&format!("{base}?x=1#top")),
            cards[0].id
        );
        assert!(ToonilyEngine::parse_chapters("", base, "id", "toonily").is_err());
    }

    #[test]
    fn reader_relative_lazy_srcset_preserves_filenames_and_excludes_unrelated_images() {
        let pages = ToonilyEngine::parse_pages(
            include_str!("toonily/fixtures/reader-edge-cases.html"),
            "https://toonily.com/serie/example/chapter-1/",
        )
        .unwrap();
        assert_eq!(pages.len(), 2);
        assert_eq!(
            pages[0].url,
            "https://toonily.com/serie/example/images/001-175x238.jpg"
        );
        assert_eq!(pages[1].url, "https://cdn.example.org/002.jpg");
        assert_eq!(pages[1].index, 1);
    }

    #[test]
    fn ajax_empty_and_recorded_block_are_not_chapter_lists() {
        assert!(
            ToonilyEngine::ajax_html(reqwest::StatusCode::OK, "0".into())
                .unwrap()
                .is_none()
        );
        let body = include_str!("toonily/fixtures/challenge.html");
        assert!(ToonilyEngine::ajax_html(reqwest::StatusCode::FORBIDDEN, body.into()).is_err());
        assert!(ToonilyEngine::ajax_html(reqwest::StatusCode::OK, body.into()).is_err());
        assert!(
            ToonilyEngine::ajax_html(reqwest::StatusCode::NOT_FOUND, "not found".into())
                .unwrap()
                .is_none()
        );
        assert!(ToonilyEngine::ajax_html(
            reqwest::StatusCode::OK,
            include_str!("toonily/fixtures/detail.html").into()
        )
        .unwrap()
        .is_some());
        let form = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("action", "manga_get_chapters")
            .append_pair("manga", "12&34")
            .finish();
        assert_eq!(form, "action=manga_get_chapters&manga=12%2634");
    }
}
