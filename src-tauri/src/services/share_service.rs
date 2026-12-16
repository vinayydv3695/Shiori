use anyhow::{anyhow, Result};
use argon2::password_hash::{rand_core::OsRng, SaltString};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier};
use axum::{
    extract::{Path, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use chrono::{DateTime, Duration, Utc};
use log::info;
use qrcode::render::svg;
use qrcode::QrCode;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
use std::path::PathBuf;
use tokio::task::JoinHandle;
use tower_http::services::ServeFile;
use tower_http::trace::TraceLayer;

use crate::db::Database;

// Helper functions for DateTime conversion
fn parse_datetime_str(s: &str) -> Option<DateTime<Utc>> {
    if let Ok(dt) = DateTime::parse_from_rfc3339(s) {
        return Some(dt.with_timezone(&Utc));
    }
    if let Ok(naive) = chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S%.f") {
        return Some(DateTime::from_naive_utc_and_offset(naive, Utc));
    }
    if let Ok(naive) = chrono::NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S") {
        return Some(DateTime::from_naive_utc_and_offset(naive, Utc));
    }
    None
}

fn parse_datetime(s: Option<String>) -> Option<DateTime<Utc>> {
    s.and_then(|s| parse_datetime_str(&s))
}

fn parse_datetime_required(s: String) -> rusqlite::Result<DateTime<Utc>> {
    parse_datetime_str(&s).ok_or(rusqlite::Error::InvalidQuery)
}

/// Share metadata
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Share {
    pub id: i64,
    pub book_id: i64,
    pub token: String,
    pub format: String,
    pub password_hash: Option<String>,
    pub expires_at: DateTime<Utc>,
    pub max_accesses: Option<i32>,
    pub access_count: i32,
    pub revoked_at: Option<DateTime<Utc>>,
    pub created_at: DateTime<Utc>,
}

/// Share access log entry
#[allow(dead_code)]
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShareAccessLog {
    pub id: i64,
    pub share_id: i64,
    pub ip_address: String,
    pub user_agent: Option<String>,
    pub accessed_at: DateTime<Utc>,
}

/// Options for creating a share
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShareOptions {
    pub password: Option<String>,
    pub expires_in_hours: Option<i64>,
    pub max_accesses: Option<i32>,
}

impl Default for ShareOptions {
    fn default() -> Self {
        Self {
            password: None,
            expires_in_hours: Some(24), // 24 hours default
            max_accesses: None,
        }
    }
}

/// Book share URL response
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShareResponse {
    pub token: String,
    pub url: String,
    pub qr_code_svg: String,
    pub expires_at: DateTime<Utc>,
}

/// Application state for Axum
#[derive(Clone)]
struct AppState {
    db: Database,
    storage_path: PathBuf,
}

/// Book sharing service
pub struct ShareService {
    db: Database,
    storage_path: PathBuf,
    server_handle: Option<JoinHandle<Result<()>>>,
    port: u16,
}

impl ShareService {
    /// Create a new share service
    pub fn new(db: Database, storage_path: PathBuf, port: Option<u16>) -> Self {
        Self {
            db,
            storage_path,
            server_handle: None,
            port: port.unwrap_or(8080),
        }
    }

