use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use tauri::{Emitter, Manager, State};
use tauri_plugin_store::StoreExt;

use serde::Serialize;

use crate::error::{Result, ShioriError};
use crate::sources::annas_archive::{AnnasArchiveConfig, AnnasArchiveSource, DownloadType};
use crate::sources::{
    Chapter, ContentType, Page, SearchResponse, SearchResult, SourceError, SourceHealth, SourceMeta,
    SourceSearchDiagnostics,
};

/// TTLs for the shared command-layer response cache (all sources).
const SEARCH_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const BROWSE_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const CHAPTERS_CACHE_TTL: Duration = Duration::from_secs(30 * 60);
const PAGES_CACHE_TTL: Duration = Duration::from_secs(60 * 60);

/// Guard helper: fetch a source from the registry and verify it is enabled.
/// Disabled sources fail with [`SourceError::SourceDisabled`] so the frontend
/// can show the enable hint instead of a raw network error.
///
/// Free function over `&SourceRegistry` (no tauri `State`) so it is
/// unit-testable without a Tauri runtime.
fn ensure_enabled(
    registry: &crate::sources::registry::SourceRegistry,
    source_id: &str,
) -> Result<std::sync::Arc<dyn crate::sources::Source>> {
    let source = registry
        .get(source_id)
        .ok_or_else(|| ShioriError::Validation(format!("Unknown source: {}", source_id)))?;
    if !registry.is_enabled(source_id) {
        return Err(SourceError::SourceDisabled.into());
    }
    Ok(source)
}

async fn get_enabled_source(
    state: &State<'_, crate::AppState>,
    source_id: &str,
) -> Result<std::sync::Arc<dyn crate::sources::Source>> {
    let registry = state.plugin_registry.read().await;
    ensure_enabled(&registry, source_id)
}

#[tauri::command]
pub async fn list_sources(state: State<'_, crate::AppState>) -> Result<Vec<SourceMeta>> {
    let registry = state.plugin_registry.read().await;
    Ok(registry.list())
}

#[tauri::command]
pub async fn list_sources_by_type(
    state: State<'_, crate::AppState>,
    content_type: String,
) -> Result<Vec<SourceMeta>> {
    let normalized = content_type.trim().to_ascii_lowercase();
    let parsed = match normalized.as_str() {
        "manga" => ContentType::Manga,
        "book" => ContentType::Book,
        _ => {
            return Err(ShioriError::Validation(format!(
                "Unsupported content type: {}",
                content_type
            )))
        }
    };

    let registry = state.plugin_registry.read().await;
    Ok(registry.list_by_type(parsed))
}

/// Enable or disable a source in the backend registry. The frontend keeps
/// its own mirror of the flag; this is the authoritative one.
#[tauri::command]
pub async fn source_set_enabled(
    state: State<'_, crate::AppState>,
    source_id: String,
    enabled: bool,
) -> Result<bool> {
    let mut registry = state.plugin_registry.write().await;
    registry.set_enabled(&source_id, enabled)?;
    log::info!("[sources] {} {} {}", source_id, if enabled { "enabled" } else { "disabled" }, "by user");
    Ok(enabled)
}

/// Probe a source's health. Wrapped in a 15s timeout: a hanging probe is
/// reported as `Unavailable` rather than blocking the caller.
#[tauri::command]
pub async fn source_health(
    state: State<'_, crate::AppState>,
    source_id: String,
) -> Result<SourceHealth> {
    let source = {
        let registry = state.plugin_registry.read().await;
        registry
            .get(&source_id)
            .ok_or_else(|| ShioriError::Validation(format!("Unknown source: {}", source_id)))?
    };

    match tokio::time::timeout(std::time::Duration::from_secs(15), source.health_check()).await {
        Ok(Ok(health)) => Ok(health),
        Ok(Err(e)) => {
            log::warn!("[sources] health_check for {} failed: {}", source_id, e);
            Ok(SourceHealth::Unavailable)
        }
        Err(_) => {
            log::warn!("[sources] health_check for {} timed out", source_id);
            Ok(SourceHealth::Unavailable)
        }
    }
}

/// Bulk health probe: runs every source's `health_check` concurrently,
/// each wrapped in the same 15s timeout as `source_health`. Returns a
/// source_id -> health map. Used for background warm-up (Slice 8).
#[tauri::command]
pub async fn source_health_all(
    state: State<'_, crate::AppState>,
) -> Result<std::collections::HashMap<String, SourceHealth>> {
    use futures::future::join_all;

    let registry = state.plugin_registry.read().await;
    let sources = registry.get_all();
    drop(registry);

    let futs = sources.iter().map(|s| {
        tokio::time::timeout(
            std::time::Duration::from_secs(15),
            s.health_check(),
        )
    });
    let results = join_all(futs).await;

    let mut out = std::collections::HashMap::new();
    for (source, res) in sources.iter().zip(results) {
        let health = match res {
            Ok(Ok(h)) => h,
            Ok(Err(e)) => {
                log::warn!("[sources] health_check for {} failed: {}", source.meta().id, e);
                SourceHealth::Unavailable
            }
            Err(_) => SourceHealth::Unavailable,
        };
        out.insert(source.meta().id, health);
    }
    Ok(out)
}

#[tauri::command]
pub async fn plugin_search(
    state: State<'_, crate::AppState>,
    source_id: String,
    query: String,
    page: Option<u32>,
) -> Result<Vec<SearchResult>> {
    let source = get_enabled_source(&state, &source_id).await?;
    let cache = state.source_response_cache.clone();
    let disk = state.source_disk_cache.clone();
    let key = format!("{}|search|{}|{}", source_id, query, page.unwrap_or(1));

    cache
        .get_or_fetch(&key, SEARCH_CACHE_TTL, async {
            disk.get_or_fetch(&key, SEARCH_CACHE_TTL, async {
                source.search(&query, page.unwrap_or(1)).await
            })
            .await
        })
        .await
}

#[tauri::command]
pub async fn plugin_search_with_meta(
    state: State<'_, crate::AppState>,
    source_id: String,
    query: String,
    page: Option<u32>,
    limit: Option<u32>,
) -> Result<SearchResponse> {
    let source = get_enabled_source(&state, &source_id).await?;
    let cache = state.source_response_cache.clone();
    let disk = state.source_disk_cache.clone();
    let key = format!(
        "{}|search|{}|{}|{}",
        source_id,
        query,
        page.unwrap_or(1),
        limit.unwrap_or(20)
    );

    cache
        .get_or_fetch(&key, SEARCH_CACHE_TTL, async {
            disk.get_or_fetch(&key, SEARCH_CACHE_TTL, async {
                let source_meta = source.meta();
                let started = Instant::now();
                let mut response = source
                    .search_with_meta(&query, page.unwrap_or(1), limit.unwrap_or(20))
                    .await?;
                let duration_ms = started.elapsed().as_millis() as u64;

                if response.diagnostics.is_none() {
                    response.diagnostics = Some(SourceSearchDiagnostics {
                        source_id: source_id.clone(),
                        source_name: Some(source_meta.name),
                        selected_mirror: None,
                        selected_base: None,
                        attempted_mirrors: vec![],
                        duration_ms,
                        result_count: response.items.len() as u32,
                        retries_used: None,
                    });
                }

                Ok(response)
            })
            .await
        })
        .await
}

#[tauri::command]
pub async fn plugin_browse(
    state: State<'_, crate::AppState>,
    source_id: String,
    mode: String,
    page: Option<u32>,
    limit: Option<u32>,
    genres: Option<Vec<String>>,
    types: Option<Vec<String>>,
) -> Result<Vec<SearchResult>> {
    let source = get_enabled_source(&state, &source_id).await?;
    let cache = state.source_response_cache.clone();
    let disk = state.source_disk_cache.clone();
    let key = format!(
        "{}|browse|{}|{}|{}|{}|{}",
        source_id,
        mode,
        page.unwrap_or(1),
        limit.unwrap_or(20),
        genres.clone().unwrap_or_default().join(","),
        types.clone().unwrap_or_default().join(",")
    );

    cache
        .get_or_fetch(&key, BROWSE_CACHE_TTL, async {
            disk.get_or_fetch(&key, BROWSE_CACHE_TTL, async {
                source
                    .browse(&mode, page.unwrap_or(1), limit.unwrap_or(20), genres, types)
                    .await
            })
            .await
        })
        .await
}

#[tauri::command]
pub async fn plugin_get_chapters(
    state: State<'_, crate::AppState>,
    source_id: String,
    content_id: String,
) -> Result<Vec<Chapter>> {
    let source = get_enabled_source(&state, &source_id).await?;
    let cache = state.source_response_cache.clone();
    let disk = state.source_disk_cache.clone();
    // Pre-1.0.54 ToonTop entries cache only the 50-chapter title preview.
    let key = if source_id == "toontop" {
        format!("toontop|chapters-v2|{content_id}")
    } else {
        format!("{source_id}|chapters|{content_id}")
    };

    cache
        .get_or_fetch(&key, CHAPTERS_CACHE_TTL, async {
            disk.get_or_fetch(&key, CHAPTERS_CACHE_TTL, async {
                source.get_chapters(&content_id).await
            })
            .await
        })
        .await
}

#[tauri::command]
pub async fn plugin_get_pages(
    state: State<'_, crate::AppState>,
    source_id: String,
    chapter_id: String,
) -> Result<Vec<Page>> {
    let source = get_enabled_source(&state, &source_id).await?;
    let cache = state.source_response_cache.clone();
    let disk = state.source_disk_cache.clone();
    let key = format!("{}|pages|{}", source_id, chapter_id);

    cache
        .get_or_fetch(&key, PAGES_CACHE_TTL, async {
            disk.get_or_fetch(&key, PAGES_CACHE_TTL, async {
                source.get_pages(&chapter_id).await
            })
            .await
        })
        .await
}

#[derive(serde::Serialize)]
pub struct OnlineCacheStats {
    pub source: crate::services::source_cache::CacheStats,
    pub images: crate::services::source_cache::CacheStats,
}

/// Combined stats for the settings UI (Slice 9): entries + bytes per cache.
#[tauri::command]
pub async fn get_online_cache_stats(
    state: State<'_, crate::AppState>,
) -> Result<OnlineCacheStats> {
    Ok(OnlineCacheStats {
        source: state.source_disk_cache.stats(),
        images: state.image_disk_cache.stats(),
    })
}

