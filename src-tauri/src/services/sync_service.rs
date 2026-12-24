use anyhow::{anyhow, Result};
use axum::{
    extract::{Json, Query, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post},
    Router,
};
use chrono::{DateTime, NaiveDateTime, Utc};
use log::{info, warn};
use rand::{distributions::Alphanumeric, Rng};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use tokio::task::JoinHandle;
use tower_http::trace::TraceLayer;

use crate::db::Database;
use crate::models::{Annotation, Book, ReadingProgress};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerReadingProgress {
    pub current_location: String,
    pub progress_percent: f64,
    pub current_page: Option<i32>,
    pub total_pages: Option<i32>,
    pub cfi_location: Option<String>,
    pub last_read: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerBookmark {
    pub annotation_type: String, // 'bookmark', 'highlight', 'note'
    pub location: String,
    pub cfi_range: Option<String>,
    pub selected_text: Option<String>,
    pub note_content: Option<String>,
    pub color: Option<String>,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerBookSync {
    pub book_uuid: String,
    pub title: String,
    pub file_hash: Option<String>,
    pub isbn: Option<String>,
    pub reading_status: Option<String>,
    pub progress: Option<PeerReadingProgress>,
    pub bookmarks: Vec<PeerBookmark>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerReadingSession {
    pub id: String, // UUID
    pub book_uuid: String,
    pub book_title: String,
    pub started_at: String,
    pub ended_at: Option<String>,
    pub duration_seconds: i64,
    pub pages_start: Option<i32>,
    pub pages_end: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerSyncPayload {
    pub device_name: String,
    pub client_version: String,
    pub since: Option<String>,
    pub books: Vec<PeerBookSync>,
    pub sessions: Vec<PeerReadingSession>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PeerSyncResponse {
    pub success: bool,
    pub message: String,
    pub synced_books: usize,
    pub synced_sessions: usize,
    pub host_data: PeerSyncPayload,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncDelta {
    pub books: Vec<Book>,
    pub progress: Vec<ReadingProgress>,
    pub annotations: Vec<Annotation>,
}

#[derive(Clone)]
struct AppState {
    app: Option<tauri::AppHandle>,
    tickets: super::peer_transport::Tickets,
    db: Database,
}

pub struct SyncService {
    app: Option<tauri::AppHandle>,
    db: Database,
    server_handle: Option<JoinHandle<Result<()>>>,
    port: u16,
}

impl SyncService {
    pub fn new(db: Database, port: Option<u16>) -> Self {
        Self {
            db,
            app: None,
            server_handle: None,
            port: port.unwrap_or(8081),
        }
    }

    pub fn with_app(mut self, app: tauri::AppHandle) -> Self {
        self.app = Some(app);
        self
    }

    pub fn auto_start(&self) -> Result<bool> {
        let conn = self.db.get_connection().map_err(|e| anyhow!("{}", e))?;
        let disabled: bool = conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM settings WHERE key='sync_server_enabled' AND value='false')",
            [], |r|r.get(0))?;
        Ok(!disabled)
    }

    pub fn remember_server(&self, enabled: bool) -> Result<()> {
        let conn = self.db.get_connection().map_err(|e| anyhow!("{}", e))?;
        conn.execute("INSERT OR REPLACE INTO settings(key,value,type) VALUES ('sync_server_enabled',?,'boolean')",[enabled.to_string()])?;
        Ok(())
    }

    /// Gets or generates the pairing token for sync
    pub fn get_pairing_token(&self) -> Result<String> {
        let conn = self.db.get_connection().map_err(|e| anyhow!("{}", e))?;

        let token: Option<String> = conn
            .query_row(
                "SELECT value FROM settings WHERE key = 'sync_pairing_token'",
                [],
                |row| row.get(0),
            )
            .optional()?;

        if let Some(t) = token {
            Ok(t)
        } else {
            let new_token: String = rand::thread_rng()
                .sample_iter(&Alphanumeric)
                .take(32)
                .map(char::from)
                .collect();

            conn.execute(
                "INSERT INTO settings (key, value, type) VALUES ('sync_pairing_token', ?1, 'string')
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![new_token],
            )?;

            Ok(new_token)
        }
    }

    /// Rotate token (invalidate previous pairings)
    pub fn rotate_pairing_token(&self) -> Result<String> {
        let conn = self.db.get_connection().map_err(|e| anyhow!("{}", e))?;
        let new_token: String = rand::thread_rng()
            .sample_iter(&Alphanumeric)
            .take(32)
            .map(char::from)
            .collect();

        conn.execute(
            "INSERT OR REPLACE INTO settings (key, value, type) VALUES ('sync_pairing_token', ?1, 'string')",
            params![new_token],
        )?;

        Ok(new_token)
    }

    pub fn ensure_pairing_token(&self) -> Result<String> {
        self.get_pairing_token()
    }

    pub async fn start_server(&mut self) -> Result<()> {
        if self.is_running() {
            warn!("Sync server already running");
            return Ok(());
        }
        self.server_handle = None;

        // Ensure pairing token is generated before listening
        self.ensure_pairing_token()?;

        let state = AppState {
            app: self.app.clone(),
            tickets: Default::default(),
            db: self.db.clone(),
        };

        let app = Router::new()
            .route("/sync/pair", post(handle_pair))
            .route("/sync/delta", get(handle_get_delta))
            .route("/sync/push", post(handle_push_delta))
            .route("/sync/p2p", post(handle_p2p_sync))
            .route(
                "/sync/v2/ticket",
                get(|State(state): State<AppState>| async move {
                    (
                        [(axum::http::header::CACHE_CONTROL, "no-store")],
                        state.tickets.issue(),
                    )
                }),
            )
            .route(
                "/sync/v2/:ticket",
                post(handle_secure_sync)
                    .layer(axum::extract::DefaultBodyLimit::max(32 * 1024 * 1024)),
            )
            .layer(TraceLayer::new_for_http())
            .with_state(state);

        let addr = SocketAddr::from(([0, 0, 0, 0], self.port));
        info!("Sync server starting on {}", addr);

        let listener = tokio::net::TcpListener::bind(addr).await?;
        let bound_addr = listener.local_addr()?;
        self.port = bound_addr.port();

        let handle = tokio::spawn(async move {
            axum::serve(listener, app).await?;
            Ok::<(), anyhow::Error>(())
        });

        self.server_handle = Some(handle);
        info!("Sync server started successfully on {}", bound_addr);

        Ok(())
    }

    pub async fn stop_server(&mut self) -> Result<()> {
        if let Some(handle) = self.server_handle.take() {
            handle.abort();
            info!("Sync server stopped");
        }
        Ok(())
    }

    pub fn is_running(&self) -> bool {
        self.server_handle
            .as_ref()
            .is_some_and(|h| !h.is_finished())
    }
}

fn parse_sync_timestamp(s: &str) -> Option<DateTime<Utc>> {
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(dt) = DateTime::parse_from_rfc3339(trimmed) {
        return Some(dt.with_timezone(&Utc));
    }
    if let Ok(naive) = NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S%.f") {
        return Some(DateTime::from_naive_utc_and_offset(naive, Utc));
    }
    if let Ok(naive) = NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S") {
        return Some(DateTime::from_naive_utc_and_offset(naive, Utc));
    }
    None
}

fn sync_timestamp_ge(a: &str, b: &str) -> bool {
    match (parse_sync_timestamp(a), parse_sync_timestamp(b)) {
        (Some(da), Some(db)) => da >= db,
        _ => a >= b,
    }
}

fn sync_timestamp_gt(a: &str, b: &str) -> bool {
    match (parse_sync_timestamp(a), parse_sync_timestamp(b)) {
        (Some(da), Some(db)) => da > db,
        _ => a > b,
    }
}

fn find_existing_annotation(
    conn: &Connection,
    book_id: i64,
    ann_type: &str,
    location: &str,
    cfi_range: Option<&str>,
    selected: Option<&str>,
    created: &str,
) -> rusqlite::Result<Option<(i64, String)>> {
    if let Some(cfi) = cfi_range.map(str::trim).filter(|c| !c.is_empty()) {
        return conn
            .query_row(
                "SELECT id, updated_at FROM annotations
                 WHERE book_id = ?1 AND type = ?2 AND cfi_range = ?3
                 LIMIT 1",
                params![book_id, ann_type, cfi],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional();
    }

    if !location.trim().is_empty() {
        return conn
            .query_row(
                "SELECT id, updated_at FROM annotations
                 WHERE book_id = ?1 AND type = ?2
                   AND (cfi_range IS NULL OR TRIM(cfi_range) = '')
                   AND location != '' AND location = ?3 AND selected_text IS ?4
                 LIMIT 1",
                params![book_id, ann_type, location, selected],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional();
    }

    conn.query_row("SELECT id,updated_at FROM annotations WHERE book_id=? AND type=?
        AND trim(location)='' AND trim(coalesce(cfi_range,''))='' AND created_at=? AND selected_text IS ? LIMIT 1",
        params![book_id,ann_type,created,selected],|r|Ok((r.get(0)?,r.get(1)?))).optional()
}

// --- Matching & Sync Logic ---

pub fn find_local_book_id(
    conn: &Connection,
    uuid: &str,
    title: &str,
    isbn: Option<&str>,
    file_hash: Option<&str>,
) -> Option<i64> {
    // 1. Match by uuid
    if !uuid.is_empty() {
        if let Ok(id) = conn.query_row(
            "SELECT id FROM books WHERE uuid = ?1 AND in_trash = 0 LIMIT 1",
            params![uuid],
            |r| r.get(0),
        ) {
            return Some(id);
        }
    }

    // 2. Match by file_hash
    if let Some(hash) = file_hash {
        if !hash.is_empty() {
            if let Ok(id) = conn.query_row(
                "SELECT MIN(id) FROM books WHERE file_hash = ?1 AND in_trash = 0 HAVING COUNT(*)=1",
                params![hash],
                |r| r.get(0),
            ) {
                return Some(id);
            }
        }
    }

    // 3. Match by ISBN / ISBN13
    if let Some(code) = isbn {
        if !code.is_empty() {
            if let Ok(id) = conn.query_row(
                "SELECT MIN(id) FROM books WHERE (isbn = ?1 OR isbn13 = ?1) AND in_trash = 0 HAVING COUNT(*)=1",
                params![code],
                |r| r.get(0),
            ) {
                return Some(id);
            }
        }
    }

    // 4. Match by Title (case-insensitive)
    let clean_title = title.trim();
    if !clean_title.is_empty() {
        if let Ok(id) = conn.query_row(
            "SELECT MIN(id) FROM books WHERE LOWER(TRIM(title)) = LOWER(?1) AND in_trash = 0
                HAVING COUNT(*)=1 AND (?2 IS NULL OR NULLIF(MAX(file_hash),'') IS NULL)
                AND (?3 IS NULL OR (NULLIF(MAX(isbn),'') IS NULL AND NULLIF(MAX(isbn13),'') IS NULL))",
            params![clean_title,file_hash.filter(|h|!h.is_empty()),isbn.filter(|h|!h.is_empty())],
            |r| r.get(0),
        ) {
            return Some(id);
        }
    }

    None
}

pub fn apply_incoming_sync_data(
    conn: &mut Connection,
    payload: &PeerSyncPayload,
) -> Result<(usize, usize)> {
    let tx = conn.transaction()?;
    super::sync_history::begin(&tx)?;
    let mut updated_books = 0;
    let mut updated_sessions = 0;

    let mut matched = HashMap::new();
    let mut title_counts = HashMap::new();
    for book in &payload.books {
        *title_counts
            .entry(book.title.trim().to_lowercase())
            .or_insert(0) += 1;
    }
    for book_sync in &payload.books {
        let local_id = find_local_book_id(
            &tx,
            &book_sync.book_uuid,
            if title_counts[&book_sync.title.trim().to_lowercase()] == 1 {
                &book_sync.title
            } else {
                ""
            },
            book_sync.isbn.as_deref(),
            book_sync.file_hash.as_deref(),
        );
        matched.insert(book_sync.book_uuid.as_str(), local_id);
        if let Some(book_id) = local_id {
            let mut book_changed = false;

            if let Some(prog) = &book_sync.progress {
                let existing = tx.query_row(
                    "SELECT last_read,progress_percent,current_location,cfi_location,current_page,total_pages FROM reading_progress WHERE book_id=?1",
                    [book_id], |r| Ok((r.get::<_,String>(0)?,r.get::<_,Option<f64>>(1)?.unwrap_or_default(),
                        r.get::<_,String>(2)?,r.get::<_,Option<String>>(3)?,r.get::<_,Option<i32>>(4)?,r.get::<_,Option<i32>>(5)?))
                ).optional()?;
                // Equal clocks must converge to the same position in either direction.
                let should_update = existing.is_none_or(|(time, pct, loc, cfi, page, total)| {
                    sync_timestamp_gt(&prog.last_read, &time)
                        || (sync_timestamp_ge(&prog.last_read, &time)
                            && (
                                prog.progress_percent,
                                &prog.current_location,
                                &prog.cfi_location,
                                prog.current_page,
                                prog.total_pages,
                            ) > (pct, &loc, &cfi, page, total))
                });

                if should_update {
                    tx.execute(
                        "INSERT INTO reading_progress (book_id, current_location, progress_percent, current_page, total_pages, cfi_location, last_read)
                         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                         ON CONFLICT(book_id) DO UPDATE SET
                         current_location = excluded.current_location,
                         progress_percent = excluded.progress_percent,
                         current_page = excluded.current_page,
                         total_pages = excluded.total_pages,
                         cfi_location = excluded.cfi_location,
                         last_read = excluded.last_read",
                        params![
                            book_id,
                            prog.current_location,
                            prog.progress_percent,
                            prog.current_page,
                            prog.total_pages,
                            prog.cfi_location,
                            prog.last_read
                        ],
                    )?;

                    if let Some(ref status) = book_sync.reading_status {
                        tx.execute(
                            "UPDATE books SET reading_status = ?1, last_opened = ?2 WHERE id = ?3",
                            params![status, prog.last_read, book_id],
                        )?;
                    } else {
                        tx.execute(
                            "UPDATE books SET last_opened = ?1 WHERE id = ?2",
                            params![prog.last_read, book_id],
                        )?;
                    }

                    book_changed = true;
                }
            } else if let Some(ref status) = book_sync.reading_status {
                let changed = tx.execute(
                    "UPDATE books SET reading_status = ?1 WHERE id = ?2 AND reading_status != ?1 AND NOT EXISTS (SELECT 1 FROM reading_progress WHERE book_id=?2)",
                    params![status, book_id],
                )?;
                if changed > 0 {
                    book_changed = true;
                }
            }

            // Sync bookmarks and annotations
            for bm in &book_sync.bookmarks {
                let existing = find_existing_annotation(
                    &tx,
                    book_id,
                    &bm.annotation_type,
                    &bm.location,
                    bm.cfi_range.as_deref(),
                    bm.selected_text.as_deref(),
                    &bm.created_at,
                )?;

                match existing {
                    None => {
                        tx.execute(
                            "INSERT INTO annotations (book_id, type, location, cfi_range, selected_text, note_content, color, created_at, updated_at)
                             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                            params![
                                book_id,
                                bm.annotation_type,
                                bm.location,
                                bm.cfi_range,
                                bm.selected_text,
                                bm.note_content,
                                bm.color.as_deref().unwrap_or("#FFEB3B"),
                                bm.created_at,
                                bm.updated_at
                            ],
                        )?;
                        book_changed = true;
                    }
                    Some((ann_id, local_updated)) => {
                        let wins_tie = !sync_timestamp_gt(&bm.updated_at,&local_updated)
                            && sync_timestamp_ge(&bm.updated_at,&local_updated)
                            && tx.query_row("SELECT (?1,?2,?3,?4) > (coalesce(note_content,''),coalesce(selected_text,''),coalesce(color,''),location) FROM annotations WHERE id=?5",
                            params![bm.note_content.as_deref().unwrap_or_default(),bm.selected_text.as_deref().unwrap_or_default(),bm.color.as_deref().unwrap_or("#FFEB3B"),bm.location,ann_id], |r|r.get::<_,bool>(0))?;
                        if wins_tie || sync_timestamp_gt(&bm.updated_at, &local_updated) {
                            tx.execute(
                                "UPDATE annotations SET location = ?1, cfi_range = ?2, selected_text = ?3, note_content = ?4, color = ?5, updated_at = ?6
                                 WHERE id = ?7",
                                params![
                                    bm.location,
                                    bm.cfi_range,
                                    bm.selected_text,
                                    bm.note_content,
                                    bm.color.as_deref().unwrap_or("#FFEB3B"),
                                    bm.updated_at,
                                    ann_id
                                ],
                            )?;
                            book_changed = true;
                        }
                    }
                }
            }

            if book_changed {
                updated_books += 1;
            }
        }
    }

    // Sessions sync (streak & reading time continuity)
    for session in &payload.sessions {
        if let Some(book_id) = matched
            .get(session.book_uuid.as_str())
            .copied()
            .unwrap_or_else(|| {
                find_local_book_id(&tx, &session.book_uuid, &session.book_title, None, None)
            })
        {
            let res = tx.execute(
                "INSERT INTO reading_sessions (id, book_id, started_at, ended_at, duration_seconds, pages_start, pages_end)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(id) DO UPDATE SET
                 ended_at = excluded.ended_at,
                 duration_seconds = excluded.duration_seconds,
                 pages_start = excluded.pages_start,
                 pages_end = excluded.pages_end
                 WHERE reading_sessions.book_id = excluded.book_id AND
                    (excluded.duration_seconds > reading_sessions.duration_seconds OR
                     (excluded.duration_seconds = reading_sessions.duration_seconds AND
                      reading_sessions.ended_at IS NULL AND excluded.ended_at IS NOT NULL))",
                params![
                    session.id,
                    book_id,
                    session.started_at,
                    session.ended_at,
                    session.duration_seconds,
                    session.pages_start,
                    session.pages_end
                ],
            )?;
            if res > 0 {
                updated_sessions += 1;
            }
        }
    }

    super::sync_history::finish(&tx)?;
    tx.commit()?;
    Ok((updated_books, updated_sessions))
}

pub fn extract_local_sync_data(conn: &Connection, since: Option<&str>) -> Result<PeerSyncPayload> {
    let hostname = hostname::get()
        .unwrap_or_else(|_| "Shiori_Device".into())
        .to_string_lossy()
        .to_string();

    let since_filter = since.map(str::trim).filter(|s| !s.is_empty());
    let mut books = Vec::new();

    let mut stmt = conn.prepare(
        "SELECT b.id, b.uuid, b.title, COALESCE(NULLIF(b.isbn,''),b.isbn13), b.file_hash, b.reading_status, b.modified_date,
                p.current_location, p.progress_percent, p.current_page, p.total_pages, p.cfi_location, p.last_read
         FROM books b
         LEFT JOIN reading_progress p ON b.id = p.book_id
         WHERE b.in_trash = 0",
    )?;

    let book_rows = stmt.query_map([], |row| {
        let current_location: Option<String> = row.get(7)?;
        let last_read: Option<String> = row.get(12)?;
        let progress = match (current_location, last_read) {
            (Some(loc), Some(lr)) => Some(PeerReadingProgress {
                current_location: loc,
                progress_percent: row.get::<_, Option<f64>>(8)?.unwrap_or(0.0),
                current_page: row.get(9)?,
                total_pages: row.get(10)?,
                cfi_location: row.get(11)?,
                last_read: lr,
            }),
            _ => None,
        };
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, Option<String>>(3)?,
            row.get::<_, Option<String>>(4)?,
            row.get::<_, Option<String>>(5)?,
            row.get::<_, String>(6)?,
            progress,
        ))
    })?;

    for row_res in book_rows {
        let (book_id, book_uuid, title, isbn, file_hash, reading_status, modified_date, prog) =
            row_res?;

        let mut ann_stmt = conn.prepare(
            "SELECT type, location, cfi_range, selected_text, note_content, color, created_at, updated_at
             FROM annotations WHERE book_id = ?1",
        )?;

        let bookmarks: Vec<PeerBookmark> = ann_stmt
            .query_map(params![book_id], |r| {
                Ok(PeerBookmark {
                    annotation_type: r.get(0)?,
                    location: r.get(1)?,
                    cfi_range: r.get(2)?,
                    selected_text: r.get(3)?,
                    note_content: r.get(4)?,
                    color: r.get(5)?,
                    created_at: r.get(6)?,
                    updated_at: r.get(7)?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;

        if let Some(since_ts) = since_filter {
            let prog_match = prog
                .as_ref()
                .is_some_and(|p| sync_timestamp_ge(&p.last_read, since_ts));
            let book_match = sync_timestamp_ge(&modified_date, since_ts);
            let ann_match = bookmarks
                .iter()
                .any(|bm| sync_timestamp_ge(&bm.updated_at, since_ts));
            if !prog_match && !book_match && !ann_match {
                continue;
            }
        }

        books.push(PeerBookSync {
            book_uuid,
            title,
            file_hash,
            isbn,
            reading_status,
            progress: prog,
            bookmarks,
        });
    }

    // Include offline sessions even after an extended gap.
    let mut sess_stmt = conn.prepare(
        "SELECT s.id, b.uuid, b.title, s.started_at, s.ended_at, s.duration_seconds, s.pages_start, s.pages_end
         FROM reading_sessions s
         JOIN books b ON s.book_id = b.id
         WHERE b.in_trash=0 ORDER BY s.started_at DESC",
    )?;
    let sess_rows = sess_stmt.query_map([], |row| {
        Ok(PeerReadingSession {
            id: row.get(0)?,
            book_uuid: row.get(1)?,
            book_title: row.get(2)?,
            started_at: row.get(3)?,
            ended_at: row.get(4)?,
            duration_seconds: row.get(5)?,
            pages_start: row.get(6)?,
            pages_end: row.get(7)?,
        })
    })?;

    let sessions: Vec<PeerReadingSession> = sess_rows
        .collect::<rusqlite::Result<Vec<_>>>()?
        .into_iter()
        .filter(|s| {
            since_filter.map_or(true, |since_ts| sync_timestamp_ge(&s.started_at, since_ts))
        })
        .collect();

    Ok(PeerSyncPayload {
        device_name: hostname,
        client_version: env!("CARGO_PKG_VERSION").to_string(),
        since: since.map(|s| s.to_string()),
        books,
        sessions,
    })
}

// --- Axum Handlers ---

fn verify_token(state: &AppState, headers: &HeaderMap) -> Result<bool, (StatusCode, String)> {
    let auth_header = headers
        .get("Authorization")
        .and_then(|h| h.to_str().ok())
        .and_then(|s| s.strip_prefix("Bearer "));

    let token = match auth_header {
        Some(t) => t,
        None => {
            return Err((
                StatusCode::UNAUTHORIZED,
                "Missing or invalid Authorization header".to_string(),
            ))
        }
    };

    let conn = state
        .db
        .get_connection()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let expected_token: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'sync_pairing_token'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    match expected_token {
        Some(expected) if expected == token => Ok(true),
        _ => Err((
            StatusCode::UNAUTHORIZED,
            "Invalid pairing token".to_string(),
        )),
    }
}

#[derive(Deserialize)]
struct PairRequest {
    token: String,
}

#[derive(Serialize)]
struct PairResponse {
    status: String,
    message: String,
}

async fn handle_pair(
    State(state): State<AppState>,
    Json(payload): Json<PairRequest>,
) -> Result<Json<PairResponse>, (StatusCode, String)> {
    let conn = state
        .db
        .get_connection()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let expected_token: Option<String> = conn
        .query_row(
            "SELECT value FROM settings WHERE key = 'sync_pairing_token'",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    match expected_token {
        Some(expected) if expected == payload.token => Ok(Json(PairResponse {
            status: "ok".to_string(),
            message: "Paired successfully".to_string(),
        })),
        _ => Err((
            StatusCode::UNAUTHORIZED,
            "Invalid pairing token".to_string(),
        )),
    }
}

async fn handle_secure_sync(
    State(state): State<AppState>,
    axum::extract::Path(id): axum::extract::Path<String>,
    body: axum::body::Bytes,
) -> Result<Vec<u8>, StatusCode> {
    use super::peer_transport::{open, seal};
    if !state.tickets.consume(&id) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let token: String = state
        .db
        .get_connection()
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
        .query_row(
            "SELECT value FROM settings WHERE key='sync_pairing_token'",
            [],
            |row| row.get(0),
        )
        .map_err(|_| StatusCode::UNAUTHORIZED)?;
    let payload = open(&token, &format!("request/{id}"), &mut body.to_vec())
        .map_err(|_| StatusCode::UNAUTHORIZED)?;
    let reply = format!("reply/{id}/{:?}", &body[..12]);
    let Json(response) = merge_peer(state, payload).map_err(|e| e.0)?;
    seal(&token, &reply, &response).map_err(|_| StatusCode::PAYLOAD_TOO_LARGE)
}

async fn handle_p2p_sync(
    headers: HeaderMap,
    State(state): State<AppState>,
    Json(payload): Json<PeerSyncPayload>,
) -> Result<Json<PeerSyncResponse>, (StatusCode, String)> {
    verify_token(&state, &headers)?;

    merge_peer(state, payload)
}

fn merge_peer(
    state: AppState,
    payload: PeerSyncPayload,
) -> Result<Json<PeerSyncResponse>, (StatusCode, String)> {
    let mut conn = state
        .db
        .get_connection()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    // 1. Apply incoming changes
    let (synced_books, synced_sessions) =
        apply_incoming_sync_data(&mut conn, &payload).map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to apply sync data: {}", e),
            )
        })?;

    if synced_books + synced_sessions > 0 {
        if let Some(app) = state.app.as_ref() {
            use tauri::Emitter;
            let _ = app.emit("library-updated", ());
        }
    }

    // 2. Extract host changes to return for bi-directional continuity
    let host_data = extract_local_sync_data(&conn, payload.since.as_deref()).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to extract local sync data: {}", e),
        )
    })?;

    Ok(Json(PeerSyncResponse {
        success: true,
        message: format!(
            "Applied {} books, {} sessions",
            synced_books, synced_sessions
        ),
        synced_books,
        synced_sessions,
        host_data,
    }))
}

#[derive(Deserialize)]
struct SyncQuery {
    since: String,
}

pub fn build_sync_delta(conn: &Connection, since: &str) -> Result<SyncDelta> {
    let since_filter = Some(since.trim()).filter(|s| !s.is_empty());

    let mut prog_stmt = conn.prepare(
        "SELECT id, book_id, current_location, progress_percent, current_page, total_pages, cfi_location, last_read
         FROM reading_progress",
    )?;
    let progress: Vec<ReadingProgress> = prog_stmt
        .query_map([], |row| {
            Ok(ReadingProgress {
                id: row.get(0)?,
                book_id: row.get(1)?,
                current_location: row.get(2)?,
                progress_percent: row.get(3)?,
                current_page: row.get(4)?,
                total_pages: row.get(5)?,
                cfi_location: row.get(6)?,
                last_read: row.get(7)?,
            })
        })?
        .flatten()
        .filter(|p| since_filter.map_or(true, |s| sync_timestamp_gt(&p.last_read, s)))
        .collect();

    let mut ann_stmt = conn.prepare(
        "SELECT id, book_id, type, location, cfi_range, selected_text, note_content, color, created_at, updated_at
         FROM annotations",
    )?;
    let annotations: Vec<Annotation> = ann_stmt
        .query_map([], |row| {
            Ok(Annotation {
                id: row.get(0)?,
                book_id: row.get(1)?,
                annotation_type: row.get(2)?,
                location: row.get(3)?,
                cfi_range: row.get(4)?,
                selected_text: row.get(5)?,
                note_content: row.get(6)?,
                color: row.get(7)?,
                category_id: None,
                chapter_title: None,
                created_at: row.get(8)?,
                updated_at: row.get(9)?,
            })
        })?
        .flatten()
        .filter(|a| since_filter.map_or(true, |s| sync_timestamp_gt(&a.updated_at, s)))
        .collect();

    let mut referenced_book_ids: HashSet<i64> = progress.iter().map(|p| p.book_id).collect();
    referenced_book_ids.extend(annotations.iter().map(|a| a.book_id));

    let mut book_stmt = conn.prepare(
        "SELECT id, uuid, title, sort_title, isbn, isbn13, publisher, pubdate,
                series, series_index, rating, file_path, file_format, file_size,
                file_hash, cover_path, page_count, word_count, language,
                added_date, modified_date, last_opened, notes,
                online_metadata_fetched, metadata_source, metadata_last_sync, anilist_id,
                is_favorite, is_wishlist, in_trash, deleted_at, reading_status, domain
         FROM books
         WHERE in_trash = 0",
    )?;
    let books: Vec<Book> = book_stmt
        .query_map([], |row| {
            Ok(Book {
                id: row.get(0)?,
                uuid: row.get(1)?,
                title: row.get(2)?,
                sort_title: row.get(3)?,
                isbn: row.get(4)?,
                isbn13: row.get(5)?,
                publisher: row.get(6)?,
                pubdate: row.get(7)?,
                series: row.get(8)?,
                series_index: row.get(9)?,
                rating: row.get(10)?,
                file_path: row.get(11)?,
                file_format: row.get(12)?,
                file_size: row.get(13)?,
                file_hash: row.get(14)?,
                cover_path: row.get(15)?,
                page_count: row.get(16)?,
                word_count: row.get(17)?,
                language: row
                    .get::<_, Option<String>>(18)?
                    .unwrap_or_else(|| "eng".to_string()),
                added_date: row.get(19)?,
                modified_date: row.get(20)?,
                last_opened: row.get(21)?,
                notes: row.get(22)?,
                online_metadata_fetched: row.get::<_, i64>(23).unwrap_or(0) != 0,
                metadata_source: row.get(24)?,
                metadata_last_sync: row.get(25)?,
                anilist_id: row.get(26)?,
                is_favorite: row.get::<_, i64>(27).unwrap_or(0) != 0,
                is_wishlist: row.get::<_, i64>(28).unwrap_or(0) != 0,
                in_trash: row.get::<_, i64>(29).unwrap_or(0) != 0,
                deleted_at: row.get(30)?,
                reading_status: row.get(31)?,
                domain: row.get(32)?,
                metadata_locked: None,
                is_managed: false,
                origin: None,
                managed_relpath: None,
                authors: Vec::new(),
                tags: Vec::new(),
            })
        })?
        .flatten()
        .filter(|b| {
            b.id.is_some_and(|id| referenced_book_ids.contains(&id))
                || since_filter.map_or(true, |s| sync_timestamp_gt(&b.modified_date, s))
        })
        .collect();

    Ok(SyncDelta {
        books,
        progress,
        annotations,
    })
}

pub fn apply_sync_delta(conn: &mut Connection, payload: &SyncDelta) -> Result<(usize, usize)> {
    let tx = conn.transaction()?;
    super::sync_history::begin(&tx)?;

    let mut peer_to_local: HashMap<i64, i64> = HashMap::new();
    for peer_book in &payload.books {
        let Some(peer_id) = peer_book.id else {
            continue;
        };
        if let Some(local_id) = find_local_book_id(
            &tx,
            &peer_book.uuid,
            &peer_book.title,
            peer_book.isbn.as_deref().or(peer_book.isbn13.as_deref()),
            peer_book.file_hash.as_deref(),
        ) {
            peer_to_local.insert(peer_id, local_id);
        }
    }

    let mut applied_progress = 0usize;
    for prog in &payload.progress {
        let Some(&local_book_id) = peer_to_local.get(&prog.book_id) else {
            continue;
        };

        let existing_last_read: Option<String> = tx
            .query_row(
                "SELECT last_read FROM reading_progress WHERE book_id = ?1",
                params![local_book_id],
                |r| r.get(0),
            )
            .optional()?;

        let should_update = match existing_last_read {
            Some(ref local_lr) => sync_timestamp_gt(&prog.last_read, local_lr),
            None => true,
        };

        if should_update {
            tx.execute(
                "INSERT INTO reading_progress (book_id, current_location, progress_percent, current_page, total_pages, cfi_location, last_read)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
                 ON CONFLICT(book_id) DO UPDATE SET
                 current_location = excluded.current_location,
                 progress_percent = excluded.progress_percent,
                 current_page = excluded.current_page,
                 total_pages = excluded.total_pages,
                 cfi_location = excluded.cfi_location,
                 last_read = excluded.last_read",
                params![
                    local_book_id,
                    prog.current_location,
                    prog.progress_percent,
                    prog.current_page,
                    prog.total_pages,
                    prog.cfi_location,
                    prog.last_read
                ],
            )?;
            applied_progress += 1;
        }
    }

    let mut applied_annotations = 0usize;
    for ann in &payload.annotations {
        let Some(&local_book_id) = peer_to_local.get(&ann.book_id) else {
            continue;
        };

        let existing = find_existing_annotation(
            &tx,
            local_book_id,
            &ann.annotation_type,
            &ann.location,
            ann.cfi_range.as_deref(),
            ann.selected_text.as_deref(),
            &ann.created_at,
        )?;

        match existing {
            None => {
                tx.execute(
                    "INSERT INTO annotations (book_id, type, location, cfi_range, selected_text, note_content, color, created_at, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![
                        local_book_id,
                        ann.annotation_type,
                        ann.location,
                        ann.cfi_range,
                        ann.selected_text,
                        ann.note_content,
                        ann.color,
                        ann.created_at,
                        ann.updated_at
                    ],
                )?;
                applied_annotations += 1;
            }
            Some((ann_id, local_updated)) => {
                if sync_timestamp_gt(&ann.updated_at, &local_updated) {
                    tx.execute(
                        "UPDATE annotations SET location = ?1, cfi_range = ?2, selected_text = ?3, note_content = ?4, color = ?5, updated_at = ?6
                         WHERE id = ?7",
                        params![
                            ann.location,
                            ann.cfi_range,
                            ann.selected_text,
                            ann.note_content,
                            ann.color,
                            ann.updated_at,
                            ann_id
                        ],
                    )?;
                    applied_annotations += 1;
                }
            }
        }
    }

    super::sync_history::finish(&tx)?;
    tx.commit()?;
    Ok((applied_progress, applied_annotations))
}