    /// Create a share for a book
    pub fn create_share(&self, book_id: i64, options: ShareOptions) -> Result<Share> {
        // Verify book exists and get format
        let conn = self.db.get_connection().map_err(|e| anyhow!("{}", e))?;
        let format: String = conn
            .query_row(
                "SELECT file_format FROM books WHERE id = ?1",
                params![book_id],
                |row| row.get(0),
            )
            .map_err(|_| anyhow::anyhow!("Book not found"))?;

        // Generate cryptographically secure random token (32 characters, URL-safe)
        use rand::Rng;
        let token: String = rand::rngs::OsRng
            .sample_iter(&rand::distributions::Alphanumeric)
            .take(32)
            .map(char::from)
            .collect();

        // Hash password if provided
        let password_hash = if let Some(password) = options.password {
            let salt = SaltString::generate(&mut OsRng);
            let argon2 = Argon2::default();
            let hash = argon2
                .hash_password(password.as_bytes(), &salt)
                .map_err(|e| anyhow!("Failed to hash password: {}", e))?
                .to_string();
            Some(hash)
        } else {
            None
        };

        // Calculate expiration
        let expires_at = Utc::now() + Duration::hours(options.expires_in_hours.unwrap_or(24));

        // Insert into database
        conn.execute(
            "INSERT INTO shares (book_id, token, format, password_hash, expires_at, max_accesses, revoked_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL)",
            params![
                book_id,
                token,
                format,
                password_hash,
                expires_at.to_rfc3339(),
                options.max_accesses
            ]
        )?;

        let share_id = conn.last_insert_rowid();

        Ok(Share {
            id: share_id,
            book_id,
            token: token.clone(),
            format,
            password_hash,
            expires_at,
            max_accesses: options.max_accesses,
            access_count: 0,
            revoked_at: None,
            created_at: Utc::now(),
        })
    }

    /// Get share by token
    pub fn get_share(&self, token: &str) -> Result<Option<Share>> {
        let conn = self.db.get_connection().map_err(|e| anyhow!("{}", e))?;
        let mut stmt = conn.prepare(
            "SELECT id, book_id, token, format, password_hash, expires_at, max_accesses, access_count, revoked_at, created_at
             FROM shares WHERE token = ?1"
        )?;

        let share = stmt
            .query_row(params![token], |row| {
                Ok(Share {
                    id: row.get(0)?,
                    book_id: row.get(1)?,
                    token: row.get(2)?,
                    format: row.get(3)?,
                    password_hash: row.get(4)?,
                    expires_at: parse_datetime(row.get(5)?)
                        .ok_or_else(|| rusqlite::Error::InvalidQuery)?,
                    max_accesses: row.get(6)?,
                    access_count: row.get(7)?,
                    revoked_at: parse_datetime(row.get(8)?),
                    created_at: parse_datetime_required(row.get(9)?)?,
                })
            })
            .optional()?;

        Ok(share)
    }

    /// Verify share password
    #[allow(dead_code)]
    pub fn verify_password(&self, token: &str, password: &str) -> Result<bool> {
        let share = self
            .get_share(token)?
            .ok_or_else(|| anyhow::anyhow!("Share not found"))?;

        if let Some(hash) = share.password_hash {
            let parsed_hash =
                PasswordHash::new(&hash).map_err(|e| anyhow!("Invalid password hash: {}", e))?;
            let argon2 = Argon2::default();
            Ok(argon2
                .verify_password(password.as_bytes(), &parsed_hash)
                .is_ok())
        } else {
            Ok(true) // No password required
        }
    }

    /// Check if share is valid (not expired, not over download limit, active)
    pub fn is_share_valid(&self, token: &str) -> Result<bool> {
        let share = match self.get_share(token)? {
            Some(s) => s,
            None => return Ok(false),
        };

        // Check revoked
        if share.revoked_at.is_some() {
            return Ok(false);
        }

        // Check expiration
        if share.expires_at < Utc::now() {
            return Ok(false);
        }

        // Check access limit
        if let Some(max) = share.max_accesses {
            if share.access_count >= max {
                return Ok(false);
            }
        }

        Ok(true)
    }

    /// Increment download count
    #[allow(dead_code)]
    pub fn increment_download_count(&self, token: &str) -> Result<()> {
        let conn = self.db.get_connection().map_err(|e| anyhow!("{}", e))?;
        conn.execute(
            "UPDATE shares SET access_count = access_count + 1 WHERE token = ?1",
            params![token],
        )?;
        Ok(())
    }

