// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cloudflare;
pub mod commands;
pub mod conversion;
pub mod db;
pub mod error;
pub mod extensions;
#[cfg(not(any(target_os = "android", target_os = "ios")))]
pub mod espeak_stubs;
pub mod models;
pub mod services;
pub mod sources;
pub mod utils;

use error::ShioriError;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
#[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
use tauri::Emitter;
use tauri::Manager;
use tauri_plugin_log::{Target, TargetKind};

use services::{
    book_metadata_service::BookMetadataService,
    conversion_engine::ConversionEngine,
    cover_service::CoverService,
    folder_watch::FolderWatchService,
    manga_metadata_service::MangaMetadataService,
    online::{
        anilist::AniListProvider,
        openlibrary::OpenLibraryProvider,
        worker::{MetadataJob, MetadataWorker},
    },
    rss_scheduler::RssScheduler,
    rss_service::RssService,
    share_service::ShareService,
    sync_service::SyncService,
};

pub struct AppState {
    db: db::Database,
    covers_dir: std::path::PathBuf,
    pub plugin_registry: Arc<tokio::sync::RwLock<sources::registry::SourceRegistry>>,
    /// Local WASM extension manager (Phase 2B). Commands mutate this; the
    /// setup path pre-loads installed+enabled extensions at startup.
    pub extensions: Arc<tokio::sync::RwLock<crate::extensions::ExtensionManager>>,
    /// Shared command-layer response cache for online sources (search/browse/
    /// chapters/pages). Bounded in-memory; makes repeat lookups instant.
    pub source_response_cache: Arc<sources::cache::SourceResponseCache>,
    /// Disk caches for online source data and proxied images (Slices 3 & 4).
    /// Bounded by byte cap + startup sweep; survive restarts.
    pub source_disk_cache: Arc<services::source_cache::SourceDiskCache>,
    pub image_disk_cache: Arc<services::source_cache::ImageDiskCache>,
    pub discovery_service: std::sync::Arc<services::discovery_service::DiscoveryService>,
    /// URLs delivered via `RunEvent::Opened` (mobile "Open with" intents)
    /// that arrived before the webview was ready to receive the `opened`
    /// event. The frontend drains this once on mount via `take_opened_urls`.
    pub opened_urls: Arc<std::sync::Mutex<Vec<String>>>,
    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    pub discord: Option<services::discord_service::DiscordService>,
}

pub struct MetadataState {
    pub sender: tokio::sync::mpsc::Sender<MetadataJob>,
}

/// Shared pause gate for background schedulers (F9 follow-up #7). Window
/// focus/suspend events flip it; the periodic RSS feed job checks it at entry
/// and skips while paused. `tokio-cron-scheduler` 0.10 has no per-job pause, so
/// gating the job body is the bridge — the resident JobScheduler itself is
/// cheap, the 30-minute wakeups are what we want to avoid while idle.
#[derive(Clone, Default)]
pub struct BackgroundGate {
    paused: std::sync::Arc<std::sync::atomic::AtomicBool>,
}

impl BackgroundGate {
    pub fn set_paused(&self, paused: bool) {
        self.paused
            .store(paused, std::sync::atomic::Ordering::SeqCst);
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(std::sync::atomic::Ordering::SeqCst)
    }
}

/// Flip the shared background gate from a window/tray handler (#7).
/// No-op when the gate is not managed yet (early window events during setup).
fn set_background_paused(app: &tauri::AppHandle, paused: bool) {
    if let Some(gate) = app.try_state::<BackgroundGate>() {
        if gate.is_paused() != paused {
            log::debug!("Background gate: paused={}", paused);
        }
        gate.set_paused(paused);
    }
}

pub struct ActiveDownloads {
    pub count: std::sync::Arc<std::sync::atomic::AtomicUsize>,
    /// Cooperative cancel flags for in-flight chapter downloads, keyed by
    /// chapter id (slice F9). `cancel_manga_chapter_download` sets a flag;
    /// the download loop checks it between pages and keeps its partial
    /// `.parts` files so a retry resumes instead of re-fetching.
    pub cancel_flags:
        dashmap::DashMap<String, std::sync::Arc<std::sync::atomic::AtomicBool>>,
}

pub struct ActiveDownloadGuard {
    count: std::sync::Arc<std::sync::atomic::AtomicUsize>,
}

impl Drop for ActiveDownloadGuard {
    fn drop(&mut self) {
        self.count.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
    }
}

impl ActiveDownloads {
    pub fn increment<'a>(state: tauri::State<'a, ActiveDownloads>) -> ActiveDownloadGuard {
        state
            .count
            .fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        ActiveDownloadGuard {
            count: std::sync::Arc::clone(&state.count),
        }
    }

    /// Register an in-flight download and hand back its cancel flag (slice F9).
    pub fn register_cancel(
        &self,
        chapter_id: &str,
    ) -> std::sync::Arc<std::sync::atomic::AtomicBool> {
        let flag = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        self.cancel_flags
            .insert(chapter_id.to_string(), std::sync::Arc::clone(&flag));
        flag
    }

    /// Remove the registration when a download ends (success, error or panic).
    pub fn unregister_cancel(&self, chapter_id: &str) {
        self.cancel_flags.remove(chapter_id);
    }

    /// Set the cancel flag for an in-flight download. Returns false when no
    /// such download is registered.
    pub fn request_cancel(&self, chapter_id: &str) -> bool {
        if let Some(flag) = self.cancel_flags.get(chapter_id) {
            flag.store(true, std::sync::atomic::Ordering::SeqCst);
            true
        } else {
            false
        }
    }
}

#[cfg(any(target_os = "linux", target_os = "windows"))]
mod external_open;