/// Clear one or both online caches from the settings UI.
#[tauri::command]
pub async fn clear_online_cache(
    state: State<'_, crate::AppState>,
    which: String,
) -> Result<()> {
    match which.as_str() {
        "source" => state.source_disk_cache.clear(),
        "images" => state.image_disk_cache.clear(),
        "all" => {
            state.source_disk_cache.clear();
            state.image_disk_cache.clear();
        }
        other => {
            return Err(ShioriError::Validation(format!(
                "Unknown cache: {}",
                other
            )))
        }
    }
    log::info!("[online-cache] cleared ({})", which);
    Ok(())
}

fn infer_image_ext(bytes: &[u8], content_type: Option<&str>) -> &'static str {
    if let Some((_, ext)) = crate::conversion::utils::detect_image_format(bytes) {
        return ext;
    }
    if let Some(ct) = content_type.map(|s| s.to_ascii_lowercase()) {
        if ct.contains("image/png") {
            return "png";
        } else if ct.contains("image/webp") {
            return "webp";
        } else if ct.contains("image/gif") {
            return "gif";
        } else if ct.contains("image/avif") {
            return "avif";
        }
    }
    "jpg"
}

fn clamp_cbz_stem(safe_manga: &str, safe_chap: &str) -> String {
    const MAX_STEM_BYTES: usize = 200;
    let raw = format!("{} - {}", safe_manga.trim(), safe_chap.trim());
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "chapter".to_string();
    }
    if trimmed.len() <= MAX_STEM_BYTES {
        return trimmed.to_string();
    }
    let mut end = MAX_STEM_BYTES;
    while end > 0 && !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    let clamped = trimmed[..end].trim_end();
    if clamped.is_empty() {
        "chapter".to_string()
    } else {
        clamped.to_string()
    }
}

fn should_attach_anna_cookie(host: &str, configured_host: Option<&str>) -> bool {
    AnnasArchiveSource::is_anna_host(host)
        || configured_host.is_some_and(|ch| host.eq_ignore_ascii_case(ch))
}

fn should_attach_rapidapi_key(host: &str, configured_host: Option<&str>) -> bool {
    host.eq_ignore_ascii_case("annas-archive-api.p.rapidapi.com")
        || should_attach_anna_cookie(host, configured_host)
}

#[tauri::command]
pub async fn plugin_download_chapter(
    app_handle: tauri::AppHandle,
    state: State<'_, crate::AppState>,
    source_id: String,
    chapter_id: String,
    dest_dir: String,
) -> Result<Vec<String>> {
    crate::utils::validate::require_safe_path(&dest_dir, "dest_dir")?;

    let registry = state.plugin_registry.read().await;
    let source = ensure_enabled(&registry, &source_id)?;

    let _download_guard =
        crate::ActiveDownloads::increment(app_handle.state::<crate::ActiveDownloads>());

    let pages = source.get_pages(&chapter_id).await?;
    let dest = PathBuf::from(dest_dir);
    tokio::fs::create_dir_all(&dest).await?;

    let user_agent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";

    let referer = match source_id.as_str() {
        "toongod" => Some("https://www.toongod.org/"),
        "mangadex" => Some("https://mangadex.org/"),
        _ => None,
    };

    let mut written = Vec::new();
    for (idx, page) in pages.iter().enumerate() {
        if idx > 0 && source_id != "mangafire" {
            // Rate limiting: sleep 250ms between page downloads to prevent hammering the source
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }

        crate::validate_fetch_url(&page.url)?;

        let response = crate::guarded_request_with(
            reqwest::Method::GET,
            &page.url,
            true,
            |mut req| {
                req = req.header(reqwest::header::USER_AGENT, user_agent);
                if let Some(ref_url) = referer {
                    req = req.header(reqwest::header::REFERER, ref_url);
                }
                req
            },
        )
        .await
        .map_err(|e| ShioriError::Other(format!("Failed to download page {}: {}", idx, e)))?;

        if !response.status().is_success() {
            return Err(ShioriError::Other(format!(
                "Page {} download failed with status {}",
                idx,
                response.status()
            )));
        }

        let content_type = response
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);

        let bytes = response
            .bytes()
            .await
            .map_err(|e| ShioriError::Other(format!("Failed reading page {} bytes: {}", idx, e)))?;

        let ext = infer_image_ext(&bytes, content_type.as_deref());
        let file_path = dest.join(format!("{:03}.{}", idx + 1, ext));
        tokio::fs::write(&file_path, &bytes).await?;
        written.push(file_path.to_string_lossy().to_string());
    }

    Ok(written)
}

#[tauri::command]
pub async fn set_source_config(
    app_handle: tauri::AppHandle,
    source_id: String,
    key: String,
    value: String,
) -> Result<bool> {
    let store = app_handle
        .store("sources.json")
        .map_err(|e| ShioriError::Other(format!("Failed to open source store: {}", e)))?;

    let storage_key = format!("{}.{}", source_id, key);
    store.set(storage_key, serde_json::Value::String(value.clone()));
    store
        .save()
        .map_err(|e| ShioriError::Other(format!("Failed to save source config: {}", e)))?;

    Ok(true)
}

#[tauri::command]
pub async fn proxy_manga_image(
    state: State<'_, crate::AppState>,
    cf_state: State<'_, crate::cloudflare::commands::CloudflareState>,
    source_id: String,
    image_url: String,
) -> Result<tauri::ipc::Response> {
    // Same enable gate as every other source command: a disabled source must
    // not keep serving images.
    let registry = state.plugin_registry.read().await;
    ensure_enabled(&registry, &source_id)?;
    drop(registry);

    // Image disk cache (Slice 4): serve cached bytes without re-downloading.
    let image_cache = state.image_disk_cache.clone();
    if let Some(cached) = image_cache.get(&source_id, &image_url) {
        log::debug!("[proxy] image cache hit ({})", source_id);
        return Ok(tauri::ipc::Response::new(cached));
    }

    let session_headers = crate::cloudflare::commands::session_headers_for_image(
        &cf_state.store,
        &source_id,
        &image_url,
    );
    let referer = source_referer_for(&source_id);

    static HTTP_CLIENT: once_cell::sync::Lazy<reqwest::Client> = once_cell::sync::Lazy::new(|| {
        reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(10))
            .build()
            .unwrap_or_default()
    });

    let mut response = crate::guarded_get_with(&HTTP_CLIENT, &image_url, |req| {
        apply_manga_image_headers(req, &source_id, &image_url, session_headers.as_ref(), referer)
    })
    .await
    .map_err(|e| ShioriError::Other(format!("Failed to fetch image: {}", e)))?;

    if !response.status().is_success() {
        return Err(ShioriError::Other(format!(
            "Image fetch failed with status {}",
            response.status()
        )));
    }

    // Cap the body at 25MB to avoid memory exhaustion.
    let mut bytes = Vec::new();
    let max_body: usize = 25 * 1024 * 1024; // 25MB
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|e| ShioriError::Other(format!("Failed to read image bytes: {}", e)))?
    {
        if bytes.len() + chunk.len() > max_body {
            return Err(ShioriError::Other(
                "Image too large (exceeds 25MB limit)".to_string(),
            ));
        }
        bytes.extend_from_slice(&chunk);
    }

    // Write through to the disk cache (Slice 4).
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("image/jpeg")
        .to_string();
    image_cache.put(&source_id, &image_url, &bytes, &content_type);

    Ok(tauri::ipc::Response::new(bytes))
}

// ─── ToonGod Cloudflare bypass config ─────────────────────────────────────────

use crate::sources::toongod::{ToonGodConfig, ToonGodSource};

#[tauri::command]
pub async fn toongod_get_config(app_handle: tauri::AppHandle) -> Result<ToonGodConfig> {
    let store = app_handle
        .store("sources.json")
        .map_err(|e| ShioriError::Other(format!("Failed to open source store: {}", e)))?;

    let cf_clearance = store
        .get("toongod.cf_clearance")
        .and_then(|v| v.as_str().map(ToString::to_string))
        .filter(|s| !s.is_empty());

    let flaresolverr_url = store
        .get("toongod.flaresolverr_url")
        .and_then(|v| v.as_str().map(ToString::to_string))
        .filter(|s| !s.is_empty());

    Ok(ToonGodConfig {
        cf_clearance,
        flaresolverr_url,
    })
}

