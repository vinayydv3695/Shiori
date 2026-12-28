use std::sync::Arc;
use tauri::State;

use crate::error::ShioriError;
use crate::services::rss_scheduler::RssScheduler;
use crate::services::rss_service::{DailyEpubOptions, RssArticle, RssFeed, RssService};
use crate::utils::validate;

fn validate_interval_hours(check_interval_hours: Option<i32>) -> crate::error::Result<i32> {
    let hours = check_interval_hours.unwrap_or(24);
    if !(1..=168).contains(&hours) {
        return Err(ShioriError::Validation(
            "check_interval_hours must be between 1 and 168".to_string(),
        ));
    }
    Ok(hours)
}

fn validate_feed_batch_inputs(
    urls: &[String],
    check_interval_hours: Option<i32>,
) -> crate::error::Result<i32> {
    let interval = validate_interval_hours(check_interval_hours)?;
    for url in urls {
        validate::require_valid_url(url, "feed URL")?;
    }
    Ok(interval)
}

/// Add a new RSS feed
#[tauri::command]
pub async fn add_rss_feed(
    service: State<'_, Arc<RssService>>,
    url: String,
    check_interval_hours: Option<i32>,
) -> crate::error::Result<i64> {
    validate::require_valid_url(&url, "feed URL")?;
    let interval = validate_interval_hours(check_interval_hours)?;
    service
        .add_feed(&url, interval)
        .await
        .map_err(|e| ShioriError::Other(e.to_string()))
}

/// Add multiple RSS feeds in batch
#[tauri::command]
pub async fn add_rss_feeds_batch(
    service: State<'_, Arc<RssService>>,
    urls: Vec<String>,
    check_interval_hours: Option<i32>,
) -> crate::error::Result<Vec<(String, bool, String)>> {
    let interval = validate_feed_batch_inputs(&urls, check_interval_hours)?;
    let results = service
        .add_feeds_batch(&urls, interval)
        .await
        .map_err(|e| ShioriError::Other(e.to_string()))?;

    Ok(results
        .into_iter()
        .map(|(url, res)| match res {
            Ok(id) => (url, true, id.to_string()),
            Err(e) => (url, false, e.to_string()),
        })
        .collect())
}

/// Search online RSS directory for any keyword or topic
#[tauri::command]
pub async fn search_online_rss_feeds(
    service: State<'_, Arc<RssService>>,
    query: String,
    count: Option<usize>,
) -> crate::error::Result<Vec<crate::services::rss_service::DiscoveredFeedResult>> {
    validate::require_non_empty(&query, "query")?;
    service
        .search_online_feeds(&query, count.unwrap_or(30))
        .await
        .map_err(|e| ShioriError::Other(e.to_string()))
}

/// Get feed by ID
#[tauri::command]
pub async fn get_rss_feed(
    service: State<'_, Arc<RssService>>,
    feed_id: i64,
) -> crate::error::Result<Option<RssFeed>> {
    validate::require_positive_id(feed_id, "feed_id")?;
    service
        .get_feed(feed_id)
        .map_err(|e| ShioriError::Other(e.to_string()))
}

/// List all RSS feeds
#[tauri::command]
pub async fn list_rss_feeds(
    service: State<'_, Arc<RssService>>,
    active_only: Option<bool>,
) -> crate::error::Result<Vec<RssFeed>> {
    service
        .list_feeds(active_only.unwrap_or(false))
        .map_err(|e| ShioriError::Other(e.to_string()))
}

/// Update feed metadata
#[tauri::command]
pub async fn update_rss_feed(
    service: State<'_, Arc<RssService>>,
    feed_id: i64,
    title: Option<String>,
    check_interval_hours: Option<i32>,
) -> crate::error::Result<()> {
    validate::require_positive_id(feed_id, "feed_id")?;
    if let Some(ref t) = title {
        validate::require_non_empty(t, "title")?;
        validate::require_max_length(t, 500, "title")?;
    }
    if let Some(hours) = check_interval_hours {
        if hours < 1 || hours > 168 {
            return Err(ShioriError::Validation(
                "check_interval_hours must be between 1 and 168".to_string(),
            ));
        }
    }
    service
        .update_feed(feed_id, title, check_interval_hours)
        .map_err(|e| ShioriError::Other(e.to_string()))
}

/// Delete an RSS feed
#[tauri::command]
pub async fn delete_rss_feed(
    service: State<'_, Arc<RssService>>,
    feed_id: i64,
) -> crate::error::Result<()> {
    validate::require_positive_id(feed_id, "feed_id")?;
    service
        .delete_feed(feed_id)
        .map_err(|e| ShioriError::Other(e.to_string()))
}

/// Toggle feed active status
#[tauri::command]
pub async fn toggle_rss_feed(
    service: State<'_, Arc<RssService>>,
    feed_id: i64,
) -> crate::error::Result<bool> {
    validate::require_positive_id(feed_id, "feed_id")?;
    service
        .toggle_feed(feed_id)
        .map_err(|e| ShioriError::Other(e.to_string()))
}

