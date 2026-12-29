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

fn search_url(query: &str, page: u32) -> String {
    let mut url = format!("{BASE_URL}/search?q={}", urlencoding::encode(query));
    if page > 1 {
        url.push_str(&format!("&page={page}"));
    }
    url
}

fn parser_error() -> ShioriError {
    ShioriError::Source(super::SourceError::Parser)
}

fn parse_items(value: &Value) -> Result<Vec<SearchResult>> {
    let items = value.as_array().ok_or_else(parser_error)?;
    let results: Vec<_> = items
        .iter()
        .filter_map(|item| {
            Some(SearchResult {
                id: ToonTopSource::sanitize_path_id(item["url"].as_str()?).ok()?,
                title: item["name"].as_str()?.to_string(),
                cover_url: item["cover"].as_str().map(str::to_owned),
                source_id: "toontop".into(),
                description: None,
                extra: std::collections::HashMap::new(),
            })
        })
        .collect();
    if !items.is_empty() && results.is_empty() {
        return Err(parser_error());
    }
    Ok(results)
}

// The title page embeds only the latest 50. The chapter picker loads the
// complete list by title ID, with cv identifying the current catalog revision.
fn chapter_list_url(manga: &Value) -> Result<Option<String>> {
    let count = manga["stats"]["chaptersCount"].as_u64();
    if let Some(rows) = manga["chapters"].as_array() {
        if count.map_or(rows.len() < 50, |n| n <= rows.len() as u64) {
            return Ok(None);
        }
    }
    let id = manga["id"]
        .as_str()
        .filter(|v| {
            !v.is_empty()
                && v.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
        })
        .ok_or_else(parser_error)?;
    let mut url = format!("https://api.toontop.io/titles/{id}/chapters");
    if let Some(cv) = manga["cv"].as_u64() {
        url.push_str(&format!("?cv={cv}"));
    }
    Ok(Some(url))
}

fn parse_chapters(value: &Value, content_id: &str) -> Result<Vec<Chapter>> {
    let items = value.as_array().ok_or_else(parser_error)?;
    let mut chapters = Vec::with_capacity(items.len());
    let mut seen = std::collections::HashSet::new();
    for item in items {
        let id = ToonTopSource::sanitize_path_id(item["url"].as_str().ok_or_else(parser_error)?)?;
        if !seen.insert(id.clone()) {
            continue;
        }
        chapters.push(Chapter {
            id,
            title: item["name"].as_str().ok_or_else(parser_error)?.to_owned(),
            number: item["number"].as_f64().unwrap_or(0.0) as f32,
            volume: None,
            uploaded_at: item["updated_at"]
                .as_str()
                .or_else(|| item["updatedAt"].as_str())
                .map(str::to_owned),
            source_id: "toontop".into(),
            content_id: content_id.to_owned(),
        });
    }
    chapters.sort_by(|a, b| b.number.total_cmp(&a.number));
    Ok(chapters)
}