/// Read initial window transparency and onboarding first-time flags from persisted DB tables.
pub(crate) fn read_startup_window_flags(conn: &rusqlite::Connection) -> (bool, bool) {
    let is_transparent = conn
        .query_row(
            "SELECT COALESCE(linux_transparent_window, 0) FROM user_preferences WHERE id = 1",
            [],
            |row| row.get::<_, bool>(0),
        )
        .unwrap_or(false);

    let is_first_time = conn
        .query_row(
            "SELECT COALESCE(completed, 0) FROM onboarding_state WHERE id = 1",
            [],
            |row| row.get::<_, bool>(0),
        )
        .map(|completed| !completed)
        .unwrap_or(true);

    (is_transparent, is_first_time)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "linux")]
    {
        // On Linux, DMA-BUF hardware acceleration is essential for smooth 60 FPS rendering under Wayland.
        // Disabling it forces WebKitGTK into CPU software rasterization, causing extreme UI lag on blurs/animations.
        let is_wayland = std::env::var("WAYLAND_DISPLAY").is_ok()
            || std::env::var("XDG_SESSION_TYPE").map(|v| v == "wayland").unwrap_or(false);

        let user_dmabuf_choice = std::env::var("SHIORI_WEBKIT_DMABUF")
            .ok()
            .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"));

        if let Some(enabled) = user_dmabuf_choice {
            if enabled {
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "0");
                log::info!("Linux: hardware DMA-BUF renderer enabled via SHIORI_WEBKIT_DMABUF=1");
            } else {
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
                log::info!("Linux: WebKit DMA-BUF renderer disabled via SHIORI_WEBKIT_DMABUF=0");
            }
        } else if std::env::var("WEBKIT_DISABLE_DMABUF_RENDERER").is_err() {
            // Check if GPU is proprietary NVIDIA
            let is_nvidia = std::path::Path::new("/sys/module/nvidia").exists()
                || std::path::Path::new("/dev/nvidia0").exists();

            if is_wayland && !is_nvidia {
                // On Wayland with Intel or AMD Mesa drivers, DMA-BUF is rock-solid and required for 60fps
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "0");
                log::info!("Linux (Wayland): GPU DMA-BUF hardware acceleration enabled");
            } else if is_nvidia && !is_wayland {
                // NVIDIA on X11 had white-screen bugs with DMA-BUF on older WebKitGTK
                std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
                log::info!("Linux (NVIDIA/X11): disabled WebKit DMA-BUF renderer for compatibility");
            }
        }

        // Legacy SHIORI_WEBKIT_SAFE_MODE: additionally disable compositing mode
        let webkit_safe_mode = std::env::var("SHIORI_WEBKIT_SAFE_MODE")
            .map(|value| {
                let normalized = value.trim().to_ascii_lowercase();
                matches!(normalized.as_str(), "1" | "true" | "yes" | "on")
            })
            .unwrap_or(false);

        if webkit_safe_mode {
            std::env::set_var("WEBKIT_DISABLE_COMPOSITING_MODE", "1");
            std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
            log::warn!("Linux WebKit safe mode enabled via SHIORI_WEBKIT_SAFE_MODE");
        }
    }

    #[allow(unused_mut)]
    let opened_urls = Arc::new(std::sync::Mutex::new(Vec::new()));
    #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
    let event_opened_urls = opened_urls.clone();
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    if let Ok(cwd) = std::env::current_dir() {
        external_open::enqueue(&opened_urls, std::env::args_os(), &cwd);
    }
    let mut builder = tauri::Builder::default();
    #[cfg(any(target_os = "linux", target_os = "windows"))]
    {
        let queue = opened_urls.clone();
        builder = builder.plugin(tauri_plugin_single_instance::init(move |app, args, cwd| {
            external_open::enqueue(&queue, args.into_iter().map(Into::into), std::path::Path::new(&cwd));
            let _ = tauri::Emitter::emit(app, "opened", Vec::<String>::new());
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }));
    }

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        builder = builder
            .plugin(tauri_plugin_process::init())
            .plugin(tauri_plugin_updater::Builder::new().build());
    }

    builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_log::Builder::new()
                .targets([
                    // File target: app_log_dir()/shiori.log — this is where the
                    // piper diagnostics land in packaged (console-less) builds.
                    Target::new(TargetKind::LogDir {
                        file_name: Some("shiori.log".into()),
                    }),
                    Target::new(TargetKind::Stdout),
                ])
                .build(),
        )
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_http::init());

    #[cfg(target_os = "android")]
    {
        builder = builder.plugin(tauri_plugin_android_saf::init());
        builder = builder.plugin(tauri_plugin_android_auth::init());
        builder = builder.plugin(tauri_plugin_android_package_install::init());
    }

    builder = builder
        .plugin(tauri_plugin_os::init())
        .plugin(tauri_plugin_shell::init());

    builder = builder.register_asynchronous_uri_scheme_protocol("shiori-proxy", |ctx, request, responder| {
        let uri = request.uri().to_string();
        // Image disk cache (Slice 4): serve cached bytes without touching the
        // network; write through on miss. Guarded by the SSRF check below.
        let app_handle = ctx.app_handle().clone();

        tauri::async_runtime::spawn(async move {
            let mut source_id = None;
            let mut image_url = None;

            if let Ok(url) = url::Url::parse(&uri) {
                for (key, value) in url.query_pairs() {
                    if key == "source" {
                        source_id = Some(value.into_owned());
                    } else if key == "url" {
                        image_url = Some(value.into_owned());
                    }
                }
            }

            if let (Some(source_id), Some(image_url)) = (source_id, image_url) {
                // Security Fix: SSRF Prevention — first gate, always.
                let is_valid = is_safe_url(&image_url);

                if is_valid {
                    // Cache hit: no network at all. Content-Type comes from
                    // the sidecar (image/jpeg fallback after a restart).
                    let image_cache = app_handle
                        .try_state::<AppState>()
                        .map(|s| s.image_disk_cache.clone());
                    if let Some(cache) = image_cache.as_ref() {
                        if let Some(bytes) = cache.get(&source_id, &image_url) {
                            let content_type = cache
                                .get_content_type(&source_id, &image_url)
                                .unwrap_or_else(|| "image/jpeg".to_string());
                            if let Ok(resp) = tauri::http::Response::builder()
                                .status(200)
                                .header("Content-Type", content_type)
                                .header("Access-Control-Allow-Origin", "*")
                                .header("Cache-Control", "public, max-age=31536000, immutable")
                                .body(bytes)
                            {
                                responder.respond(resp);
                                return;
                            }
                        }
                    }

                    let session_headers = app_handle
                        .try_state::<cloudflare::commands::CloudflareState>()
                        .and_then(|cf_state| {
                            cloudflare::commands::session_headers_for_image(
                                &cf_state.store,
                                &source_id,
                                &image_url,
                            )
                        });
                    let referer = commands::sources::source_referer_for(&source_id);

                    lazy_static::lazy_static! {
                        static ref CLIENT: reqwest::Client = reqwest::Client::builder()
                            .timeout(std::time::Duration::from_secs(15))
                            .build()
                            .unwrap_or_default();
                    }

                    let result = guarded_get_with(&CLIENT, &image_url, |req| {
                        commands::sources::apply_manga_image_headers(
                            req,
                            &source_id,
                            &image_url,
                            session_headers.as_ref(),
                            referer,
                        )
                    })
                    .await;

                if let Ok(mut response) = result {
                    let status = response.status();
                    if status.is_success() {
                        // Forward Content-Type if present
                        let content_type = response
                            .headers()
                            .get(reqwest::header::CONTENT_TYPE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("image/jpeg")
                            .to_string();

                        // Cap the response body at 25MB (S-42)
                        let max_body: usize = 25 * 1024 * 1024;
                        let mut bytes = Vec::new();
                        let mut body_ok = true;
                        loop {
                            match response.chunk().await {
                                Ok(Some(chunk)) => {
                                    if bytes.len() + chunk.len() > max_body {
                                        body_ok = false;
                                        break;
                                    }
                                    bytes.extend_from_slice(&chunk);
                                }
                                Ok(None) => break,
                                Err(_) => {
                                    body_ok = false;
                                    break;
                                }
                            }
                        }

                        if body_ok {
                            // Write through to the disk cache (Slice 4).
                            if let Some(cache) = image_cache.as_ref() {
                                cache.put(&source_id, &image_url, &bytes, &content_type);
                            }
                            if let Ok(resp) = tauri::http::Response::builder()
                                .status(200)
                                .header("Content-Type", content_type)
                                .header("Access-Control-Allow-Origin", "*")
                                .header("Cache-Control", "public, max-age=31536000, immutable")
                                .body(bytes)
                            {
                                responder.respond(resp);
                                return;
                            }
                        }
                    } else {
                        // Forward the actual error status (e.g. 403)
                        if let Ok(resp) = tauri::http::Response::builder()
                            .status(status.as_u16())
                            .body(Vec::new())
                        {
                            responder.respond(resp);
                            return;
                        }
                    }
                }
                }
            }

            if let Ok(resp) = tauri::http::Response::builder()
                .status(404)
                .body(Vec::new())
            {
                responder.respond(resp);
            }
        });
    });

    // shiori-epub: serve EPUB chapter resources (images, fonts, media) lazily to
    // the WebView over a custom scheme. Replaces the old fetch+base64-inline path
    // in the frontend that froze the main thread while every resource was encoded
    // into a data URI. URL shape (host is arbitrary/platform-dependent — ignored
    // here): shiori-epub://<host>/<bookId>/<percent-encoded relative path>
    //   desktop: shiori-epub://localhost/<bookId>/<path>
    //   android: http://shiori-epub.localhost/<bookId>/<path>
    //   windows: tauri://shiori-epub.localhost/<bookId>/<path>
    // Resources are content-addressed per book, so responses are cached forever.
    builder = builder.register_asynchronous_uri_scheme_protocol("shiori-epub", |ctx, request, responder| {
        let uri = request.uri().to_string();
        let app_handle = ctx.app_handle().clone();

        tauri::async_runtime::spawn(async move {
            // Parse <bookId> + resource path from the URL path segments.
            let mut book_id: Option<i64> = None;
            let mut resource_path: Option<String> = None;

            if let Ok(url) = url::Url::parse(&uri) {
                let segments: Vec<String> = url
                    .path_segments()
                    .map(|segs| {
                        segs.filter(|seg| !seg.is_empty())
                            .map(|seg| {
                                urlencoding::decode(seg)
                                    .unwrap_or_else(|_| std::borrow::Cow::Borrowed(seg))
                                    .into_owned()
                            })
                            .collect()
                    })
                    .unwrap_or_default();

                if segments.len() >= 2 {
                    if let Ok(id) = segments[0].parse::<i64>() {
                        if id > 0 {
                            book_id = Some(id);
                            // Re-join the decoded path and mirror the frontend's
                            // cleanPath logic (strip leading ../ and ./).
                            let mut rel_path = segments[1..].join("/");
                            while rel_path.starts_with("../") || rel_path.starts_with("./") {
                                if let Some(stripped) = rel_path.strip_prefix("../") {
                                    rel_path = stripped.to_string();
                                } else if let Some(stripped) = rel_path.strip_prefix("./") {
                                    rel_path = stripped.to_string();
                                }
                            }
                            if let Some(stripped) = rel_path.strip_prefix('/') {
                                rel_path = stripped.to_string();
                            }
                            if !rel_path.is_empty() {
                                resource_path = Some(rel_path);
                            }
                        }
                    }
                }
            }

            // Content-Type by extension, resolved before the path is moved into
            // the blocking task below.
            let content_type = resource_path
                .as_deref()
                .map(|p| mime_guess::from_path(p).first_or_octet_stream().to_string())
                .unwrap_or_else(|| "application/octet-stream".to_string());

            // Same service call as the get_epub_resource command; it does blocking
            // zip/file IO, so run it on a blocking thread pool.
            let service = app_handle
                .try_state::<commands::rendering::RenderingState>()
                .map(|s| s.service.clone());
            let db = app_handle.try_state::<AppState>().map(|s| s.db.clone());

            let bytes_result = match (book_id, resource_path) {
                (Some(id), Some(path)) => tauri::async_runtime::spawn_blocking(move || {
                    match (service, db) {
                        (Some(service), Some(db)) => {
                            let _ = service.open_if_needed(&db, id);
                            service.get_epub_resource(id, &path)
                        }
                        (None, _) => Err(ShioriError::Other(
                            "EPUB renderer service unavailable".into(),
                        )),
                        _ => Err(ShioriError::Other("Library state unavailable".into())),
                    }
                })
                .await,
                _ => Ok(Err(ShioriError::Other("Invalid shiori-epub URL".into()))),
            };

            if let Ok(Ok(bytes)) = bytes_result {
                if let Ok(resp) = tauri::http::Response::builder()
                    .status(200)
                    .header("Content-Type", content_type)
                    .header("Access-Control-Allow-Origin", "*")
                    .header("Cache-Control", "public, max-age=31536000, immutable")
                    .body(bytes)
                {
                    responder.respond(resp);
                    return;
                }
            }

            // Always answer — even on parse/not-found failures — Android wry has a
            // 30s pipe cap per unanswered request.
            if let Ok(resp) = tauri::http::Response::builder()
                .status(404)
                .body(Vec::new())
            {
                responder.respond(resp);
            }
        });
    });

    #[cfg(not(target_os = "linux"))]
    {
        log::info!("Native TTS plugin enabled - initializing tauri-plugin-tts");
        builder = builder.plugin(tauri_plugin_tts::init());
    }

    builder
        .setup(move |app| {
            let app_dir = app.path().app_data_dir().map_err(|e| {
                ShioriError::Other(format!("Failed to get app data directory: {}", e))
            })?;

            std::fs::create_dir_all(&app_dir)?;

            // SECURITY (fix 3/7): the app-data dir holds credentials —
            // sources.json (Torbox/Prowlarr API keys), cloudflare_sessions/*
            // (cf_clearance cookies) and the Netscape `cookies` jar. Tighten
            // the dir → 0700 and each credential file → 0600 so other local
            // users cannot read them. Best-effort: a failed chmod only warns.
            #[cfg(unix)]
            {
                crate::harden_path(&app_dir, true);

                // sources.json is written by the tauri-plugin-store, whose
                // fs::write truncates the file *in place* — so the mode set
                // here survives every later save. Pre-create it hardened to
                // make even the first write 0600; re-chmod for files created
                // by older (0644) versions.
                let sources_path = app_dir.join("sources.json");
                if !sources_path.exists() {
                    if let Err(e) = std::fs::write(&sources_path, b"{}\n") {
                        log::warn!(
                            "failed to pre-create {}: {}",
                            sources_path.display(),
                            e
                        );
                    }
                }
                crate::harden_path(&sources_path, false);

                // Older versions also wrote CF sessions and the cookies jar
                // with default (0644) perms — sweep them once at startup.
                let cf_sessions_dir = app_dir.join("cloudflare_sessions");
                if cf_sessions_dir.exists() {
                    crate::harden_path(&cf_sessions_dir, true);
                    if let Ok(entries) = std::fs::read_dir(&cf_sessions_dir) {
                        for entry in entries.flatten() {
                            let p = entry.path();
                            if p.extension().map_or(false, |e| e == "json") {
                                crate::harden_path(&p, false);
                            }
                        }
                    }
                }

                let cookies_jar = app_dir.join("cookies");
                if cookies_jar.exists() {
                    crate::harden_path(&cookies_jar, false);
                }
            }

            // Workaround for Tauri updater on Linux (AppImage):
            // Set TMPDIR to the app_dir (which is on the same partition as the AppImage)
            // to prevent "Invalid cross-device link (os error 18)" during fs::rename.
            #[cfg(target_os = "linux")]
            std::env::set_var("TMPDIR", app_dir.clone());

            let db_path = app_dir.join("library.db");
            let database = db::Database::new(&db_path)?;

            #[allow(unused_assignments, unused_variables)]
            let (is_transparent, is_first_time) = match database.get_connection() {
                Ok(conn) => read_startup_window_flags(&conn),
                Err(_) => (false, true),
            };

            #[allow(unused_mut)]
            let mut builder = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title("Shiori")
            .inner_size(1200.0, 800.0)
            .resizable(true);

            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                builder = builder.fullscreen(false).decorations(false).shadow(true);
            }

            // Silence unused_assignments on platforms where variables aren't used
            let _ = is_first_time;
            let _ = is_transparent;

            #[cfg(target_os = "windows")]
            {
                if is_first_time {
                    builder = builder.maximized(true);
                }
            }

            #[cfg(not(target_os = "macos"))]
            let builder = builder.transparent(is_transparent);

            let _window = builder.build()?;

            let covers_dir = app_dir.join("covers");
            std::fs::create_dir_all(&covers_dir)?;

            // Mode B (SAF managed storage): install the process-wide SAF
            // tree bridge so AppHandle-free services (ingest, managed-file
            // removal) can reach the user's chosen tree. Android only — the
            // plugin is registered in this build; desktop/tests keep the
            // global unset and degrade to local-mirror-only behaviour.
            #[cfg(target_os = "android")]
            {
                crate::services::saf::set_saf_tree(Box::new(
                    crate::commands::library_root::PluginSafTree(app.handle().clone()),
                ))?;
                log::info!("[saf] SAF tree bridge installed (Mode B managed storage)");
            }

            let mut registry = sources::registry::SourceRegistry::new();
            registry.register(Arc::new(sources::mangadex::MangaDexSource::new()?));
            registry.register(Arc::new(sources::nyaa::NyaaSource::new()?));
            // Torbox books removed per requirement.
            let toongod_source = Arc::new(sources::toongod::ToonGodSource::new()?);
            registry.register(toongod_source.clone() as Arc<dyn sources::Source>);
            app.manage(toongod_source.clone());
            // Weebrook (freeonlinek.top) — Madara-theme manhwa sources
            registry.register(Arc::new(sources::weebrook::WeebrookManhwaSource::new()?));
            // ManhwaHub
            registry.register(Arc::new(sources::manhwahub::ManhwahubSource::new()?));
            // Toonily
            let toonily_source = Arc::new(sources::toonily::ToonilySource::new()?);
            registry.register(toonily_source.clone() as Arc<dyn sources::Source>);
            // ToonTop
            registry.register(Arc::new(sources::toontop::ToonTopSource::new()?));
            let manhwaread_source = Arc::new(sources::manhwaread::ManhwaReadSource::new()?);
            registry.register(manhwaread_source.clone() as Arc<dyn sources::Source>);
            app.manage(manhwaread_source.clone());
            // Anna's Archive for book search and download
            let annas_archive_source =
                Arc::new(sources::annas_archive::AnnasArchiveSource::new()?);
            registry.register(annas_archive_source.clone() as Arc<dyn sources::Source>);
            // LibGen for book search and download
            let libgen_source = Arc::new(sources::libgen::LibgenSource::new()?);
            registry.register(libgen_source.clone() as Arc<dyn sources::Source>);
            registry.register(Arc::new(sources::torrent_csv::TorrentCsvSource::new()?));
            let mangafire_source = Arc::new(sources::mangafire::MangaFireSource::new());
            registry.register(mangafire_source.clone() as Arc<dyn sources::Source>);
            app.manage(mangafire_source.clone());

            // Load source configs from the Tauri store in the background so the UI
            // appears immediately. Sources use defaults until async hydration completes.
            let app_handle_for_sources = app.handle().clone();
            let toongod_for_config = toongod_source.clone();
            let annas_archive_for_config = annas_archive_source.clone();
            tauri::async_runtime::spawn(async move {
                // Load ToonGod Cloudflare bypass config
                {
                    use tauri_plugin_store::StoreExt;
                    if let Ok(store) = app_handle_for_sources.store("sources.json") {
                        let cf_clearance = store
                            .get("toongod.cf_clearance")
                            .and_then(|v: serde_json::Value| v.as_str().map(ToString::to_string))
                            .filter(|s: &String| !s.is_empty());
                        let flaresolverr_url = store
                            .get("toongod.flaresolverr_url")
                            .and_then(|v: serde_json::Value| v.as_str().map(ToString::to_string))
                            .filter(|s: &String| !s.is_empty());
                        toongod_for_config
                            .set_config(sources::toongod::ToonGodConfig {
                                cf_clearance,
                                flaresolverr_url,
                            })
                            .await;
                    }
                }

                if let Err(e) = annas_archive_for_config
                    .load_config_from_store(&app_handle_for_sources)
                    .await
                {
                    log::warn!("Anna's Archive: failed to load config from store: {}", e);
                }

                log::info!("Source plugin configs loaded from store");
            });

            // WASM extension manager (Phase 2B): scan app_data/extensions and
            // register every installed + enabled extension as a Source in the
            // plugin registry so extensions are usable immediately. This is
            // deliberately non-fatal: a broken or incompatible extension only
            // logs a warning and never blocks app startup (the Android
            // black-screen lesson). Registration runs synchronously on the
            // local registry before it is wrapped in the lock, so no lock is
            // held across an await point.
            let extensions_state = {
                let root = app_dir.join("extensions");
                let mut manager = crate::extensions::ExtensionManager::new(root);
                match manager.load_all() {
                    Err(e) => log::warn!("extensions: scan failed (startup continues): {e}"),
                    Ok(infos) => {
                        for info in infos {
                            if !info.enabled {
                                continue;
                            }
                            let Some(installed) = manager.get(&info.id) else {
                                log::warn!(
                                    "extensions: entry vanished during scan: {}",
                                    info.id
                                );
                                continue;
                            };
                            let wasm_path = installed.wasm_path.clone();
                            match commands::extensions::register_installed_extension(
                                &mut registry,
                                &wasm_path,
                                &info.id,
                            ) {
                                Ok(()) => log::info!(
                                    "extensions: registered {} v{} ({})",
                                    info.id,
                                    info.version,
                                    wasm_path.display()
                                ),
                                Err(e) => log::warn!(
                                    "extensions: failed to register {} ({}): {e}",
                                    info.id,
                                    wasm_path.display()
                                ),
                            }
                        }
                    }
                }
                Arc::new(tokio::sync::RwLock::new(manager))
            };

            let plugin_registry = Arc::new(tokio::sync::RwLock::new(registry));

            // Initialize Discord RPC Service (Placeholder App ID)
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            let discord_service =
                services::discord_service::DiscordService::new("1512062340827316265");

            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                use tauri::menu::{Menu, MenuItem};
                use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};

                let show_i = MenuItem::with_id(app, "show", "Show Shiori", true, None::<&str>)?;
                let quit_i = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
                let menu = Menu::with_items(app, &[&show_i, &quit_i])?;

                let mut tray_builder = TrayIconBuilder::new();
                if let Some(icon) = app.default_window_icon() {
                    tray_builder = tray_builder.icon(icon.clone());
                }
                let _tray = tray_builder
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "show" => {
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.set_focus();
                                set_background_paused(app, false);
                            }
                        }
                        "quit" => {
                            app.exit(0);
                        }
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            let app = tray.app_handle();
                            if let Some(window) = app.get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.set_focus();
                                set_background_paused(app, false);
                            }
                        }
                    })
                    .build(app)?;
            }

            // Cloudflare session state
            let cf_sessions_dir = app_dir.join("cloudflare_sessions");
            let cf_store =
                cloudflare::session::SessionStore::new(&cf_sessions_dir).map_err(|e| {
                    ShioriError::Other(format!("Failed to init CF session store: {}", e))
                })?;
            let cf_state = cloudflare::commands::CloudflareState {
                store: cf_store.clone(),
            };
            app.manage(cf_state);
            libgen_source.set_session_store(cf_store.clone());

            match cloudflare::client::CfClient::new("https://toonily.com", cf_store.clone()) {
                Ok(client) => toonily_source.set_cf_client(Arc::new(
                    client.with_app_handle(app.handle().clone()),
                )),
                Err(error) => log::warn!("Could not initialize Toonily session client: {error}"),
            }

            if let Ok(mut registry) = plugin_registry.try_write() {
                for (id, origin) in [
                    ("royalroad", "https://www.royalroad.com"),
                    ("scribblehub", "https://www.scribblehub.com"),
                ] {
                    let source = (|| -> Result<Arc<dyn sources::Source>, ShioriError> {
                        let client = Arc::new(
                            cloudflare::client::CfClient::new(origin, cf_store.clone())?
                                .with_app_handle(app.handle().clone()),
                        );
                        match id {
                            "royalroad" => {
                                let rr = Arc::new(
                                    sources::royalroad::RoyalRoad::new(client)?
                                        .with_app_handle(app.handle().clone()),
                                );
                                app.manage(rr.clone());
                                Ok(rr as Arc<dyn sources::Source>)
                            }
                            _ => {
                                let sh = Arc::new(
                                    sources::scribblehub::ScribbleHub::new(client)?
                                        .with_app_handle(app.handle().clone()),
                                );
                                app.manage(sh.clone());
                                Ok(sh as Arc<dyn sources::Source>)
                            }
                        }
                    })();
                    match source {
                        Ok(source) => registry.register(source),
                        Err(error) => log::warn!("Could not initialize {id}: {error}"),
                    }
                }
            }

            match services::source_downloads::SourceDownloads::new(
                &app_dir,
                Arc::new(tokio::sync::Semaphore::new(2)),
            ) {
                Ok(downloads) => {
                    app.manage(Arc::new(downloads));
                }
                Err(error) => log::error!("Online downloads unavailable: {error}"),
            }

            // Wire the CfClient and desktop BrowserRpc fallback handle to ToonGod source.
            let toongod_for_cf = toongod_source.clone();
            let cf_store_for_toongod = cf_store.clone();
            let app_handle_for_toongod = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                toongod_for_cf
                    .set_app_handle(app_handle_for_toongod.clone())
                    .await;
                // Client attachment is local; only browser warm-up needs deferring.
                match cloudflare::client::CfClient::new(
                    "https://www.toongod.org",
                    cf_store_for_toongod,
                ) {
                    Ok(cf_client) => {
                        let cf_client = cf_client.with_app_handle(app_handle_for_toongod.clone());
                        toongod_for_cf
                            .set_cf_client(std::sync::Arc::new(cf_client))
                            .await;

                        log::info!("ToonGod: CfClient attached successfully");
                    }
                    Err(e) => log::warn!("ToonGod: Failed to build CfClient: {}", e),
                }
            });

            let manhwaread_for_cf = manhwaread_source.clone();
            let app_handle_for_manhwaread = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                manhwaread_for_cf
                    .set_app_handle(app_handle_for_manhwaread.clone())
                    .await;
                log::info!("ManhwaRead: app_handle attached for JS evaluation");

                // Persistent warm RPC webview (Slice 1): page fetches run as
                // same-origin fetches inside one reused hidden webview
                // instead of one created per request.
                #[cfg(not(any(target_os = "android", target_os = "ios")))]
                {
                    let manhwaread_for_rpc = manhwaread_for_cf.clone();
                    // Slice F5/F7: hidden RPC webviews are the most expensive
                    // startup item on desktop; defer their creation until the
                    // app has painted (first source use stays warm in practice).
                    tokio::time::sleep(std::time::Duration::from_secs(8)).await;
                    let rpc = match manhwaread_for_rpc
                        .get_or_create_browser_rpc(app_handle_for_manhwaread)
                        .await
                    {
                        Ok(rpc) => rpc,
                        Err(e) => {
                            log::warn!("ManhwaRead: failed to create BrowserRpc: {e}");
                            return;
                        }
                    };
                    match rpc.warm().await {
                        Ok(()) => log::info!("ManhwaRead: persistent RPC webview warmed"),
                        Err(e) => log::warn!(
                            "ManhwaRead: RPC webview warm-up deferred ({}); per-call fallback active",
                            e
                        ),
                    }
                }
            });

            let mangafire_for_cf = mangafire_source.clone();
            let cf_store_for_mangafire = cf_store.clone();
            let app_handle_for_mangafire = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // Make stored sessions available to the first source request.
                match cloudflare::client::CfClient::new(
                    "https://mangafire.to",
                    cf_store_for_mangafire,
                ) {
                    Ok(cf_client) => {
                        let cf_client = cf_client.with_app_handle(app_handle_for_mangafire.clone());
                        mangafire_for_cf
                            .set_cf_client(std::sync::Arc::new(cf_client), app_handle_for_mangafire)
                            .await;

                        log::info!("MangaFire: CfClient attached successfully");
                    }
                    Err(e) => log::warn!("MangaFire: Failed to build CfClient: {}", e),
                }
            });

            // Persistent warm RPC webview for MangaFire (online performance
            // plan Slice 1): one hidden webview reused for every JS call
            // instead of one created per request (~5–8s spin-up each, which
            // made a 6-page chapter list take ~40s). Warmed in the background
            // so the first search/chapter call rides an already-ready page.
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                let mangafire_for_rpc = mangafire_source.clone();
                let app_handle_for_rpc = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    // Slice F5/F7: defer the hidden MangaFire RPC webview to
                    // post-paint (see the ManhwaRead note above).
                    tokio::time::sleep(std::time::Duration::from_secs(8)).await;
                    let rpc = match mangafire_for_rpc.get_or_create_browser_rpc(app_handle_for_rpc).await {
                        Ok(rpc) => rpc,
                        Err(e) => {
                            log::warn!("MangaFire: failed to create BrowserRpc: {e}");
                            return;
                        }
                    };
                    match rpc.warm().await {
                        Ok(()) => log::info!("MangaFire: persistent RPC webview warmed"),
                        Err(e) => log::warn!(
                            "MangaFire: RPC webview warm-up deferred ({}); per-call fallback active",
                            e
                        ),
                    }
                });
            }

            // Initialize discovery service
            let discovery_service = Arc::new(
                services::discovery_service::DiscoveryService::new().unwrap_or_else(|e| {
                    log::warn!("Failed to initialize DiscoveryService: {}", e);
                    services::discovery_service::DiscoveryService::dummy()
                }),
            );

            app.manage(ActiveDownloads {
                count: std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0)),
                cancel_flags: dashmap::DashMap::new(),
            });

            let source_disk_cache = std::sync::Arc::new(
                services::source_cache::SourceDiskCache::new(app_dir.join("online_cache/source"))
                    .map_err(|e| {
                        ShioriError::Other(format!("Failed to init source disk cache: {}", e))
                    })?,
            );
            let image_disk_cache = std::sync::Arc::new(
                services::source_cache::ImageDiskCache::new(app_dir.join("online_cache/images"))
                    .map_err(|e| {
                        ShioriError::Other(format!("Failed to init image disk cache: {}", e))
                    })?,
            );
            // Startup sweeps (memory guardrail): drop expired + over-cap
            // entries so the caches never grow unbounded between sessions.
            source_disk_cache.sweep();
            image_disk_cache.sweep();

            app.manage(AppState {
                db: database.clone(),
                covers_dir: covers_dir.clone(),
                plugin_registry: plugin_registry.clone(),
                extensions: extensions_state.clone(),
                source_response_cache: std::sync::Arc::new(
                    sources::cache::SourceResponseCache::new(),
                ),
                source_disk_cache: source_disk_cache.clone(),
                image_disk_cache: image_disk_cache.clone(),
                discovery_service: discovery_service.clone(),
                opened_urls: opened_urls.clone(),
                #[cfg(not(any(target_os = "android", target_os = "ios")))]
                discord: Some(discord_service),
            });

            // Initialize Torbox service.
            // API key is loaded asynchronously AFTER setup so we never block_on
            // inside the setup closure (which would deadlock on fresh installs).
            let torbox_state = commands::torbox::TorboxState::new()?;
            app.manage(torbox_state);
            let torbox_handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let state = torbox_handle.state::<commands::torbox::TorboxState>();
                if let Err(e) = state.service.load_api_key_from_store(&torbox_handle).await {
                    log::warn!(
                        "Torbox: failed to load API key from store (may not be configured yet): {}",
                        e
                    );
                } else {
                    log::info!("Torbox: API key loaded from store");
                }
            });

            // Android WebView has a much tighter process budget. Keep Rust
            // chapter cache conservative there; desktop keeps the larger cap.
            let renderer_cache_mb = if cfg!(target_os = "android") { 32 } else { 100 };
            app.manage(commands::rendering::RenderingState::new(renderer_cache_mb));

            // Initialize manga reader service
            app.manage(commands::manga::MangaState::new());

            // Initialize v2.0 services
            let storage_path = app_dir.join("storage");
            std::fs::create_dir_all(&storage_path)?;

            // Conversion worker pool. Android shares RAM with the whole OS:
            // 4 concurrent conversion parses (PDF/MOBI … whole files in
            // memory) can OOM a phone, so devices serialize conversions with
            // a single worker — memory stays flat and predictable. Desktop
            // keeps the full parallel pool.
            let conversion_workers = if cfg!(target_os = "android") { 1 } else { 4 };
            let mut conversion_engine = ConversionEngine::new(conversion_workers, app.handle().clone());
            conversion_engine.set_database(database.clone());
            let conversion_engine = Arc::new(conversion_engine);
            if let Ok(conn) = database.get_connection() {
                conversion_engine.restore_from_db(&conn);
            }

            app.manage(conversion_engine);

            // Cover service
            let cover_service = Arc::new(CoverService::new(storage_path.clone())?);
            app.manage(cover_service);

            // RSS service
            let rss_service = Arc::new(RssService::new(database.clone(), storage_path.clone())?);
            app.manage(Arc::clone(&rss_service));

            // RSS scheduler — created and started asynchronously so we never
            // block_on inside the setup closure (avoids deadlock on fresh installs).
            // Managed as Option<RssScheduler> — None until the scheduler is ready.
            let rss_scheduler: Arc<tokio::sync::Mutex<Option<RssScheduler>>> =
                Arc::new(tokio::sync::Mutex::new(None));
            app.manage(Arc::clone(&rss_scheduler));

            // App-hidden pause bridge (#7): managed before the scheduler so
            // window events that arrive during startup find it.
            let background_gate = BackgroundGate::default();
            app.manage(background_gate.clone());

            tauri::async_runtime::spawn(async move {
                match RssScheduler::new(rss_service, true, None, background_gate).await {
                    Ok(mut scheduler) => {
                        if let Err(e) = scheduler.start().await {
                            log::error!("RSS scheduler failed to start: {}", e);
                            return;
                        }
                        *rss_scheduler.lock().await = Some(scheduler);
                        log::info!("RSS scheduler: started successfully");
                    }
                    Err(e) => log::error!("RSS scheduler failed to initialize: {}", e),
                }
            });

            // Share service
            let share_service = Arc::new(tokio::sync::Mutex::new(ShareService::new(
                database.clone(),
                storage_path.clone(),
                Some(8080),
            )));
            app.manage(share_service);

            // Metadata enrichment services (v2.1)
            let manga_metadata_service = Arc::new(MangaMetadataService::new()?);
            app.manage(manga_metadata_service);

            let book_metadata_service = Arc::new(BookMetadataService::new()?);
            app.manage(book_metadata_service);

            // Sync service
            let sync_service = Arc::new(tokio::sync::Mutex::new(SyncService::new(
                database.clone(),
                Some(8081),
            ).with_app(app.handle().clone())));
            app.manage(sync_service.clone());

            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                let sync_for_start = sync_service.clone();
                let discovery_for_start = discovery_service.clone();
                tauri::async_runtime::spawn(async move {
                    let mut s = sync_for_start.lock().await;
                    if !s.auto_start().unwrap_or(false) { return; }
                    if let Err(e) = s.start_server().await {
                        log::warn!("Auto-starting sync server on desktop: {}", e);
                        return;
                    } else {
                        log::info!("Auto-started local P2P sync server on port 8081");
                    }
                    drop(s);

                    if let Err(e) = discovery_for_start.start_broadcast(8081).await {
                        log::warn!("Auto-starting mDNS broadcast on desktop: {}", e);
                    } else {
                        log::info!("Auto-started mDNS broadcast for Shiori desktop");
                    }
                });
            }

            // Online Metadata Enrichment Worker
            let (mut metadata_worker, metadata_rx) = MetadataWorker::new(database.clone());

            if let Ok(anilist) = AniListProvider::new() {
                metadata_worker.add_provider(Arc::new(anilist));
            }
            if let Ok(ol) = OpenLibraryProvider::new() {
                metadata_worker.add_provider(Arc::new(ol));
            }

            let metadata_job_sender = metadata_worker.sender.clone();
            metadata_worker.set_app_handle(app.handle().clone());
            metadata_worker.start(metadata_rx);

            app.manage(MetadataState {
                sender: metadata_job_sender,
            });

            let folder_watch_service =
                FolderWatchService::new(database.clone(), covers_dir.clone());
            app.manage(commands::folder_watch::FolderWatchState::new(
                folder_watch_service,
            ));

            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            {
                let piper_service = Arc::new(tokio::sync::Mutex::new(
                    services::piper_service::PiperService::new(app.handle().clone()),
                ));
                app.manage(piper_service);
            }

            log::info!("Shiori v2.0 initialized with database at {:?}", db_path);
            log::info!("Storage path: {:?}", storage_path);
            log::info!("Conversion engine: 4 workers");
            log::info!("RSS scheduler: enabled (daily EPUB at 6 AM)");
            log::info!("Share server: ready (port 8080)");
            log::info!("Metadata APIs: AniList (manga) + Open Library (books)");

            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if let Some(state) = window.try_state::<ActiveDownloads>() {
                    let active = state.count.load(std::sync::atomic::Ordering::SeqCst);
                    if active > 0 {
                        // Prevent the window from closing and hide it instead
                        api.prevent_close();
                        let _ = window.hide();
                        set_background_paused(window.app_handle(), true);
                        log::info!(
                            "Window closed, but {} downloads are active. Hiding to tray.",
                            active
                        );
                    }
                }
            }
            // App-hidden pause bridge (#7). Desktop: unfocused/minimized.
            tauri::WindowEvent::Focused(focused) => {
                set_background_paused(window.app_handle(), !focused);
            }
            // Mobile: Activity onPause/onResume.
            #[cfg(mobile)]
            tauri::WindowEvent::Suspended => {
                set_background_paused(window.app_handle(), true);
            }
            #[cfg(mobile)]
            tauri::WindowEvent::Resumed => {
                set_background_paused(window.app_handle(), false);
            }
            _ => {}
        })
        .invoke_handler(crate::generate_shiori_handlers!())
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(move |app_handle, event| {
            // Mobile "Open with Shiori" file association: the OS delivers the
            // file(s) as `RunEvent::Opened { urls }` (tao forwards VIEW/SEND
            // intents — including cold-start intents via onActivityCreate —
            // through to tauri's RunEvent). The variant only exists on
            // mobile/macOS builds; on Linux desktop it never fires.
            //
            // Cold start: the webview isn't mounted yet, so the `opened`
            // emit below would be lost — buffer the urls in the shared queue and let
            // the frontend drain them via `take_opened_urls` once it mounts.
            // Warm start: the webview is listening, emit immediately.
            match event {
                #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
                tauri::RunEvent::Opened { urls } => {
                    let url_strings: Vec<String> = urls.iter().map(|u| u.to_string()).collect();
                    log::info!(
                        "[opened] received {} opened URL(s): {:?}",
                        url_strings.len(),
                        url_strings
                    );
                    event_opened_urls
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .extend(url_strings.clone());
                    let _ = app_handle.emit("opened", url_strings);
                }
                _ => {
                    #[cfg(not(any(target_os = "macos", target_os = "ios", target_os = "android")))]
                    {
                        let _ = app_handle;
                    }
                }
            }
        });
}