    /// Log share access
    #[allow(dead_code)]
    pub fn log_access(
        &self,
        share_id: i64,
        ip_address: &str,
        user_agent: Option<&str>,
    ) -> Result<()> {
        let conn = self.db.get_connection().map_err(|e| anyhow!("{}", e))?;
        conn.execute(
            "INSERT INTO share_access_log (share_token, ip_address, user_agent)
             VALUES ((SELECT token FROM shares WHERE id = ?1), ?2, ?3)",
            params![share_id, ip_address, user_agent],
        )?;
        Ok(())
    }

    /// Revoke a share
    pub fn revoke_share(&self, token: &str) -> Result<()> {
        let conn = self.db.get_connection().map_err(|e| anyhow!("{}", e))?;
        let now = Utc::now();
        conn.execute(
            "UPDATE shares SET revoked_at = ?1 WHERE token = ?2",
            params![now.to_rfc3339(), token],
        )?;
        Ok(())
    }

    /// List all shares for a book
    pub fn list_shares(&self, book_id: Option<i64>) -> Result<Vec<Share>> {
        let conn = self.db.get_connection().map_err(|e| anyhow!("{}", e))?;

        let (query, params_vec): (String, Vec<Box<dyn rusqlite::ToSql>>) = if let Some(bid) =
            book_id
        {
            (
                "SELECT id, book_id, token, format, password_hash, expires_at, max_accesses, access_count, revoked_at, created_at
                 FROM shares WHERE book_id = ?1 ORDER BY created_at DESC".to_string(),
                vec![Box::new(bid)]
            )
        } else {
            (
                "SELECT id, book_id, token, format, password_hash, expires_at, max_accesses, access_count, revoked_at, created_at
                 FROM shares ORDER BY created_at DESC".to_string(),
                vec![]
            )
        };

        let mut stmt = conn.prepare(&query)?;
        let shares = stmt
            .query_map(
                params_vec
                    .iter()
                    .map(|p| p.as_ref())
                    .collect::<Vec<_>>()
                    .as_slice(),
                |row| {
                    Ok(Share {
                        id: row.get(0)?,
                        book_id: row.get(1)?,
                        token: row.get(2)?,
                        format: row.get(3)?,
                        password_hash: row.get(4)?,
                        expires_at: parse_datetime(row.get(5)?)
                            .ok_or_else(|| rusqlite::Error::InvalidQuery)?,
                        max_accesses: row.get(6)?,
                        access_count: row.get(7)?,
                        revoked_at: parse_datetime(row.get(8)?),
                        created_at: parse_datetime_required(row.get(9)?)?,
                    })
                },
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;

        Ok(shares)
    }

    /// Clean up expired shares
    pub fn cleanup_expired_shares(&self) -> Result<usize> {
        let conn = self.db.get_connection().map_err(|e| anyhow!("{}", e))?;
        let now = Utc::now();

        let count = conn.execute(
            "UPDATE shares SET revoked_at = ?1 WHERE expires_at < ?1 AND revoked_at IS NULL",
            params![now.to_rfc3339()],
        )?;

        Ok(count)
    }

    /// Generate share URL and QR code
    pub fn generate_share_url(&self, token: &str) -> Result<ShareResponse> {
        let share = self
            .get_share(token)?
            .ok_or_else(|| anyhow::anyhow!("Share not found"))?;

        let host = detect_local_ip();
        let url = format!("http://{}:{}/share/{}", host, self.port, token);

        // Generate QR code
        let qr = QrCode::new(&url)?;
        let qr_svg = qr.render::<svg::Color>().min_dimensions(200, 200).build();

        Ok(ShareResponse {
            token: token.to_string(),
            url,
            qr_code_svg: qr_svg,
            expires_at: share.expires_at,
        })
    }

    /// Start the HTTP server
    pub async fn start_server(&mut self) -> Result<()> {
        if self.is_running() {
            log::warn!("Share server already running");
            return Ok(());
        }
        self.server_handle = None;

        let state = AppState {
            db: self.db.clone(),
            storage_path: self.storage_path.clone(),
        };

        let app = build_share_router(state);

        let addr = SocketAddr::from(([0, 0, 0, 0], self.port));
        info!("Share server starting on {}", addr);

        let listener = tokio::net::TcpListener::bind(addr).await?;
        let bound_addr = listener.local_addr()?;
        self.port = bound_addr.port();

        let handle = tokio::spawn(async move {
            axum::serve(listener, app).await?;
            Ok::<(), anyhow::Error>(())
        });

        self.server_handle = Some(handle);
        info!("Share server started successfully on {}", bound_addr);

        Ok(())
    }

    /// Stop the HTTP server
    pub async fn stop_server(&mut self) -> Result<()> {
        if let Some(handle) = self.server_handle.take() {
            handle.abort();
            info!("Share server stopped");
        }
        Ok(())
    }

    /// Check if server is running
    pub fn is_running(&self) -> bool {
        self.server_handle
            .as_ref()
            .is_some_and(|h| !h.is_finished())
    }
}

fn detect_local_ip() -> String {
    if let Ok(socket) = std::net::UdpSocket::bind("0.0.0.0:0") {
        if socket.connect("8.8.8.8:80").is_ok() {
            if let Ok(addr) = socket.local_addr() {
                let ip = addr.ip();
                if !ip.is_unspecified() {
                    return ip.to_string();
                }
            }
        }
    }
    "localhost".to_string()
}

fn build_share_router(state: AppState) -> Router {
    Router::new()
        .route("/share/:token", get(handle_share_download))
        .route("/health", get(|| async { "OK" }))
        // Redact query string (e.g. ?password=...) from HTTP trace spans by logging path only.
        .layer(
            TraceLayer::new_for_http().make_span_with(|request: &axum::http::Request<_>| {
                tracing::info_span!(
                    "share_http_request",
                    method = %request.method(),
                    path = %request.uri().path(),
                )
            }),
        )
        .with_state(state)
}

fn format_content_disposition(file_name: &str) -> String {
    let sanitized: String = file_name
        .chars()
        .map(|c| {
            if c.is_control() || c == '"' || c == '\\' || c == '/' {
                '_'
            } else {
                c
            }
        })
        .collect();
    let clean = sanitized.trim();
    let effective = if clean.is_empty() { "book" } else { clean };
    let ascii_fallback: String = effective
        .chars()
        .map(|c| if c.is_ascii() && c != ';' { c } else { '_' })
        .collect();
    let encoded = urlencoding::encode(effective);
    format!(
        "attachment; filename=\"{}\"; filename*=UTF-8''{}",
        ascii_fallback, encoded
    )
}

/// Query parameters for share download
#[derive(Deserialize)]
struct ShareQuery {
    password: Option<String>,
}

/// Handle share download request
async fn handle_share_download(
    State(state): State<AppState>,
    Path(token): Path<String>,
    Query(query): Query<ShareQuery>,
    request: axum::http::Request<axum::body::Body>,
) -> Result<Response, (StatusCode, String)> {
    let user_agent = request
        .headers()
        .get(axum::http::header::USER_AGENT)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let full_path: PathBuf = {
        // Borrow a connection from the pool only for metadata validation & logging,
        // then drop it before streaming the file asynchronously.
        let conn = state
            .db
            .get_connection()
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        let share = conn
            .query_row(
                "SELECT id, book_id, token, format, password_hash, expires_at, max_accesses, access_count, revoked_at, created_at
                 FROM shares WHERE token = ?1",
                params![token],
                |row| {
                    Ok(Share {
                        id: row.get(0)?,
                        book_id: row.get(1)?,
                        token: row.get(2)?,
                        format: row.get(3)?,
                        password_hash: row.get(4)?,
                        expires_at: parse_datetime(row.get(5)?)
                            .ok_or_else(|| rusqlite::Error::InvalidQuery)?,
                        max_accesses: row.get(6)?,
                        access_count: row.get(7)?,
                        revoked_at: parse_datetime(row.get(8)?),
                        created_at: parse_datetime_required(row.get(9)?)?,
                    })
                },
            )
            .map_err(|_| (StatusCode::NOT_FOUND, "Share not found".to_string()))?;

        if share.revoked_at.is_some() {
            return Err((StatusCode::GONE, "Share has been revoked".to_string()));
        }

        if share.expires_at < Utc::now() {
            return Err((StatusCode::GONE, "Share has expired".to_string()));
        }

        if let Some(max) = share.max_accesses {
            if share.access_count >= max {
                return Err((StatusCode::GONE, "Download limit reached".to_string()));
            }
        }

        if let Some(hash) = &share.password_hash {
            let password = query
                .password
                .ok_or((StatusCode::UNAUTHORIZED, "Password required".to_string()))?;

            let parsed_hash = PasswordHash::new(hash)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
            let argon2 = Argon2::default();

            if argon2
                .verify_password(password.as_bytes(), &parsed_hash)
                .is_err()
            {
                return Err((StatusCode::UNAUTHORIZED, "Invalid password".to_string()));
            }
        }

        let book_path: String = conn
            .query_row(
                "SELECT file_path FROM books WHERE id = ?1",
                params![share.book_id],
                |row| row.get(0),
            )
            .map_err(|_| (StatusCode::NOT_FOUND, "Book file not found".to_string()))?;

        if book_path.starts_with("content://") {
            return Err((
                StatusCode::BAD_REQUEST,
                "Cannot share Android content:// URI directly; import the book into local library storage first."
                    .to_string(),
            ));
        }

        let full_path = state.storage_path.join(&book_path);
        if !full_path.exists() || !full_path.is_file() {
            return Err((
                StatusCode::NOT_FOUND,
                "Book file not found on disk".to_string(),
            ));
        }

        conn.execute(
            "UPDATE shares SET access_count = access_count + 1 WHERE id = ?1",
            params![share.id],
        )
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;

        let _ = conn.execute(
            "INSERT INTO share_access_log (share_token, ip_address, user_agent) VALUES (?1, ?2, ?3)",
            params![share.token, "unknown", user_agent],
        );

        full_path
    };

    let fallback_name = "shared_book".to_string();
    let file_name = full_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&fallback_name)
        .to_string();
    let content_disposition = format_content_disposition(&file_name);