#[tauri::command]
pub async fn toongod_set_config(
    app_handle: tauri::AppHandle,
    state: State<'_, crate::AppState>,
    config: ToonGodConfig,
) -> Result<()> {
    // Persist to store
    let store = app_handle
        .store("sources.json")
        .map_err(|e| ShioriError::Other(format!("Failed to open source store: {}", e)))?;

    match config.cf_clearance.as_deref() {
        Some(v) if !v.trim().is_empty() => {
            store.set("toongod.cf_clearance", serde_json::json!(v.trim()))
        }
        _ => {
            let _ = store.delete("toongod.cf_clearance");
        }
    }

    match config.flaresolverr_url.as_deref() {
        Some(v) if !v.trim().is_empty() => {
            store.set("toongod.flaresolverr_url", serde_json::json!(v.trim()))
        }
        _ => {
            let _ = store.delete("toongod.flaresolverr_url");
        }
    }

    store
        .save()
        .map_err(|e| ShioriError::Other(format!("Failed to save ToonGod config: {}", e)))?;

    // Apply to live source instance
    let registry = state.plugin_registry.read().await;
    if let Some(source_arc) = registry.get("toongod") {
        if let Some(tg) = source_arc.as_any().downcast_ref::<ToonGodSource>() {
            tg.set_config(config).await;
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn search_manga_sources(
    state: tauri::State<'_, crate::AppState>,
    query: String,
) -> Result<Vec<crate::sources::SearchResult>> {
    let registry = state.plugin_registry.read().await;

    let mut tasks = Vec::new();

    for source in registry.get_all() {
        let meta = source.meta();
        if meta.supports_download
            && meta.supports_search
            && registry.is_enabled(&meta.id)
        {
            let source_clone = source.clone();
            let query_clone = query.clone();
            tasks.push(tokio::spawn(async move {
                source_clone.search_with_meta(&query_clone, 1, 200).await
            }));
        }
    }

    let results = futures::future::join_all(tasks).await;
    let mut all_results = Vec::new();

    for res in results {
        if let Ok(Ok(mut r)) = res {
            all_results.append(&mut r.items);
        }
    }

    Ok(all_results)
}

#[derive(Clone, serde::Serialize)]
pub struct MangaDownloadProgress {
    pub chapter_id: String,
    pub chapter_title: String,
    pub pages_downloaded: usize,
    pub total_pages: usize,
}

/// Per-source Referer header, kept in lockstep with the shiori-proxy referer
/// map in lib.rs — the backend downloader must authenticate against the same
/// hotlink-protected image hosts as the UI's image proxy.
/// Best-effort writable destination for downloaded chapter CBZs.
///
/// Slice F8: the old fallback was `PathBuf::from(".")` — the process working
/// directory, which is not a writable location on Android and unpredictable
/// on desktop. Preference order: app local data dir (`<app-local>/downloads`) —
/// always writable, covered by the asset-protocol scope for later reading —
/// then the OS temp dir.
fn fallback_download_dir(app_handle: &tauri::AppHandle) -> std::path::PathBuf {
    app_handle
        .path()
        .app_local_data_dir()
        .map(|p| p.join("downloads"))
        .unwrap_or_else(|_| std::env::temp_dir())
}

/// Removes a download's cancel registration on every exit path — success,
/// error and panic (slice F9). Without this, a failed download would leave a
/// flag in `ActiveDownloads::cancel_flags` that a future cancel could target.
struct DownloadCancelGuard {
    app: tauri::AppHandle,
    chapter_id: String,
}

impl Drop for DownloadCancelGuard {
    fn drop(&mut self) {
        if let Some(state) = self.app.try_state::<crate::ActiveDownloads>() {
            state.unregister_cancel(&self.chapter_id);
        }
    }
}

fn is_mangadex_image_target(source_id: &str, image_url: &str) -> bool {
    if source_id == "mangadex" {
        return true;
    }
    url::Url::parse(image_url)
        .ok()
        .and_then(|u| u.host_str().map(str::to_ascii_lowercase))
        .is_some_and(|h| {
            h == "mangadex.org"
                || h.ends_with(".mangadex.org")
                || h.ends_with(".mangadex.network")
        })
}

pub(crate) fn apply_manga_image_headers(
    req: reqwest::RequestBuilder,
    source_id: &str,
    image_url: &str,
    session_headers: Option<&(String, String)>,
    referer: Option<&str>,
) -> reqwest::RequestBuilder {
    // MangaDex edge rejects browser User-Agent / Sec-Fetch-* headers without a browser
    // challenge cookie, explicitly instructing non-browser clients to send an app UA.
    if is_mangadex_image_target(source_id, image_url) {
        let req = req
            .header("User-Agent", "Shiori/1.0 (github.com/vinayydv3695/Shiori)")
            .header("Accept", "image/*,*/*;q=0.8");
        return if let Some(ref_url) = referer.or(Some("https://mangadex.org/")) {
            req.header("Referer", ref_url)
        } else {
            req
        };
    }

    let ua = session_headers
        .map(|(u, _)| u.as_str())
        .unwrap_or("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Safari/537.36");
    let req = req
        .header("User-Agent", ua)
        .header(
            "Accept",
            "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
        )
        .header("Accept-Language", "en-US,en;q=0.9")
        .header("Sec-Fetch-Dest", "image")
        .header("Sec-Fetch-Mode", "no-cors")
        .header("Sec-Fetch-Site", "cross-site");
    let req = if let Some((_, cookie_hdr)) = session_headers {
        req.header("Cookie", cookie_hdr)
    } else {
        req
    };
    if let Some(ref_url) = referer {
        req.header("Referer", ref_url)
    } else {
        req
    }
}

pub(crate) fn source_referer_for(source_id: &str) -> Option<&'static str> {
    match source_id {
        "toongod" => Some("https://www.toongod.org/"),
        "toonily" => Some("https://toonily.com/"),
        "toontop" => Some("https://toontop.io/"),
        "manhwaread" => Some("https://www.manhwaread.com/"),
        "mangadex" => Some("https://mangadex.org/"),
        "weebrook" => Some("https://weebrook.com/"),
        "manhwahub" => Some("https://manhwahub.net/"),
        "mangafire" => Some("https://mangafire.to/"),
        "libgen" => Some("https://libgen.li/"),
        "royalroad" => Some("https://www.royalroad.com/"),
        "scribblehub" => Some("https://www.scribblehub.com/"),
        "annas-archive" => Some("https://annas-archive.gl/"),
        _ => None,
    }
}

/// Path of the part file for page `idx` (0-based): `<parts_dir>/NNNN.bin`,
/// 1-based zero-padded to 4 (slice F9 resume protocol).
fn part_path_for(parts_dir: &std::path::Path, idx: usize) -> std::path::PathBuf {
    parts_dir.join(format!("{:04}.bin", idx + 1))
}

/// 0-based indices of pages whose part file is still missing — i.e. the pages a
/// resumed download still has to fetch. Pure so the resume protocol is
/// testable without network (F9 follow-up #2).
fn pending_page_indices(parts_dir: &std::path::Path, total: usize) -> Vec<usize> {
    (0..total)
        .filter(|&idx| !part_path_for(parts_dir, idx).exists())
        .collect()
}

/// Assemble `<cbz>` from the downloaded parts in page order (sync zip IO, call
/// from `spawn_blocking`). Writes `<cbz>.tmp`, renames it into place, then
/// removes the parts directory — so parts survive every cancel/error path and
/// are dropped only once the CBZ is safely on disk. Returns `Err` when any part
/// is missing (the CBZ is then left untouched).
fn assemble_cbz_from_parts(
    parts_dir: &std::path::Path,
    total_pages: usize,
    cbz_path: &std::path::Path,
) -> Result<()> {
    let tmp_path = cbz_path.with_extension("cbz.tmp");
    let file = std::fs::File::create(&tmp_path)
        .map_err(|e| ShioriError::Other(format!("Failed to create cbz: {}", e)))?;
    let mut zip = zip::ZipWriter::new(file);
    let opts = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Stored);

    for idx in 0..total_pages {
        let part = part_path_for(parts_dir, idx);
        let bytes = std::fs::read(&part).map_err(|e| {
            ShioriError::Other(format!("Missing page part {}: {}", part.display(), e))
        })?;
        let ext = crate::conversion::utils::detect_image_format(&bytes)
            .map(|(_, ext)| ext)
            .unwrap_or("jpg");
        zip.start_file(format!("{:03}.{}", idx + 1, ext), opts)
            .map_err(|e| ShioriError::Other(format!("Zip error: {}", e)))?;
        zip.write_all(&bytes)
            .map_err(|e| ShioriError::Other(format!("Write error: {}", e)))?;
    }

    zip.finish()
        .map_err(|e| ShioriError::Other(format!("Failed to finish zip: {}", e)))?;
    std::fs::rename(&tmp_path, cbz_path)
        .map_err(|e| ShioriError::Other(format!("Failed to finalize cbz: {}", e)))?;
    // Parts are removed only after the CBZ is safely renamed into place.
    let _ = std::fs::remove_dir_all(parts_dir);
    Ok(())
}

/// Abandoned `.parts` directories (cancelled downloads the user never resumed)
/// are removed at the start of the next chapter download. Kept parts are the
/// resume protocol (slice F9), so the threshold is deliberately generous.
const STALE_PARTS_MAX_AGE: std::time::Duration =
    std::time::Duration::from_secs(7 * 24 * 60 * 60);

/// Best-effort sweep of `<name>.cbz.parts` directories under `downloads_dir`
/// whose directory mtime is older than [`STALE_PARTS_MAX_AGE`]. `keep` is the
/// parts dir of the chapter about to (re)start and is never swept, so a user
/// explicitly retrying an old chapter still resumes from its parts.
///
/// Blocking (dir scan + removals) — call from `spawn_blocking`. Failures are
/// ignored on purpose: a failed sweep must never fail the download itself.
fn sweep_stale_parts(
    downloads_dir: &std::path::Path,
    keep: &std::path::Path,
    now: std::time::SystemTime,
) {
    let Ok(read) = std::fs::read_dir(downloads_dir) else {
        return;
    };
    for entry in read.flatten() {
        let path = entry.path();
        if path.as_path() == keep {
            continue;
        }
        // `foo.cbz.parts` → extension "parts".
        if path.extension().and_then(|e| e.to_str()) != Some("parts") {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_dir() {
            continue;
        }
        let Ok(modified) = meta.modified() else {
            continue;
        };
        // Clock skew (mtime in the future) ⇒ age lookup fails ⇒ not stale.
        if now
            .duration_since(modified)
            .map(|age| age > STALE_PARTS_MAX_AGE)
            .unwrap_or(false)
        {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

#[tauri::command]
pub async fn download_manga_chapter_as_cbz(
    app_handle: tauri::AppHandle,
    state: State<'_, crate::AppState>,
    source_id: String,
    manga_title: String,
    chapter_id: String,
    chapter_title: String,
) -> Result<String> {
    let registry = state.plugin_registry.read().await;
    let source = ensure_enabled(&registry, &source_id)?;

    let pages = source.get_pages(&chapter_id).await?;

    let _download_guard =
        crate::ActiveDownloads::increment(app_handle.state::<crate::ActiveDownloads>());

    let store = app_handle
        .store("preferences.json")
        .map_err(|e| ShioriError::Other(e.to_string()))?;
    let downloads_dir = if let Some(path_val) = store.get("defaultImportPath") {
        if let Some(path_str) = path_val.as_str() {
            if !path_str.is_empty() && !path_str.starts_with("content://") {
                std::path::PathBuf::from(path_str).join("Online Manga")
            } else {
                fallback_download_dir(&app_handle)
            }
        } else {
            fallback_download_dir(&app_handle)
        }
    } else {
        fallback_download_dir(&app_handle)
    };

    tokio::fs::create_dir_all(&downloads_dir).await?;

    // Sanitize and clamp filename so `<stem>.cbz.parts` always fits within filesystem limits.
    let safe_manga =
        manga_title.replace(|c: char| !c.is_alphanumeric() && c != ' ' && c != '-', "_");
    let safe_chap =
        chapter_title.replace(|c: char| !c.is_alphanumeric() && c != ' ' && c != '-', "_");
    let filename = format!("{}.cbz", clamp_cbz_stem(&safe_manga, &safe_chap));
    let cbz_path = downloads_dir.join(&filename);

    // Slice F9: pages land in a per-chapter parts directory first
    // (`<name>.cbz.parts/NNNN.bin`, 1-based). Presence of a part file means
    // the page is downloaded, so an interrupted or cancelled chapter resumes
    // from its parts; the CBZ is assembled — and atomically renamed into
    // place — only once every part exists.
    let parts_dir = cbz_path.with_extension("cbz.parts");

    // F9 follow-up #5: sweep abandoned parts dirs before creating this
    // chapter's. Reads/writes on the fs, so keep it off the async runtime.
    {
        let sweep_root = downloads_dir.clone();
        let keep = parts_dir.clone();
        let _ = tokio::task::spawn_blocking(move || {
            sweep_stale_parts(&sweep_root, &keep, std::time::SystemTime::now())
        })
        .await;
    }
    tokio::fs::create_dir_all(&parts_dir).await?;

    // Cooperative cancellation (slice F9): the flag is removed on every exit
    // path via the drop guard, so cancel requests never target dead entries.
    let cancel_flag = app_handle
        .state::<crate::ActiveDownloads>()
        .register_cancel(&chapter_id);
    let _cancel_guard = DownloadCancelGuard {
        app: app_handle.clone(),
        chapter_id: chapter_id.clone(),
    };

    let total = pages.len();
    // Resume: only pages without a part file need fetching.
    let pending = pending_page_indices(&parts_dir, total);
    let mut downloaded = total - pending.len();

    let cf_store = app_handle
        .try_state::<crate::cloudflare::commands::CloudflareState>()
        .map(|s| std::sync::Arc::clone(&s.store));
    let referer = source_referer_for(&source_id);

    // Shared connection pool (slice F3): built once per process instead of
    // per chapter; reqwest::Client is Arc-backed so clones are cheap.
    static DOWNLOAD_CLIENT: once_cell::sync::Lazy<reqwest::Client> =
        once_cell::sync::Lazy::new(|| {
            reqwest::Client::builder()
                .redirect(crate::sources::safe_redirect_policy())
                .timeout(std::time::Duration::from_secs(30))
                .build()
                .expect("failed to build shared download client")
        });

    // Progress coalescing (slice F3): the old code emitted one IPC event per
    // page (≈20k events for a 1000-chapter batch). Emit at most every 250 ms,
    // plus a guaranteed final event.
    let mut last_emit = std::time::Instant::now() - std::time::Duration::from_millis(250);

    // Bounded page concurrency (slice F3): 3 pages in flight with a ~60 ms
    // per-worker intra-page stagger instead of strictly serial pages with a
    // 150 ms sleep each. Zip entry order does not matter — the reader sorts
    // entries by filename (manga_service::natural_sort_key).
    use futures::stream::StreamExt as _;
    let page_jobs = pending.into_iter().map(|idx| {
        let page = pages[idx].clone();
        let referer = referer;
        let source_id = source_id.clone();
        let cf_store = cf_store.clone();
        let cancel = std::sync::Arc::clone(&cancel_flag);
        async move {
            // Cooperative cancel (slice F9): checked before the request and
            // again after the body arrives; parts are kept for resume.
            if cancel.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(ShioriError::Other("download cancelled".to_string()));
            }

            // SSRF guard — same check as the shiori-proxy handler in lib.rs; never
            // fetch private/loopback hosts even if a source returns a bad URL.
            if !crate::is_safe_url(&page.url) {
                return Err(ShioriError::Other(format!(
                    "Refusing to download image from unsafe URL: {}",
                    page.url
                )));
            }

            let session_headers = cf_store.as_ref().and_then(|store| {
                crate::cloudflare::commands::session_headers_for_image(store, &source_id, &page.url)
            });
            let req = apply_manga_image_headers(
                DOWNLOAD_CLIENT.get(&page.url),
                &source_id,
                &page.url,
                session_headers.as_ref(),
                referer,
            );

            let response = req
                .send()
                .await
                .map_err(|e| ShioriError::Other(format!("Failed to fetch image: {}", e)))?;

            if !response.status().is_success() {
                return Err(ShioriError::Other(format!(
                    "Image fetch failed with status {}",
                    response.status()
                )));
            }

            let bytes = response
                .bytes()
                .await
                .map_err(|e| ShioriError::Other(format!("Failed to read image bytes: {}", e)))?;

            if cancel.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(ShioriError::Other("download cancelled".to_string()));
            }

            let bytes_vec = bytes.to_vec();

            // Politeness stagger per worker slot (keeps ≈ ≤11 req/s worst case).
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;

            // The image extension is derived from the bytes at assembly time.
            Ok::<(usize, Vec<u8>), ShioriError>((idx, bytes_vec))
        }
    });

    let mut stream = futures::stream::iter(page_jobs).buffer_unordered(3);
    while let Some(job_result) = stream.next().await {
        let (idx, bytes_vec) = job_result?;

        // Persist the page as its part file (presence = downloaded/resume key).
        let part_path = part_path_for(&parts_dir, idx);
        tokio::fs::write(&part_path, &bytes_vec)
            .await
            .map_err(|e| ShioriError::Other(format!("Failed to write page part: {}", e)))?;

        downloaded += 1;
        if last_emit.elapsed() >= std::time::Duration::from_millis(250) || downloaded == total {
            last_emit = std::time::Instant::now();
            let _ = app_handle.emit(
                "online-manga-download-progress",
                MangaDownloadProgress {
                    chapter_id: chapter_id.clone(),
                    chapter_title: chapter_title.clone(),
                    pages_downloaded: downloaded,
                    total_pages: total,
                },
            );
        }
    }

    // Assemble the CBZ from the parts in page order (sync zip IO off-runtime).
    let cbz_path_for_zip = cbz_path.clone();
    let parts_dir_for_zip = parts_dir.clone();
    tokio::task::spawn_blocking(move || {
        assemble_cbz_from_parts(&parts_dir_for_zip, total, &cbz_path_for_zip)
    })
    .await
    .map_err(|e| ShioriError::Other(format!("Task error: {}", e)))??;

    Ok(cbz_path.to_string_lossy().to_string())
}

/// Cancel an in-flight online-manga chapter download (slice F9). Returns
/// `true` when a running download consumed the flag. Partial pages stay in
/// the chapter's `.parts` directory, so re-running the download resumes.
#[tauri::command]
pub fn cancel_manga_chapter_download(
    chapter_id: String,
    state: State<'_, crate::ActiveDownloads>,
) -> Result<bool> {
    crate::utils::validate::require_non_empty(&chapter_id, "chapter_id")?;
    Ok(state.request_cancel(&chapter_id))
}

// ─── Anna's Archive downloads & config ────────────────────────────────────────

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadOptionDto {
    pub url: String,
    pub download_type: String,
    pub label: Option<String>,
}

/// True when a torrent URL points at an Anna collection/shard bucket rather
/// than a single book: managed datasets, zlib/pilimi bulk torrents, and
/// external libgen shard torrents (f_/nf_/c_/s_ buckets).
pub fn is_anna_dataset_torrent(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();

    let managed_dataset = lower.contains("/managed_by_aa/")
        || lower.contains("/zlib/")
        || lower.contains("pilimi-zlib")
        || lower.contains("annas_archive_data__");

    // Anna external libgen shard torrents (f_*.torrent / nf_*.torrent /
    // c_*.torrent / s_*.torrent) are collection buckets, not single-book torrents.
    let libgen_shard = lower.contains("/dyn/small_file/torrents/external/libgen_")
        && (lower.contains("/f_")
            || lower.contains("/nf_")
            || lower.contains("/c_")
            || lower.contains("/s_"));

    managed_dataset || libgen_shard
}

fn anna_source_from_registry(
    registry: &crate::sources::registry::SourceRegistry,
) -> Result<std::sync::Arc<dyn crate::sources::Source>> {
    registry
        .get("annas-archive")
        .ok_or_else(|| ShioriError::Validation("Unknown source: annas-archive".to_string()))
}

#[tauri::command]
pub async fn annas_archive_get_torrent_links(
    state: State<'_, crate::AppState>,
    content_id: String,
) -> Result<Vec<DownloadOptionDto>> {
    let registry = state.plugin_registry.read().await;
    let source = anna_source_from_registry(&registry)?;

    let source = source
        .as_any()
        .downcast_ref::<AnnasArchiveSource>()
        .ok_or_else(|| ShioriError::Other("Anna source type mismatch".to_string()))?;

    let options = source.get_download_options(&content_id).await?;

    let mut filtered = options;
    filtered.sort_by_key(|option| match option.download_type {
        DownloadType::Magnet => 0u8,
        DownloadType::Torrent => 1u8,
        DownloadType::Direct => 2u8,
        DownloadType::External => 3u8,
    });

    if filtered.is_empty() {
        return Err(ShioriError::Other(
            "No download links found for this book on Anna's Archive".to_string(),
        ));
    }

    Ok(filtered
        .into_iter()
        .map(|option| DownloadOptionDto {
            url: option.url,
            download_type: option.download_type.as_str().to_string(),
            label: option.label,
        })
        .collect())
}

#[tauri::command]
pub async fn annas_archive_send_to_torbox(
    app_handle: tauri::AppHandle,
    state: State<'_, crate::AppState>,
    torbox_state: State<'_, crate::commands::torbox::TorboxState>,
    content_id: String,
    filename_hint: Option<String>,
) -> Result<String> {
    let registry = state.plugin_registry.read().await;
    let source = anna_source_from_registry(&registry)?;

    let source = source
        .as_any()
        .downcast_ref::<AnnasArchiveSource>()
        .ok_or_else(|| ShioriError::Other("Anna source type mismatch".to_string()))?;

    let options = source.get_download_options(&content_id).await?;

    let has_any_torrentish = options.iter().any(|option| {
        matches!(option.download_type, DownloadType::Magnet | DownloadType::Torrent)
    });

    let mut candidate_urls = options
        .iter()
        .filter(|option| match option.download_type {
            DownloadType::Magnet => true,
            DownloadType::Torrent => !is_anna_dataset_torrent(&option.url),
            _ => false,
        })
        .map(|option| option.url.clone())
        .collect::<Vec<_>>();

    candidate_urls.sort_by_key(|url| {
        if url.to_ascii_lowercase().starts_with("magnet:") {
            0u8
        } else {
            1u8
        }
    });

    let mut seen = std::collections::HashSet::new();
    candidate_urls.retain(|url| seen.insert(url.clone()));

    if candidate_urls.is_empty() {
        if has_any_torrentish {
            // No per-book magnet/torrent — fall back to the dataset-shard
            // extraction flow: add the shard torrent, select the file matching
            // the book's md5, download and import it.
            let dataset_urls = options
                .iter()
                .filter(|option| {
                    matches!(option.download_type, DownloadType::Torrent)
                        && is_anna_dataset_torrent(&option.url)
                })
                .map(|option| option.url.clone())
                .collect::<Vec<_>>();

            if !dataset_urls.is_empty() {
                let md5 = content_id.strip_prefix("anna-").unwrap_or(&content_id);
                return crate::commands::torbox::dataset_shard_extract_and_import(
                    &app_handle,
                    &torbox_state.service,
                    &state,
                    dataset_urls,
                    md5,
                    filename_hint,
                )
                .await;
            }

            return Err(ShioriError::Other(
                "Only Anna collection/shard torrents were found for this result (no per-book magnet/torrent). Use View Details for manual download."
                    .to_string(),
            ));
        }
        return Err(ShioriError::Other(
            "No magnet or torrent links found for this book on Anna's Archive".to_string(),
        ));
    }

    let mut attempt_errors = Vec::new();

    for candidate_url in candidate_urls {
        match crate::services::debrid::resolve_and_import(
            &app_handle,
            &torbox_state.service,
            &state,
            crate::services::debrid::DebridResolveRequest {
                provider: "torbox".to_string(),
                candidate_links: vec![candidate_url.clone()],
                filename_hint: filename_hint.clone(),
                // Dead magnets shouldn't stall the candidate loop for 15min;
                // 5min per attempt is enough to fail fast and move on.
                max_wait_secs: Some(300),
            },
        )
        .await
        {
            Ok(response) => return Ok(response.imported_path),
            Err(err) => {
                let mut short_url = candidate_url.clone();
                if short_url.len() > 110 {
                    short_url.truncate(110);
                    short_url.push_str("...");
                }
                attempt_errors.push(format!("{} => {}", short_url, err));
            }
        }
    }

    Err(ShioriError::Other(format!(
        "All Anna candidates failed in Torbox. {}",
        attempt_errors.join(" | ")
    )))
}

#[derive(Debug, Clone, Default, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnasArchiveBookSources {
    pub has_direct: bool,
    pub has_magnet: bool,
    pub has_libgen_shard: bool,
    pub has_zlib_shard: bool,
}

#[tauri::command]
pub async fn annas_archive_book_sources(
    state: State<'_, crate::AppState>,
    content_id: String,
) -> Result<AnnasArchiveBookSources> {
    let registry = state.plugin_registry.read().await;
    let source = anna_source_from_registry(&registry)?;

    let source = source
        .as_any()
        .downcast_ref::<AnnasArchiveSource>()
        .ok_or_else(|| ShioriError::Other("Anna source type mismatch".to_string()))?;

    let options = source.get_download_options(&content_id).await?;

    let mut out = AnnasArchiveBookSources::default();
    for option in options {
        match option.download_type {
            DownloadType::Direct => out.has_direct = true,
            DownloadType::Magnet => out.has_magnet = true,
            DownloadType::Torrent => {
                if is_anna_dataset_torrent(&option.url) {
                    if option.url.contains("managed_by_aa") {
                        out.has_zlib_shard = true;
                    } else {
                        out.has_libgen_shard = true;
                    }
                }
            }
            DownloadType::External => {}
        }
    }
    Ok(out)
}

#[tauri::command]
pub async fn anna_archive_get_config(app_handle: tauri::AppHandle) -> Result<AnnasArchiveConfig> {
    let store = app_handle
        .store("sources.json")
        .map_err(|e| ShioriError::Other(format!("Failed to open source store: {}", e)))?;

    let read = |key: &str| -> Option<String> {
        store
            .get(key)
            .and_then(|v| v.as_str().map(ToString::to_string))
            .filter(|s| !s.is_empty())
    };

    Ok(AnnasArchiveConfig {
        base_url: read("annas-archive.baseUrl"),
        auth_key: read("annas-archive.authKey"),
        membership_key: read("annas-archive.membershipKey"),
        auth_cookie: read("annas-archive.authCookie"),
        api_key: read("annas-archive.apiKey"),
    })
}

#[tauri::command]
pub async fn anna_archive_set_config(
    app_handle: tauri::AppHandle,
    state: State<'_, crate::AppState>,
    config: AnnasArchiveConfig,
) -> Result<()> {
    // Persist to store
    let store = app_handle
        .store("sources.json")
        .map_err(|e| ShioriError::Other(format!("Failed to open source store: {}", e)))?;

    let write_key = |key: &str, value: &Option<String>| match value.as_deref() {
        Some(v) if !v.trim().is_empty() => {
            store.set(key, serde_json::json!(v.trim()));
        }
        _ => {
            let _ = store.delete(key);
        }
    };

    write_key("annas-archive.baseUrl", &config.base_url);
    write_key("annas-archive.authKey", &config.auth_key);
    write_key("annas-archive.membershipKey", &config.membership_key);
    write_key("annas-archive.authCookie", &config.auth_cookie);
    write_key("annas-archive.apiKey", &config.api_key);

    store
        .save()
        .map_err(|e| ShioriError::Other(format!("Failed to save source config: {}", e)))?;

    // Apply to live source instance
    let registry = state.plugin_registry.read().await;
    if let Some(source_arc) = registry.get("annas-archive") {
        if let Some(source) = source_arc.as_any().downcast_ref::<AnnasArchiveSource>() {
            source.set_config(config).await;
        }
    }

    Ok(())
}

fn parse_content_disposition_filename(value: &str) -> Option<String> {
    // Prefer the RFC 5987 form: filename*=UTF-8''<url-encoded>
    for part in value.split(';') {
        let part = part.trim();
        if let Some(rest) = part.strip_prefix("filename*=") {
            let rest = rest.trim().trim_matches('"');
            let encoded = rest.rsplit("''").next().unwrap_or(rest);
            let decoded = urlencoding::decode(encoded).ok()?.to_string();
            if !decoded.is_empty() {
                return Some(decoded);
            }
        }
    }
    // Fallback: plain filename="..."
    for part in value.split(';') {
        let part = part.trim();
        if let Some(rest) = part.strip_prefix("filename=") {
            let rest = rest.trim().trim_matches('"').trim();
            if !rest.is_empty() {
                return Some(rest.to_string());
            }
        }
    }
    None
}

fn download_blocked_message(cookie_configured: bool) -> String {
    if cookie_configured {
        "Download blocked (received HTML instead of ebook). Your Anna's Archive session cookie was rejected or expired — refresh it in your browser (log out and back in at annas-archive.org) and re-save it in Settings → Online Sources → Anna's Archive. Or use 'View Details' to download manually, or set up Torbox for torrent downloads.".to_string()
    } else {
        "Download blocked (received HTML instead of ebook). Anna's Archive requires a logged-in session for downloads. Add your session cookie in Settings → Online Sources → Anna's Archive → Configure (paste it from your browser devtools after logging in at annas-archive.org). Or use 'View Details' to download manually, or set up Torbox for torrent downloads.".to_string()
    }
}

/// Sanitize a (possibly server-supplied) filename into a single safe path
/// component that can never escape the downloads directory:
/// - `/`, `\`, control chars and `:` -> `-` (kills path separators, Windows
///   drive-relative names like `C:evil.epub`, and ADS suffixes like
///   `name:stream`);
/// - leading/trailing dots and whitespace are collapsed so the name can never
///   be `.` or `..` (Windows also refuses trailing dots);
/// - Windows reserved device names (CON, PRN, AUX, NUL, COM1-9, LPT1-9,
///   case-insensitive, with or without extension) get a `_` prefix;
/// - if nothing survives, a neutral placeholder is used.
fn sanitize_filename(name: &str) -> String {
    let mut out: String = name
        .chars()
        .map(|c| {
            if c.is_control() || c == '/' || c == '\\' || c == ':' {
                '-'
            } else {
                c
            }
        })
        .collect();

    // Collapse whitespace plus leading/trailing dots: the resulting name can
    // never be `.` / `..` (and never end with a dot, which Windows refuses).
    out = out.trim().trim_matches('.').trim().to_string();
    if out.is_empty() {
        out.push_str("download");
    }

    // Windows reserved device names (case-insensitive, with or without an
    // extension) are prefixed rather than rejected so the download lands.
    let base = out.split('.').next().unwrap_or(&out).to_ascii_uppercase();
    let reserved = matches!(
        base.as_str(),
        "CON" | "PRN" | "AUX" | "NUL"
            | "COM1" | "COM2" | "COM3" | "COM4" | "COM5"
            | "COM6" | "COM7" | "COM8" | "COM9"
            | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5"
            | "LPT6" | "LPT7" | "LPT8" | "LPT9"
    );
    if reserved {
        out.insert_str(0, "_");
    }
    out
}

#[tauri::command]
pub async fn annas_archive_download(
    app_handle: tauri::AppHandle,
    state: State<'_, crate::AppState>,
    content_id: String,
    title_hint: Option<String>,
) -> Result<String> {
    let registry = state.plugin_registry.read().await;
    let source = anna_source_from_registry(&registry)?;

    let source = source
        .as_any()
        .downcast_ref::<AnnasArchiveSource>()
        .ok_or_else(|| ShioriError::Other("Anna source type mismatch".to_string()))?;

    source.load_config_from_store(&app_handle).await?;
    let anna_config = source.get_config().await;
    let cookie_configured = anna_config
        .auth_cookie
        .as_deref()
        .map(str::trim)
        .is_some_and(|c| !c.is_empty());

    // Get download options from the detail page
    let options = source.get_download_options(&content_id).await?;

    if options.is_empty() {
        return Err(ShioriError::Other(
            "No download links found. Use 'View Details' to download manually in your browser."
                .to_string(),
        ));
    }

    // Prefer direct > external; torrents/magnets are handled by Torbox instead.
    let direct_option = options
        .iter()
        .find(|o| matches!(o.download_type, DownloadType::Direct));
    let external_option = options
        .iter()
        .find(|o| matches!(o.download_type, DownloadType::External));
    let has_magnet_or_torrent = options.iter().any(|o| {
        matches!(o.download_type, DownloadType::Magnet | DownloadType::Torrent)
    });

    let raw_download_url = if let Some(opt) = direct_option {
        opt.url.clone()
    } else if let Some(opt) = external_option {
        opt.url.clone()
    } else if has_magnet_or_torrent {
        return Err(ShioriError::Other(
            "Only torrent downloads available. Set up Torbox in Settings → Online Sources, then use the 'Torbox' button. Or use 'View Details' to download manually."
                .to_string(),
        ));
    } else {
        return Err(ShioriError::Other(
            "No direct download available. Use 'View Details' to download manually in your browser."
                .to_string(),
        ));
    };

    let download_url = AnnasArchiveSource::rewrite_ipfs(&raw_download_url);
    let configured_anna_host = anna_config
        .base_url
        .as_deref()
        .and_then(|u| reqwest::Url::parse(u).ok())
        .and_then(|u| u.host_str().map(str::to_ascii_lowercase));
    let auth_cookie = anna_config
        .auth_cookie
        .as_deref()
        .map(str::trim)
        .filter(|c| !c.is_empty())
        .map(str::to_string);
    let api_key = anna_config
        .api_key
        .as_deref()
        .map(str::trim)
        .filter(|k| !k.is_empty())
        .map(str::to_string);

    let (response, resolved_url) = {
        let mut current_url = download_url.clone();
        let mut hop = 0usize;
        loop {
            crate::validate_fetch_url(&current_url)?;
            let parsed = reqwest::Url::parse(&current_url)
                .map_err(|e| ShioriError::Other(format!("Invalid download URL: {e}")))?;
            let host = parsed.host_str().unwrap_or_default().to_ascii_lowercase();
            let send_cookie = should_attach_anna_cookie(&host, configured_anna_host.as_deref());
            let send_api_key = should_attach_rapidapi_key(&host, configured_anna_host.as_deref());

            let response = crate::guarded_request_stream_with(
                reqwest::Method::GET,
                &current_url,
                false,
                |mut req| {
                    req = req.header(
                        reqwest::header::USER_AGENT,
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
                    );
                    if send_api_key {
                        if let Some(ref key) = api_key {
                            req = req
                                .header("x-rapidapi-host", "annas-archive-api.p.rapidapi.com")
                                .header("x-rapidapi-key", key);
                        }
                    }
                    if send_cookie {
                        if let Some(ref cookie) = auth_cookie {
                            req = req.header(reqwest::header::COOKIE, cookie);
                        }
                    }
                    req
                },
            )
            .await
            .map_err(|e| ShioriError::Other(format!("Download request failed: {}", e)))?;

            if response.status().is_redirection() {
                if hop >= 10 {
                    return Err(ShioriError::Other("Too many download redirects".into()));
                }
                let location = response
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(|v| v.to_str().ok())
                    .ok_or_else(|| ShioriError::Other("Redirect missing Location header".into()))?;
                current_url = parsed
                    .join(location)
                    .map_err(|e| ShioriError::Other(format!("Invalid redirect URL: {e}")))?
                    .to_string();
                hop += 1;
                continue;
            }
            break (response, current_url);
        }
    };

    if !response.status().is_success() {
        return Err(ShioriError::Other(format!(
            "Download failed (status {}). Use 'View Details' to download manually.",
            response.status()
        )));
    }

    // Check Content-Type to see if we got an actual file or an HTML page
    let content_type = response
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");

    if content_type.contains("text/html") {
        return Err(ShioriError::Other(download_blocked_message(cookie_configured)));
    }

    // Filename: Content-Disposition (handling the filename*= UTF-8'' form) →
    // URL last segment → sanitized title hint.
    let filename = response
        .headers()
        .get("content-disposition")
        .and_then(|v| v.to_str().ok())
        .and_then(parse_content_disposition_filename)
        .or_else(|| {
            resolved_url.split('/').next_back().filter(|s| s.contains('.')).and_then(|s| {
                urlencoding::decode(s)
                    .map(|d| d.to_string())
                    .ok()
                    .filter(|d| !d.is_empty())
            })
        })
        .unwrap_or_else(|| {
            let title = title_hint.clone().unwrap_or_else(|| content_id.clone());
            let safe_title: String = title
                .chars()
                .filter(|c| c.is_alphanumeric() || *c == ' ' || *c == '-' || *c == '_')
                .collect();
            format!("{}.epub", safe_title.trim())
        });
    let filename = sanitize_filename(&filename);

    let bytes = response
        .bytes()
        .await
        .map_err(|e| ShioriError::Other(format!("Failed to read download: {}", e)))?;

    // Validate file content - check magic bytes
    if bytes.len() < 4 {
        return Err(ShioriError::Other(
            "Downloaded file is too small to be valid. Use 'View Details' to download manually."
                .to_string(),
        ));
    }

    // Check for HTML content even if Content-Type was wrong
    let starts_with_html = bytes.starts_with(b"<!DOCTYPE")
        || bytes.starts_with(b"<!doctype")
        || bytes.starts_with(b"<html")
        || bytes.starts_with(b"<HTML");

    if starts_with_html {
        return Err(ShioriError::Other(download_blocked_message(cookie_configured)));
    }

    // Determine actual format from file magic bytes
    let detected_format = if bytes.starts_with(&[0x50, 0x4B, 0x03, 0x04]) {
        // ZIP magic bytes - could be EPUB, CBZ, DOCX, etc.
        if filename.to_lowercase().ends_with(".cbz") {
            "cbz".to_string()
        } else {
            "epub".to_string() // Assume EPUB for ZIP files from book sources
        }
    } else if bytes.starts_with(b"%PDF") {
        "pdf".to_string()
    } else if bytes.len() > 68 && &bytes[60..68] == b"BOOKMOBI" {
        "mobi".to_string()
    } else {
        // Use extension from filename
        std::path::Path::new(&filename)
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_lowercase())
            .unwrap_or_else(|| "unknown".to_string())
    };

    // Ensure filename has the correct extension
    let final_filename = if detected_format != "unknown"
        && !filename.to_lowercase().ends_with(&format!(".{}", detected_format))
    {
        let stem = std::path::Path::new(&filename)
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| filename.trim_end_matches('.').to_string());
        format!("{}.{}", stem, detected_format)
    } else {
        filename
    };

    // Save into <defaultImportPath>/Online Books/ with app_data_dir fallback
    let prefs = crate::commands::preferences::get_user_preferences(state.clone()).await?;
    let downloads_dir = if !prefs.default_import_path.is_empty()
        && !prefs.default_import_path.starts_with("content://")
    {
        std::path::PathBuf::from(&prefs.default_import_path).join("Online Books")
    } else {
        app_handle
            .path()
            .app_data_dir()
            .map_err(|e| {
                ShioriError::Other(format!("Failed to get app dir: {}", e))
            })?
            .join("downloads")
    };
    std::fs::create_dir_all(&downloads_dir)?;
    let dest_path = downloads_dir.join(&final_filename);
    // Defense in depth: never write outside the downloads dir. Even though the
    // sanitizer guarantees a single safe component, verify the resolvable
    // parent of the final path is exactly downloads_dir, falling back to an
    // absolute lexical comparison when the parent cannot be canonicalized.
    let canonical_downloads = std::fs::canonicalize(&downloads_dir)
        .map_err(|e| ShioriError::Other(format!("Failed to resolve downloads dir: {}", e)))?;
    let parent = dest_path.parent().unwrap_or(&downloads_dir);
    let canonical_parent = std::fs::canonicalize(parent)
        .unwrap_or_else(|_| std::path::absolute(parent).unwrap_or_else(|_| parent.to_path_buf()));
    if canonical_parent != canonical_downloads {
        return Err(ShioriError::Other(
            "Rejected download path escaping the downloads directory".to_string(),
        ));
    }
    std::fs::write(&dest_path, &bytes)?;

    Ok(dest_path.to_string_lossy().to_string())
}