/// Security Fix: SSRF Prevention
/// Validates scheme (https) and ensures the host is not a private/loopback/
/// link-local/multicast IP literal or a single-label hostname.
pub fn is_safe_url(image_url: &str) -> bool {
    let parsed = match url::Url::parse(image_url) {
        Ok(p) => p,
        Err(_) => return false,
    };

    // Only allow HTTPS
    if parsed.scheme() != "https" {
        return false;
    }

    let host = match parsed.host_str() {
        Some(h) => h.to_lowercase(),
        None => return false,
    };

    // Block explicit loopback / special hostnames
    let blocked_literals = ["localhost", "0.0.0.0"];
    if blocked_literals.contains(&host.as_str()) {
        return false;
    }

    // Block private IPv4 ranges expressed as hostname prefixes (defense in
    // depth for hostnames that embed private literals, e.g. "10.0.0.1.evil.com")
    let private_prefixes = [
        "10.", "192.168.", "172.16.", "172.17.", "172.18.", "172.19.", "172.20.", "172.21.",
        "172.22.", "172.23.", "172.24.", "172.25.", "172.26.", "172.27.", "172.28.", "172.29.",
        "172.30.", "172.31.",
    ];
    for prefix in &private_prefixes {
        if host.starts_with(prefix) {
            return false;
        }
    }

    // Block .localhost TLD
    if host.ends_with(".localhost") || host == "localhost" {
        return false;
    }

    // Proper IP-literal handling: reject ANY non-public address (loopback,
    // link-local, private, CGNAT, multicast, IPv4-mapped IPv6 of a blocked
    // v4 range, IPv6 link-local/unique-local, ...).
    if let Some(ip) = parse_ip_host(&host) {
        return is_public_ip(&ip);
    }

    // Must have at least one dot (not a bare hostname / single-label domain)
    if !host.contains('.') {
        return false;
    }

    true
}

