use reqwest::Client;
use scraper::Html;
use serde_json::Value;
use std::time::Duration;

use crate::error::{Result, ShioriError};
use crate::sources::{
    challenge, health_from_error, safe_redirect_policy, Chapter, ContentType, Page, SearchResponse,
    SearchResult, Source, SourceHealth, SourceMeta,
};

const BASE_URL: &str = "https://toontop.io";

fn extract_next_data(html: &str) -> Result<Value> {
    let doc = Html::parse_document(html);
    let selector = scraper::Selector::parse("script#__NEXT_DATA__").unwrap();
    if let Some(script) = doc.select(&selector).next() {
        let json_str = script.inner_html();
        let val: Value =
            serde_json::from_str(&json_str).map_err(|e| ShioriError::Other(e.to_string()))?;
        return Ok(val);
    }
    Err(ShioriError::Other("Could not find __NEXT_DATA__".into()))
}

pub struct ToonTopSource {
    client: Client,
}

impl ToonTopSource {
    pub fn new() -> Result<Self> {
        let client = Client::builder()
            .timeout(Duration::from_secs(15))
            .redirect(safe_redirect_policy())
            .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36")
            .build()
            .map_err(|e| ShioriError::Other(e.to_string()))?;
        Ok(Self { client })
    }

    fn validate_toontop_url(url: &str) -> Result<()> {
        crate::validate_fetch_url(url)?;
        let parsed = reqwest::Url::parse(url)
            .map_err(|e| ShioriError::Validation(format!("Invalid ToonTop URL: {e}")))?;
        let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
        if !matches!(host.as_str(), "toontop.io" | "www.toontop.io") {
            return Err(ShioriError::Validation(format!(
                "Blocked URL outside toontop.io: {}",
                host
            )));
        }
        Ok(())
    }

    fn sanitize_path_id(raw: &str) -> Result<String> {
        let raw_trimmed = raw.trim();
        if raw_trimmed.starts_with("//") {
            return Err(ShioriError::Validation(
                "Invalid ToonTop content or chapter path".into(),
            ));
        }
        let trimmed = raw_trimmed.strip_prefix('/').unwrap_or(raw_trimmed);
        if trimmed.is_empty()
            || trimmed.contains("://")
            || trimmed.starts_with('/')
            || trimmed.contains("..")
            || trimmed.contains('@')
            || trimmed.contains('\\')
            || trimmed.contains('?')
            || trimmed.contains('#')
            || trimmed.chars().any(char::is_whitespace)
        {
            return Err(ShioriError::Validation(
                "Invalid ToonTop content or chapter path".into(),
            ));
        }
        Ok(trimmed.to_string())
    }

    async fn fetch_html(&self, url: &str) -> Result<(reqwest::StatusCode, String)> {
        Self::validate_toontop_url(url)?;
        let res = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|e| ShioriError::Other(e.to_string()))?;
        let status = res.status();
        let text = res
            .text()
            .await
            .map_err(|e| ShioriError::Other(e.to_string()))?;
        Ok((status, text))
    }

    async fn fetch(&self, url: &str) -> Result<Value> {
        let (status, text) = self.fetch_html(url).await?;
        if let Some(err) = challenge::detect_challenge(status, &text) {
            return Err(ShioriError::Source(err));
        }
        if !status.is_success() {
            return Err(ShioriError::Other(format!(
                "ToonTop returned HTTP {} for {}",
                status, url
            )));
        }
        extract_next_data(&text)
    }
}

#[async_trait::async_trait]
impl Source for ToonTopSource {
    fn as_any(&self) -> &dyn std::any::Any {
        self
    }

    fn meta(&self) -> SourceMeta {
        SourceMeta {
            id: "toontop".into(),
            name: "ToonTop".into(),
            base_url: BASE_URL.into(),
            version: "1.0.0".into(),
            content_type: ContentType::Manga,
            supports_search: true,
            supports_download: true,
            requires_api_key: false,
            nsfw: false,
        }
    }

    async fn search(&self, query: &str, _page: u32) -> Result<Vec<SearchResult>> {
        let url = format!("{}/search?q={}", BASE_URL, urlencoding::encode(query));
        let data = self.fetch(&url).await?;
        let mut results = Vec::new();

        if let Some(items) = data["props"]["pageProps"]["ssrItems"].as_array() {
            for item in items {
                if let (Some(url_path), Some(name)) = (item["url"].as_str(), item["name"].as_str())
                {
                    let cover = item["cover"].as_str().map(|s| s.to_string());
                    let mut id = url_path.to_string();
                    if id.starts_with('/') {
                        id = id[1..].to_string();
                    }
                    results.push(SearchResult {
                        id,
                        title: name.to_string(),
                        cover_url: cover,
                        source_id: "toontop".into(),
                        description: None,
                        extra: std::collections::HashMap::new(),
                    });
                }
            }
        }
        Ok(results)
    }