/// Update a specific feed (fetch new articles)
#[tauri::command]
pub async fn update_rss_feed_articles(
    service: State<'_, Arc<RssService>>,
    feed_id: i64,
) -> crate::error::Result<usize> {
    validate::require_positive_id(feed_id, "feed_id")?;
    service
        .reset_feed_failures(feed_id)
        .map_err(|e| ShioriError::Other(e.to_string()))?;
    service
        .update_feed_articles(feed_id)
        .await
        .map_err(|e| ShioriError::Other(e.to_string()))
}

/// Update all active feeds
#[tauri::command]
pub async fn update_all_rss_feeds(
    service: State<'_, Arc<RssService>>,
) -> crate::error::Result<Vec<(i64, bool, String)>> {
    let results = service
        .update_all_feeds()
        .await
        .map_err(|e| ShioriError::Other(e.to_string()))?;

    Ok(results
        .into_iter()
        .map(|(id, result)| match result {
            Ok(count) => (id, true, format!("{} new articles", count)),
            Err(e) => (id, false, e.to_string()),
        })
        .collect())
}

#[tauri::command]
pub async fn get_rss_article_page(
    service: State<'_, Arc<RssService>>,
    article_id: i64,
) -> crate::error::Result<(String, String)> {
    validate::require_positive_id(article_id, "article_id")?;
    tokio::time::timeout(std::time::Duration::from_secs(12), service.article_page(article_id))
        .await
        .map_err(|_| ShioriError::Other("Article request timed out".into()))?
        .map_err(|_| ShioriError::Other("Unable to load article".into()))
}

/// Get unread articles
#[tauri::command]
pub async fn get_unread_articles(
    service: State<'_, Arc<RssService>>,
    feed_id: Option<i64>,
    limit: Option<usize>,
) -> crate::error::Result<Vec<RssArticle>> {
    service
        .get_unread_articles(feed_id, limit)
        .map_err(|e| ShioriError::Other(e.to_string()))
}

/// Mark article as read
#[tauri::command]
pub async fn mark_article_read(
    service: State<'_, Arc<RssService>>,
    article_id: i64,
) -> crate::error::Result<()> {
    validate::require_positive_id(article_id, "article_id")?;
    service
        .mark_article_read(article_id)
        .map_err(|e| ShioriError::Other(e.to_string()))
}

/// Mark all articles as read
#[tauri::command]
pub async fn mark_all_rss_articles_read(
    service: State<'_, Arc<RssService>>,
    feed_id: Option<i64>,
) -> crate::error::Result<()> {
    service
        .mark_all_articles_read(feed_id)
        .map_err(|e| ShioriError::Other(e.to_string()))
}

/// Generate daily EPUB from unread articles
#[tauri::command]
pub async fn generate_daily_epub(
    service: State<'_, Arc<RssService>>,
    title: Option<String>,
    author: Option<String>,
    max_articles: Option<usize>,
    feeds: Option<Vec<i64>>,
) -> crate::error::Result<String> {
    let options = DailyEpubOptions {
        title: title.unwrap_or_else(|| {
            format!("Daily Reading - {}", chrono::Utc::now().format("%Y-%m-%d"))
        }),
        author: author.unwrap_or_else(|| "Shiori RSS".to_string()),
        max_articles,
        min_articles: Some(1),
        feeds,
    };

    let path = service
        .generate_daily_epub(options)
        .await
        .map_err(|e| ShioriError::Other(e.to_string()))?;

    Ok(path.to_string_lossy().to_string())
}

/// Manually trigger feed update via scheduler
#[tauri::command]
pub async fn trigger_feed_update(
    scheduler: State<'_, Arc<tokio::sync::Mutex<Option<RssScheduler>>>>,
) -> crate::error::Result<()> {
    let guard = scheduler.lock().await;
    match guard.as_ref() {
        None => Err(ShioriError::Other(
            "RSS scheduler is still initializing, try again shortly".into(),
        )),
        Some(s) => s
            .trigger_feed_update()
            .await
            .map_err(|e| ShioriError::Other(e.to_string())),
    }
}

/// Manually trigger daily EPUB generation via scheduler
#[tauri::command]
pub async fn trigger_daily_epub_generation(
    scheduler: State<'_, Arc<tokio::sync::Mutex<Option<RssScheduler>>>>,
) -> crate::error::Result<String> {
    let guard = scheduler.lock().await;
    match guard.as_ref() {
        None => Err(ShioriError::Other(
            "RSS scheduler is still initializing, try again shortly".into(),
        )),
        Some(s) => {
            let path = s
                .trigger_daily_epub(None)
                .await
                .map_err(|e| ShioriError::Other(e.to_string()))?;
            Ok(path.to_string_lossy().to_string())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn batch_validation_rejects_bad_urls_and_out_of_range_intervals() {
        assert!(validate_feed_batch_inputs(
            &["https://example.com/rss".to_string()],
            Some(0)
        )
        .is_err());
        assert!(validate_feed_batch_inputs(
            &["https://example.com/rss".to_string()],
            Some(200)
        )
        .is_err());
        assert!(validate_feed_batch_inputs(
            &["file:///etc/passwd".to_string()],
            Some(24)
        )
        .is_err());
        assert!(validate_feed_batch_inputs(
            &["not-a-url".to_string()],
            Some(24)
        )
        .is_err());
        assert_eq!(
            validate_feed_batch_inputs(
                &["https://example.com/feed.xml".to_string()],
                None
            )
            .unwrap(),
            24
        );
    }
}