/// Parse a URL host string (lowercased, IPv6 without brackets) as an IP literal,
/// including WHATWG-style IPv4 shorthand such as `127.1` -> 127.0.0.1.
fn parse_ip_host(host: &str) -> Option<IpAddr> {
    // url crate serializes IPv6 hosts WITH brackets in host_str()
    // (e.g. "[2606:4700::1111]") — strip them before parsing.
    let host = host
        .strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(host);
    if let Ok(v4) = host.parse::<Ipv4Addr>() {
        return Some(IpAddr::V4(v4));
    }
    if let Ok(v6) = host.parse::<Ipv6Addr>() {
        return Some(IpAddr::V6(v6));
    }
    // WHATWG IPv4 shorthand (e.g. "127.1" -> 127.0.0.1, "127.0.1" -> 127.0.0.1)
    if host.bytes().all(|b| b.is_ascii_digit() || b == b'.') {
        let parts: Vec<&str> = host.split('.').collect();
        if !parts.is_empty() && parts.len() <= 4 {
            let mut nums = [0u32; 4];
            let mut ok = true;
            for (i, p) in parts.iter().enumerate() {
                if p.is_empty() || p.len() > 3 {
                    ok = false;
                    break;
                }
                match p.parse::<u32>() {
                    Ok(n) if n <= 255 => nums[i] = n,
                    _ => {
                        ok = false;
                        break;
                    }
                }
            }
            if ok {
                // Fill octets from the right: "a.b" -> a.0.0.b, "a" -> 0.0.0.a
                let mut octets = [0u8; 4];
                for (i, n) in nums.iter().take(parts.len()).enumerate() {
                    octets[4 - parts.len() + i] = *n as u8;
                }
                return Some(IpAddr::V4(Ipv4Addr::from(octets)));
            }
        }
    }
    None
}