#[cfg(test)]
#[path = "direct_book_tests.rs"]
mod direct_book_tests;

async fn validate_direct_book(path: &std::path::Path) -> Result<String> {
    use std::io::Read;
    let mut file = std::fs::File::open(path)?;
    let mut magic = [0; 4];
    file.read_exact(&mut magic).map_err(|_| ShioriError::Other("Downloaded book is empty or truncated".into()))?;
    let format = if magic == *b"PK\x03\x04" {
        let mut archive = zip::ZipArchive::new(std::fs::File::open(path)?)
            .map_err(|_| ShioriError::Other("Invalid downloaded book archive".into()))?;
        let mut mimetype = String::new();
        archive.by_name("mimetype")
            .map_err(|_| ShioriError::Other("Downloaded ZIP is not an EPUB".into()))?
            .take(64).read_to_string(&mut mimetype)?;
        if mimetype.trim() != "application/epub+zip" {
            return Err(ShioriError::Other("Downloaded ZIP is not an EPUB".into()));
        }
        "epub".to_string()
    } else {
        crate::services::format_detector::detect_format(path).await?
    };
    if !matches!(format.as_str(), "epub" | "pdf" | "mobi" | "azw3" | "fb2") {
        return Err(ShioriError::Other("LibGen returned HTML, a challenge, or an unsupported book format; verify the source and retry".into()));
    }
    if !crate::services::format_detector::validate_file_integrity(path, &format).await? {
        return Err(ShioriError::Other("Downloaded book failed integrity validation".into()));
    }
    Ok(format)
}