    let mut response = ServeFile::new(&full_path)
        .try_call(request)
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
        .into_response();

    if let Ok(header_val) = axum::http::header::HeaderValue::from_str(&content_disposition) {
        response
            .headers_mut()
            .insert(axum::http::header::CONTENT_DISPOSITION, header_val);
    }

    Ok(response)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_share_service_creation() {
        let temp_dir = std::env::temp_dir().join("shiori-test-share");
        std::fs::create_dir_all(&temp_dir).unwrap();

        let db_path = temp_dir.join("test.db");
        let db = Database::new(&db_path).unwrap();
        let service = ShareService::new(db, temp_dir, Some(8888));

        assert_eq!(service.port, 8888);
        assert!(!service.is_running());
    }

    #[test]
    fn test_share_options_default() {
        let options = ShareOptions::default();
        assert_eq!(options.expires_in_hours, Some(24));
        assert!(options.password.is_none());
        assert!(options.max_accesses.is_none());
    }

    #[test]
    fn test_share_token_entropy() {
        let temp_dir = std::env::temp_dir().join(format!(
            "shiori-test-share-entropy-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .subsec_nanos()
        ));
        std::fs::create_dir_all(&temp_dir).unwrap();

        let db_path = temp_dir.join("test-entropy.db");
        let db = Database::new(&db_path).unwrap();

        // Add a mock book to satisfy foreign key constraints
        {
            let conn = db.get_connection().unwrap();
            conn.execute(
                "INSERT INTO books (id, uuid, title, file_path, file_format) VALUES (1, 'test-uuid', 'Test Book', 'test.epub', 'epub')",
                [],
            ).unwrap();
        }

        let service = ShareService::new(db, temp_dir, Some(8888));

        // Generate two tokens and ensure they are 32 chars, alphanumeric, and not equal
        let share1 = service.create_share(1, ShareOptions::default()).unwrap();
        let share2 = service.create_share(1, ShareOptions::default()).unwrap();

        assert_eq!(share1.token.len(), 32);
        assert_eq!(share2.token.len(), 32);
        assert_ne!(share1.token, share2.token);

        // Verify alphanumeric (which proves OsRng + Alphanumeric logic works as intended)
        assert!(share1.token.chars().all(|c| c.is_ascii_alphanumeric()));
        assert!(share2.token.chars().all(|c| c.is_ascii_alphanumeric()));
    }