/// Returns true if `ip` is a globally routable (public) address.
/// Rejects loopback, private, link-local, CGNAT, unspecified, multicast,
/// broadcast, documentation/TEST-NET, benchmark ranges, 0.0.0.0/8,
/// 192.0.0.0/24, IPv4-mapped IPv6 whose mapped v4 is blocked, IPv6
/// link-local (fe80::/10) and unique-local (fc00::/7).
pub fn is_public_ip(ip: &IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            if v4.is_loopback()
                || v4.is_private()
                || v4.is_link_local()
                || v4.is_multicast()
                || v4.is_broadcast()
                || v4.is_unspecified()
                || v4.is_documentation()
            {
                return false;
            }
            let o = v4.octets();
            // 0.0.0.0/8
            if o[0] == 0 {
                return false;
            }
            // 100.64.0.0/10 (carrier-grade NAT / CGNAT)
            if o[0] == 100 && (o[1] & 0xC0) == 0x40 {
                return false;
            }
            // 192.0.0.0/24 (IETF protocol assignments)
            if o[0] == 192 && o[1] == 0 && o[2] == 0 {
                return false;
            }
            // 198.18.0.0/15 (benchmarking)
            if o[0] == 198 && (o[1] & 0xFE) == 0x12 {
                return false;
            }
            true
        }
        IpAddr::V6(v6) => {
            if v6.is_loopback() || v6.is_multicast() || v6.is_unspecified() {
                return false;
            }
            // fe80::/10 link-local
            if (v6.segments()[0] & 0xFFC0) == 0xFE80 {
                return false;
            }
            // fc00::/7 unique-local
            if (v6.segments()[0] & 0xFE00) == 0xFC00 {
                return false;
            }
            // ::ffff:a.b.c.d — reject if the mapped IPv4 is any blocked range
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_public_ip(&IpAddr::V4(mapped));
            }
            true
        }
    }
}