/// Returns a validated file for the existing `import_books` workflow; no new queue.
#[tauri::command]
pub async fn source_download_book(
    app_handle: tauri::AppHandle,
    state: State<'_, crate::AppState>,
    source_id: String,
    content_id: String,
    title_hint: Option<String>,
) -> Result<String> {
    use crate::sources::libgen::LibgenSource;
    if source_id != "libgen" {
        return Err(ShioriError::Validation("Direct book download is not supported for this source".into()));
    }
    LibgenSource::validate_md5(&content_id)?;
    let source = get_enabled_source(&state, &source_id).await?;
    let source = source.as_any().downcast_ref::<LibgenSource>()
        .ok_or_else(|| ShioriError::Other("LibGen source type mismatch".into()))?;
    let _download_guard = crate::ActiveDownloads::increment(app_handle.state::<crate::ActiveDownloads>());
    let cancel = app_handle.state::<crate::ActiveDownloads>().register_cancel(&content_id);
    let _cancel_guard = DownloadCancelGuard { app: app_handle.clone(), chapter_id: content_id.clone() };
    let title = title_hint.unwrap_or_else(|| content_id.clone());
    let emit = |status: &str, downloaded: u64, total: Option<u64>| {
        let _ = app_handle.emit("online-book-download-progress", serde_json::json!({
            "target_id": content_id, "status": status,
            "downloaded_bytes": downloaded, "total_bytes": total
        }));
    };
    emit("resolving", 0, None);
    let result = async {
        use std::io::{Seek, SeekFrom};

        let cookie = app_handle.store("sources.json")
            .map_err(|e| ShioriError::Other(e.to_string()))?
            .get("libgen.authCookie").and_then(|value| value.as_str().map(str::to_owned));
        let mut response = tokio::time::timeout(Duration::from_secs(90), source.resolve_download(&content_id, cookie.as_deref()))
            .await.map_err(|_| ShioriError::Other("LibGen resolution timed out; verify the source and retry".into()))??;
        let prefs = crate::commands::preferences::get_user_preferences(state.clone()).await?;
        let directory = if !prefs.default_import_path.is_empty() && !prefs.default_import_path.starts_with("content://") {
            PathBuf::from(&prefs.default_import_path).join("Online Books")
        } else { fallback_download_dir(&app_handle) };
        tokio::fs::create_dir_all(&directory).await?;
        let mut temporary = tempfile::NamedTempFile::new_in(&directory)?;

        let mut final_url = response.url().to_string();
        let mut accepts_ranges = response
            .headers()
            .get(reqwest::header::ACCEPT_RANGES)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.to_ascii_lowercase().contains("bytes"));
        let mut total = response.content_length();
        let mut downloaded = 0u64;
        let mut last_emit = Instant::now() - Duration::from_millis(250);
        let ads_referer = format!("https://libgen.li/ads.php?md5={content_id}");

        const MAX_DOWNLOAD_ATTEMPTS: usize = 3;
        let mut attempt = 0usize;
        loop {
            let stream_err: ShioriError = loop {
                if cancel.load(std::sync::atomic::Ordering::SeqCst) {
                    return Err(ShioriError::Other("download cancelled".into()));
                }
                let chunk = match tokio::time::timeout(Duration::from_secs(30), response.chunk()).await {
                    Ok(Ok(Some(chunk))) => chunk,
                    Ok(Ok(None)) => {
                        if let Some(expected) = total {
                            if downloaded < expected {
                                break ShioriError::Other(format!(
                                    "LibGen download ended prematurely ({downloaded} of {expected} bytes)"
                                ));
                            }
                        }
                        // Clean EOF; break outer retry loop.
                        attempt = usize::MAX;
                        break ShioriError::Other(String::new());
                    }
                    Ok(Err(e)) => {
                        break ShioriError::Other(format!("LibGen download failed: {e}"));
                    }
                    Err(_) => {
                        break ShioriError::Other("LibGen download stalled".into());
                    }
                };
                downloaded += chunk.len() as u64;
                if downloaded > 1024 * 1024 * 1024 {
                    return Err(ShioriError::Other("Book exceeds 1 GiB download limit".into()));
                }
                temporary.write_all(&chunk)?;
                if last_emit.elapsed() >= Duration::from_millis(250) {
                    emit("downloading", downloaded, total);
                    last_emit = Instant::now();
                }
            };

            if attempt == usize::MAX {
                break;
            }
            attempt += 1;
            if attempt >= MAX_DOWNLOAD_ATTEMPTS {
                return Err(stream_err);
            }

            tokio::time::sleep(Duration::from_millis(750 * attempt as u64)).await;
            if cancel.load(std::sync::atomic::Ordering::SeqCst) {
                return Err(ShioriError::Other("download cancelled".into()));
            }

            // Resume via HTTP Range when the active CDN supports byte ranges and we already wrote
            // valid prefix bytes; otherwise rewind and re-resolve a fresh download URL.
            let resumed = if downloaded > 0 && accepts_ranges {
                match source
                    .fetch_stream_range(&final_url, &ads_referer, cookie.as_deref(), downloaded)
                    .await
                {
                    Ok(next_resp)
                        if next_resp.status() == reqwest::StatusCode::PARTIAL_CONTENT
                            && next_resp
                                .headers()
                                .get(reqwest::header::CONTENT_RANGE)
                                .and_then(|v| v.to_str().ok())
                                .is_some_and(|v| {
                                    v.trim()
                                        .to_ascii_lowercase()
                                        .starts_with(&format!("bytes {downloaded}-"))
                                }) =>
                    {
                        response = next_resp;
                        true
                    }
                    Ok(next_resp) if next_resp.status() == reqwest::StatusCode::OK => {
                        temporary.as_file_mut().set_len(0)?;
                        temporary.as_file_mut().seek(SeekFrom::Start(0))?;
                        downloaded = 0;
                        total = next_resp.content_length();
                        final_url = next_resp.url().to_string();
                        accepts_ranges = next_resp
                            .headers()
                            .get(reqwest::header::ACCEPT_RANGES)
                            .and_then(|v| v.to_str().ok())
                            .is_some_and(|v| v.to_ascii_lowercase().contains("bytes"));
                        response = next_resp;
                        true
                    }
                    _ => false,
                }
            } else {
                false
            };

            if !resumed {
                temporary.as_file_mut().set_len(0)?;
                temporary.as_file_mut().seek(SeekFrom::Start(0))?;
                downloaded = 0;
                response = tokio::time::timeout(
                    Duration::from_secs(90),
                    source.resolve_download(&content_id, cookie.as_deref()),
                )
                .await
                .map_err(|_| {
                    ShioriError::Other("LibGen resolution timed out; verify the source and retry".into())
                })??;
                final_url = response.url().to_string();
                accepts_ranges = response
                    .headers()
                    .get(reqwest::header::ACCEPT_RANGES)
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|v| v.to_ascii_lowercase().contains("bytes"));
                total = response.content_length();
            }
        }
        temporary.flush()?;
        if cancel.load(std::sync::atomic::Ordering::SeqCst) {
            return Err(ShioriError::Other("download cancelled".into()));
        }
        let format = validate_direct_book(temporary.path()).await?;
        let destination = directory.join(format!("{}-{}.{}", sanitize_filename(&title), uuid::Uuid::new_v4(), format));
        temporary.persist_noclobber(&destination)
            .map_err(|e| ShioriError::Other(format!("Failed to save downloaded book: {}", e.error)))?;
        emit("completed", downloaded, total);
        Ok(destination.to_string_lossy().into_owned())
    }.await;
    if let Err(error) = &result {
        emit("failed", 0, None);
        let _ = app_handle.emit("download_failed", serde_json::json!({"title": title, "error": error.to_string()}));
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sources::registry::SourceRegistry;

    struct DummySource;

    #[async_trait::async_trait]
    impl crate::sources::Source for DummySource {
        fn as_any(&self) -> &dyn std::any::Any {
            self
        }
        fn meta(&self) -> SourceMeta {
            SourceMeta {
                id: "dummy".into(),
                name: "Dummy".into(),
                base_url: "https://dummy.test".into(),
                version: "1.0.0".into(),
                content_type: ContentType::Manga,
                supports_search: true,
                supports_download: false,
                requires_api_key: false,
                nsfw: false,
            }
        }
        async fn search(&self, _q: &str, _p: u32) -> Result<Vec<SearchResult>> {
            Ok(vec![])
        }
        async fn get_chapters(&self, _id: &str) -> Result<Vec<Chapter>> {
            Ok(vec![])
        }
        async fn get_pages(&self, _id: &str) -> Result<Vec<Page>> {
            Ok(vec![])
        }
    }

    fn registry_with_dummy() -> SourceRegistry {
        let mut r = SourceRegistry::new();
        r.register(std::sync::Arc::new(DummySource));
        r
    }

    #[test]
    fn ensure_enabled_unknown_id_errors() {
        let r = registry_with_dummy();
        let err = match ensure_enabled(&r, "nope") {
            Err(e) => e,
            Ok(_) => panic!("expected error for unknown id"),
        };
        match err {
            ShioriError::Validation(_) => {}
            other => panic!("expected Validation, got {other:?}"),
        }
    }

    #[test]
    fn ensure_enabled_disabled_source_errors_with_source_disabled() {
        let mut r = registry_with_dummy();
        r.set_enabled("dummy", false).unwrap();
        let err = match ensure_enabled(&r, "dummy") {
            Err(e) => e,
            Ok(_) => panic!("expected error for disabled source"),
        };
        match err {
            ShioriError::Source(SourceError::SourceDisabled) => {}
            other => panic!("expected Source(SourceDisabled), got {other:?}"),
        }
    }

    #[test]
    fn ensure_enabled_enabled_source_returns_arc() {
        let r = registry_with_dummy();
        let source = ensure_enabled(&r, "dummy").expect("enabled source resolves");
        assert_eq!(source.meta().id, "dummy");
    }

    #[test]
    fn source_error_serializes_kind_source_and_source_kind() {
        let e: ShioriError = SourceError::CloudflareChallenge.into();
        let json = serde_json::to_string(&e).unwrap();
        let v: serde_json::Value = serde_json::from_str(&json).unwrap();
        assert_eq!(v["kind"], "source");
        assert_eq!(v["sourceKind"], "cloudflareChallenge");
        assert!(
            v["message"].as_str().unwrap().contains("Cloudflare"),
            "frontend matches on the word Cloudflare"
        );
    }
}

