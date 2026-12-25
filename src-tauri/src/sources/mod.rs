use std::collections::HashMap;

use async_trait::async_trait;
use serde::{Deserialize, Serialize};

use crate::error::{Result, ShioriError};

pub mod annas_archive;
pub mod browser_rpc;
pub mod cache;
pub mod challenge;
pub mod libgen;
pub mod mangadex;
pub mod mangafire;
pub mod manhwahub;
pub mod nyaa;
mod novel_http;
pub mod registry;
pub mod royalroad;
pub mod scribblehub;
pub mod serial;
pub mod source_error;
pub mod toongod;
pub mod toonily;
pub mod toontop;
pub mod torrent_csv;
pub mod weebrook;

pub use source_error::SourceError;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum ContentType {
    Manga,
    Book,
}

/// Shared redirect policy for online source HTTP clients: caps redirects at 10 hops
/// and validates every redirect target against [`crate::is_safe_url`] (HTTPS + public IP)
/// to block SSRF redirects onto internal/private addresses or non-HTTPS schemes.
pub(crate) fn safe_redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 10 {
            attempt.stop()
        } else if !crate::is_safe_url(attempt.url().as_str()) {
            attempt.error("Redirect blocked to unsafe or non-HTTPS URL")
        } else {
            attempt.follow()
        }
    })
}

/// Map a source fetch error into a [`SourceHealth`] probe outcome without
/// duplicating Cloudflare/rate-limit string checks across adapters.
pub(crate) fn health_from_error(err: &ShioriError) -> SourceHealth {
    match err {
        ShioriError::Source(SourceError::CloudflareChallenge) => SourceHealth::Blocked,
        ShioriError::Source(SourceError::RateLimited) => SourceHealth::RateLimited,
        _ => {
            let msg = err.to_string();
            if msg == SourceError::CloudflareChallenge.user_message()
                || msg.contains("Cloudflare")
                || msg.contains("blocking")
            {
                SourceHealth::Blocked
            } else if msg.contains("429")
                || msg.contains("rate limit")
                || msg.contains("rate-limit")
            {
                SourceHealth::RateLimited
            } else {
                SourceHealth::Unavailable
            }
        }
    }
}

/// Health state of a source, reported by `Source::health_check`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum SourceHealth {
    Available,
    Unavailable,
    Blocked,
    RateLimited,
    Unknown,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceMeta {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub version: String,
    pub content_type: ContentType,
    pub supports_search: bool,
    pub supports_download: bool,
    pub requires_api_key: bool,
    pub nsfw: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResult {
    pub id: String,
    pub title: String,
    pub cover_url: Option<String>,
    pub description: Option<String>,
    pub source_id: String,
    pub extra: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchResponse {
    pub items: Vec<SearchResult>,
    pub total: Option<u32>,
    pub offset: Option<u32>,
    pub limit: Option<u32>,
    pub diagnostics: Option<SourceSearchDiagnostics>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MirrorAttemptDiagnostic {
    pub mirror: String,
    pub success: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SourceSearchDiagnostics {
    pub source_id: String,
    pub source_name: Option<String>,
    pub selected_mirror: Option<String>,
    pub selected_base: Option<String>,
    pub attempted_mirrors: Vec<MirrorAttemptDiagnostic>,
    pub duration_ms: u64,
    pub result_count: u32,
    pub retries_used: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Chapter {
    pub id: String,
    pub title: String,
    pub number: f32,
    pub volume: Option<String>,
    pub uploaded_at: Option<String>,
    pub source_id: String,
    pub content_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub index: u32,
    pub url: String,
}

#[async_trait]
pub trait Source: Send + Sync {
    fn as_any(&self) -> &dyn std::any::Any;
    fn meta(&self) -> SourceMeta;
    async fn search(&self, query: &str, page: u32) -> Result<Vec<SearchResult>>;
    async fn search_with_meta(
        &self,
        query: &str,
        page: u32,
        _limit: u32,
    ) -> Result<SearchResponse> {
        let items = self.search(query, page).await?;
        Ok(SearchResponse {
            items,
            total: None,
            offset: None,
            limit: None,
            diagnostics: None,
        })
    }
    async fn browse(
        &self,
        _mode: &str,
        _page: u32,
        _limit: u32,
        _genres: Option<Vec<String>>,
        _types: Option<Vec<String>>,
    ) -> Result<Vec<SearchResult>> {
        Err(ShioriError::UnsupportedFeature(
            "Browse is not supported by this source".to_string(),
        ))
    }
    async fn get_chapters(&self, content_id: &str) -> Result<Vec<Chapter>>;
    async fn get_pages(&self, chapter_id: &str) -> Result<Vec<Page>>;

    async fn get_serial_manifest(&self, _content_id: &str) -> Result<serial::SerialManifest> {
        Err(ShioriError::UnsupportedFeature("Serial chapters are not supported by this source".into()))
    }

    async fn get_chapter_html(&self, _chapter: &serial::SerialChapterRef) -> Result<serial::SerialChapterHtml> {
        Err(ShioriError::UnsupportedFeature("Chapter text is not supported by this source".into()))
    }

    /// Probe whether the source is reachable. Default: `Unknown` when no active
    /// probe is implemented so unverified/offline sources do not falsely claim `Available`.
    /// Sources with a real probe override this; failures should be mapped to
    /// [`SourceHealth`] via `challenge::detect_challenge` where possible.
    async fn health_check(&self) -> Result<SourceHealth> {
        Ok(SourceHealth::Unknown)
    }
}
pub mod manhwaread;

#[cfg(test)]
mod live_checks;