fn parse_pages(chapter: &Value) -> Result<Vec<Page>> {
    // Current chapters use pages[].url. Older ones used images[] strings.
    let rows = ["pages", "images"]
        .iter()
        .find_map(|key| chapter[*key].as_array().filter(|rows| !rows.is_empty()))
        .ok_or_else(parser_error)?;
    rows.iter()
        .enumerate()
        .map(|(index, row)| {
            let url = row
                .as_str()
                .or_else(|| row["url"].as_str())
                .ok_or_else(parser_error)?
                .trim();
            crate::validate_fetch_url(url)?;
            Ok(Page {
                index: index as u32,
                url: url.to_owned(),
            })
        })
        .collect()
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
        if !matches!(
            host.as_str(),
            "toontop.io" | "www.toontop.io" | "api.toontop.io"
        ) {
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

    async fn fetch_text(&self, url: &str) -> Result<String> {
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
        Ok(text)
    }

    async fn fetch(&self, url: &str) -> Result<Value> {
        extract_next_data(&self.fetch_text(url).await?)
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

    async fn search(&self, query: &str, page: u32) -> Result<Vec<SearchResult>> {
        Ok(self.search_with_meta(query, page, 24).await?.items)
    }

    async fn search_with_meta(&self, query: &str, page: u32, limit: u32) -> Result<SearchResponse> {
        let data = self.fetch(&search_url(query, page)).await?;
        let props = &data["props"]["pageProps"];
        let pagination = &props["ssrPagination"];
        let size = pagination["limit"]
            .as_u64()
            .and_then(|v| u32::try_from(v).ok())
            .filter(|v| *v > 0)
            .unwrap_or(limit);
        Ok(SearchResponse {
            items: parse_items(&props["ssrItems"])?,
            total: pagination["total"]
                .as_u64()
                .and_then(|v| u32::try_from(v).ok()),
            offset: Some(page.saturating_sub(1).saturating_mul(size)),
            limit: Some(size),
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
        let props = &data["props"]["pageProps"];
        parse_items(if props["items"].is_array() {
            &props["items"]
        } else {
            &props["initialItems"]
        })
    }

    async fn get_chapters(&self, content_id: &str) -> Result<Vec<Chapter>> {
        let safe_id = Self::sanitize_path_id(content_id)?;
        let url = format!("{}/{}", BASE_URL, safe_id);
        let data = self.fetch(&url).await?;
        let manga = &data["props"]["pageProps"]["initialManga"];
        let Some(endpoint) = chapter_list_url(manga)? else {
            return parse_chapters(&manga["chapters"], content_id);
        };
        let body = self.fetch_text(&endpoint).await?;
        let response: Value = serde_json::from_str(&body).map_err(|_| parser_error())?;
        let chapters = parse_chapters(&response["data"]["chapters"], content_id)?;
        if chapters.len() < manga["chapters"].as_array().map_or(0, Vec::len)
            || manga["stats"]["chaptersCount"]
                .as_u64()
                .is_some_and(|n| n > chapters.len() as u64)
        {
            return Err(ShioriError::Other(
                "ToonTop returned an incomplete chapter list. Please refresh.".into(),
            ));
        }
        Ok(chapters)
    }

    async fn get_pages(&self, chapter_id: &str) -> Result<Vec<Page>> {
        let safe_id = Self::sanitize_path_id(chapter_id)?;
        let url = format!("{}/{}", BASE_URL, safe_id);
        let data = self.fetch(&url).await?;
        parse_pages(&data["props"]["pageProps"]["initialChapter"])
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
    use super::*;
    use serde_json::json;

    #[test]
    fn chapter_list_uses_title_id_only_for_incomplete_previews() {
        let mut manga =
            json!({"id":"abc123", "cv":42, "chapters":vec![0; 50], "stats":{"chaptersCount":105}});
        assert_eq!(
            chapter_list_url(&manga).unwrap().as_deref(),
            Some("https://api.toontop.io/titles/abc123/chapters?cv=42")
        );
        manga["stats"]["chaptersCount"] = json!(50);
        assert!(chapter_list_url(&manga).unwrap().is_none());
        manga["stats"] = Value::Null;
        assert!(chapter_list_url(&manga).unwrap().is_some());
        manga["id"] = json!("../other");
        assert!(chapter_list_url(&manga).is_err());
        assert!(chapter_list_url(&json!({"chapters":[]})).unwrap().is_none());
    }

    #[test]
    fn full_list_preserves_older_chapters_and_dates() {
        let mut rows: Vec<_> = (1..=1209)
            .map(|n| {
                json!({
                    "url":format!("/titles/sample/c-{n}"), "name":format!("Chapter {n}"),
                    "number":n, "updated_at":"today"
                })
            })
            .collect();
        rows.push(rows[0].clone());
        let list = parse_chapters(&Value::Array(rows), "titles/sample").unwrap();
        assert_eq!(list.len(), 1209);
        assert_eq!(list[0].number, 1209.0);
        assert_eq!(list[1208].id, "titles/sample/c-1");
        assert_eq!(list[1208].uploaded_at.as_deref(), Some("today"));
    }

    #[tokio::test]
    #[ignore = "requires live ToonTop access"]
    async fn live_long_series_includes_chapter_one() {
        let source = ToonTopSource::new().unwrap();
        for (slug, minimum) in [
            ("titles/9Yr0Xn2M-my-master-is-a-backseat-gamer", 105),
            ("titles/VYPl53Yz-one-piece", 1209),
        ] {
            let list = source.get_chapters(slug).await.unwrap();
            println!("{slug}: {} chapters", list.len());
            assert!(list.len() >= minimum);
            assert!(list.iter().any(|c| c.number == 1.0));
        }
    }

    #[test]
    fn current_and_legacy_reader_shapes_preserve_order() {
        let a = "https://cdn.example.org/1.webp";
        let b = "https://cdn.example.org/2.webp";
        for value in [
            json!({"pages":[{"url":a,"width":800},{"url":b}]}),
            json!({"images":[a,b]}),
        ] {
            let pages = parse_pages(&value).unwrap();
            assert_eq!(pages.len(), 2);
            assert_eq!(pages[0].url, a);
            assert_eq!((pages[1].index, pages[1].url.as_str()), (1, b));
        }
        assert!(parse_pages(&json!({"pages":[{"url":a},{}]})).is_err());
        assert!(parse_pages(&json!({"pages":[{"url":"http://127.0.0.1/private"}]})).is_err());
    }

    #[test]
    fn search_paginates_and_distinguishes_empty_results_from_changed_markup() {
        assert!(search_url("a & b", 2).ends_with("?q=a%20%26%20b&page=2"));
        assert!(parse_items(&json!([])).unwrap().is_empty());
        assert!(parse_items(&Value::Null).is_err());
        assert!(parse_items(&json!([{"name":"Missing URL"}])).is_err());
        assert_eq!(
            parse_items(&json!([{"url":"/titles/sample","name":"Sample"}])).unwrap()[0].id,
            "titles/sample"
        );
    }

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
            assert!(
                ToonTopSource::sanitize_path_id(bad).is_err(),
                "expected err for {bad}"
            );
        }
    }

    #[test]
    fn validate_toontop_url_rejects_foreign_or_non_https_urls() {
        assert!(ToonTopSource::validate_toontop_url("https://toontop.io/latest").is_ok());
        assert!(ToonTopSource::validate_toontop_url("https://evil.com/latest").is_err());
        assert!(ToonTopSource::validate_toontop_url("http://127.0.0.1/latest").is_err());
    }
}
