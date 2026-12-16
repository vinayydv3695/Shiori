use super::{
    novel_http as h,
    serial::{
        SerialChapterAvailability as Availability, SerialChapterHtml, SerialChapterRef,
        SerialManifest,
    },
    Chapter, ContentType, Page, SearchResult, Source, SourceError, SourceMeta,
};
use crate::{cloudflare::client::CfClient, error::Result};
use async_trait::async_trait;
use scraper::Html;
use std::{collections::HashSet, sync::Arc};
const ORIGIN: &str = "https://www.royalroad.com";
const ALLOWED_HOSTS: &[&str] = &["www.royalroad.com", "royalroad.com"];
const VERIFY_PROBE: &str = "const r = await fetch('/fictions/search?title=fantasy', { credentials: 'include' }); const text = await r.text(); return JSON.stringify({ status: r.status, html: text });";

fn verification_probe_valid(raw: &str) -> bool {
    #[cfg(not(target_os = "android"))]
    {
        super::browser_rpc::parse_rpc_html_envelope("RoyalRoad", raw)
            .is_ok_and(|html| html.contains("fiction-list") || html.contains("/fiction/"))
    }
    #[cfg(target_os = "android")]
    {
        let _ = raw;
        false
    }
}

pub struct RoyalRoad {
    transport: h::NovelTransport,
}
impl RoyalRoad {
    pub fn new(cf: Arc<CfClient>) -> Result<Self> {
        Ok(Self {
            transport: h::NovelTransport::new(
                ORIGIN,
                "RoyalRoad",
                "shiori-rpc-royalroad",
                ALLOWED_HOSTS,
                VERIFY_PROBE,
                verification_probe_valid,
                cf,
            )?,
        })
    }

    pub fn with_app_handle(mut self, app: tauri::AppHandle) -> Self {
        self.transport = self.transport.with_app_handle(app);
        self
    }