/// Validate a URL before fetching: must parse and pass `is_safe_url`.
pub fn validate_fetch_url(url: &str) -> Result<(), ShioriError> {
    url::Url::parse(url)
        .map(|_| ())
        .map_err(|e| ShioriError::Other(format!("Invalid URL: {e}")))?;
    if !is_safe_url(url) {
        return Err(ShioriError::Other(format!(
            "Blocked URL (SSRF guard): {url}"
        )));
    }
    Ok(())
}

/// Maximum redirect hops followed by `guarded_get` (matches reqwest's default limit).
const MAX_GUARDED_REDIRECTS: usize = 10;

/// Redirect policy that re-validates every hop URL with `is_safe_url` and
/// errors on the first unsafe hop (prevents redirect-based SSRF).
fn safe_redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_GUARDED_REDIRECTS {
            return attempt.error(Box::new(ShioriError::Other(
                "Too many redirects".to_string(),
            )));
        }
        let next_url = attempt.url().clone();
        if !is_safe_url(next_url.as_str()) {
            return attempt.error(Box::new(ShioriError::Other(format!(
                "Redirect to unsafe URL blocked (SSRF guard): {next_url}"
            ))));
        }
        attempt.follow()
    })
}

/// Maximum redirect hops followed by `guarded_get` (matches reqwest's default limit).
pub async fn guarded_get(
    client: &reqwest::Client,
    url: &str,
) -> Result<reqwest::Response, ShioriError> {
    guarded_get_with(client, url, |req| req).await
}