async fn handle_get_delta(
    headers: HeaderMap,
    State(state): State<AppState>,
    Query(query): Query<SyncQuery>,
) -> Result<Json<SyncDelta>, (StatusCode, String)> {
    verify_token(&state, &headers)?;

    let conn = state
        .db
        .get_connection()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let delta = build_sync_delta(&conn, &query.since)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(delta))
}

async fn handle_push_delta(
    headers: HeaderMap,
    State(state): State<AppState>,
    Json(payload): Json<SyncDelta>,
) -> Result<Json<PairResponse>, (StatusCode, String)> {
    verify_token(&state, &headers)?;

    let mut conn = state
        .db
        .get_connection()
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    let (applied_progress, applied_annotations) = apply_sync_delta(&mut conn, &payload)
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

    Ok(Json(PairResponse {
        status: "ok".to_string(),
        message: format!(
            "Pushed successfully ({} progress, {} annotations)",
            applied_progress, applied_annotations
        ),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup_test_db() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            r#"
            CREATE TABLE books (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                uuid TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                sort_title TEXT,
                isbn TEXT,
                isbn13 TEXT,
                file_hash TEXT,
                reading_status TEXT NOT NULL DEFAULT 'planning',
                last_opened TEXT,
                in_trash INTEGER NOT NULL DEFAULT 0,
                modified_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE reading_progress (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                book_id INTEGER NOT NULL UNIQUE,
                current_location TEXT NOT NULL,
                progress_percent REAL DEFAULT 0,
                current_page INTEGER,
                total_pages INTEGER,
                cfi_location TEXT,
                last_read TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE annotations (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                book_id INTEGER NOT NULL,
                type TEXT NOT NULL,
                location TEXT NOT NULL,
                cfi_range TEXT,
                selected_text TEXT,
                note_content TEXT,
                color TEXT DEFAULT '#FFEB3B',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE reading_sessions (
                id TEXT PRIMARY KEY,
                book_id INTEGER NOT NULL,
                started_at TEXT NOT NULL,
                ended_at TEXT,
                duration_seconds INTEGER NOT NULL DEFAULT 0,
                pages_start INTEGER,
                pages_end INTEGER,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                type TEXT NOT NULL
            );
            "#,
        )
        .unwrap();
        conn
    }

    #[test]
    fn test_sync_extract_and_apply() {
        let mut host_conn = setup_test_db();
        let client_conn = setup_test_db();

        // Host has Book A
        host_conn.execute(
            "INSERT INTO books (id, uuid, title, reading_status) VALUES (1, 'uuid-book-1', 'Steins Gate', 'reading')",
            [],
        ).unwrap();
        host_conn.execute(
            "INSERT INTO reading_progress (book_id, current_location, progress_percent, current_page, total_pages, cfi_location, last_read)
             VALUES (1, 'chap_1', 10.0, 15, 150, 'epubcfi(/6/2)', '2026-11-01T10:00:00Z')",
            [],
        ).unwrap();

        // Client has same Book A with DIFFERENT local id (e.g. 5) but same UUID, and a newer reading progress!
        client_conn.execute(
            "INSERT INTO books (id, uuid, title, reading_status) VALUES (5, 'uuid-book-1', 'Steins Gate', 'reading')",
            [],
        ).unwrap();
        client_conn.execute(
            "INSERT INTO reading_progress (book_id, current_location, progress_percent, current_page, total_pages, cfi_location, last_read)
             VALUES (5, 'chap_3', 35.0, 52, 150, 'epubcfi(/6/6)', '2026-11-02T15:30:00Z')",
            [],
        ).unwrap();
        client_conn
            .execute(
                "INSERT INTO reading_sessions (id, book_id, started_at, ended_at, duration_seconds)
             VALUES ('sess-uuid-1', 5, '2026-11-02T15:00:00Z', '2026-11-02T15:30:00Z', 1800)",
                [],
            )
            .unwrap();

        // Extract client delta
        let client_payload = extract_local_sync_data(&client_conn, None).unwrap();
        assert_eq!(client_payload.books.len(), 1);
        assert_eq!(client_payload.sessions.len(), 1);

        // Apply client delta to host
        let (updated_books, updated_sessions) =
            apply_incoming_sync_data(&mut host_conn, &client_payload).unwrap();
        assert_eq!(updated_books, 1);
        assert_eq!(updated_sessions, 1);

        // Verify host now has client's newer location and progress
        let (loc, pct, last_read): (String, f64, String) = host_conn.query_row(
            "SELECT current_location, progress_percent, last_read FROM reading_progress WHERE book_id = 1",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        ).unwrap();

        assert_eq!(loc, "chap_3");
        assert_eq!(pct, 35.0);
        assert_eq!(last_read, "2026-11-02T15:30:00Z");

        // Verify session was added to host mapped to host's local book_id (1)
        let sess_book_id: i64 = host_conn
            .query_row(
                "SELECT book_id FROM reading_sessions WHERE id = 'sess-uuid-1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(sess_book_id, 1);
        assert_eq!(
            apply_incoming_sync_data(&mut host_conn, &client_payload).unwrap(),
            (0, 0)
        );
        use crate::services::sync_history::{list, restore};
        assert_eq!(list(&host_conn).unwrap().len(), 1);
        restore(&mut host_conn, 1).unwrap();
        assert_eq!(list(&host_conn).unwrap().len(), 2);
        assert_eq!(
            extract_local_sync_data(&host_conn, None).unwrap().books[0]
                .progress
                .as_ref()
                .unwrap()
                .current_location,
            "chap_1"
        );
        restore(&mut host_conn, 2).unwrap();
        assert_eq!(
            extract_local_sync_data(&host_conn, None).unwrap().books[0]
                .progress
                .as_ref()
                .unwrap()
                .current_location,
            "chap_3"
        );
    }

    #[test]
    fn equal_time_edits_converge_in_either_direction() {
        let mut a = setup_test_db();
        let mut b = setup_test_db();
        for (db, pct, note) in [(&a, 20, "second"), (&b, 40, "first")] {
            db.execute(
                "INSERT INTO books(id,uuid,title) VALUES(1,'same','Book')",
                [],
            )
            .unwrap();
            db.execute("INSERT INTO reading_progress(book_id,current_location,progress_percent,last_read) VALUES(1,'ch2',?,'2026-05-01 12:00:00')",[pct]).unwrap();
            db.execute("INSERT INTO annotations(book_id,type,location,note_content,updated_at) VALUES(1,'note','ch2',?,'2026-05-01T12:00:00Z')",[note]).unwrap();
        }
        let left = extract_local_sync_data(&a, None).unwrap();
        let right = extract_local_sync_data(&b, None).unwrap();
        apply_incoming_sync_data(&mut a, &right).unwrap();
        apply_incoming_sync_data(&mut b, &left).unwrap();
        for db in [&a, &b] {
            let book = extract_local_sync_data(db, None).unwrap().books.remove(0);
            assert_eq!(book.progress.unwrap().progress_percent, 40.);
            assert_eq!(book.bookmarks[0].note_content.as_deref(), Some("second"));
            assert_eq!(crate::services::sync_history::list(db).unwrap().len(), 1);
        }
    }

    #[test]
    fn ambiguous_titles_and_conflicting_hashes_do_not_match() {
        let conn = setup_test_db();
        conn.execute(
            "INSERT INTO books(id,uuid,title,file_hash) VALUES(1,'a','Re Zero','one')",
            [],
        )
        .unwrap();
        assert_eq!(
            find_local_book_id(&conn, "x", "Re Zero", None, Some("two")),
            None
        );
        conn.execute(
            "INSERT INTO books(id,uuid,title,file_hash) VALUES(2,'b','Re Zero','two')",
            [],
        )
        .unwrap();
        assert_eq!(find_local_book_id(&conn, "x", "Re Zero", None, None), None);
        assert_eq!(
            find_local_book_id(&conn, "x", "Re Zero", None, Some("two")),
            Some(2)
        );
    }

    #[test]
    fn test_extract_includes_books_without_progress_and_dedups_by_cfi_without_empty_location_collision(
    ) {
        let mut host = setup_test_db();
        let client = setup_test_db();

        host.execute(
            "INSERT INTO books (id, uuid, title, reading_status) VALUES (10, 'u-no-prog', 'Annotations Only', 'planning')",
            [],
        )
        .unwrap();

        client
            .execute(
                "INSERT INTO books (id, uuid, title, reading_status, modified_date) VALUES (20, 'u-no-prog', 'Annotations Only', 'reading', '2026-11-02T12:00:00Z')",
                [],
            )
            .unwrap();
        // Two distinct highlights that both have empty `location = ''` and distinct `cfi_range`s.
        client
            .execute(
                "INSERT INTO annotations (book_id, type, location, cfi_range, selected_text, updated_at)
                 VALUES (20, 'highlight', '', 'epubcfi(/6/2)', 'First', '2026-11-02T12:01:00Z')",
                [],
            )
            .unwrap();
        client
            .execute(
                "INSERT INTO annotations (book_id, type, location, cfi_range, selected_text, updated_at)
                 VALUES (20, 'highlight', '', 'epubcfi(/6/4)', 'Second', '2026-11-02T12:02:00Z')",
                [],
            )
            .unwrap();

        let payload = extract_local_sync_data(&client, Some("2026-11-02 10:00:00")).unwrap();
        assert_eq!(payload.books.len(), 1);
        assert!(payload.books[0].progress.is_none());
        assert_eq!(payload.books[0].bookmarks.len(), 2);

        let (updated, _) = apply_incoming_sync_data(&mut host, &payload).unwrap();
        assert_eq!(updated, 1);

        let status: String = host
            .query_row("SELECT reading_status FROM books WHERE id = 10", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(status, "reading");

        let ann_count: i64 = host
            .query_row(
                "SELECT COUNT(*) FROM annotations WHERE book_id = 10",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let mut change = payload.clone();
        change.books[0].bookmarks[0].note_content = Some("New note".into());
        change.books[0].bookmarks[0].updated_at = "2026-11-03T12:02:00Z".into();
        assert_eq!(
            apply_incoming_sync_data(&mut host, &change).unwrap(),
            (1, 0)
        );
        assert_eq!(
            apply_incoming_sync_data(&mut host, &change).unwrap(),
            (0, 0)
        );
        crate::services::sync_history::restore(&mut host, 1).unwrap();
        assert!(extract_local_sync_data(&host, None).unwrap().books[0]
            .bookmarks
            .iter()
            .all(|a| a.note_content.is_none()));
        assert_eq!(
            ann_count, 2,
            "two highlights with empty location must not overwrite each other"
        );
    }

    #[test]
    fn test_delta_build_and_push_remaps_book_ids_and_skips_unmatched() {
        let dir = tempfile::tempdir().unwrap();
        let peer_db = Database::new(dir.path().join("peer.db")).unwrap();
        let local_db = Database::new(dir.path().join("local.db")).unwrap();

        {
            let pconn = peer_db.get_connection().unwrap();
            pconn
                .execute(
                    "INSERT INTO books (id, uuid, title, file_path, file_format, modified_date)
                     VALUES (99, 'shared-uuid', 'Shared Book', '/peer/book.epub', 'epub', '2026-11-05T10:00:00Z')",
                    [],
                )
                .unwrap();
            pconn
                .execute(
                    "INSERT INTO books (id, uuid, title, file_path, file_format, modified_date)
                     VALUES (100, 'unmatched-uuid', 'Peer Only Book', '/peer/only.epub', 'epub', '2026-11-05T10:00:00Z')",
                    [],
                )
                .unwrap();
            pconn
                .execute(
                    "INSERT INTO reading_progress (book_id, current_location, progress_percent, last_read)
                     VALUES (99, 'ch5', 50.0, '2026-11-05T10:00:00Z')",
                    [],
                )
                .unwrap();
            pconn
                .execute(
                    "INSERT INTO reading_progress (book_id, current_location, progress_percent, last_read)
                     VALUES (100, 'ch1', 10.0, '2026-11-05T10:00:00Z')",
                    [],
                )
                .unwrap();
            pconn
                .execute(
                    "INSERT INTO annotations (book_id, type, location, cfi_range, note_content, updated_at)
                     VALUES (99, 'note', 'ch5', 'epubcfi(/6/10)', 'Great part', '2026-11-05T10:05:00Z')",
                    [],
                )
                .unwrap();
        }
        {
            let lconn = local_db.get_connection().unwrap();
            lconn
                .execute(
                    "INSERT INTO books (id, uuid, title, file_path, file_format)
                     VALUES (7, 'shared-uuid', 'Shared Book', '/local/book.epub', 'epub')",
                    [],
                )
                .unwrap();
        }

        let pconn = peer_db.get_connection().unwrap();
        let delta = build_sync_delta(&pconn, "2026-11-01T00:00:00Z").unwrap();
        assert_eq!(delta.books.len(), 2);
        assert_eq!(delta.progress.len(), 2);
        assert_eq!(delta.annotations.len(), 1);

        let mut lconn = local_db.get_connection().unwrap();
        let (applied_prog, applied_ann) = apply_sync_delta(&mut lconn, &delta).unwrap();
        assert_eq!(applied_prog, 1);
        assert_eq!(applied_ann, 1);

        // Matched progress landed on local book_id=7, unmatched peer id=100 was skipped.
        let prog_count: i64 = lconn
            .query_row("SELECT COUNT(*) FROM reading_progress", [], |r| r.get(0))
            .unwrap();
        assert_eq!(prog_count, 1);
        let loc: String = lconn
            .query_row(
                "SELECT current_location FROM reading_progress WHERE book_id = 7",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(loc, "ch5");

        let note: String = lconn
            .query_row(
                "SELECT note_content FROM annotations WHERE book_id = 7",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(note, "Great part");
    }

    #[tokio::test]
    async fn companion_round_trip_requires_host_token_and_syncs_progress() {
        let dir = tempfile::tempdir().unwrap();
        let desktop = Database::new(dir.path().join("desktop.db")).unwrap();
        let phone = Database::new(dir.path().join("phone.db")).unwrap();
        for (db, uuid) in [(&desktop, "desktop-id"), (&phone, "phone-id")] {
            let conn = db.get_connection().unwrap();
            conn.execute(
                "INSERT INTO books (uuid, title, file_path, file_format, file_hash)
                VALUES (?1, 'Sample', 'sample.epub', 'epub', 'same-file')",
                [uuid],
            )
            .unwrap();
        }
        let mut server = SyncService::new(desktop.clone(), Some(0));
        server.start_server().await.unwrap();
        server.remember_server(false).unwrap();
        assert!(!SyncService::new(desktop.clone(), None)
            .auto_start()
            .unwrap());
        let endpoint = format!("http://127.0.0.1:{}/sync/p2p", server.port);
        let client = reqwest::Client::builder()
            .no_proxy()
            .timeout(std::time::Duration::from_secs(5))
            .build()
            .unwrap();
        let payload = {
            let conn = phone.get_connection().unwrap();
            conn.execute(
                "INSERT INTO reading_progress (book_id, current_location, progress_percent)
                SELECT id, 'chapter_3', 42 FROM books",
                [],
            )
            .unwrap();
            extract_local_sync_data(&conn, None).unwrap()
        };
        let denied = client
            .post(&endpoint)
            .bearer_auth("wrong-token")
            .json(&payload)
            .send()
            .await
            .unwrap();
        assert_eq!(denied.status().as_u16(), 401);
        let response = client
            .post(&endpoint)
            .bearer_auth(server.get_pairing_token().unwrap())
            .json(&payload)
            .send()
            .await
            .unwrap()
            .error_for_status()
            .unwrap()
            .json::<PeerSyncResponse>()
            .await
            .unwrap();
        assert_eq!(response.synced_books, 1);
        assert_eq!(response.host_data.books[0].book_uuid, "desktop-id");
        assert_eq!(
            response.host_data.books[0]
                .progress
                .as_ref()
                .unwrap()
                .current_location,
            "chapter_3"
        );
        let base = format!("http://127.0.0.1:{}/sync/v2", server.port);
        let exchange = super::super::peer_transport::exchange;
        let token = server.get_pairing_token().unwrap();
        let reply = exchange(&client, &base, &token, &payload).await.unwrap();
        assert_eq!(reply.synced_books, 0);
        server.rotate_pairing_token().unwrap();
        assert!(exchange(&client, &base, &token, &payload).await.is_err());
        server.stop_server().await.unwrap();
    }

    #[tokio::test]
    async fn test_sync_start_server_reports_bind_errors_and_is_running() {
        let dir = tempfile::tempdir().unwrap();
        let db1 = Database::new(dir.path().join("s1.db")).unwrap();
        let db2 = Database::new(dir.path().join("s2.db")).unwrap();

        let mut s1 = SyncService::new(db1, Some(0));
        s1.start_server().await.unwrap();
        assert!(s1.is_running());

        let mut s2 = SyncService::new(db2, Some(s1.port));
        let err = s2.start_server().await.unwrap_err();
        assert!(!s2.is_running(), "failed bind must not mark server running");
        let _ = err;

        s1.stop_server().await.unwrap();
        assert!(!s1.is_running());
    }
}