#[cfg(test)]
mod sanitize_filename_tests {
    use super::sanitize_filename;

    fn assert_safe_component(name: &str) {
        let s = sanitize_filename(name);
        assert!(!s.is_empty(), "{name:?} must not sanitize to empty");
        assert!(
            !s.contains('/') && !s.contains('\\') && !s.contains(':'),
            "{name:?} -> {s:?} must contain no separators or colons"
        );
        assert_ne!(s, ".", "{name:?} must not become a single dot");
        assert_ne!(s, "..", "{name:?} must not become `..`");
    }

    #[test]
    fn collapses_path_traversal() {
        // Hardened sanitizer: traversal separators map to '-', then leading
        // dots are trimmed so the result can never be a dot-path component.
        assert_eq!(sanitize_filename("../../x"), "-..-x");
        assert_eq!(sanitize_filename("..\\..\\win"), "-..-win");
        assert_eq!(sanitize_filename("a:b"), "a-b");
        assert_safe_component("../../x");
        assert_safe_component("..\\..\\win");
    }

    #[test]
    fn neutralizes_windows_drive_and_ads_colons() {
        assert_eq!(sanitize_filename("C:evil.epub"), "C-evil.epub");
        assert_eq!(sanitize_filename("name:stream"), "name-stream");
        assert_safe_component("C:evil.epub");
    }