/// Streaming variant of [`guarded_get`]: enforces SSRF URL validation, DNS
/// pinning, and redirect checks, plus connect + idle read timeouts without a
/// 30s total-body transfer deadline so slow multi-megabyte downloads can finish.
pub async fn guarded_get_stream(
    _client: &reqwest::Client,
    url: &str,
) -> Result<reqwest::Response, ShioriError> {
    guarded_request_stream_with(reqwest::Method::GET, url, true, |req| req).await
}

/// Same as `guarded_get` but lets the caller attach headers/body via `configure`.
pub(crate) async fn guarded_get_with<F>(
    _client: &reqwest::Client,
    url: &str,
    configure: F,
) -> Result<reqwest::Response, ShioriError>
where
    F: FnOnce(reqwest::RequestBuilder) -> reqwest::RequestBuilder,
{
    guarded_request_with(reqwest::Method::GET, url, true, configure).await
}

/// Pinned request with a 30s total timeout; callers handling redirects themselves must validate each next URL.
pub(crate) async fn guarded_request_with<F>(
    method: reqwest::Method,
    url: &str,
    follow_redirects: bool,
    configure: F,
) -> Result<reqwest::Response, ShioriError>
where
    F: FnOnce(reqwest::RequestBuilder) -> reqwest::RequestBuilder,
{
    guarded_request_inner(method, url, follow_redirects, false, configure).await
}

/// Pinned streaming request (20s connect, 30s idle read timeout, no total-body timeout).
pub(crate) async fn guarded_request_stream_with<F>(
    method: reqwest::Method,
    url: &str,
    follow_redirects: bool,
    configure: F,
) -> Result<reqwest::Response, ShioriError>
where
    F: FnOnce(reqwest::RequestBuilder) -> reqwest::RequestBuilder,
{
    guarded_request_inner(method, url, follow_redirects, true, configure).await
}

async fn guarded_request_inner<F>(
    method: reqwest::Method,
    url: &str,
    follow_redirects: bool,
    streaming: bool,
    configure: F,
) -> Result<reqwest::Response, ShioriError>
where
    F: FnOnce(reqwest::RequestBuilder) -> reqwest::RequestBuilder,
{
    validate_fetch_url(url)?;

    let parsed = url::Url::parse(url)
        .map_err(|e| ShioriError::Other(format!("Invalid URL: {e}")))?;
    let host = parsed
        .host_str()
        .ok_or_else(|| ShioriError::Other("URL has no host".to_string()))?
        .to_lowercase();
    let port = parsed.port_or_known_default().unwrap_or(443);

    // Redirect policies are client-level in reqwest, so build a dedicated
    // client with the SSRF re-validating policy. The caller's client-level
    // settings (cookies, proxies, TLS) are not carried over. DNS pinning
    // (below) is applied on the same builder.
    let mut guarded_builder = reqwest::Client::builder()
        .redirect(if follow_redirects {
            safe_redirect_policy()
        } else {
            reqwest::redirect::Policy::none()
        })
        .no_proxy()
        .connect_timeout(std::time::Duration::from_secs(20));

    guarded_builder = if streaming {
        guarded_builder.read_timeout(std::time::Duration::from_secs(30))
    } else {
        guarded_builder.timeout(std::time::Duration::from_secs(30))
    };

    // DNS-rebinding mitigation: for hostnames, resolve ourselves and reject the
    // request if ANY resolved address is non-public, then pin the first public
    // address so a second (attacker-controlled) lookup can't diverge.
    if matches!(parsed.host(), Some(url::Host::Domain(_))) {
        let addrs: Vec<IpAddr> = tokio::net::lookup_host((host.as_str(), port))
            .await
            .map_err(|e| ShioriError::Other(format!("DNS lookup failed for {host}: {e}")))?
            .map(|sa| sa.ip())
            .collect();

        if addrs.is_empty() {
            return Err(ShioriError::Other(format!(
                "DNS lookup returned no addresses for {host}"
            )));
        }
        for ip in &addrs {
            if !is_public_ip(ip) {
                return Err(ShioriError::Other(format!(
                    "Blocked non-public resolved address {ip} for {host}"
                )));
            }
        }
        guarded_builder = guarded_builder.resolve(&host, SocketAddr::new(addrs[0], port));
    }

    let guarded_client = guarded_builder
        .build()
        .map_err(|e| ShioriError::Other(format!("Failed to build HTTP client: {e}")))?;
    let req = configure(guarded_client.request(method, url));

    req.send()
        .await
        .map_err(|e| ShioriError::Other(format!("Request failed: {e}")))
}

