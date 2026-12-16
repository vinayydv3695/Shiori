use crate::error::Result;
use crate::services::secret_store;
use crate::AppState;
/// Preferences IPC Commands
///
/// Handles user preferences, theme, and per-book overrides
use serde::{Deserialize, Serialize};
use tauri::State;

// ═══════════════════════════════════════════════════════════════
// REQUEST/RESPONSE TYPES
// ═══════════════════════════════════════════════════════════════

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct UserPreferences {
    pub theme: String,
    pub book: BookPreferences,
    pub manga: MangaPreferences,
    pub tts: TtsPreferences,
    pub auto_start: bool,
    pub default_import_path: String,
    pub ui_density: String,
    pub accent_color: String,
    pub preferred_content_type: String,
    pub ui_scale: f32,
    pub performance_mode: String,
    pub metadata_mode: String,
    pub auto_scan_enabled: bool,
    pub default_manga_path: Option<String>,
    pub translation_target_language: String,
    pub auto_group_manga: bool,
    pub auto_translate: bool,
    #[serde(rename = "cacheSizeLimitMB", alias = "cacheSizeLimitMb")]
    pub cache_size_limit_mb: i32,
    pub library_size_limit: i32,
    pub send_analytics: bool,
    pub send_crash_reports: bool,
    pub debug_logging: bool,
    pub enable_cloud_sync: bool,
    pub enable_notifications: bool,
    // Extended UI, source, cache, and goal preferences
    pub linux_transparent_window: bool,
    pub transparent_settings: bool,
    pub cover_size: String,
    pub include_nsfw: bool,
    pub cache_clear_policy: String,
    pub history_retention_days: i32,
    pub daily_reading_goal_minutes: Option<i64>,
    pub default_manga_source: Option<String>,
    pub default_book_source: Option<String>,
    // Prowlarr integration
    pub prowlarr_enabled: bool,
    pub prowlarr_url: String,
    pub prowlarr_api_key: String,
    pub prowlarr_categories: String,
    // Discord Integration
    pub discord_rpc_enabled: bool,
    // Annotation Auto-Sync
    pub auto_export_annotations: bool,
    pub annotations_export_path: String,
    pub annotations_export_format: String,
    pub enable_recycle_bin: bool,
    pub legacy_library_migration_status: String,
    pub anilist_token: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct BookPreferences {
    pub font_family: String,
    pub font_size: i32,
    pub line_height: f32,
    pub page_width: i32,
    pub scroll_mode: String,
    pub justification: String,
    pub paragraph_spacing: i32,
    pub animation_speed: i32,
    pub hyphenation: bool,
    #[serde(rename = "customCSS", alias = "customCss")]
    pub custom_css: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MangaPreferences {
    pub mode: String,
    pub direction: String,
    pub margin_size: i32,
    pub fit_width: bool,
    pub background_color: String,
    pub progress_bar: String,
    pub image_smoothing: bool,
    pub preload_count: i32,
    pub gpu_acceleration: bool,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TtsPreferences {
    pub voice: String,
    pub rate: f32,
    pub pitch: f32,
    pub auto_advance: bool,
    pub highlight_color: String,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct PreferenceOverride {
    pub book_id: i32,
    pub preferences: serde_json::Value,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct OnboardingState {
    pub completed: bool,
    pub completed_at: Option<String>,
    pub version: i32,
    pub skipped_steps: Vec<String>,
}

// ═══════════════════════════════════════════════════════════════
// IPC COMMANDS
// ═══════════════════════════════════════════════════════════════

fn load_user_preferences_db(conn: &rusqlite::Connection) -> Result<UserPreferences> {
    let daily_reading_goal_minutes: Option<i64> = conn
        .query_row(
            "SELECT daily_minutes_target FROM reading_goals WHERE is_active = 1 ORDER BY id DESC LIMIT 1",
            [],
            |row| row.get(0),
        )
        .or_else(|_| {
            conn.query_row(
                "SELECT daily_minutes_target FROM reading_goals WHERE id = 1",
                [],
                |row| row.get(0),
            )
        })
        .ok();

    let prefs = conn.query_row(
        "SELECT
            theme,
            book_font_family, book_font_size, book_line_height, book_page_width,
            book_scroll_mode, book_justification, book_paragraph_spacing,
            book_animation_speed, book_hyphenation, book_custom_css,
            manga_mode, manga_direction, manga_margin_size, manga_fit_width,
            manga_background_color, manga_progress_bar, manga_image_smoothing,
            manga_preload_count, manga_gpu_acceleration,
            auto_start, default_import_path, ui_density, accent_color,
            preferred_content_type, ui_scale, performance_mode,
            metadata_mode, auto_scan_enabled, default_manga_path,
            tts_voice, tts_rate, COALESCE(tts_pitch, 1.0), tts_auto_advance, tts_highlight_color,
            translation_target_language, auto_group_manga,
            COALESCE(auto_translate, 0), COALESCE(cache_size_limit_mb, 500), COALESCE(library_size_limit, 10000),
            COALESCE(send_analytics, 0), COALESCE(send_crash_reports, 0), COALESCE(debug_logging, 0),
            COALESCE(enable_cloud_sync, 0), COALESCE(enable_notifications, 1),
            COALESCE(prowlarr_enabled, 0), COALESCE(prowlarr_url, ''), COALESCE(prowlarr_api_key, ''), COALESCE(prowlarr_categories, '[7000,8000]'),
            COALESCE(discord_rpc_enabled, 1),
            COALESCE(auto_export_annotations, 0), COALESCE(annotations_export_path, ''), COALESCE(annotations_export_format, 'markdown'),
            COALESCE(enable_recycle_bin, 1),
            COALESCE(legacy_library_migration_status, 'none'),
            anilist_token,
            COALESCE(linux_transparent_window, 0),
            COALESCE(transparent_settings, 0),
            COALESCE(cover_size, 'medium'),
            COALESCE(include_nsfw, 0),
            COALESCE(cache_clear_policy, 'manual'),
            COALESCE(history_retention_days, -1),
            default_manga_source,
            default_book_source
        FROM user_preferences WHERE id = 1",
        [],
        |row| {
            Ok(UserPreferences {
                theme: row.get(0)?,
                book: BookPreferences {
                    font_family: row.get(1)?,
                    font_size: row.get(2)?,
                    line_height: row.get(3)?,
                    page_width: row.get(4)?,
                    scroll_mode: row.get(5)?,
                    justification: row.get(6)?,
                    paragraph_spacing: row.get(7)?,
                    animation_speed: row.get(8)?,
                    hyphenation: row.get(9)?,
                    custom_css: row.get(10)?,
                },
                manga: MangaPreferences {
                    mode: row.get(11)?,
                    direction: row.get(12)?,
                    margin_size: row.get(13)?,
                    fit_width: row.get(14)?,
                    background_color: row.get(15)?,
                    progress_bar: row.get(16)?,
                    image_smoothing: row.get(17)?,
                    preload_count: row.get(18)?,
                    gpu_acceleration: row.get(19)?,
                },
                auto_start: row.get(20)?,
                default_import_path: row.get(21)?,
                ui_density: row.get(22)?,
                accent_color: row.get(23)?,
                preferred_content_type: row.get(24).unwrap_or_else(|_| "both".to_string()),
                ui_scale: row.get(25).unwrap_or(1.0),
                performance_mode: row.get(26).unwrap_or_else(|_| "standard".to_string()),
                metadata_mode: row.get(27).unwrap_or_else(|_| "online".to_string()),
                auto_scan_enabled: row.get(28).unwrap_or(true),
                default_manga_path: row.get(29).unwrap_or(None),
                tts: TtsPreferences {
                    voice: row.get(30).unwrap_or_else(|_| "default".to_string()),
                    rate: row.get(31).unwrap_or(1.0),
                    pitch: row.get(32).unwrap_or(1.0),
                    auto_advance: row.get::<_, bool>(33).unwrap_or(true),
                    highlight_color: row.get(34).unwrap_or_else(|_| "#f3a6a68c".to_string()),
                },
                translation_target_language: row.get(35).unwrap_or_else(|_| "en".to_string()),
                auto_group_manga: row.get(36).unwrap_or(true),
                auto_translate: row.get::<_, bool>(37).unwrap_or(false),
                cache_size_limit_mb: row.get(38).unwrap_or(500),
                library_size_limit: row.get(39).unwrap_or(10000),
                send_analytics: row.get::<_, bool>(40).unwrap_or(false),
                send_crash_reports: row.get::<_, bool>(41).unwrap_or(false),
                debug_logging: row.get::<_, bool>(42).unwrap_or(false),
                enable_cloud_sync: row.get::<_, bool>(43).unwrap_or(false),
                enable_notifications: row.get::<_, bool>(44).unwrap_or(true),
                prowlarr_enabled: row.get::<_, bool>(45).unwrap_or(false),
                prowlarr_url: row.get(46).unwrap_or_default(),
                prowlarr_api_key: row.get(47).unwrap_or_default(),
                prowlarr_categories: row.get(48).unwrap_or_else(|_| "[7000,8000]".to_string()),
                discord_rpc_enabled: row.get::<_, bool>(49).unwrap_or(true),
                auto_export_annotations: row.get::<_, bool>(50).unwrap_or(false),
                annotations_export_path: row.get(51).unwrap_or_default(),
                annotations_export_format: row.get(52).unwrap_or_else(|_| "markdown".to_string()),
                enable_recycle_bin: row.get::<_, bool>(53).unwrap_or(true),
                legacy_library_migration_status: row.get(54).unwrap_or_else(|_| "none".to_string()),
                anilist_token: row.get(55).unwrap_or(None),
                linux_transparent_window: row.get::<_, bool>(56).unwrap_or(false),
                transparent_settings: row.get::<_, bool>(57).unwrap_or(false),
                cover_size: row.get(58).unwrap_or_else(|_| "medium".to_string()),
                include_nsfw: row.get::<_, bool>(59).unwrap_or(false),
                cache_clear_policy: row.get(60).unwrap_or_else(|_| "manual".to_string()),
                history_retention_days: row.get(61).unwrap_or(-1),
                daily_reading_goal_minutes,
                default_manga_source: row.get(62).unwrap_or(None),
                default_book_source: row.get(63).unwrap_or(None),
            })
        },
    )?;

    Ok(prefs)
}

fn load_user_preferences_with_secrets(conn: &rusqlite::Connection) -> Result<UserPreferences> {
    let mut prefs = load_user_preferences_db(conn)?;

    // S-15: credentials live in the OS keyring on desktop; the DB columns are
    // the legacy fallback (pre-keyring values / keyring-less environments).
    if let Some(token) = secret_store::get("anilist_token")? {
        prefs.anilist_token = Some(token);
    }
    if let Some(key) = secret_store::get("prowlarr_api_key")? {
        if !key.is_empty() {
            prefs.prowlarr_api_key = key;
        }
    }

    Ok(prefs)
}

/// Get all user preferences (called once on app start)
#[tauri::command]
pub async fn get_user_preferences(state: State<'_, AppState>) -> Result<UserPreferences> {
    let conn = state.db.get_connection()?;
    load_user_preferences_with_secrets(&conn)
}

/// Get theme synchronously (for no-flash initialization)
#[tauri::command]
pub async fn get_theme_sync(state: State<'_, AppState>) -> Result<String> {
    let conn = state.db.get_connection()?;
    let theme: String = conn.query_row(
        "SELECT theme FROM user_preferences WHERE id = 1",
        [],
        |row| row.get(0),
    )?;

    Ok(theme)
}

fn apply_user_preference_updates_db(
    conn: &rusqlite::Connection,
    updates: &serde_json::Value,
) -> Result<bool> {
    let mut set_clauses = Vec::new();
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    // Theme
    if let Some(theme) = updates.get("theme").and_then(|v| v.as_str()) {
        set_clauses.push("theme = ?".to_string());
        params.push(Box::new(theme.to_string()));
    }

    // Book preferences
    if let Some(book) = updates.get("book") {
        if let Some(font_family) = book.get("fontFamily").and_then(|v| v.as_str()) {
            set_clauses.push("book_font_family = ?".to_string());
            params.push(Box::new(font_family.to_string()));
        }
        if let Some(font_size) = book.get("fontSize").and_then(|v| v.as_i64()) {
            set_clauses.push("book_font_size = ?".to_string());
            params.push(Box::new(font_size as i32));
        }
        if let Some(line_height) = book.get("lineHeight").and_then(|v| v.as_f64()) {
            set_clauses.push("book_line_height = ?".to_string());
            params.push(Box::new(line_height as f32));
        }
        if let Some(page_width) = book.get("pageWidth").and_then(|v| v.as_i64()) {
            set_clauses.push("book_page_width = ?".to_string());
            params.push(Box::new(page_width as i32));
        }
        if let Some(scroll_mode) = book.get("scrollMode").and_then(|v| v.as_str()) {
            set_clauses.push("book_scroll_mode = ?".to_string());
            params.push(Box::new(scroll_mode.to_string()));
        }
        if let Some(justification) = book.get("justification").and_then(|v| v.as_str()) {
            set_clauses.push("book_justification = ?".to_string());
            params.push(Box::new(justification.to_string()));
        }
        if let Some(paragraph_spacing) = book.get("paragraphSpacing").and_then(|v| v.as_i64()) {
            set_clauses.push("book_paragraph_spacing = ?".to_string());
            params.push(Box::new(paragraph_spacing as i32));
        }
        if let Some(animation_speed) = book.get("animationSpeed").and_then(|v| v.as_i64()) {
            set_clauses.push("book_animation_speed = ?".to_string());
            params.push(Box::new(animation_speed as i32));
        }
        if let Some(hyphenation) = book.get("hyphenation").and_then(|v| v.as_bool()) {
            set_clauses.push("book_hyphenation = ?".to_string());
            params.push(Box::new(hyphenation));
        }
        if let Some(custom_css) = book
            .get("customCSS")
            .or_else(|| book.get("customCss"))
            .and_then(|v| v.as_str())
        {
            set_clauses.push("book_custom_css = ?".to_string());
            params.push(Box::new(custom_css.to_string()));
        }
    }

    // Manga preferences
    if let Some(manga) = updates.get("manga") {
        if let Some(mode) = manga.get("mode").and_then(|v| v.as_str()) {
            set_clauses.push("manga_mode = ?".to_string());
            params.push(Box::new(mode.to_string()));
        }
        if let Some(direction) = manga.get("direction").and_then(|v| v.as_str()) {
            set_clauses.push("manga_direction = ?".to_string());
            params.push(Box::new(direction.to_string()));
        }
        if let Some(margin_size) = manga.get("marginSize").and_then(|v| v.as_i64()) {
            set_clauses.push("manga_margin_size = ?".to_string());
            params.push(Box::new(margin_size as i32));
        }
        if let Some(fit_width) = manga.get("fitWidth").and_then(|v| v.as_bool()) {
            set_clauses.push("manga_fit_width = ?".to_string());
            params.push(Box::new(fit_width));
        }
        if let Some(background_color) = manga.get("backgroundColor").and_then(|v| v.as_str()) {
            set_clauses.push("manga_background_color = ?".to_string());
            params.push(Box::new(background_color.to_string()));
        }
        if let Some(progress_bar) = manga.get("progressBar").and_then(|v| v.as_str()) {
            set_clauses.push("manga_progress_bar = ?".to_string());
            params.push(Box::new(progress_bar.to_string()));
        }
        if let Some(image_smoothing) = manga.get("imageSmoothing").and_then(|v| v.as_bool()) {
            set_clauses.push("manga_image_smoothing = ?".to_string());
            params.push(Box::new(image_smoothing));
        }
        if let Some(preload_count) = manga.get("preloadCount").and_then(|v| v.as_i64()) {
            set_clauses.push("manga_preload_count = ?".to_string());
            params.push(Box::new(preload_count as i32));
        }
        if let Some(gpu_acceleration) = manga.get("gpuAcceleration").and_then(|v| v.as_bool()) {
            set_clauses.push("manga_gpu_acceleration = ?".to_string());
            params.push(Box::new(gpu_acceleration));
        }
    }

    // TTS preferences
    if let Some(tts) = updates.get("tts") {
        if let Some(voice) = tts.get("voice").and_then(|v| v.as_str()) {
            set_clauses.push("tts_voice = ?".to_string());
            params.push(Box::new(voice.to_string()));
        }
        if let Some(rate) = tts.get("rate").and_then(|v| v.as_f64()) {
            set_clauses.push("tts_rate = ?".to_string());
            params.push(Box::new(rate as f32));
        }
        if let Some(pitch) = tts.get("pitch").and_then(|v| v.as_f64()) {
            set_clauses.push("tts_pitch = ?".to_string());
            params.push(Box::new(pitch as f32));
        }
        if let Some(auto_advance) = tts.get("autoAdvance").and_then(|v| v.as_bool()) {
            set_clauses.push("tts_auto_advance = ?".to_string());
            params.push(Box::new(auto_advance));
        }
        if let Some(highlight_color) = tts.get("highlightColor").and_then(|v| v.as_str()) {
            set_clauses.push("tts_highlight_color = ?".to_string());
            params.push(Box::new(highlight_color.to_string()));
        }
    }

    // General settings
    if let Some(auto_start) = updates.get("autoStart").and_then(|v| v.as_bool()) {
        set_clauses.push("auto_start = ?".to_string());
        params.push(Box::new(auto_start));
    }
    if let Some(default_import_path) = updates.get("defaultImportPath").and_then(|v| v.as_str()) {
        set_clauses.push("default_import_path = ?".to_string());
        params.push(Box::new(default_import_path.to_string()));
    }
    if let Some(ui_density) = updates.get("uiDensity").and_then(|v| v.as_str()) {
        set_clauses.push("ui_density = ?".to_string());
        params.push(Box::new(ui_density.to_string()));
    }
    if let Some(accent_color) = updates.get("accentColor").and_then(|v| v.as_str()) {
        set_clauses.push("accent_color = ?".to_string());
        params.push(Box::new(accent_color.to_string()));
    }

    // Onboarding configs
    if let Some(preferred_content_type) =
        updates.get("preferredContentType").and_then(|v| v.as_str())
    {
        set_clauses.push("preferred_content_type = ?".to_string());
        params.push(Box::new(preferred_content_type.to_string()));
    }
    if let Some(ui_scale) = updates.get("uiScale").and_then(|v| v.as_f64()) {
        set_clauses.push("ui_scale = ?".to_string());
        params.push(Box::new(ui_scale as f32));
    }
    if let Some(performance_mode) = updates.get("performanceMode").and_then(|v| v.as_str()) {
        set_clauses.push("performance_mode = ?".to_string());
        params.push(Box::new(performance_mode.to_string()));
    }
    if let Some(metadata_mode) = updates.get("metadataMode").and_then(|v| v.as_str()) {
        set_clauses.push("metadata_mode = ?".to_string());
        params.push(Box::new(metadata_mode.to_string()));
    }
    if let Some(auto_scan_enabled) = updates.get("autoScanEnabled").and_then(|v| v.as_bool()) {
        set_clauses.push("auto_scan_enabled = ?".to_string());
        params.push(Box::new(auto_scan_enabled));
    }
    if let Some(default_manga_path) = updates.get("defaultMangaPath").and_then(|v| {
        if v.is_null() {
            Some(None)
        } else {
            v.as_str().map(|s| Some(s.to_string()))
        }
    }) {
        set_clauses.push("default_manga_path = ?".to_string());
        params.push(Box::new(default_manga_path));
    }

    if let Some(lang) = updates
        .get("translationTargetLanguage")
        .and_then(|v| v.as_str())
    {
        set_clauses.push("translation_target_language = ?".to_string());
        params.push(Box::new(lang.to_string()));
    }

    if let Some(auto_group) = updates.get("autoGroupManga").and_then(|v| v.as_bool()) {
        set_clauses.push("auto_group_manga = ?".to_string());
        params.push(Box::new(auto_group));
    }

    if let Some(auto_translate) = updates.get("autoTranslate").and_then(|v| v.as_bool()) {
        set_clauses.push("auto_translate = ?".to_string());
        params.push(Box::new(auto_translate));
    }
    if let Some(cache_size_limit_mb) = updates
        .get("cacheSizeLimitMB")
        .or_else(|| updates.get("cacheSizeLimitMb"))
        .and_then(|v| v.as_i64())
    {
        set_clauses.push("cache_size_limit_mb = ?".to_string());
        params.push(Box::new(cache_size_limit_mb as i32));
    }
    if let Some(library_size_limit) = updates.get("librarySizeLimit").and_then(|v| v.as_i64()) {
        set_clauses.push("library_size_limit = ?".to_string());
        params.push(Box::new(library_size_limit as i32));
    }
    if let Some(send_analytics) = updates.get("sendAnalytics").and_then(|v| v.as_bool()) {
        set_clauses.push("send_analytics = ?".to_string());
        params.push(Box::new(send_analytics));
    }
    if let Some(send_crash_reports) = updates.get("sendCrashReports").and_then(|v| v.as_bool()) {
        set_clauses.push("send_crash_reports = ?".to_string());
        params.push(Box::new(send_crash_reports));
    }
    if let Some(debug_logging) = updates.get("debugLogging").and_then(|v| v.as_bool()) {
        set_clauses.push("debug_logging = ?".to_string());
        params.push(Box::new(debug_logging));
    }
    if let Some(enable_cloud_sync) = updates.get("enableCloudSync").and_then(|v| v.as_bool()) {
        set_clauses.push("enable_cloud_sync = ?".to_string());
        params.push(Box::new(enable_cloud_sync));
    }
    if let Some(enable_notifications) = updates.get("enableNotifications").and_then(|v| v.as_bool())
    {
        set_clauses.push("enable_notifications = ?".to_string());
        params.push(Box::new(enable_notifications));
    }
    if let Some(linux_transparent) = updates
        .get("linuxTransparentWindow")
        .and_then(|v| v.as_bool())
    {
        set_clauses.push("linux_transparent_window = ?".to_string());
        params.push(Box::new(linux_transparent));
    }
    if let Some(transparent_settings) = updates
        .get("transparentSettings")
        .and_then(|v| v.as_bool())
    {
        set_clauses.push("transparent_settings = ?".to_string());
        params.push(Box::new(transparent_settings));
    }
    if let Some(cover_size) = updates.get("coverSize").and_then(|v| v.as_str()) {
        set_clauses.push("cover_size = ?".to_string());
        params.push(Box::new(cover_size.to_string()));
    }
    if let Some(include_nsfw) = updates.get("includeNsfw").and_then(|v| v.as_bool()) {
        set_clauses.push("include_nsfw = ?".to_string());
        params.push(Box::new(include_nsfw));
    }
    if let Some(cache_clear_policy) = updates.get("cacheClearPolicy").and_then(|v| v.as_str()) {
        set_clauses.push("cache_clear_policy = ?".to_string());
        params.push(Box::new(cache_clear_policy.to_string()));
    }
    if let Some(history_retention_days) = updates
        .get("historyRetentionDays")
        .and_then(|v| v.as_i64())
    {
        set_clauses.push("history_retention_days = ?".to_string());
        params.push(Box::new(history_retention_days as i32));
    }
    if let Some(default_manga_source) = updates.get("defaultMangaSource").and_then(|v| {
        if v.is_null() {
            Some(None)
        } else {
            v.as_str().map(|s| Some(s.to_string()))
        }
    }) {
        set_clauses.push("default_manga_source = ?".to_string());
        params.push(Box::new(default_manga_source));
    }
    if let Some(default_book_source) = updates.get("defaultBookSource").and_then(|v| {
        if v.is_null() {
            Some(None)
        } else {
            v.as_str().map(|s| Some(s.to_string()))
        }
    }) {
        set_clauses.push("default_book_source = ?".to_string());
        params.push(Box::new(default_book_source));
    }

    // Prowlarr settings
    if let Some(prowlarr_enabled) = updates.get("prowlarrEnabled").and_then(|v| v.as_bool()) {
        set_clauses.push("prowlarr_enabled = ?".to_string());
        params.push(Box::new(prowlarr_enabled));
    }
    if let Some(prowlarr_url) = updates.get("prowlarrUrl").and_then(|v| v.as_str()) {
        set_clauses.push("prowlarr_url = ?".to_string());
        params.push(Box::new(prowlarr_url.to_string()));
    }
    if let Some(prowlarr_api_key) = updates.get("prowlarrApiKey").and_then(|v| v.as_str()) {
        set_clauses.push("prowlarr_api_key = ?".to_string());
        params.push(Box::new(prowlarr_api_key.to_string()));
    }
    if let Some(prowlarr_categories) = updates.get("prowlarrCategories").and_then(|v| v.as_str()) {
        set_clauses.push("prowlarr_categories = ?".to_string());
        params.push(Box::new(prowlarr_categories.to_string()));
    }

    // Discord Integration
    if let Some(discord_rpc_enabled) = updates.get("discordRpcEnabled").and_then(|v| v.as_bool()) {
        set_clauses.push("discord_rpc_enabled = ?".to_string());
        params.push(Box::new(discord_rpc_enabled));
    }

    // Annotation Auto-Sync
    if let Some(auto_export_annotations) = updates
        .get("autoExportAnnotations")
        .and_then(|v| v.as_bool())
    {
        set_clauses.push("auto_export_annotations = ?".to_string());
        params.push(Box::new(auto_export_annotations));
    }
    if let Some(annotations_export_path) = updates
        .get("annotationsExportPath")
        .and_then(|v| v.as_str())
    {
        set_clauses.push("annotations_export_path = ?".to_string());
        params.push(Box::new(annotations_export_path.to_string()));
    }
    if let Some(annotations_export_format) = updates
        .get("annotationsExportFormat")
        .and_then(|v| v.as_str())
    {
        set_clauses.push("annotations_export_format = ?".to_string());
        params.push(Box::new(annotations_export_format.to_string()));
    }

    if let Some(enable_recycle_bin) = updates.get("enableRecycleBin").and_then(|v| v.as_bool()) {
        set_clauses.push("enable_recycle_bin = ?".to_string());
        params.push(Box::new(enable_recycle_bin));
    }

    if let Some(migration_status) = updates
        .get("legacyLibraryMigrationStatus")
        .and_then(|v| v.as_str())
    {
        set_clauses.push("legacy_library_migration_status = ?".to_string());
        params.push(Box::new(migration_status.to_string()));
    }

    if let Some(anilist_token) = updates.get("anilistToken").and_then(|v| {
        if v.is_null() {
            Some(None)
        } else {
            v.as_str().map(|s| Some(s.to_string()))
        }
    }) {
        set_clauses.push("anilist_token = ?".to_string());
        params.push(Box::new(anilist_token));
    }

    if !set_clauses.is_empty() {
        let sql = format!(
            "UPDATE user_preferences SET {} WHERE id = 1",
            set_clauses.join(", ")
        );
        let param_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();
        conn.execute(&sql, param_refs.as_slice())?;
    }

    if let Some(daily_goal) = updates
        .get("dailyReadingGoalMinutes")
        .and_then(|v| v.as_i64())
    {
        let updated = conn.execute(
            "UPDATE reading_goals SET daily_minutes_target = ?1, updated_at = CURRENT_TIMESTAMP WHERE is_active = 1",
            rusqlite::params![daily_goal],
        )?;
        if updated == 0 {
            conn.execute(
                "INSERT INTO reading_goals (daily_minutes_target, is_active) VALUES (?1, 1)",
                rusqlite::params![daily_goal],
            )?;
        }
    }

    Ok(updates
        .get("performanceMode")
        .and_then(|v| v.as_str())
        .is_some())
}

/// Update user preferences (partial update)
#[tauri::command]
pub async fn update_user_preferences(
    state: State<'_, AppState>,
    updates: serde_json::Value,
) -> Result<()> {
    let conn = state.db.get_connection()?;
    let perf_mode_changed = apply_user_preference_updates_db(&conn, &updates)?;

    // S-15: credentials move to the OS keyring on desktop. When the keyring
    // accepts a value, the DB column is cleared (it becomes a legacy fallback
    // / migration path only); when the keyring is unavailable, the DB keeps
    // the value exactly as before.
    if let Some(prowlarr_api_key) = updates.get("prowlarrApiKey").and_then(|v| v.as_str()) {
        if prowlarr_api_key.is_empty() {
            // Clearing: drop the keyring entry too, so reads don't resurrect it.
            secret_store::delete("prowlarr_api_key");
        } else if secret_store::set("prowlarr_api_key", prowlarr_api_key)? {
            conn.execute(
                "UPDATE user_preferences SET prowlarr_api_key = '' WHERE id = 1",
                [],
            )?;
        }
    }
    if let Some(anilist_token) = updates.get("anilistToken").and_then(|v| {
        if v.is_null() {
            Some(None)
        } else {
            v.as_str().map(|s| Some(s.to_string()))
        }
    }) {
        match anilist_token {
            None => secret_store::delete("anilist_token"),
            Some(token) => {
                if secret_store::set("anilist_token", &token)? {
                    conn.execute(
                        "UPDATE user_preferences SET anilist_token = '' WHERE id = 1",
                        [],
                    )?;
                }
            }
        }
    }

    // Performance mode changed: re-read it and re-apply the per-connection
    // pragmas (new value is committed — autocommit — so other connections see
    // it; every future checkout picks it up in get_connection).
    if perf_mode_changed {
        state.db.apply_performance_pragmas()?;
    }

    Ok(())
}

/// Get book-specific overrides
#[tauri::command]
pub async fn get_book_preference_overrides(
    state: State<'_, AppState>,
) -> Result<Vec<PreferenceOverride>> {
    let conn = state.db.get_connection()?;
    let mut stmt = conn.prepare(
        "SELECT book_id,
            font_family, font_size, line_height, page_width,
            scroll_mode, justification, paragraph_spacing, animation_speed,
            hyphenation, custom_css
        FROM book_preference_overrides",
    )?;

    let overrides = stmt
        .query_map([], |row| {
            let book_id: i32 = row.get(0)?;

            let mut prefs = serde_json::Map::new();

            if let Ok(Some(val)) = row.get::<_, Option<String>>(1) {
                prefs.insert("fontFamily".to_string(), serde_json::Value::String(val));
            }
            if let Ok(Some(val)) = row.get::<_, Option<i32>>(2) {
                prefs.insert(
                    "fontSize".to_string(),
                    serde_json::Value::Number(val.into()),
                );
            }
            if let Ok(Some(val)) = row.get::<_, Option<f32>>(3) {
                if let Some(num) = serde_json::Number::from_f64(val as f64) {
                    prefs.insert("lineHeight".to_string(), serde_json::Value::Number(num));
                }
            }
            if let Ok(Some(val)) = row.get::<_, Option<i32>>(4) {
                prefs.insert(
                    "pageWidth".to_string(),
                    serde_json::Value::Number(val.into()),
                );
            }
            if let Ok(Some(val)) = row.get::<_, Option<String>>(5) {
                prefs.insert("scrollMode".to_string(), serde_json::Value::String(val));
            }
            if let Ok(Some(val)) = row.get::<_, Option<String>>(6) {
                prefs.insert("justification".to_string(), serde_json::Value::String(val));
            }
            if let Ok(Some(val)) = row.get::<_, Option<i32>>(7) {
                prefs.insert(
                    "paragraphSpacing".to_string(),
                    serde_json::Value::Number(val.into()),
                );
            }
            if let Ok(Some(val)) = row.get::<_, Option<i32>>(8) {
                prefs.insert(
                    "animationSpeed".to_string(),
                    serde_json::Value::Number(val.into()),
                );
            }
            if let Ok(Some(val)) = row.get::<_, Option<bool>>(9) {
                prefs.insert("hyphenation".to_string(), serde_json::Value::Bool(val));
            }
            if let Ok(Some(val)) = row.get::<_, Option<String>>(10) {
                prefs.insert("customCSS".to_string(), serde_json::Value::String(val));
            }

            Ok(PreferenceOverride {
                book_id,
                preferences: serde_json::Value::Object(prefs),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(overrides)
}

/// Set book-specific override
#[tauri::command]
pub async fn set_book_preference_override(
    state: State<'_, AppState>,
    book_id: i32,
    overrides: serde_json::Value,
) -> Result<()> {
    let conn = state.db.get_connection()?;
    // Upsert book override entry
    conn.execute(
        "INSERT OR IGNORE INTO book_preference_overrides (book_id) VALUES (?)",
        [book_id],
    )?;

    // Update fields
    let mut set_clauses = Vec::new();
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    if let Some(font_family) = overrides.get("fontFamily").and_then(|v| v.as_str()) {
        set_clauses.push("font_family = ?");
        params.push(Box::new(font_family.to_string()));
    }
    if let Some(font_size) = overrides.get("fontSize").and_then(|v| v.as_i64()) {
        set_clauses.push("font_size = ?");
        params.push(Box::new(font_size as i32));
    }
    if let Some(line_height) = overrides.get("lineHeight").and_then(|v| v.as_f64()) {
        set_clauses.push("line_height = ?");
        params.push(Box::new(line_height as f32));
    }
    if let Some(page_width) = overrides.get("pageWidth").and_then(|v| v.as_i64()) {
        set_clauses.push("page_width = ?");
        params.push(Box::new(page_width as i32));
    }
    if let Some(scroll_mode) = overrides.get("scrollMode").and_then(|v| v.as_str()) {
        set_clauses.push("scroll_mode = ?");
        params.push(Box::new(scroll_mode.to_string()));
    }
    if let Some(justification) = overrides.get("justification").and_then(|v| v.as_str()) {
        set_clauses.push("justification = ?");
        params.push(Box::new(justification.to_string()));
    }
    if let Some(paragraph_spacing) = overrides.get("paragraphSpacing").and_then(|v| v.as_i64()) {
        set_clauses.push("paragraph_spacing = ?");
        params.push(Box::new(paragraph_spacing as i32));
    }
    if let Some(animation_speed) = overrides.get("animationSpeed").and_then(|v| v.as_i64()) {
        set_clauses.push("animation_speed = ?");
        params.push(Box::new(animation_speed as i32));
    }
    if let Some(hyphenation) = overrides.get("hyphenation").and_then(|v| v.as_bool()) {
        set_clauses.push("hyphenation = ?");
        params.push(Box::new(hyphenation));
    }
    if let Some(custom_css) = overrides
        .get("customCSS")
        .or_else(|| overrides.get("customCss"))
        .and_then(|v| v.as_str())
    {
        set_clauses.push("custom_css = ?");
        params.push(Box::new(custom_css.to_string()));
    }

    if set_clauses.is_empty() {
        return Ok(());
    }

    let sql = format!(
        "UPDATE book_preference_overrides SET {} WHERE book_id = ?",
        set_clauses.join(", ")
    );

    params.push(Box::new(book_id));
    let param_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();

    conn.execute(&sql, param_refs.as_slice())?;

    Ok(())
}

/// Clear book-specific override
#[tauri::command]
pub async fn clear_book_preference_override(
    state: State<'_, AppState>,
    book_id: i32,
) -> Result<()> {
    let conn = state.db.get_connection()?;
    conn.execute(
        "DELETE FROM book_preference_overrides WHERE book_id = ?",
        [book_id],
    )?;

    Ok(())
}

/// Get manga preference overrides
#[tauri::command]
pub async fn get_manga_preference_overrides(
    state: State<'_, AppState>,
) -> Result<Vec<PreferenceOverride>> {
    let conn = state.db.get_connection()?;
    let mut stmt = conn.prepare(
        "SELECT book_id,
            mode, direction, margin_size, fit_width,
            background_color, progress_bar, image_smoothing, preload_count,
            gpu_acceleration
        FROM manga_preference_overrides",
    )?;

    let overrides = stmt
        .query_map([], |row| {
            let book_id: i32 = row.get(0)?;

            let mut prefs = serde_json::Map::new();

            if let Ok(Some(val)) = row.get::<_, Option<String>>(1) {
                prefs.insert("mode".to_string(), serde_json::Value::String(val));
            }
            if let Ok(Some(val)) = row.get::<_, Option<String>>(2) {
                prefs.insert("direction".to_string(), serde_json::Value::String(val));
            }
            if let Ok(Some(val)) = row.get::<_, Option<i32>>(3) {
                prefs.insert(
                    "marginSize".to_string(),
                    serde_json::Value::Number(val.into()),
                );
            }
            if let Ok(Some(val)) = row.get::<_, Option<bool>>(4) {
                prefs.insert("fitWidth".to_string(), serde_json::Value::Bool(val));
            }
            if let Ok(Some(val)) = row.get::<_, Option<String>>(5) {
                prefs.insert(
                    "backgroundColor".to_string(),
                    serde_json::Value::String(val),
                );
            }
            if let Ok(Some(val)) = row.get::<_, Option<String>>(6) {
                prefs.insert("progressBar".to_string(), serde_json::Value::String(val));
            }
            if let Ok(Some(val)) = row.get::<_, Option<bool>>(7) {
                prefs.insert("imageSmoothing".to_string(), serde_json::Value::Bool(val));
            }
            if let Ok(Some(val)) = row.get::<_, Option<i32>>(8) {
                prefs.insert(
                    "preloadCount".to_string(),
                    serde_json::Value::Number(val.into()),
                );
            }
            if let Ok(Some(val)) = row.get::<_, Option<bool>>(9) {
                prefs.insert("gpuAcceleration".to_string(), serde_json::Value::Bool(val));
            }

            Ok(PreferenceOverride {
                book_id,
                preferences: serde_json::Value::Object(prefs),
            })
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(overrides)
}

/// Set manga-specific override
#[tauri::command]
pub async fn set_manga_preference_override(
    state: State<'_, AppState>,
    book_id: i32,
    overrides: serde_json::Value,
) -> Result<()> {
    let conn = state.db.get_connection()?;
    // Upsert manga override entry
    conn.execute(
        "INSERT OR IGNORE INTO manga_preference_overrides (book_id) VALUES (?)",
        [book_id],
    )?;

    let mut set_clauses = Vec::new();
    let mut params: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

    if let Some(mode) = overrides.get("mode").and_then(|v| v.as_str()) {
        set_clauses.push("mode = ?");
        params.push(Box::new(mode.to_string()));
    }
    if let Some(direction) = overrides.get("direction").and_then(|v| v.as_str()) {
        set_clauses.push("direction = ?");
        params.push(Box::new(direction.to_string()));
    }
    if let Some(margin_size) = overrides.get("marginSize").and_then(|v| v.as_i64()) {
        set_clauses.push("margin_size = ?");
        params.push(Box::new(margin_size as i32));
    }
    if let Some(fit_width) = overrides.get("fitWidth").and_then(|v| v.as_bool()) {
        set_clauses.push("fit_width = ?");
        params.push(Box::new(fit_width));
    }
    if let Some(background_color) = overrides.get("backgroundColor").and_then(|v| v.as_str()) {
        set_clauses.push("background_color = ?");
        params.push(Box::new(background_color.to_string()));
    }
    if let Some(progress_bar) = overrides.get("progressBar").and_then(|v| v.as_str()) {
        set_clauses.push("progress_bar = ?");
        params.push(Box::new(progress_bar.to_string()));
    }
    if let Some(image_smoothing) = overrides.get("imageSmoothing").and_then(|v| v.as_bool()) {
        set_clauses.push("image_smoothing = ?");
        params.push(Box::new(image_smoothing));
    }
    if let Some(preload_count) = overrides.get("preloadCount").and_then(|v| v.as_i64()) {
        set_clauses.push("preload_count = ?");
        params.push(Box::new(preload_count as i32));
    }
    if let Some(gpu_acceleration) = overrides.get("gpuAcceleration").and_then(|v| v.as_bool()) {
        set_clauses.push("gpu_acceleration = ?");
        params.push(Box::new(gpu_acceleration));
    }

    if set_clauses.is_empty() {
        return Ok(());
    }

    let sql = format!(
        "UPDATE manga_preference_overrides SET {} WHERE book_id = ?",
        set_clauses.join(", ")
    );

    params.push(Box::new(book_id));
    let param_refs: Vec<&dyn rusqlite::ToSql> = params.iter().map(|p| p.as_ref()).collect();

    conn.execute(&sql, param_refs.as_slice())?;

    Ok(())
}

/// Clear manga-specific override
#[tauri::command]
pub async fn clear_manga_preference_override(
    state: State<'_, AppState>,
    book_id: i32,
) -> Result<()> {
    let conn = state.db.get_connection()?;
    conn.execute(
        "DELETE FROM manga_preference_overrides WHERE book_id = ?",
        [book_id],
    )?;

    Ok(())
}

/// Get onboarding state
#[tauri::command]
pub async fn get_onboarding_state(state: State<'_, AppState>) -> Result<OnboardingState> {
    let conn = state.db.get_connection()?;
    let onboarding_state = conn.query_row(
        "SELECT completed, completed_at, version, skipped_steps FROM onboarding_state WHERE id = 1",
        [],
        |row| {
            let skipped_json = row
                .get::<_, Option<String>>(3)
                .unwrap_or(None)
                .unwrap_or_else(|| "[]".to_string());
            let skipped_steps: Vec<String> =
                serde_json::from_str(&skipped_json).unwrap_or_else(|_| Vec::new());

            Ok(OnboardingState {
                completed: row
                    .get::<_, Option<bool>>(0)
                    .unwrap_or(Some(false))
                    .unwrap_or(false),
                completed_at: row.get::<_, Option<String>>(1).unwrap_or(None),
                version: row.get::<_, Option<i32>>(2).unwrap_or(Some(1)).unwrap_or(1),
                skipped_steps,
            })
        },
    )?;

    Ok(onboarding_state)
}

/// Complete onboarding
#[tauri::command]
pub async fn complete_onboarding(
    state: State<'_, AppState>,
    skipped_steps: Vec<String>,
) -> Result<()> {
    let conn = state.db.get_connection()?;
    let skipped_json = serde_json::to_string(&skipped_steps).unwrap_or_else(|_| "[]".to_string());

    // Ensure id = 1 is created or updated
    conn.execute(
        "INSERT OR REPLACE INTO onboarding_state (id, completed, completed_at, skipped_steps, version)
         VALUES (1, 1, CURRENT_TIMESTAMP, ?, 2)",
        [skipped_json],
    )?;

    // Force checkpoint WAL so the update persists immediately even on mobile app-kill.
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");

    Ok(())
}

/// Reset onboarding state to allow re-checking the onboarding experience
#[tauri::command]
pub async fn reset_onboarding(state: State<'_, AppState>) -> Result<()> {
    let conn = state.db.get_connection()?;
    conn.execute(
        "UPDATE onboarding_state SET
            completed = 0,
            completed_at = NULL,
            skipped_steps = '[]',
            version = 2
         WHERE id = 1",
        [],
    )?;

    // Force checkpoint WAL
    let _ = conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");

    Ok(())
}

/// Combined startup payload — returned by get_startup_data in a single IPC call.
/// Replaces 4 separate round-trips (getUserPreferences, getBookPreferenceOverrides,
/// getMangaPreferenceOverrides, getOnboardingState) that previously ran sequentially.
#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartupData {
    pub preferences: UserPreferences,
    pub book_overrides: Vec<PreferenceOverride>,
    pub manga_overrides: Vec<PreferenceOverride>,
    pub onboarding: OnboardingState,
    pub reading_goal_minutes: Option<i64>,
}

/// Single IPC command called once on app startup.
/// Executes all 5 queries on the Rust side and returns a single JSON payload,
/// eliminating 4 extra IPC round-trips from the cold-start path.
#[tauri::command]
pub async fn get_startup_data(state: State<'_, AppState>) -> Result<StartupData> {
    let conn = state.db.get_connection()?;
    let preferences = load_user_preferences_with_secrets(&conn)?;

    // ── Book preference overrides ─────────────────────────────────────────────
    let book_overrides = {
        let mut stmt = conn.prepare(
            "SELECT book_id,
                font_family, font_size, line_height, page_width,
                scroll_mode, justification, paragraph_spacing, animation_speed,
                hyphenation, custom_css
            FROM book_preference_overrides",
        )?;
        let res = stmt
            .query_map([], |row| {
                let book_id: i32 = row.get(0)?;
                let mut prefs = serde_json::Map::new();
                if let Ok(Some(v)) = row.get::<_, Option<String>>(1) {
                    prefs.insert("fontFamily".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<i32>>(2) {
                    prefs.insert("fontSize".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<f32>>(3) {
                    if let Some(n) = serde_json::Number::from_f64(v as f64) {
                        prefs.insert("lineHeight".into(), n.into());
                    }
                }
                if let Ok(Some(v)) = row.get::<_, Option<i32>>(4) {
                    prefs.insert("pageWidth".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<String>>(5) {
                    prefs.insert("scrollMode".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<String>>(6) {
                    prefs.insert("justification".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<i32>>(7) {
                    prefs.insert("paragraphSpacing".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<i32>>(8) {
                    prefs.insert("animationSpeed".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<bool>>(9) {
                    prefs.insert("hyphenation".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<String>>(10) {
                    prefs.insert("customCSS".into(), v.into());
                }
                Ok(PreferenceOverride {
                    book_id,
                    preferences: serde_json::Value::Object(prefs),
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        res
    };

    // ── Manga preference overrides ────────────────────────────────────────────
    let manga_overrides = {
        let mut stmt = conn.prepare(
            "SELECT book_id,
                mode, direction, margin_size, fit_width,
                background_color, progress_bar, image_smoothing, preload_count,
                gpu_acceleration
            FROM manga_preference_overrides",
        )?;
        let res = stmt
            .query_map([], |row| {
                let book_id: i32 = row.get(0)?;
                let mut prefs = serde_json::Map::new();
                if let Ok(Some(v)) = row.get::<_, Option<String>>(1) {
                    prefs.insert("mode".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<String>>(2) {
                    prefs.insert("direction".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<i32>>(3) {
                    prefs.insert("marginSize".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<bool>>(4) {
                    prefs.insert("fitWidth".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<String>>(5) {
                    prefs.insert("backgroundColor".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<String>>(6) {
                    prefs.insert("progressBar".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<bool>>(7) {
                    prefs.insert("imageSmoothing".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<i32>>(8) {
                    prefs.insert("preloadCount".into(), v.into());
                }
                if let Ok(Some(v)) = row.get::<_, Option<bool>>(9) {
                    prefs.insert("gpuAcceleration".into(), v.into());
                }
                Ok(PreferenceOverride {
                    book_id,
                    preferences: serde_json::Value::Object(prefs),
                })
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        res
    };

    // ── Onboarding state ──────────────────────────────────────────────────────
    // Fix any bad version strings from a previous bug where version was stored as '2.0'
    let _ = conn.execute(
        "UPDATE onboarding_state SET version = 2 WHERE typeof(version) = 'text'",
        [],
    );

    let onboarding = conn.query_row(
        "SELECT completed, completed_at, version, skipped_steps FROM onboarding_state WHERE id = 1",
        [],
        |row| {
            let skipped_json = row.get::<_, Option<String>>(3)
                .unwrap_or(None)
                .unwrap_or_else(|| "[]".to_string());
            let skipped_steps = serde_json::from_str(&skipped_json).unwrap_or_default();

            // Be resilient in case of other issues with version type
            let version = match row.get::<_, i32>(2) {
                Ok(v) => v,
                Err(_) => {
                    if let Ok(v_str) = row.get::<_, String>(2) {
                        v_str.parse::<f32>().unwrap_or(2.0) as i32
                    } else {
                        2
                    }
                }
            };

            Ok(OnboardingState {
                completed: row.get::<_, Option<bool>>(0).unwrap_or(Some(false)).unwrap_or(false),
                completed_at: row.get::<_, Option<String>>(1).unwrap_or(None),
                version,
                skipped_steps,
            })
        },
    ).unwrap_or_else(|_| OnboardingState {
        completed: false,
        completed_at: None,
        version: 2,
        skipped_steps: vec![],
    });

    // ── Reading goal (best-effort) ────────────────────────────────────────────
    let reading_goal_minutes = preferences.daily_reading_goal_minutes;

    Ok(StartupData {
        preferences,
        book_overrides,
        manga_overrides,
        onboarding,
        reading_goal_minutes,
    })
}

// ── Torrent Network Config ────────────────────────────────────────────────

#[derive(Debug, Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TorrentNetworkConfig {
    pub proxy_url: Option<String>,
    pub timeout_seconds: i32,
    pub max_retries: i32,
}

#[tauri::command]
pub async fn torrent_network_get_config(
    state: State<'_, AppState>,
) -> Result<TorrentNetworkConfig> {
    let conn = state.db.get_connection()?;
    let config = conn.query_row(
        "SELECT torrent_proxy_url, torrent_timeout_seconds, torrent_max_retries FROM user_preferences WHERE id = 1",
        [],
        |row| {
            Ok(TorrentNetworkConfig {
                proxy_url: row.get(0)?,
                timeout_seconds: row.get(1)?,
                max_retries: row.get(2)?,
            })
        },
    )?;
    Ok(config)
}

#[tauri::command]
pub async fn torrent_network_set_config(
    state: State<'_, AppState>,
    config: TorrentNetworkConfig,
) -> Result<()> {
    let conn = state.db.get_connection()?;
    conn.execute(
        "UPDATE user_preferences SET
            torrent_proxy_url = ?,
            torrent_timeout_seconds = ?,
            torrent_max_retries = ?
         WHERE id = 1",
        rusqlite::params![config.proxy_url, config.timeout_seconds, config.max_retries,],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn test_preferences_serde_renames_and_db_roundtrip() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::Database::new(dir.path().join("prefs.db")).unwrap();
        let conn = db.get_connection().unwrap();

        let updates = json!({
            "book": {
                "customCSS": "p { line-height: 1.8; }"
            },
            "tts": {
                "pitch": 1.25
            },
            "cacheSizeLimitMB": 2048,
            "linuxTransparentWindow": true,
            "transparentSettings": true,
            "coverSize": "large",
            "includeNsfw": true,
            "cacheClearPolicy": "weekly",
            "historyRetentionDays": 30,
            "dailyReadingGoalMinutes": 45,
            "defaultMangaSource": "mangadex",
            "defaultBookSource": "libgen"
        });

        apply_user_preference_updates_db(&conn, &updates).unwrap();
        let loaded = load_user_preferences_db(&conn).unwrap();

        assert_eq!(loaded.book.custom_css, "p { line-height: 1.8; }");
        assert!((loaded.tts.pitch - 1.25).abs() < 1e-5);
        assert_eq!(loaded.cache_size_limit_mb, 2048);
        assert!(loaded.linux_transparent_window);
        assert!(loaded.transparent_settings);
        assert_eq!(loaded.cover_size, "large");
        assert!(loaded.include_nsfw);
        assert_eq!(loaded.cache_clear_policy, "weekly");
        assert_eq!(loaded.history_retention_days, 30);
        assert_eq!(loaded.daily_reading_goal_minutes, Some(45));
        assert_eq!(loaded.default_manga_source.as_deref(), Some("mangadex"));
        assert_eq!(loaded.default_book_source.as_deref(), Some("libgen"));

        // Verify JSON serialization emits exact frontend field names
        let serialized = serde_json::to_value(&loaded).unwrap();
        assert_eq!(serialized["cacheSizeLimitMB"], json!(2048));
        assert!(serialized.get("cacheSizeLimitMb").is_none());
        assert_eq!(
            serialized["book"]["customCSS"],
            json!("p { line-height: 1.8; }")
        );
        assert!(serialized["book"].get("customCss").is_none());
        assert_eq!(serialized["linuxTransparentWindow"], json!(true));
        assert_eq!(serialized["transparentSettings"], json!(true));
        assert_eq!(serialized["coverSize"], json!("large"));
        assert_eq!(serialized["includeNsfw"], json!(true));
        assert_eq!(serialized["cacheClearPolicy"], json!("weekly"));
        assert_eq!(serialized["historyRetentionDays"], json!(30));
        assert_eq!(serialized["dailyReadingGoalMinutes"], json!(45));
        assert_eq!(serialized["defaultMangaSource"], json!("mangadex"));
        assert_eq!(serialized["defaultBookSource"], json!("libgen"));

        // Round-trip deserialize back into UserPreferences
        let deserialized: UserPreferences = serde_json::from_value(serialized).unwrap();
        assert_eq!(deserialized.cache_size_limit_mb, 2048);
        assert_eq!(deserialized.book.custom_css, "p { line-height: 1.8; }");
        assert!((deserialized.tts.pitch - 1.25).abs() < 1e-5);
    }

    #[test]
    fn test_daily_reading_goal_updates_even_when_only_field() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::Database::new(dir.path().join("goal.db")).unwrap();
        let conn = db.get_connection().unwrap();

        let updates = json!({ "dailyReadingGoalMinutes": 90 });
        apply_user_preference_updates_db(&conn, &updates).unwrap();

        let loaded = load_user_preferences_db(&conn).unwrap();
        assert_eq!(loaded.daily_reading_goal_minutes, Some(90));
    }
}