    #[cfg(not(target_os = "android"))]
    pub async fn verify_browser_session(
        &self,
        app: tauri::AppHandle,
        host: &str,
    ) -> Result<crate::cloudflare::session::CfSession> {
        self.transport.verify_browser_session(app, host).await
    }
}
fn manifest(id: &str, html: &str) -> Result<SerialManifest> {
    let doc = Html::parse_document(html);
    let mut title = h::text(&doc, ".fic-header h1");
    let mut authors = Vec::new();
    if let Some(a) = doc
        .select(&h::selector("meta[property='books:author']"))
        .next()
        .and_then(|e| e.value().attr("content"))
    {
        authors.push(a.into());
    }
    for script in doc.select(&h::selector("script[type='application/ld+json']")) {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&script.inner_html()) {
            if title.is_empty() {
                title = v["name"].as_str().unwrap_or_default().into();
            }
            if authors.is_empty() {
                if let Some(a) = v["author"]["name"].as_str() {
                    authors.push(a.into());
                }
            }
        }
    }
    let re = regex::Regex::new(r"window\.chapters\s*=\s*").expect("static chapter regex");
    let assignment = re.find(html).ok_or(SourceError::Parser)?;
    let mut rows: Vec<serde_json::Value> = serde::Deserialize::deserialize(
        &mut serde_json::Deserializer::from_str(&html[assignment.end()..]),
    )
    .map_err(|_| SourceError::Parser)?;
    rows.sort_by_key(|v| v["order"].as_i64().unwrap_or(i64::MAX));
    let mut seen = HashSet::new();
    let mut chapters = Vec::new();
    for v in rows {
        let cid = v["id"].as_u64().ok_or(SourceError::Parser)?.to_string();
        if !seen.insert(cid.clone()) {
            continue;
        }
        let tiers = &v["subscriptionTiers"];
        let paid = !tiers.is_null() && tiers.as_array().map_or(true, |a| !a.is_empty());
        let availability = if v["visible"].as_i64() == Some(0) {
            Availability::Unavailable
        } else if paid {
            Availability::Locked
        } else {
            Availability::Available
        };
        chapters.push(SerialChapterRef {
            id: cid,
            ordinal: chapters.len() as u32 + 1,
            title: v["title"].as_str().ok_or(SourceError::Parser)?.into(),
            url: h::url(ORIGIN, v["url"].as_str().ok_or(SourceError::Parser)?)?,
            availability,
        });
    }
    if title.is_empty() || chapters.is_empty() {
        return Err(SourceError::Parser.into());
    }
    Ok(SerialManifest {
        source_id: "royalroad".into(),
        content_id: id.into(),
        title,
        authors,
        language: "en".into(),
        chapters,
    })
}
fn chapter_url(chapter: &SerialChapterRef) -> Result<String> {
    h::numeric(&chapter.id)?;
    let absolute = h::url(ORIGIN, &chapter.url)?;
    let parsed = url::Url::parse(&absolute).map_err(|_| SourceError::InvalidResponse)?;
    let parts: Vec<_> = parsed
        .path_segments()
        .ok_or(SourceError::InvalidResponse)?
        .collect();
    let valid = match parts.as_slice() {
        ["fiction", "chapter", id, rest @ ..] => {
            *id == chapter.id && (rest.is_empty() || rest == &[""])
        }
        ["fiction", fiction, slug, "chapter", id, rest @ ..] => {
            h::numeric(fiction).is_ok()
                && !slug.is_empty()
                && *id == chapter.id
                && matches!(rest, [] | [_] | [_, ""])
        }
        _ => false,
    };
    if !valid || parsed.query().is_some() {
        return Err(SourceError::InvalidResponse.into());
    }
    Ok(absolute)
}
#[async_trait]
impl Source for RoyalRoad {
    fn as_any(&self) -> &dyn std::any::Any {
        self
    }
    fn meta(&self) -> SourceMeta {
        SourceMeta {
            id: "royalroad".into(),
            name: "RoyalRoad".into(),
            base_url: ORIGIN.into(),
            version: "1.0.0".into(),
            content_type: ContentType::Book,
            supports_search: true,
            supports_download: true,
            requires_api_key: false,
            nsfw: false,
        }
    }
    async fn search(&self, query: &str, page: u32) -> Result<Vec<SearchResult>> {
        let q: String = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("title", query)
            .append_pair("page", &page.max(1).to_string())
            .finish();
        let html = self.transport.fetch_path(&format!("/fictions/search?{q}"), None).await?;
        h::search(
            &html,
            ORIGIN,
            "royalroad",
            "h2 a[href], h3 a[href]",
            "fiction",
        )
    }
    async fn get_serial_manifest(&self, id: &str) -> Result<SerialManifest> {
        h::numeric(id)?;
        manifest(
            id,
            &self.transport.fetch_path(&format!("/fiction/{id}"), None).await?,
        )
    }
    async fn get_chapter_html(&self, chapter: &SerialChapterRef) -> Result<SerialChapterHtml> {
        let source_url = chapter_url(chapter)?;
        let html = self.transport.fetch_path(&source_url, None).await?;
        Ok(SerialChapterHtml {
            chapter_id: chapter.id.clone(),
            source_url,
            html: h::body(&html, ".chapter-inner.chapter-content")?,
        })
    }
    async fn get_chapters(&self, id: &str) -> Result<Vec<Chapter>> {
        Ok(h::chapters(
            "royalroad",
            id,
            self.get_serial_manifest(id).await?.chapters,
        ))
    }
    async fn get_pages(&self, _: &str) -> Result<Vec<Page>> {
        Err(h::unsupported())
    }
    async fn health_check(&self) -> Result<super::SourceHealth> {
        match self.transport.fetch_path("/fictions/search", None).await {
            Ok(_) => Ok(super::SourceHealth::Available),
            Err(e) => Ok(super::health_from_error(&e)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn complete_toc_stable_order_and_locked() {
        let m = manifest("1", include_str!("fixtures/royalroad.html")).unwrap();
        assert_eq!(
            m.chapters.iter().map(|c| c.id.as_str()).collect::<Vec<_>>(),
            vec!["20", "10"]
        );
        assert_eq!(m.chapters[1].availability, Availability::Locked);
        assert_eq!(m.title, "雪 & Fire");
        assert!(
            h::body(include_str!("fixtures/royalroad.html"), ".chapter-content")
                .unwrap()
                .contains("Hello")
        );
        assert!(manifest("1", "<html>removed</html>").is_err());
    }
    #[test]
    fn multiline_json_and_frozen_url_validation() {
        let fixture = include_str!("fixtures/royalroad.html")
            .replace("[{", "[\n{")
            .replace("},{", "},\n{");
        let m = manifest("1", &fixture).unwrap();
        assert_eq!(m.chapters.len(), 2);
        let mut chapter = m.chapters[0].clone();
        assert_eq!(chapter_url(&chapter).unwrap(), chapter.url);
        chapter.url = format!("{ORIGIN}/fiction/chapter/999");
        assert!(chapter_url(&chapter).is_err());
        chapter.url = "https://evil.test/fiction/chapter/20".into();
        assert!(chapter_url(&chapter).is_err());
    }

    #[test]
    fn health_from_error_maps_cf_and_rate_limit() {
        assert_eq!(
            crate::sources::health_from_error(&crate::error::ShioriError::Source(
                SourceError::CloudflareChallenge
            )),
            crate::sources::SourceHealth::Blocked
        );
        assert_eq!(
            crate::sources::health_from_error(&crate::error::ShioriError::Source(
                SourceError::RateLimited
            )),
            crate::sources::SourceHealth::RateLimited
        );
    }
    #[cfg(not(target_os = "android"))]
    #[test]
    fn verification_probe_requires_real_royalroad_html() {
        assert!(!verification_probe_valid(
            r#"{"status":403,"html":"<title>Just a moment...</title>"}"#
        ));
        assert!(!verification_probe_valid(
            r#"{"status":200,"html":"<title>Just a moment...</title><div id='challenge-form'></div>"}"#
        ));
        assert!(verification_probe_valid(
            r#"{"status":200,"html":"<div class='fiction-list'><a href='/fiction/42/test'>Test</a></div>"}"#
        ));
    }
}