/// SECURITY (fix 3/7): best-effort permission tightening — directories to
/// 0700, files to 0600 — for paths that may hold credentials (source configs,
/// Cloudflare session cookies, the Netscape cookies jar). A failed chmod is
/// only logged, never propagated: an operation that already succeeded (e.g. a
/// store write) must not fail because tightening did.
#[cfg(unix)]
pub(crate) fn harden_path(path: &std::path::Path, is_dir: bool) {
    use std::os::unix::fs::PermissionsExt;
    let mode = if is_dir { 0o700 } else { 0o600 };
    if let Err(e) =
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode))
    {
        log::warn!(
            "harden_path: failed to chmod {} to {:o}: {}",
            path.display(),
            mode,
            e
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn background_gate_tracks_pause_state_and_shares_clones() {
        let gate = BackgroundGate::default();
        assert!(!gate.is_paused(), "starts unpaused");

        gate.set_paused(true);
        assert!(gate.is_paused());

        // The scheduler holds a clone; flipping one must be visible to all.
        let clone = gate.clone();
        clone.set_paused(false);
        assert!(!gate.is_paused());
        gate.set_paused(true);
        assert!(clone.is_paused());
    }

    #[test]
    fn test_is_safe_url_accepts_public_urls() {
        assert!(is_safe_url("https://example.com/"));
        assert!(is_safe_url("https://mangadex.org/"));
        assert!(is_safe_url("https://img.mangadex.org/x.png"));
        assert!(is_safe_url("https://8.8.8.8/"));
        assert!(is_safe_url("https://[2606:4700::1111]/"));
        assert!(is_safe_url("https://github.com"));
        assert!(is_safe_url("https://cdn.mangafire.to/image.jpg"));
    }

    #[test]
    fn test_is_safe_url_rejects_private_and_special_ips() {
        // Cloud metadata / link-local
        assert!(!is_safe_url("https://169.254.169.254/"));
        // Loopback variants
        assert!(!is_safe_url("https://127.0.0.2/x"));
        assert!(!is_safe_url("https://[::ffff:127.0.0.1]/"));
        assert!(!is_safe_url("https://127.1/"));
        assert!(!is_safe_url("https://127.0.0.1"));
        assert!(!is_safe_url("https://[::1]/"));
        // CGNAT
        assert!(!is_safe_url("https://100.64.0.1/"));
        // RFC1918 private
        assert!(!is_safe_url("https://10.1.2.3/"));
        assert!(!is_safe_url("https://192.168.1.1/"));
        assert!(!is_safe_url("https://172.16.5.5/"));
        assert!(!is_safe_url("https://10.0.0.1"));
        // IPv6 link-local / unique-local
        assert!(!is_safe_url("https://[fe80::1]/"));
        assert!(!is_safe_url("https://[fc00::1]/"));
        // Unspecified / multicast / benchmark
        assert!(!is_safe_url("https://0.0.0.0/"));
        assert!(!is_safe_url("https://224.0.0.1/"));
        assert!(!is_safe_url("https://198.18.0.1/"));
    }

    #[test]
    fn test_is_safe_url_rejects_scheme_and_hostname_issues() {
        assert!(!is_safe_url("http://example.com"));
        assert!(!is_safe_url("http://github.com"));
        assert!(!is_safe_url("file:///etc/passwd"));
        assert!(!is_safe_url("https://localhost/x"));
        assert!(!is_safe_url("https://foo.localhost/"));
        assert!(!is_safe_url("https://something.localhost"));
        assert!(!is_safe_url("https://internalhost"));
    }

    #[cfg(unix)]
    #[test]
    fn harden_path_sets_0700_dir_and_0600_file() {
        use std::os::unix::fs::PermissionsExt;

        // tempdir is already private by default; loosen it first so the
        // assertion actually proves that harden_path *tightens*.
        let dir = tempfile::tempdir().unwrap();
        let dir_path = dir.path().to_path_buf();
        std::fs::set_permissions(&dir_path, std::fs::Permissions::from_mode(0o755)).unwrap();
        crate::harden_path(&dir_path, true);
        assert_eq!(
            std::fs::metadata(&dir_path).unwrap().permissions().mode() & 0o777,
            0o700
        );

        let file_path = dir_path.join("secret.json");
        std::fs::write(&file_path, "{}").unwrap();
        std::fs::set_permissions(&file_path, std::fs::Permissions::from_mode(0o644)).unwrap();
        crate::harden_path(&file_path, false);
        assert_eq!(
            std::fs::metadata(&file_path).unwrap().permissions().mode() & 0o777,
            0o600
        );
    }

    #[test]
    fn test_is_public_ip() {
        assert!(is_public_ip(&"8.8.8.8".parse::<IpAddr>().unwrap()));
        assert!(is_public_ip(&"1.1.1.1".parse::<IpAddr>().unwrap()));
        assert!(is_public_ip(&"2606:4700::1111".parse::<IpAddr>().unwrap()));
        assert!(!is_public_ip(&"127.0.0.1".parse::<IpAddr>().unwrap()));
        assert!(!is_public_ip(&"169.254.169.254".parse::<IpAddr>().unwrap()));
        assert!(!is_public_ip(&"100.64.0.1".parse::<IpAddr>().unwrap()));
        assert!(!is_public_ip(&"10.1.2.3".parse::<IpAddr>().unwrap()));
        assert!(!is_public_ip(&"192.168.1.1".parse::<IpAddr>().unwrap()));
        assert!(!is_public_ip(&"172.16.5.5".parse::<IpAddr>().unwrap()));
        assert!(!is_public_ip(&"::1".parse::<IpAddr>().unwrap()));
        assert!(!is_public_ip(&"fe80::1".parse::<IpAddr>().unwrap()));
        assert!(!is_public_ip(&"::ffff:127.0.0.1".parse::<IpAddr>().unwrap()));
    }

    #[test]
    fn test_read_startup_window_flags_reads_persisted_state() {
        let dir = tempfile::tempdir().unwrap();
        let db = db::Database::new(dir.path().join("startup.db")).unwrap();
        let conn = db.get_connection().unwrap();

        // Fresh DB: not transparent, first time = true
        assert_eq!(read_startup_window_flags(&conn), (false, true));

        // Enable window transparency & mark onboarding completed
        conn.execute(
            "UPDATE user_preferences SET linux_transparent_window = 1 WHERE id = 1",
            [],
        )
        .unwrap();
        conn.execute("UPDATE onboarding_state SET completed = 1 WHERE id = 1", [])
            .unwrap();
        assert_eq!(read_startup_window_flags(&conn), (true, false));

        // Reset onboarding & disable transparency
        conn.execute(
            "UPDATE user_preferences SET linux_transparent_window = 0 WHERE id = 1",
            [],
        )
        .unwrap();
        conn.execute("UPDATE onboarding_state SET completed = 0 WHERE id = 1", [])
            .unwrap();
        assert_eq!(read_startup_window_flags(&conn), (false, true));
    }

    #[test]
    fn test_active_download_guard_decrements_safely() {
        let count = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        {
            count.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
            let _guard = ActiveDownloadGuard {
                count: Arc::clone(&count),
            };
            assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 1);
        }
        assert_eq!(count.load(std::sync::atomic::Ordering::SeqCst), 0);
    }
}