    #[test]
    fn prefixes_windows_reserved_names() {
        assert_eq!(sanitize_filename("CON"), "_CON");
        assert_eq!(sanitize_filename("con.txt"), "_con.txt");
        assert_eq!(sanitize_filename("PRN"), "_PRN");
        assert_eq!(sanitize_filename("AUX"), "_AUX");
        assert_eq!(sanitize_filename("NUL.epub"), "_NUL.epub");
        assert_eq!(sanitize_filename("COM1"), "_COM1");
        assert_eq!(sanitize_filename("com9.fake"), "_com9.fake");
        assert_eq!(sanitize_filename("LPT7"), "_LPT7");
        assert_eq!(sanitize_filename("lpt3.pdf"), "_lpt3.pdf");
        // Close-but-not-reserved names pass through untouched.
        assert_eq!(sanitize_filename("Console.epub"), "Console.epub");
        assert_eq!(sanitize_filename("comic.book"), "comic.book");
        assert_eq!(sanitize_filename("COM10"), "COM10");
    }

    #[test]
    fn dot_only_names_become_placeholders() {
        assert_eq!(sanitize_filename(".."), "download");
        assert_eq!(sanitize_filename("..."), "download");
        assert_eq!(sanitize_filename(" . "), "download");
        assert_eq!(sanitize_filename("...."), "download");
        assert_safe_component("..");
    }

