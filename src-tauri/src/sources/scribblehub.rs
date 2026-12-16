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
const ORIGIN: &str = "https://www.scribblehub.com";
const ALLOWED_HOSTS: &[&str] = &["www.scribblehub.com", "scribblehub.com"];
const VERIFY_PROBE: &str = "const r = await fetch('/?s=fantasy&post_type=fictionposts&paged=1', { credentials: 'include' }); const text = await r.text(); return JSON.stringify({ status: r.status, html: text });";

fn verification_probe_valid(raw: &str) -> bool {
    #[cfg(not(target_os = "android"))]
    {
        super::browser_rpc::parse_rpc_html_envelope("ScribbleHub", raw).is_ok_and(|html| {
            html.contains("search_title")
                || html.contains("search_main_box")
                || html.contains("fic_title")
                || html.contains("/series/")
        })
    }
    #[cfg(target_os = "android")]
    {
        let _ = raw;
        false
    }
}

pub struct ScribbleHub {
    transport: h::NovelTransport,
}
impl ScribbleHub {
    pub fn new(cf: Arc<CfClient>) -> Result<Self> {
        Ok(Self {
            transport: h::NovelTransport::new(
                ORIGIN,
                "ScribbleHub",
                "shiori-rpc-scribblehub",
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
fn toc(html: &str) -> Result<Vec<SerialChapterRef>> {
    let doc = Html::parse_document(html);
    let mut rows = Vec::new();
    let mut seen = HashSet::new();
    for a in doc.select(&h::selector("a.toc_a")) {
        let url = h::url(ORIGIN, a.value().attr("href").ok_or(SourceError::Parser)?)?;
        let parsed = url::Url::parse(&url).map_err(|_| SourceError::Parser)?;
        let parts: Vec<_> = parsed.path_segments().ok_or(SourceError::Parser)?.collect();
        let pos = parts
            .iter()
            .position(|p| *p == "chapter")
            .ok_or(SourceError::Parser)?;
        let cid = h::numeric(parts.get(pos + 1).ok_or(SourceError::Parser)?)?.to_owned();
        let series = parts
            .get(1)
            .and_then(|p| p.split('-').next())
            .ok_or(SourceError::Parser)?;
        h::numeric(series)?;
        let id = format!("{series}/{cid}");
        if !seen.insert(id.clone()) {
            continue;
        }
        rows.push(SerialChapterRef {
            id,
            ordinal: 0,
            title: a.text().collect::<String>().trim().into(),
            url,
            availability: Availability::Available,
        });
    }
    // WordPress chapter post IDs increase with creation, independently of the user's TOC sort cookie.
    // shortcut: creation order is publication order, upgrade if ScribbleHub supports reordered/backdated releases.
    rows.sort_by_key(|row| {
        row.id
            .rsplit('/')
            .next()
            .and_then(|id| id.parse::<u64>().ok())
            .unwrap_or(u64::MAX)
    });
    for (i, row) in rows.iter_mut().enumerate() {
        row.ordinal = i as u32 + 1;
    }
    if rows.is_empty() {
        return Err(SourceError::Parser.into());
    }
    Ok(rows)
}
fn chapter_url(chapter: &SerialChapterRef) -> Result<String> {
    let (series, cid) = chapter
        .id
        .split_once('/')
        .ok_or(SourceError::InvalidResponse)?;
    h::numeric(series)?;
    h::numeric(cid)?;
    let absolute = h::url(ORIGIN, &chapter.url)?;
    let parsed = url::Url::parse(&absolute).map_err(|_| SourceError::InvalidResponse)?;
    let parts: Vec<_> = parsed
        .path_segments()
        .ok_or(SourceError::InvalidResponse)?
        .collect();
    let valid = match parts.as_slice() {
        ["read", story, "chapter", id, rest @ ..] => {
            story.split('-').next() == Some(series)
                && *id == cid
                && (rest.is_empty() || rest == &[""])
        }
        _ => false,
    };
    if !valid || parsed.query().is_some() {
        return Err(SourceError::InvalidResponse.into());
    }
    Ok(absolute)
}
#[async_trait]
impl Source for ScribbleHub {
    fn as_any(&self) -> &dyn std::any::Any {
        self
    }
    fn meta(&self) -> SourceMeta {
        SourceMeta {
            id: "scribblehub".into(),
            name: "ScribbleHub".into(),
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
        let q = url::form_urlencoded::Serializer::new(String::new())
            .append_pair("s", query)
            .append_pair("post_type", "fictionposts")
            .append_pair("paged", &page.max(1).to_string())
            .finish();
        let html = self.transport.fetch_path(&format!("/?{q}"), None).await?;
        h::search(
            &html,
            ORIGIN,
            "scribblehub",
            ".search_title a[href], .search_main_box a[href], .fic_title a[href]",
            "series",
        )
    }
    async fn get_serial_manifest(&self, id: &str) -> Result<SerialManifest> {
        h::numeric(id)?;
        let html = self.transport.fetch_path(&format!("/series/{id}/"), None).await?;
        let (title, author) = {
            let doc = Html::parse_document(&html);
            (h::text(&doc, ".fic_title"), h::text(&doc, ".auth_name_fic"))
        };
        if title.is_empty() {
            return Err(SourceError::Parser.into());
        }
        let all = self
            .transport
            .fetch_path(
                "/wp-admin/admin-ajax.php",
                Some(format!(
                    "action=wi_getreleases_pagination&pagenum=-1&mypostid={id}"
                )),
            )
            .await?;
        Ok(SerialManifest {
            source_id: "scribblehub".into(),
            content_id: id.into(),
            title,
            authors: if author.is_empty() {
                vec![]
            } else {
                vec![author]
            },
            language: "en".into(),
            chapters: toc(&all)?,
        })
    }
    async fn get_chapter_html(&self, chapter: &SerialChapterRef) -> Result<SerialChapterHtml> {
        let source_url = chapter_url(chapter)?;
        let html = self.transport.fetch_path(&source_url, None).await?;
        Ok(SerialChapterHtml {
            chapter_id: chapter.id.clone(),
            source_url,
            html: h::body(&html, "#chp_raw")?,
        })
    }
    async fn get_chapters(&self, id: &str) -> Result<Vec<Chapter>> {
        Ok(h::chapters(
            "scribblehub",
            id,
            self.get_serial_manifest(id).await?.chapters,
        ))
    }
    async fn get_pages(&self, _: &str) -> Result<Vec<Page>> {
        Err(h::unsupported())
    }
    async fn health_check(&self) -> Result<super::SourceHealth> {
        match self.transport.fetch_path("/series-finder/", None).await {
            Ok(_) => Ok(super::SourceHealth::Available),
            Err(e) => Ok(super::health_from_error(&e)),
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn full_ajax_toc_and_unicode_body() {
        let fixture = include_str!("fixtures/scribblehub.html");
        let rows = toc(fixture).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].id, "1/10");
        assert_eq!(rows[1].ordinal, 2);
        assert!(h::body(fixture, "#chp_raw").unwrap().contains("雪"));
        assert!(toc("0").is_err());
    }
    #[test]
    fn session_sort_and_slug_do_not_change_identity() {
        let ascending = toc(include_str!("fixtures/scribblehub-ascending.html")).unwrap();
        let descending = toc(include_str!("fixtures/scribblehub.html")).unwrap();
        assert_eq!(
            ascending
                .iter()
                .map(|c| (&c.id, c.ordinal))
                .collect::<Vec<_>>(),
            descending
                .iter()
                .map(|c| (&c.id, c.ordinal))
                .collect::<Vec<_>>()
        );
        assert!(ascending[0].url.contains("new-slug"));
    }
    #[test]
    fn frozen_chapter_url_needs_no_manifest_or_network() {
        let mut chapter = toc(include_str!("fixtures/scribblehub.html"))
            .unwrap()
            .remove(0);
        assert_eq!(chapter_url(&chapter).unwrap(), chapter.url);
        chapter.url = format!("{ORIGIN}/read/2-wrong-series/chapter/10/");
        assert!(chapter_url(&chapter).is_err());
        chapter.url = format!("{ORIGIN}/read/1-snow/chapter/999/");
        assert!(chapter_url(&chapter).is_err());
        chapter.url = "file:///read/1-snow/chapter/10/".into();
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
    fn verification_probe_requires_real_scribblehub_html() {
        assert!(!verification_probe_valid(
            r#"{"status":403,"html":"<title>Just a moment...</title>"}"#
        ));
        assert!(!verification_probe_valid(
            r#"{"status":200,"html":"<div></div>"}"#
        ));
        assert!(verification_probe_valid(
            r#"{"status":200,"html":"<div class='search_main_box'><a href='/series/42/test/'>Test</a></div>"}"#
        ));
    }
}