    #[tokio::test]
    async fn test_share_start_server_reports_bind_errors_and_is_running() {
        let dir = tempfile::tempdir().unwrap();
        let db1 = Database::new(dir.path().join("share1.db")).unwrap();
        let db2 = Database::new(dir.path().join("share2.db")).unwrap();

        let mut s1 = ShareService::new(db1, dir.path().to_path_buf(), Some(0));
        s1.start_server().await.unwrap();
        assert!(s1.is_running());

        let mut s2 = ShareService::new(db2, dir.path().to_path_buf(), Some(s1.port));
        assert!(s2.start_server().await.is_err());
        assert!(!s2.is_running(), "failed bind must not mark share server running");

        s1.stop_server().await.unwrap();
        assert!(!s1.is_running());
    }

    #[tokio::test]
    async fn test_share_download_supports_range_disposition_and_rejects_content_uri() {
        let dir = tempfile::tempdir().unwrap();
        let db = Database::new(dir.path().join("dl.db")).unwrap();
        let storage = dir.path().to_path_buf();
        let book_file = storage.join("novel.epub");
        std::fs::write(&book_file, b"0123456789ABCDEF").unwrap();

        {
            let conn = db.get_connection().unwrap();
            conn.execute(
                "INSERT INTO books (id, uuid, title, file_path, file_format)
                 VALUES (1, 'u1', 'Novel', 'novel.epub', 'epub')",
                [],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO books (id, uuid, title, file_path, file_format)
                 VALUES (2, 'u2', 'Android SAF', 'content://com.android/book/2', 'epub')",
                [],
            )
            .unwrap();
        }

        let mut service = ShareService::new(db, storage, Some(0));
        let share_local = service.create_share(1, ShareOptions::default()).unwrap();
        let share_saf = service.create_share(2, ShareOptions::default()).unwrap();
        service.start_server().await.unwrap();
        let port = service.port;

        let client = reqwest::Client::new();

        // 1. Range request returns 206 Partial Content and Content-Disposition attachment header.
        let resp = client
            .get(format!("http://127.0.0.1:{port}/share/{}", share_local.token))
            .header(reqwest::header::RANGE, "bytes=0-3")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        let disp = resp
            .headers()
            .get(reqwest::header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(disp.contains("attachment"));
        assert!(disp.contains("novel.epub"));
        let body = resp.bytes().await.unwrap();
        assert_eq!(&body[..], b"0123");

        // 2. content:// URI returns 400 BAD_REQUEST with helpful message.
        let resp_saf = client
            .get(format!("http://127.0.0.1:{port}/share/{}", share_saf.token))
            .send()
            .await
            .unwrap();
        assert_eq!(resp_saf.status(), reqwest::StatusCode::BAD_REQUEST);
        let msg = resp_saf.text().await.unwrap();
        assert!(msg.contains("content://"));

        service.stop_server().await.unwrap();
    }
}