    #[test]
    fn keeps_normal_and_unicode_names() {
        assert_eq!(sanitize_filename("normal name.epub"), "normal name.epub");
        assert_eq!(sanitize_filename("日本語の本.epub"), "日本語の本.epub");
        assert_eq!(sanitize_filename("Livro – é um teste.epub"), "Livro – é um teste.epub");
        // Trailing dot/space trimmed (Windows dislikes trailing dots).
        assert_eq!(sanitize_filename("foo. "), "foo");
        assert_safe_component("日本語の本.epub");
    }

    #[test]
    fn never_returns_dot_components_for_adversarial_inputs() {
        for input in [
            "..", "...", ".", "../../x", "a/..", "..\\..\\win", "C:..", ". .", "..epub",
        ] {
            assert_safe_component(input);
        }
    }
}

#[cfg(test)]
mod sweep_stale_parts_tests {
    use super::{sweep_stale_parts, STALE_PARTS_MAX_AGE};
    use std::time::{Duration, SystemTime};

    #[test]
    fn fresh_parts_survive_and_only_old_non_resuming_parts_are_swept() {
        let root = tempfile::tempdir().unwrap();
        let keep = root.path().join("Keep.cbz.parts");
        let abandoned = root.path().join("Abandoned.cbz.parts");
        let book = root.path().join("Book.cbz");
        let parts_file = root.path().join("AFile.cbz.parts");
        for dir in [&keep, &abandoned] {
            std::fs::create_dir(dir).unwrap();
            std::fs::write(dir.join("0001.bin"), b"part").unwrap();
        }
        std::fs::write(&book, b"zip").unwrap();
        std::fs::write(&parts_file, b"not a dir").unwrap();

        // Nothing is old enough yet — a just-cancelled chapter keeps its parts.
        sweep_stale_parts(root.path(), &keep, SystemTime::now());
        assert!(abandoned.exists(), "fresh parts dir must survive the sweep");

        // Eight days later the abandoned dir is gone; the chapter being retried
        // keeps its parts, and non-parts entries are never touched.
        let later = SystemTime::now() + STALE_PARTS_MAX_AGE + Duration::from_secs(60);
        sweep_stale_parts(root.path(), &keep, later);
        assert!(!abandoned.exists(), "stale parts dir must be swept");
        assert!(keep.exists(), "the resuming chapter's parts must survive");
        assert!(book.exists(), "CBZ files are never swept");
        assert!(parts_file.exists(), "a .parts regular file is not a parts dir");
    }

    #[test]
    fn missing_downloads_dir_is_a_noop() {
        let root = tempfile::tempdir().unwrap();
        let missing = root.path().join("nope");
        let keep = missing.join("Keep.cbz.parts");
        sweep_stale_parts(&missing, &keep, SystemTime::now()); // must not panic
    }
}

#[cfg(test)]
mod parts_protocol_tests {
    use super::{assemble_cbz_from_parts, part_path_for, pending_page_indices};
    use std::io::Read as _;

    /// Minimal magic-byte pages: assembly only sniffs the format prefix.
    fn page_bytes(ext: &str, marker: u8) -> Vec<u8> {
        match ext {
            "jpg" => vec![0xFF, 0xD8, 0xFF, marker],
            "png" => vec![0x89, b'P', b'N', b'G', marker],
            "gif" => vec![b'G', b'I', b'F', b'8', marker],
            _ => vec![b'X', b'X', b'X', b'X', marker],
        }
    }

    fn read_cbz_entries(path: &std::path::Path) -> Vec<(String, Vec<u8>)> {
        let file = std::fs::File::open(path).unwrap();
        let mut zip = zip::ZipArchive::new(file).unwrap();
        (0..zip.len())
            .map(|i| {
                let mut entry = zip.by_index(i).unwrap();
                let name = entry.name().to_string();
                let mut bytes = Vec::new();
                entry.read_to_end(&mut bytes).unwrap();
                (name, bytes)
            })
            .collect()
    }

    /// F9 follow-up #2: the cancel → retry → assembly round trip, network-free.
    #[test]
    fn cancel_retry_assembly_round_trip() {
        let root = tempfile::tempdir().unwrap();
        let parts_dir = root.path().join("Bench Piece - Chapter 1.cbz.parts");
        let cbz_path = root.path().join("Bench Piece - Chapter 1.cbz");
        std::fs::create_dir(&parts_dir).unwrap();

        let pages = [
            page_bytes("jpg", 1),
            page_bytes("png", 2),
            page_bytes("jpg", 3),
            page_bytes("gif", 4),
            page_bytes("jpg", 5),
            page_bytes("unknown", 6),
        ];
        let total = pages.len();

        // First run: pages 0-1 land, then the user cancels. Parts are kept and
        // only the missing pages are pending for the retry.
        for idx in [0usize, 1] {
            std::fs::write(part_path_for(&parts_dir, idx), &pages[idx]).unwrap();
        }
        assert_eq!(pending_page_indices(&parts_dir, total), vec![2, 3, 4, 5]);

        // Cancellation never assembles. A partial assembly attempt must fail
        // without producing a CBZ or destroying the resume data.
        assert!(assemble_cbz_from_parts(&parts_dir, total, &cbz_path).is_err());
        assert!(!cbz_path.exists());
        assert!(parts_dir.exists());

        // Retry: exactly the pending pages are fetched and stored as parts.
        for idx in pending_page_indices(&parts_dir, total) {
            std::fs::write(part_path_for(&parts_dir, idx), &pages[idx]).unwrap();
        }
        assert!(pending_page_indices(&parts_dir, total).is_empty());

        // Assembly: page order, sniffed extensions (unknown → jpg), byte
        // round-trip, and the parts dir retired afterwards.
        assemble_cbz_from_parts(&parts_dir, total, &cbz_path).unwrap();
        assert!(!parts_dir.exists());

        let entries = read_cbz_entries(&cbz_path);
        let expected = [
            "001.jpg", "002.png", "003.jpg", "004.gif", "005.jpg", "006.jpg",
        ];
        assert_eq!(entries.len(), total);
        for (i, (name, bytes)) in entries.iter().enumerate() {
            assert_eq!(name, expected[i], "entry {i} name");
            assert_eq!(bytes, &pages[i], "entry {name} content");
        }
    }

    #[test]
    fn pending_indices_ignore_extra_and_out_of_order_parts() {
        let root = tempfile::tempdir().unwrap();
        let parts_dir = root.path().join("X.cbz.parts");
        std::fs::create_dir(&parts_dir).unwrap();
        // Page 3 written first, page 1 later; page 5 is beyond `total`.
        std::fs::write(part_path_for(&parts_dir, 2), b"p3").unwrap();
        std::fs::write(part_path_for(&parts_dir, 0), b"p1").unwrap();
        std::fs::write(part_path_for(&parts_dir, 4), b"p5").unwrap();
        assert_eq!(pending_page_indices(&parts_dir, 3), vec![1]);
        // Missing parts dir ⇒ every page is pending (fresh start, not an error).
        assert_eq!(
            pending_page_indices(&root.path().join("missing"), 2),
            vec![0, 1]
        );
    }
}

#[cfg(test)]
mod image_header_tests {
    use super::apply_manga_image_headers;

    #[test]
    fn mangadex_image_headers_avoid_browser_ua_and_sec_fetch() {
        let client = reqwest::Client::new();
        let req = apply_manga_image_headers(
            client.get("https://uploads.mangadex.org/covers/abc/def.jpg"),
            "generic",
            "https://uploads.mangadex.org/covers/abc/def.jpg",
            None,
            None,
        )
        .build()
        .unwrap();
        assert_eq!(
            req.headers().get(reqwest::header::USER_AGENT).unwrap().to_str().unwrap(),
            "Shiori/1.0 (github.com/vinayydv3695/Shiori)"
        );
        assert!(req.headers().get("sec-fetch-dest").is_none());
        assert_eq!(
            req.headers().get(reqwest::header::REFERER).unwrap().to_str().unwrap(),
            "https://mangadex.org/"
        );

        let hotlink_req = apply_manga_image_headers(
            client.get("https://www.toongod.org/cover.jpg"),
            "toongod",
            "https://www.toongod.org/cover.jpg",
            None,
            Some("https://www.toongod.org/"),
        )
        .build()
        .unwrap();
        assert!(hotlink_req.headers().get("sec-fetch-dest").is_some());
    }

    #[test]
    fn anna_credentials_stay_scoped_to_anna_and_rapidapi_hosts() {
        assert!(super::should_attach_anna_cookie("annas-archive.org", None));
        assert!(super::should_attach_anna_cookie("custom.mirror.example", Some("custom.mirror.example")));
        assert!(!super::should_attach_anna_cookie("libgen.li", None));
        assert!(!super::should_attach_anna_cookie("bafy123.ipfs.w3s.link", None));
        assert!(!super::should_attach_rapidapi_key("libgen.li", None));
        assert!(super::should_attach_rapidapi_key("annas-archive-api.p.rapidapi.com", None));
    }

    #[test]
    fn clamp_cbz_stem_respects_utf8_boundaries_and_200_byte_cap() {
        let long_manga = "あ".repeat(120);
        let stem = super::clamp_cbz_stem(&long_manga, "Chapter 1");
        assert!(stem.len() <= 200);
        assert!(std::str::from_utf8(stem.as_bytes()).is_ok());
    }
}