    async fn search_with_meta(&self, query: &str, page: u32, limit: u32) -> Result<SearchResponse> {
        let items = self.search(query, page).await?;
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
        _limit: u32,
        _genres: Option<Vec<String>>,
        _types: Option<Vec<String>>,
    ) -> Result<Vec<SearchResult>> {
        let path = match mode {
            "trending" | "popular" => "/ranking",
            "latest" => "/latest",
            _ => "/latest",
        };
        let page_query = if page > 1 {
            format!("?page={}", page)
        } else {
            String::new()
        };
        let url = format!("{}{}{}", BASE_URL, path, page_query);
        let data = self.fetch(&url).await?;
        let mut results = Vec::new();

        let mut items_array = None;
        if let Some(items) = data["props"]["pageProps"]["items"].as_array() {
            items_array = Some(items);
        } else if let Some(items) = data["props"]["pageProps"]["initialItems"].as_array() {
            items_array = Some(items);
        }

        if let Some(items) = items_array {
            for item in items {
                if let (Some(url_path), Some(name)) = (item["url"].as_str(), item["name"].as_str())
                {
                    let cover = item["cover"].as_str().map(|s| s.to_string());
                    let mut id = url_path.to_string();
                    if id.starts_with('/') {
                        id = id[1..].to_string();
                    }
                    results.push(SearchResult {
                        id,
                        title: name.to_string(),
                        cover_url: cover,
                        source_id: "toontop".into(),
                        description: None,
                        extra: std::collections::HashMap::new(),
                    });
                }
            }
        }
        Ok(results)
    }

    async fn get_chapters(&self, content_id: &str) -> Result<Vec<Chapter>> {
        let safe_id = Self::sanitize_path_id(content_id)?;
        let url = format!("{}/{}", BASE_URL, safe_id);
        let data = self.fetch(&url).await?;
        let mut chapters = Vec::new();

        if let Some(items) = data["props"]["pageProps"]["initialManga"]["chapters"].as_array() {
            for item in items {
                if let (Some(url_path), Some(name)) = (item["url"].as_str(), item["name"].as_str())
                {
                    // e.g. /playing-on-hard-mode/chapter-20
                    let mut id = url_path.to_string();
                    if id.starts_with('/') {
                        id = id[1..].to_string();
                    }
                    let number = item["number"].as_f64().unwrap_or(0.0);
                    chapters.push(Chapter {
                        id,
                        title: name.to_string(),
                        number: number as f32, // Extract number from JSON directly
                        volume: None,
                        uploaded_at: item["updatedAt"].as_str().map(|s| s.to_string()),
                        source_id: "toontop".into(),
                        content_id: content_id.to_string(),
                    });
                }
            }
        }

        chapters.sort_by(|a, b| {
            b.number
                .partial_cmp(&a.number)
                .unwrap_or(std::cmp::Ordering::Equal)
        }); // ensure descending order if needed
        Ok(chapters)
    }

    async fn get_pages(&self, chapter_id: &str) -> Result<Vec<Page>> {
        let safe_id = Self::sanitize_path_id(chapter_id)?;
        let url = format!("{}/{}", BASE_URL, safe_id);
        let data = self.fetch(&url).await?;
        let mut pages = Vec::new();

        if let Some(images) = data["props"]["pageProps"]["initialChapter"]["images"].as_array() {
            for (i, img) in images.iter().enumerate() {
                if let Some(img_url) = img.as_str() {
                    pages.push(Page {
                        index: i as u32,
                        url: img_url.to_string(),
                    });
                }
            }
        }

        if pages.is_empty() {
            return Err(ShioriError::Other("No pages found in chapter data".into()));
        }
        Ok(pages)
    }

    async fn health_check(&self) -> Result<SourceHealth> {
        let probe_url = format!("{}/latest", BASE_URL);
        match self.fetch_html(&probe_url).await {
            Ok((status, body)) => {
                if let Some(err) = challenge::detect_challenge(status, &body) {
                    return Ok(health_from_error(&ShioriError::Source(err)));
                }
                Ok(if status.is_success() {
                    SourceHealth::Available
                } else {
                    SourceHealth::Unavailable
                })
            }
            Err(e) => Ok(health_from_error(&e)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::ToonTopSource;

    #[test]
    fn sanitize_path_id_allows_slugs_and_rejects_traversal_and_authority_smuggling() {
        assert_eq!(
            ToonTopSource::sanitize_path_id("/playing-on-hard-mode/chapter-20").unwrap(),
            "playing-on-hard-mode/chapter-20"
        );
        for bad in [
            "",
            "https://evil.com/x",
            "//evil.com/x",
            "../etc/passwd",
            "slug@evil.com",
            "slug?redirect=http://127.0.0.1",
        ] {
            assert!(ToonTopSource::sanitize_path_id(bad).is_err(), "expected err for {bad}");
        }
    }

    #[test]
    fn validate_toontop_url_rejects_foreign_or_non_https_urls() {
        assert!(ToonTopSource::validate_toontop_url("https://toontop.io/latest").is_ok());
        assert!(ToonTopSource::validate_toontop_url("https://evil.com/latest").is_err());
        assert!(ToonTopSource::validate_toontop_url("http://127.0.0.1/latest").is_err());
    }
}
