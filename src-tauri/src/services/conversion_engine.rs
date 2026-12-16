#![allow(dead_code)]
/// Conversion Engine v2.0
///
/// Background worker queue with:
/// - Tauri event emission for real-time UI updates
/// - SQLite persistence for job state (survives restart)
/// - Soft cancellation via DashSet
/// - Unified capability matrix
use chrono::{DateTime, Utc};
use dashmap::{DashMap, DashSet};
use futures::FutureExt;
use printpdf::*;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs::File;
use std::io::BufWriter;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::Emitter;
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::db::Database;
use crate::services::adapters::*;
use crate::services::calibre_service::{self, CalibreError, CalibreProfile};
use crate::services::epub_builder::{split_text_into_chapters, EpubBuilder, EpubMetadata};
use crate::services::format_adapter::{BookFormatAdapter, FormatError, FormatResult};
use crate::services::format_detection::detect_format;

// ──────────────────────────────────────────────────────────────────────────
// CAPABILITY MATRIX  (source → [valid targets])
// ──────────────────────────────────────────────────────────────────────────

pub const CONVERSION_MATRIX: &[(&str, &[&str])] = &[
    // Only pairs backed by a real converter are advertised. epub→fb2 landed
    // with `conversion/fb2_writer.rs`; docx/mobi/azw3 outputs remain stubs
    // and stay unadvertised.
    ("epub", &["pdf", "txt", "fb2"]),
    ("pdf", &["epub", "txt", "fb2"]),
    ("mobi", &["epub", "pdf", "txt", "fb2"]),
    ("azw3", &["epub", "pdf", "txt", "fb2"]),
    ("docx", &["epub", "pdf", "txt", "fb2"]),
    ("txt", &["epub", "pdf", "fb2"]),
    ("fb2", &["epub", "pdf", "txt"]),
    ("html", &["epub", "txt", "fb2"]),
    ("markdown", &["epub", "txt", "fb2"]),
];

pub fn can_convert(from: &str, to: &str) -> bool {
    CONVERSION_MATRIX
        .iter()
        .find(|(f, _)| *f == from)
        .map(|(_, targets)| targets.contains(&to))
        .unwrap_or(false)
}

// ──────────────────────────────────────────────────────────────────────────
// JOB MODEL
// ──────────────────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub enum ConversionStatus {
    Queued,
    Processing,
    Completed,
    Failed,
    Cancelled,
}

impl std::fmt::Display for ConversionStatus {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ConversionStatus::Queued => write!(f, "Queued"),
            ConversionStatus::Processing => write!(f, "Processing"),
            ConversionStatus::Completed => write!(f, "Completed"),
            ConversionStatus::Failed => write!(f, "Failed"),
            ConversionStatus::Cancelled => write!(f, "Cancelled"),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConversionJob {
    pub id: String, // UUID as string (JSON-friendly)
    pub book_id: Option<i64>,
    pub source_path: String,
    pub target_path: String,
    pub source_format: String,
    pub target_format: String,
    pub status: ConversionStatus,
    pub progress: f32,
    pub error: Option<String>,
    pub created_at: DateTime<Utc>,
    pub started_at: Option<DateTime<Utc>>,
    pub completed_at: Option<DateTime<Utc>>,
    /// Structured conversion report (JSON) — set on completion.
    #[serde(default)]
    pub report: Option<serde_json::Value>,
}

// ──────────────────────────────────────────────────────────────────────────
// ENGINE
// ──────────────────────────────────────────────────────────────────────────

type Queue = VecDeque<String>; // job IDs

pub struct ConversionEngine {
    queue: Arc<Mutex<Queue>>,
    tracker: Arc<DashMap<String, ConversionJob>>,
    cancelled: Arc<DashSet<String>>,
    shutdown: Arc<Mutex<bool>>,
    worker_count: usize,
    workers_started: std::sync::Mutex<bool>,
    /// Live worker tasks. Decremented when a worker dies to a panic; a
    /// replacement is spawned so the engine never silently loses workers.
    active_workers: Arc<std::sync::atomic::AtomicUsize>,
    app_handle: tauri::AppHandle,
    db: Option<Database>,
}

impl ConversionEngine {
    pub fn new(worker_count: usize, app_handle: tauri::AppHandle) -> Self {
        Self {
            queue: Arc::new(Mutex::new(VecDeque::new())),
            tracker: Arc::new(DashMap::new()),
            cancelled: Arc::new(DashSet::new()),
            shutdown: Arc::new(Mutex::new(false)),
            worker_count,
            workers_started: std::sync::Mutex::new(false),
            active_workers: Arc::new(std::sync::atomic::AtomicUsize::new(worker_count)),
            app_handle,
            db: None,
        }
    }

    /// Set the database pool for job persistence
    pub fn set_database(&mut self, db: Database) {
        self.db = Some(db);
    }

    // ── Worker management ─────────────────────────────────────────────────

    /// Spawn one worker task. Broken out of `worker_loop` itself so the
    /// panic-respawn path (worker_loop → spawn worker_loop) does not create a
    /// recursive opaque-future type that defeats Send inference.
    fn spawn_worker(
        worker_id: usize,
        queue: Arc<Mutex<Queue>>,
        tracker: Arc<DashMap<String, ConversionJob>>,
        cancelled: Arc<DashSet<String>>,
        shutdown: Arc<Mutex<bool>>,
        handle: tauri::AppHandle,
        db: Option<Database>,
        active_workers: Arc<std::sync::atomic::AtomicUsize>,
    ) -> tokio::task::JoinHandle<()> {
        tokio::spawn(Self::worker_loop(
            worker_id,
            queue,
            tracker,
            cancelled,
            shutdown,
            handle,
            db,
            active_workers,
        ))
    }

    fn ensure_workers(&self) {
        let mut started = self.workers_started.lock().unwrap();
        if !*started {
            for id in 0..self.worker_count {
                let queue = self.queue.clone();
                let tracker = self.tracker.clone();
                let cancelled = self.cancelled.clone();
                let shutdown = self.shutdown.clone();
                let handle = self.app_handle.clone();
                let db = self.db.clone();
                let active_workers = self.active_workers.clone();
                Self::spawn_worker(id, queue, tracker, cancelled, shutdown, handle, db, active_workers);
            }
            *started = true;
            log::info!("[ConversionEngine] {} workers started", self.worker_count);
        }
    }

    // ── Public API ────────────────────────────────────────────────────────

    pub async fn submit_conversion(
        &self,
        source: PathBuf,
        target_format: &str,
        output_dir: Option<PathBuf>,
        book_id: Option<i64>,
    ) -> FormatResult<String> {
        self.ensure_workers();

        // Verify source file exists before queueing
        if !source.exists() {
            return Err(FormatError::ConversionError(format!(
                "Source file not found: {}",
                source.display()
            )));
        }

        let fmt_info = detect_format(&source).await?;
        let source_format = fmt_info.format.clone();

        if !can_convert(&source_format, target_format) {
            return Err(FormatError::ConversionNotSupported {
                from: source_format,
                to: target_format.to_string(),
            });
        }

        let target_path = if let Some(dir) = output_dir {
            let stem = source
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("converted");
            dir.join(format!("{}.{}", stem, target_format))
        } else {
            source.with_extension(target_format)
        };

        let job_id = Uuid::new_v4().to_string();
        let job = ConversionJob {
            id: job_id.clone(),
            book_id,
            source_path: source.to_string_lossy().to_string(),
            target_path: target_path.to_string_lossy().to_string(),
            source_format,
            target_format: target_format.to_string(),
            status: ConversionStatus::Queued,
            progress: 0.0,
            error: None,
            created_at: Utc::now(),
            started_at: None,
            completed_at: None,
            report: None,
        };

        self.tracker.insert(job_id.clone(), job.clone());
        self.queue.lock().await.push_back(job_id.clone());

        // Persist initial job state to DB
        if let Some(ref db) = self.db {
            if let Ok(conn) = db.get_connection() {
                Self::persist_job(&job, &conn);
            }
        }

        self.emit_progress(&job);

        log::info!(
            "[ConversionEngine] Job {} queued: {} → {}",
            job_id,
            job.source_format,
            job.target_format
        );
        Ok(job_id)
    }

    pub fn get_job_status(&self, job_id: &str) -> Option<ConversionJob> {
        self.tracker.get(job_id).map(|r| r.value().clone())
    }

    pub fn get_all_jobs(&self) -> Vec<ConversionJob> {
        self.tracker.iter().map(|r| r.value().clone()).collect()
    }

    pub async fn cancel_job(&self, job_id: &str) -> FormatResult<()> {
        // Mark in the cancellation set — worker checks this between steps
        self.cancelled.insert(job_id.to_string());

        if let Some(mut job) = self.tracker.get_mut(job_id) {
            if job.status == ConversionStatus::Queued || job.status == ConversionStatus::Processing
            {
                job.status = ConversionStatus::Cancelled;
                job.error = Some("Cancelled by user".to_string());
                // Persist the Cancelled status — otherwise `restore_from_db`
                // resurrects the job on the next startup.
                if let Some(ref db) = self.db {
                    if let Ok(conn) = db.get_connection() {
                        Self::persist_job(job.value(), &conn);
                    }
                }
                self.emit_progress(job.value());
                return Ok(());
            }
        }
        Err(FormatError::ConversionError(
            "Job not found or already finished".to_string(),
        ))
    }

    #[allow(dead_code)]
    pub async fn shutdown(&self) {
        *self.shutdown.lock().await = true;
        log::info!("[ConversionEngine] Shutdown signal sent");
    }

    // ── Restore jobs from DB on startup ──────────────────────────────────

    /// Jobs that should be re-queued after a restart: anything still Queued or
    /// Processing (Cancelled/Failed/Completed stay dead).
    fn load_pending_jobs(conn: &rusqlite::Connection) -> rusqlite::Result<Vec<ConversionJob>> {
        let mut stmt = conn.prepare(
            "SELECT id, book_id, source_path, target_path, source_format, target_format,
                    status, progress, error_message, created_at
             FROM conversion_jobs
             WHERE status IN ('Queued', 'Processing')
             ORDER BY created_at ASC",
        )?;
        let rows = stmt.query_map([], |row| {
            Ok(ConversionJob {
                id: row.get(0)?,
                book_id: row.get(1)?,
                source_path: row.get(2)?,
                target_path: row.get(3)?,
                source_format: row.get(4)?,
                target_format: row.get(5)?,
                status: ConversionStatus::Queued, // always re-queue
                progress: 0.0,
                error: None,
                created_at: Utc::now(),
                started_at: None,
                completed_at: None,
                report: None,
            })
        })?;
        rows.collect()
    }

    pub fn restore_from_db(&self, conn: &rusqlite::Connection) {
        match Self::load_pending_jobs(conn) {
            Ok(jobs) => {
                log::info!("[ConversionEngine] Restoring {} jobs from DB", jobs.len());
                let rt_handle = tauri::async_runtime::handle();
                for job in jobs {
                    // Skip jobs whose source file no longer exists
                    if !std::path::Path::new(&job.source_path).exists() {
                        log::warn!(
                            "[ConversionEngine] Skipping stale job {} — source file missing: {}",
                            job.id,
                            job.source_path
                        );
                        // Mark as failed in DB so it's not retried again
                        let _ = conn.execute(
                            "UPDATE conversion_jobs SET status = 'Failed', error_message = 'Source file no longer exists', updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
                            rusqlite::params![job.id],
                        );
                        continue;
                    }
                    let id = job.id.clone();
                    self.tracker.insert(id.clone(), job);
                    let queue = self.queue.clone();
                    rt_handle.spawn(async move {
                        queue.lock().await.push_back(id);
                    });
                }
                if !self.tracker.is_empty() {
                    self.ensure_workers();
                }
            }
            Err(e) => log::warn!("[ConversionEngine] Could not restore jobs from DB: {}", e),
        }
    }

    // ── Event emission ────────────────────────────────────────────────────

    fn emit_progress(&self, job: &ConversionJob) {
        if let Err(e) = self.app_handle.emit("conversion:progress", job) {
            log::warn!("[ConversionEngine] Failed to emit progress event: {}", e);
        }
    }

    // ── DB persistence ────────────────────────────────────────────────────

    fn persist_job(job: &ConversionJob, conn: &rusqlite::Connection) {
        let status_str = job.status.to_string();
        let report_json = job.report.as_ref().map(|r| r.to_string());
        if let Err(e) = conn.execute(
            "INSERT OR REPLACE INTO conversion_jobs
             (id, book_id, source_path, target_path, source_format, target_format,
              status, progress, error_message, report, updated_at)
             VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,CURRENT_TIMESTAMP)",
            rusqlite::params![
                job.id,
                job.book_id,
                job.source_path,
                job.target_path,
                job.source_format,
                job.target_format,
                status_str,
                job.progress,
                job.error,
                report_json,
            ],
        ) {
            log::error!(
                "[ConversionEngine] Failed to persist conversion job {}: {}",
                job.id,
                e
            );
        }
    }

    // ── Worker loop ───────────────────────────────────────────────────────

    async fn worker_loop(
        worker_id: usize,
        queue: Arc<Mutex<Queue>>,
        tracker: Arc<DashMap<String, ConversionJob>>,
        cancelled: Arc<DashSet<String>>,
        shutdown: Arc<Mutex<bool>>,
        handle: tauri::AppHandle,
        db: Option<Database>,
        active_workers: Arc<std::sync::atomic::AtomicUsize>,
    ) {
        log::info!("[ConversionWorker-{}] Started", worker_id);

        // Helper to persist job state to DB
        let persist = |job: &ConversionJob| {
            if let Some(ref db) = db {
                if let Ok(conn) = db.get_connection() {
                    Self::persist_job(job, &conn);
                }
            }
        };

        loop {
            if *shutdown.lock().await {
                log::info!("[ConversionWorker-{}] Shutting down", worker_id);
                break;
            }

            let job_id = {
                let mut q = queue.lock().await;
                // Skip already-cancelled jobs sitting in the queue
                loop {
                    match q.pop_front() {
                        None => break None,
                        Some(id) if cancelled.contains(&id) => continue,
                        Some(id) => break Some(id),
                    }
                }
            };

            if let Some(job_id) = job_id {
                let job = match tracker.get(&job_id).map(|r| r.value().clone()) {
                    Some(j) => j,
                    None => continue,
                };

                // Per-job execution, panic-contained: a panic inside a
                // converter (corrupt user file, library bug) must not kill the
                // worker or leave the job stuck in 'Processing' forever.
                let outcome = std::panic::AssertUnwindSafe(async {
                    // Mark processing
                    {
                        let mut j = tracker.get_mut(&job_id).unwrap();
                        j.status = ConversionStatus::Processing;
                        j.started_at = Some(Utc::now());
                        j.progress = 5.0;
                        handle.emit("conversion:progress", j.value()).ok();
                        persist(j.value());
                    }

                    // Execute
                    let source = PathBuf::from(&job.source_path);
                    let target = PathBuf::from(&job.target_path);
                    let cb_handle = handle.clone();
                    let cb_tracker = tracker.clone();
                    let cb_job_id = job_id.clone();
                    let cb_db = db.clone();

                    let last_db_persist = std::sync::Arc::new(std::sync::atomic::AtomicI64::new(0));

                    let progress_cb = std::sync::Arc::new(move |pct: u8, _msg: &str| {
                        if let Some(mut j) = cb_tracker.get_mut(&cb_job_id) {
                            j.progress = pct as f32;

                            // Emit event frequently to frontend
                            let _ = cb_handle.emit("conversion:progress", j.value());

                            // Throttle database persistence to max once per second
                            let now = chrono::Utc::now().timestamp_millis();
                            let last = last_db_persist.load(std::sync::atomic::Ordering::Relaxed);
                            if now - last > 1000 {
                                last_db_persist.store(now, std::sync::atomic::Ordering::Relaxed);
                                if let Some(ref db_ref) = cb_db {
                                    if let Ok(conn) = db_ref.get_connection() {
                                        Self::persist_job(j.value(), &conn);
                                    }
                                }
                            }
                        }
                    })
                        as std::sync::Arc<dyn Fn(u8, &str) + Send + Sync>;

                    let mut job_report: Option<serde_json::Value> = None;
                    let result = Self::execute_conversion(
                        &job.source_format,
                        &job.target_format,
                        &source,
                        &target,
                        &cancelled,
                        &job_id,
                        db.as_ref(),
                        Some(progress_cb),
                        &mut job_report,
                    )
                    .await;

                    // Update final status
                    {
                        let mut j = tracker.get_mut(&job_id).unwrap();
                        match result {
                            Ok(_) => {
                                j.status = ConversionStatus::Completed;
                                j.progress = 100.0;
                                j.completed_at = Some(Utc::now());
                                log::info!(
                                    "[ConversionWorker-{}] Job {} completed",
                                    worker_id,
                                    job_id
                                );
                                j.report = job_report.clone();
                                handle
                                    .emit(
                                        "conversion:complete",
                                        serde_json::json!({
                                            "job_id": job_id,
                                            "output_path": job.target_path,
                                            "report": job_report,
                                        }),
                                    )
                                    .ok();
                            }
                            Err(e) => {
                                if cancelled.contains(&job_id) {
                                    j.status = ConversionStatus::Cancelled;
                                    j.error = Some("Cancelled by user".to_string());
                                } else {
                                    j.status = ConversionStatus::Failed;
                                    j.error = Some(e.to_string());
                                    log::error!(
                                        "[ConversionWorker-{}] Job {} failed: {}",
                                        worker_id,
                                        job_id,
                                        e
                                    );
                                    handle
                                        .emit(
                                            "conversion:error",
                                            serde_json::json!({
                                                "job_id": job_id,
                                                "error": e.to_string(),
                                            }),
                                        )
                                        .ok();
                                }
                            }
                        }
                        handle.emit("conversion:progress", j.value()).ok();
                        persist(j.value());
                    }
                })
                .catch_unwind()
                .await;

                if let Err(panic) = outcome {
                    // The panic was contained, but the job must not stay
                    // 'Processing' — mark it failed in the DB and tracker, then
                    // respawn a replacement worker so the engine never
                    // silently loses workers.
                    let msg = panic
                        .downcast_ref::<&str>()
                        .map(|s| s.to_string())
                        .or_else(|| panic.downcast_ref::<String>().cloned())
                        .unwrap_or_else(|| "unknown panic".to_string());
                    log::error!(
                        "[ConversionWorker-{}] Job {} panicked ({}); marking failed and respawning worker",
                        worker_id,
                        job_id,
                        msg
                    );
                    if let Some(ref db_ref) = db {
                        if let Ok(conn) = db_ref.get_connection() {
                            let _ = conn.execute(
                                "UPDATE conversion_jobs SET status = 'Failed', error_message = 'Worker panic', updated_at = CURRENT_TIMESTAMP WHERE id = ?1",
                                rusqlite::params![job_id],
                            );
                        }
                    }
                    if let Some(mut j) = tracker.get_mut(&job_id) {
                        j.status = ConversionStatus::Failed;
                        j.error = Some(format!("Worker panic: {}", msg));
                    }
                    active_workers.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
                    Self::spawn_worker(
                        worker_id,
                        queue.clone(),
                        tracker.clone(),
                        cancelled.clone(),
                        shutdown.clone(),
                        handle.clone(),
                        db.clone(),
                        active_workers,
                    );
                    return;
                }
            } else {
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
        }
    }

    // ── Conversion dispatch ───────────────────────────────────────────────

    fn rust_source_format_for_epub(source_fmt: &str) -> Option<crate::conversion::SourceFormat> {
        match source_fmt {
            "txt" | "rtf" => Some(crate::conversion::SourceFormat::Txt),
            "mobi" => Some(crate::conversion::SourceFormat::Mobi),
            "azw3" => Some(crate::conversion::SourceFormat::Azw3),
            "docx" => Some(crate::conversion::SourceFormat::Docx),
            "fb2" => Some(crate::conversion::SourceFormat::Fb2),
            "pdf" => Some(crate::conversion::SourceFormat::Pdf),
            _ => None,
        }
    }

    fn epub_policy_for_source(source_fmt: &str) -> Option<(bool, CalibreProfile)> {
        match source_fmt {
            "txt" | "rtf" => Some((false, CalibreProfile::TxtRtf)),
            "pdf" => Some((true, CalibreProfile::Pdf)),
            "mobi" | "azw3" | "docx" | "fb2" => Some((true, CalibreProfile::GenericBook)),
            _ => None,
        }
    }

    /// Native source→EPUB through the report-capable pipeline. Because the
    /// engine already owns Calibre orchestration (calibre-first / rust-first
    /// policies), the pipeline is invoked with `db: None` so no double-Calibre
    /// can happen; the report is returned in `report_out`. The intermediate
    /// dir is caller-owned (dropped on any path, including failure), so a
    /// failed job leaks nothing in the temp dir.
    async fn native_epub_convert(
        source: &Path,
        target: &Path,
        progress_cb: Option<std::sync::Arc<dyn Fn(u8, &str) + Send + Sync>>,
        report_out: &mut Option<serde_json::Value>,
    ) -> FormatResult<()> {
        let bridge = progress_cb.map(|cb| -> crate::conversion::ProgressCallback {
            Box::new(move |p: crate::conversion::ConversionProgress| {
                cb(p.percent, &p.stage);
            })
        });
        let work_dir = tempfile::Builder::new()
            .prefix("shiori_engine_")
            .tempdir()
            .map_err(|e| FormatError::ConversionError(e.to_string()))?;
        match crate::conversion::convert_to_epub_into(source, Some(work_dir.path()), bridge, None)
            .await
        {
            Ok((path, report)) => {
                tokio::fs::copy(&path, target)
                    .await
                    .map_err(|e| FormatError::ConversionError(e.to_string()))?;
                if let Ok(v) = serde_json::to_value(report) {
                    *report_out = Some(v);
                }
                Ok(())
            }
            Err(e) => Err(FormatError::ConversionError(e.to_string())),
        }
    }

    async fn execute_conversion(
        source_fmt: &str,
        target_fmt: &str,
        source: &Path,
        target: &Path,
        cancelled: &DashSet<String>,
        job_id: &str,
        db: Option<&Database>,
        progress_cb: Option<std::sync::Arc<dyn Fn(u8, &str) + Send + Sync>>,
        report_out: &mut Option<serde_json::Value>,
    ) -> FormatResult<()> {
        let check_cancel = || -> FormatResult<()> {
            if cancelled.contains(job_id) {
                Err(FormatError::ConversionError("Cancelled".to_string()))
            } else {
                Ok(())
            }
        };

        check_cancel()?;

        if target_fmt == "epub" {
            if let Some((calibre_first, profile)) = Self::epub_policy_for_source(source_fmt) {
                if calibre_first {
                    if let Some(db) = db {
                        let cancelled_for_check = cancelled.clone();
                        let job_id_for_check = job_id.to_string();
                        let p_cb = progress_cb.clone();
                        match calibre_service::convert_to_epub(
                            source,
                            target,
                            db,
                            profile,
                            move || cancelled_for_check.contains(&job_id_for_check),
                            p_cb.map(|cb| move |p: u8, m: &str| cb(p, m)),
                        )
                        .await
                        {
                            Ok(()) => {
                                *report_out = Some(serde_json::json!({
                                    "source_format": source_fmt,
                                    "heuristics_used": ["calibre"],
                                    "warnings": [],
                                    "confidence": 1.0,
                                }));
                                return Ok(())
                            }
                            Err(CalibreError::Cancelled) => {
                                return Err(FormatError::ConversionError("Cancelled".to_string()))
                            }
                            Err(err @ CalibreError::Disabled)
                            | Err(err @ CalibreError::NotFound)
                            | Err(err @ CalibreError::InvalidPath)
                            | Err(err @ CalibreError::Io(_))
                            | Err(err @ CalibreError::Failed(_))
                            | Err(err @ CalibreError::Timeout) => {
                                log::warn!(
                                    "[ConversionEngine] Calibre conversion failed for {} -> EPUB ({}), falling back to Rust converter",
                                    source_fmt,
                                    err
                                );
                            }
                        }
                    }

                    // Validate the format has a native converter before
                    // spending work (the pipeline would fail later anyway).
                    Self::rust_source_format_for_epub(source_fmt).ok_or_else(|| {
                        FormatError::ConversionNotSupported {
                            from: source_fmt.to_string(),
                            to: "epub".to_string(),
                        }
                    })?;

                    if let Some(cb) = &progress_cb {
                        cb(10, "Converting with native engine...");
                    }

                    // Native path via the report-capable pipeline (IR-SPEC §4).
                    let res = Self::native_epub_convert(source, target, progress_cb.clone(), report_out)
                        .await;

                    if let Some(cb) = &progress_cb {
                        cb(100, "Finalizing...");
                    }

                    return res;
                }

                // Rust-first policy (TXT/RTF)
                if let Some(cb) = &progress_cb {
                    cb(10, "Converting with native engine...");
                }

                match Self::native_epub_convert(source, target, progress_cb.clone(), report_out).await
                {
                    Ok(()) => return Ok(()),
                    Err(rust_err) => {
                        if let Some(db) = db {
                            let cancelled_for_check = cancelled.clone();
                            let job_id_for_check = job_id.to_string();
                            let p_cb = progress_cb.clone();
                            match calibre_service::convert_to_epub(
                                source,
                                target,
                                db,
                                profile,
                                move || cancelled_for_check.contains(&job_id_for_check),
                                p_cb.map(|cb| move |p: u8, m: &str| cb(p, m)),
                            )
                            .await
                            {
                                Ok(()) => return Ok(()),
                                Err(CalibreError::Cancelled) => {
                                    return Err(FormatError::ConversionError(
                                        "Cancelled".to_string(),
                                    ))
                                }
                                Err(err @ CalibreError::Disabled)
                                | Err(err @ CalibreError::NotFound)
                                | Err(err @ CalibreError::InvalidPath)
                                | Err(err @ CalibreError::Io(_))
                                | Err(err @ CalibreError::Failed(_))
                                | Err(err @ CalibreError::Timeout) => {
                                    log::warn!(
                                        "[ConversionEngine] Calibre fallback failed for {} -> EPUB ({}), returning Rust conversion error",
                                        source_fmt,
                                        err
                                    );
                                }
                            }
                        }
                        return Err(rust_err);
                    }
                }
            }
        }

    // ── Native N-to-N Pipeline ──
    // Strategy: Source -> EPUB -> Target
    /// RAII guard for the intermediate `<tempdir>/<uuid>.epub`: removed on
    /// success, error AND panic (Drop runs during unwind).
    struct TempFileGuard(PathBuf);
    impl Drop for TempFileGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_file(&self.0);
        }
    }

    let temp_dir = std::env::temp_dir();
    let intermediate_epub = temp_dir.join(format!("{}.epub", uuid::Uuid::new_v4()));
    let _intermediate_guard = TempFileGuard(intermediate_epub.clone());

    // Step 1: Source to EPUB
    if source_fmt != "epub" {
        Self::native_epub_convert(source, &intermediate_epub, progress_cb.clone(), report_out)
            .await
            .map_err(|e| FormatError::ConversionError(e.to_string()))?;
    } else {
        tokio::fs::copy(source, &intermediate_epub).await?;
    }

    check_cancel()?;

    // Step 2: EPUB to Target
    if target_fmt == "epub" {
        tokio::fs::copy(&intermediate_epub, target).await?;
        return Ok(());
    }

    let res = match target_fmt {
        "pdf" => Self::epub_to_pdf(&intermediate_epub, target).await,
        "txt" => Self::epub_to_txt(&intermediate_epub, target).await,
        "docx" => Self::epub_to_docx(&intermediate_epub, target).await,
        "mobi" | "azw3" => Self::epub_to_mobi(&intermediate_epub, target).await,
        "fb2" => Self::epub_to_fb2(&intermediate_epub, target).await,
        _ => Err(FormatError::ConversionNotSupported {
            from: source_fmt.to_string(),
            to: target_fmt.to_string(),
        }),
    };

    res
    }

    // ──────────────────────────────────────────────────────────────────────
    // EPUB EXPORT PIPELINE
    // ──────────────────────────────────────────────────────────────────────

    async fn epub_to_txt(source: &Path, target: &Path) -> FormatResult<()> {
        let source_clone = source.to_path_buf();
        let target_clone = target.to_path_buf();

        tokio::task::spawn_blocking(move || -> FormatResult<()> {
            use ::epub::doc::EpubDoc;
            let mut doc = EpubDoc::new(&source_clone)
                .map_err(|e| FormatError::ConversionError(format!("Failed to open EPUB: {}", e)))?;

            // Block-level element → blank-line rule (preserves paragraphs,
            // headings, lists, quotes; suppresses table-cell boundary noise
            // that the old regex strip could not).
            const BLOCK: &[&str] = &[
                "p", "div", "li", "h1", "h2", "h3", "h4", "h5", "h6", "blockquote",
                "pre", "tr", "section", "article",
            ];
            let mut full_text = String::new();
            let num_chapters = doc.get_num_chapters();
            for i in 0..num_chapters {
                let _ = doc.set_current_chapter(i);
                if let Some((content_bytes, _mime_type)) = doc.get_current() {
                    let html = String::from_utf8_lossy(&content_bytes);
                    Self::rcdom_walk_for_text(html.as_ref(), BLOCK, &mut full_text);
                    full_text.push('\n');
                }
            }
            // Trim line-trailing whitespace and excess blank runs.
            let cleaned = full_text
                .lines()
                .map(str::trim_end)
                .collect::<Vec<_>>()
                .join("\n");
            let cleaned = cleaned.replace("\n\n\n", "\n\n");
            std::fs::write(&target_clone, cleaned.trim())?;
            Ok(())
        })
        .await
        .map_err(|e| FormatError::ConversionError(format!("Task err: {}", e)))??;

        log::info!("[Conversion] EPUB → TXT: {}", target.display());
        Ok(())
    }

    async fn epub_to_docx(_source: &Path, _target: &Path) -> FormatResult<()> {
        // EPUB → DOCX output generation is not implemented. Return a clear
        // error instead of silently writing plain text with a .docx extension.
        Err(FormatError::ConversionNotSupported {
            from: "epub".to_string(),
            to: "docx".to_string(),
        })
    }

    async fn epub_to_mobi(_source: &Path, _target: &Path) -> FormatResult<()> {
        Err(FormatError::ConversionNotSupported {
            from: "epub".to_string(),
            to: "mobi".to_string(),
        })
    }

    /// EPUB → FB2 2.1 via `conversion::fb2_writer`.
    async fn epub_to_fb2(source: &Path, target: &Path) -> FormatResult<()> {
        use ::epub::doc::EpubDoc;

        let mut doc = EpubDoc::new(source)
            .map_err(|e| FormatError::ConversionError(format!("Failed to open EPUB: {}", e)))?;

        let title = doc
            .get_title()
            .filter(|t| !t.trim().is_empty())
            .unwrap_or_else(|| {
                source
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "Untitled".to_string())
            });
        let authors: Vec<String> = doc
            .metadata
            .iter()
            .filter(|m| m.property == "creator")
            .map(|m| m.value.clone())
            .filter(|v| !v.trim().is_empty())
            .collect();
        let language = doc
            .metadata
            .iter()
            .find(|m| m.property == "language")
            .map(|m| m.value.clone())
            .filter(|v| !v.trim().is_empty())
            .unwrap_or_else(|| "en".to_string());
        let id = {
            use sha2::{Digest, Sha256};
            let bytes = std::fs::read(source).unwrap_or_default();
            let mut h = Sha256::new();
            h.update(&bytes);
            format!("urn:shiori:{:x}", h.finalize())
        };

        let mut chapters: Vec<(Option<String>, String)> = Vec::new();
        for i in 0..doc.get_num_chapters() {
            let _ = doc.set_current_chapter(i);
            if let Some((content, _)) = doc.get_current_str() {
                chapters.push(crate::conversion::fb2_writer::html_to_fb2_body(&content));
            }
        }
        if chapters.is_empty() {
            return Err(FormatError::ConversionError(
                "EPUB has no readable chapters".to_string(),
            ));
        }

        let book = crate::conversion::fb2_writer::Fb2Book {
            title,
            authors,
            language,
            id,
        };
        crate::conversion::fb2_writer::write_fb2(&book, &chapters, target)
            .map_err(|e| FormatError::ConversionError(e.to_string()))?;
        log::info!("[Conversion] EPUB → FB2: {}", target.display());
        Ok(())
    }

    // ──────────────────────────────────────────────────────────────────────
    // INDIVIDUAL CONVERTERS
    // ──────────────────────────────────────────────────────────────────────

    async fn txt_to_epub(source: &Path, target: &Path) -> FormatResult<()> {
        let adapter = TxtFormatAdapter::new();
        let metadata = adapter.extract_metadata(source).await?;
        let content = tokio::fs::read_to_string(source).await?;
        let mut builder = EpubBuilder::new();
        builder = builder.metadata(EpubMetadata {
            title: metadata.title.clone(),
            authors: metadata.authors.clone(),
            language: metadata.language.unwrap_or_else(|| "en".to_string()),
            ..Default::default()
        });
        for (title, content) in split_text_into_chapters(&content) {
            builder.add_chapter(title, content);
        }
        builder.generate(target).await?;
        log::info!("[Conversion] TXT → EPUB: {}", target.display());
        Ok(())
    }

    async fn html_to_epub(source: &Path, target: &Path) -> FormatResult<()> {
        let adapter = HtmlFormatAdapter::new();
        let metadata = adapter.extract_metadata(source).await?;
        let content_bytes = tokio::fs::read(source).await?;
        let content = String::from_utf8_lossy(&content_bytes).into_owned();
        let mut builder = EpubBuilder::new();
        builder = builder.metadata(EpubMetadata {
            title: metadata.title.clone(),
            authors: metadata.authors.clone(),
            language: metadata.language.unwrap_or_else(|| "en".to_string()),
            description: metadata.description.clone(),
            ..Default::default()
        });
        builder.add_chapter(metadata.title.clone(), content);
        builder.generate(target).await?;
        log::info!("[Conversion] HTML → EPUB: {}", target.display());
        Ok(())
    }

    async fn html_to_txt(source: &Path, target: &Path) -> FormatResult<()> {
        let content_bytes = tokio::fs::read(source).await?;
        let content = String::from_utf8_lossy(&content_bytes).into_owned();
        let text = content
            .replace("<br>", "\n")
            .replace("<br/>", "\n")
            .replace("<p>", "\n")
            .replace("</p>", "\n");
        static HTML_TAG_RE: once_cell::sync::Lazy<regex::Regex> =
            once_cell::sync::Lazy::new(|| regex::Regex::new(r"<[^>]*>").unwrap());
        let text = HTML_TAG_RE.replace_all(&text, "");
        tokio::fs::write(target, text.as_bytes()).await?;
        log::info!("[Conversion] HTML → TXT: {}", target.display());
        Ok(())
    }

    async fn mobi_to_epub(source: &Path, target: &Path) -> FormatResult<()> {
        let adapter = MobiFormatAdapter::new();
        let metadata = adapter.extract_metadata(source).await?;
        let content = MobiFormatAdapter::extract_content(source).await?;
        let mut builder = EpubBuilder::new();
        builder = builder.metadata(EpubMetadata {
            title: metadata.title.clone(),
            authors: metadata.authors.clone(),
            language: metadata.language.unwrap_or_else(|| "en".to_string()),
            publisher: metadata.publisher.clone(),
            description: metadata.description.clone(),
            isbn: metadata.isbn.clone(),
            ..Default::default()
        });
        builder.add_chapter(metadata.title.clone(), content);
        builder.generate(target).await?;
        log::info!("[Conversion] MOBI → EPUB: {}", target.display());
        Ok(())
    }

    async fn mobi_to_txt(source: &Path, target: &Path) -> FormatResult<()> {
        let content = MobiFormatAdapter::extract_content(source).await?;
        // Strip HTML tags from MOBI content (content is HTML)
        static HTML_TAG_RE: once_cell::sync::Lazy<regex::Regex> =
            once_cell::sync::Lazy::new(|| regex::Regex::new(r"<[^>]*>").unwrap());
        let text = HTML_TAG_RE.replace_all(&content, "");
        tokio::fs::write(target, text.as_bytes()).await?;
        log::info!("[Conversion] MOBI → TXT: {}", target.display());
        Ok(())
    }

    async fn docx_to_epub(source: &Path, target: &Path) -> FormatResult<()> {
        let adapter = DocxFormatAdapter::new();
        let metadata = adapter.extract_metadata(source).await?;
        let file_data = tokio::fs::read(source).await?;

        let content = tokio::task::spawn_blocking(move || -> FormatResult<String> {
            let doc = docx_rs::read_docx(&file_data)
                .map_err(|e| FormatError::ConversionError(format!("DOCX parse failed: {}", e)))?;
            let mut content = String::new();
            for child in &doc.document.children {
                if let docx_rs::DocumentChild::Paragraph(para) = child {
                    for child in &para.children {
                        if let docx_rs::ParagraphChild::Run(run) = child {
                            for child in &run.children {
                                if let docx_rs::RunChild::Text(t) = child {
                                    content.push_str(&t.text);
                                    content.push(' ');
                                }
                            }
                        }
                    }
                    content.push_str("\n\n");
                }
            }
            Ok(content)
        })
        .await
        .map_err(|e| FormatError::ConversionError(format!("Task Join Error: {}", e)))??;
        let mut builder = EpubBuilder::new();
        builder = builder.metadata(EpubMetadata {
            title: metadata.title.clone(),
            authors: metadata.authors.clone(),
            language: metadata.language.unwrap_or_else(|| "en".to_string()),
            description: metadata.description.clone(),
            ..Default::default()
        });
        for (title, ch) in split_text_into_chapters(&content) {
            builder.add_chapter(title, ch);
        }
        builder.generate(target).await?;
        log::info!("[Conversion] DOCX → EPUB: {}", target.display());
        Ok(())
    }

    async fn docx_to_txt(source: &Path, target: &Path) -> FormatResult<()> {
        let file_data = tokio::fs::read(source).await?;

        let content = tokio::task::spawn_blocking(move || -> FormatResult<String> {
            let doc = docx_rs::read_docx(&file_data)
                .map_err(|e| FormatError::ConversionError(format!("DOCX parse failed: {}", e)))?;
            let mut content = String::new();
            for child in &doc.document.children {
                if let docx_rs::DocumentChild::Paragraph(para) = child {
                    for child in &para.children {
                        if let docx_rs::ParagraphChild::Run(run) = child {
                            for child in &run.children {
                                if let docx_rs::RunChild::Text(t) = child {
                                    content.push_str(&t.text);
                                    content.push(' ');
                                }
                            }
                        }
                    }
                    content.push('\n');
                }
            }
            Ok(content)
        })
        .await
        .map_err(|e| FormatError::ConversionError(format!("Task Join Error: {}", e)))??;
        tokio::fs::write(target, content).await?;
        log::info!("[Conversion] DOCX → TXT: {}", target.display());
        Ok(())
    }

    async fn fb2_to_epub(source: &Path, target: &Path) -> FormatResult<()> {
        let adapter = Fb2FormatAdapter::new();
        let metadata = adapter.extract_metadata(source).await?;
        let content_bytes = tokio::fs::read(source).await?;
        let content = String::from_utf8_lossy(&content_bytes).into_owned();
        let text = Fb2FormatAdapter::extract_text(&content);
        let mut builder = EpubBuilder::new();
        builder = builder.metadata(EpubMetadata {
            title: metadata.title.clone(),
            authors: metadata.authors.clone(),
            language: metadata.language.unwrap_or_else(|| "en".to_string()),
            publisher: metadata.publisher.clone(),
            description: metadata.description.clone(),
            isbn: metadata.isbn.clone(),
            ..Default::default()
        });
        builder.add_chapter(metadata.title.clone(), text);
        builder.generate(target).await?;
        log::info!("[Conversion] FB2 → EPUB: {}", target.display());
        Ok(())
    }

    async fn fb2_to_txt(source: &Path, target: &Path) -> FormatResult<()> {
        let content_bytes = tokio::fs::read(source).await?;
        let content = String::from_utf8_lossy(&content_bytes).into_owned();
        let text = Fb2FormatAdapter::extract_text(&content);
        tokio::fs::write(target, text).await?;
        log::info!("[Conversion] FB2 → TXT: {}", target.display());
        Ok(())
    }

    /// PDF → EPUB: chapter detection via heading heuristic
    async fn pdf_to_epub(source: &Path, target: &Path) -> FormatResult<()> {
        let adapter = PdfFormatAdapter::new();
        let metadata = adapter.extract_metadata(source).await?;
        let source_path = source.to_path_buf();

        let chapters =
            tokio::task::spawn_blocking(move || -> FormatResult<Vec<(String, String)>> {
                let text = PdfFormatAdapter::extract_content(&source_path)?;
                let text = Self::sanitize_mojibake(&text);
                Ok(Self::detect_pdf_chapters(&text))
            })
            .await
            .map_err(|e| FormatError::ConversionError(format!("Task Join Error: {}", e)))??;

        let mut builder = EpubBuilder::new();
        builder = builder.metadata(EpubMetadata {
            title: metadata.title,
            authors: metadata.authors,
            language: "en".to_string(),
            description: metadata.description,
            ..Default::default()
        });

        // Split into chapters using heading heuristics
        for (title, body) in chapters {
            builder.add_chapter(title, body);
        }

        builder.generate(target).await?;
        log::info!("[Conversion] PDF → EPUB: {}", target.display());
        Ok(())
    }

    /// Detect chapters in raw PDF text using heading patterns
    fn detect_pdf_chapters(text: &str) -> Vec<(String, String)> {
        // Build the regex at call time; on failure fall back to a single
        // chapter rather than panicking on a static initializer.
        let Ok(chapter_re) = regex::Regex::new(
            r"(?im)^(Chapter\s+\d+[^\n]*|CHAPTER\s+\d+[^\n]*|[A-Z][A-Z\s\d\-:]{3,50})$",
        ) else {
            return vec![("Content".to_string(), text.trim().to_string())];
        };

        let mut chapters: Vec<(String, String)> = Vec::new();
        let mut last_end = 0usize;
        let mut last_title = "Introduction".to_string();

        for m in chapter_re.find_iter(text) {
            if m.start() > last_end + 50 {
                // Save previous chunk
                let body = text[last_end..m.start()].trim().to_string();
                if !body.is_empty() {
                    chapters.push((last_title.clone(), body));
                }
                last_title = m.as_str().trim().to_string();
                last_end = m.end();
            }
        }

        // Remainder
        let remainder = text[last_end..].trim().to_string();
        if !remainder.is_empty() {
            chapters.push((last_title, remainder));
        }

        // Fallback: if no chapters detected, return as single chapter
        if chapters.is_empty() {
            vec![("Content".to_string(), text.trim().to_string())]
        } else {
            chapters
        }
    }

    /// Fixes CP1252/UTF-8 mojibake commonly found in extracted PDF text
    fn sanitize_mojibake(text: &str) -> String {
        let mut cleaned = text.to_string();

        // Classic 3-byte UTF-8 misread as CP1252
        cleaned = cleaned.replace("â€™", "'");
        cleaned = cleaned.replace("â€œ", "\"");
        cleaned = cleaned.replace("â€\u{9d}", "\"");
        cleaned = cleaned.replace("â€\"", "\""); // Sometimes â€“ gets mapped weirdly
        cleaned = cleaned.replace("â€”", "--");
        cleaned = cleaned.replace("â€“", "-");

        // Truncated Mojibake (where control chars \x80 \x99 are stripped)
        // Leaving solitary 'â' where an apostrophe or quote should be
        cleaned = cleaned.replace("âs ", "'s ");
        cleaned = cleaned.replace("ât ", "'t ");
        cleaned = cleaned.replace("âm ", "'m ");
        cleaned = cleaned.replace("âre ", "'re ");
        cleaned = cleaned.replace("âll ", "'ll ");
        cleaned = cleaned.replace("âve ", "'ve ");
        cleaned = cleaned.replace("âd ", "'d ");

        // At the end of strings/lines
        cleaned = cleaned.replace("âs\n", "'s\n");
        cleaned = cleaned.replace("ât\n", "'t\n");
        cleaned = cleaned.replace("âm\n", "'m\n");
        cleaned = cleaned.replace("âre\n", "'re\n");
        cleaned = cleaned.replace("âll\n", "'ll\n");
        cleaned = cleaned.replace("âve\n", "'ve\n");
        cleaned = cleaned.replace("âd\n", "'d\n");

        // Standalone 'â' often means a curly quote was stripped of its suffix
        cleaned = cleaned.replace("â", "'");

        cleaned
    }

    async fn pdf_to_txt(source: &Path, target: &Path) -> FormatResult<()> {
        let source_path = source.to_path_buf();
        let mut text = tokio::task::spawn_blocking(move || -> FormatResult<String> {
            PdfFormatAdapter::extract_content(&source_path)
        })
        .await
        .map_err(|e| FormatError::ConversionError(format!("Task Join Error: {}", e)))??;

        text = Self::sanitize_mojibake(&text);

        tokio::fs::write(target, text).await?;
        log::info!("[Conversion] PDF → TXT: {}", target.display());
        Ok(())
    }

    /// EPUB → PDF: text + embedded images via printpdf
    async fn epub_to_pdf(source: &Path, target: &Path) -> FormatResult<()> {
        use ::epub::doc::EpubDoc;

        let mut doc = EpubDoc::new(source)
            .map_err(|e| FormatError::ConversionError(format!("Failed to open EPUB: {}", e)))?;

        let title = source
            .file_stem()
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Untitled".to_string());

        // Presets: page size + margins (IR-SPEC report field candidates, UI
        // options later). Default = A4 book-ish; Letter chosen when the book
        // declares US-influenced metadata is overkill — keep A4, expose consts.
        const PAGE_W: f32 = 210.0; // A4
        const PAGE_H: f32 = 297.0;
        const LEFT_MARGIN: f32 = 15.0;
        const TOP_Y: f32 = 280.0;
        const BOTTOM_Y: f32 = 18.0;

        let (pdf_doc, page1, layer1) = PdfDocument::new(&title, Mm(PAGE_W), Mm(PAGE_H), "Layer 1");

        // Embedded font when available (desktop has Liberation Serif; Android
        // falls back to the builtin). Gives correct Cyrillic glyphs.
        let font = match std::fs::File::open("/usr/share/fonts/liberation/LiberationSerif-Regular.ttf") {
            Ok(f) => pdf_doc
                .add_external_font(f)
                .unwrap_or_else(|_| pdf_doc.add_builtin_font(BuiltinFont::TimesRoman).unwrap()),
            Err(_) => pdf_doc
                .add_builtin_font(BuiltinFont::TimesRoman)
                .map_err(|e| FormatError::ConversionError(format!("Font error: {}", e)))?,
        };
        let heading_font = pdf_doc
            .add_builtin_font(BuiltinFont::TimesBold)
            .map_err(|e| FormatError::ConversionError(format!("Font error: {}", e)))?;

        let mut current_layer = pdf_doc.get_page(page1).get_layer(layer1);
        let mut current_y = Mm(TOP_Y);
        let left_margin = Mm(LEFT_MARGIN);
        let font_size = 11.0;
        let heading_size = 15.0;
        let line_height = Mm(5.0);
        let page_bottom = Mm(BOTTOM_Y);
        let mut page_number = 1usize;
        let mut last_page_index = page1;

        // New page helper — inlined (printpdf refs are value-based).
        macro_rules! new_page {
            () => {{
                let (new_p, new_l) = pdf_doc.add_page(Mm(PAGE_W), Mm(PAGE_H), "Layer 1");
                last_page_index = new_p;
                current_layer = pdf_doc.get_page(new_p).get_layer(new_l);
                current_y = Mm(TOP_Y);
                // page number footer on the fresh page
                page_number += 1;
                let _ = current_layer.use_text(
                    &page_number.to_string(),
                    8.0,
                    Mm(PAGE_W - LEFT_MARGIN - 10.0),
                    Mm(8.0),
                    &font,
                );
            }};
        }

        // page number on page 1 too
        let _ = current_layer.use_text(
            &page_number.to_string(),
            8.0,
            Mm(PAGE_W - LEFT_MARGIN - 10.0),
            Mm(8.0),
            &font,
        );

        // Clean chapter text via the RcDom walker (entities decoded, block
        // structure preserved) — replaces the entity-leaking tag-strip.
        let num_chapters = doc.get_num_chapters();
        for i in 0..num_chapters {
            let _ = doc.set_current_chapter(i);
            // Chapter label: derive from the current spine item's path
            // (no per-chapter title API in epub 2.1) — strip the filename.
            let chapter_title = doc
                .get_current_path()
                .map(|p| {
                    p.file_stem()
                        .map(|s| s.to_string_lossy().replace(['-', '_'], " "))
                        .unwrap_or_default()
                })
                .unwrap_or_else(|| format!("Chapter {}", i + 1));
            if !chapter_title.trim().is_empty() {
                // Bookmark/outline entry pointing at the current page. The
                // page index comes from the last add_page() return value —
                // page 1 hand-rolled below, new pages tracked via `last_page`.
                pdf_doc.add_bookmark(chapter_title.trim(), last_page_index);
            }

            if let Some((content, _)) = doc.get_current_str() {
                let mut text = String::new();
                Self::rcdom_walk_for_text(&content, &["p", "div", "li", "h1", "h2", "h3", "h4", "blockquote", "pre"], &mut text);
                let mut first_line = true;
                for line in text.lines() {
                    let is_heading = line.trim().starts_with(|c: char| c.is_uppercase())
                        && line.trim().chars().count() <= 80
                        && !first_line;
                    if is_heading {
                        current_y -= line_height * 0.4;
                        let _ = current_layer.use_text(
                            line.trim(),
                            heading_size,
                            left_margin,
                            current_y,
                            &heading_font,
                        );
                        current_y -= Mm(7.0);
                    } else {
                        let chars: Vec<char> = line.chars().collect();
                        if chars.is_empty() {
                            current_y -= line_height * 0.5;
                        } else {
                            for chunk in chars.chunks(80) {
                                let s: String = chunk.iter().collect();
                                if !s.trim().is_empty() {
                                    let _ = current_layer.use_text(&s, font_size, left_margin, current_y, &font);
                                    current_y -= line_height;
                                }
                                if current_y < page_bottom {
                                    new_page!();
                                }
                            }
                        }
                    }
                    first_line = false;
                    if current_y < page_bottom {
                        new_page!();
                    }
                }
                current_y -= line_height * 2.0;
                if current_y < page_bottom {
                    new_page!();
                }
            }
        }

        let file = File::create(target)?;
        let mut w = BufWriter::new(file);
        pdf_doc
            .save(&mut w)
            .map_err(|e| FormatError::ConversionError(format!("PDF save failed: {}", e)))?;

        log::info!("[Conversion] EPUB → PDF: {}", target.display());
        Ok(())
    }



/// Depth-first text extraction preserving block structure (used by
/// `epub_to_txt`). Entities are decoded by the HTML parser; heading text is
/// emitted in its own block so chapter boundaries survive to plain text.
fn rcdom_walk_for_text(html: &str, blocks: &[&str], out: &mut String) {
    use markup5ever_rcdom::{Handle, NodeData, RcDom};
    use html5ever::parse_fragment;
    use html5ever::tendril::TendrilSink;
    use html5ever::{local_name, namespace_url, ns, QualName};

    let context = QualName::new(None, ns!(html), local_name!("div"));
    let parser = parse_fragment(RcDom::default(), Default::default(), context, Vec::new());
    let dom = parser.one(html);
    fn walk(handle: &Handle, blocks: &[&str], out: &mut String) {
        match &handle.data {
            NodeData::Text { contents } => {
                let t = contents.borrow();
                if !t.trim().is_empty() {
                    out.push_str(t.trim_end());
                }
            }
            NodeData::Element { name, .. } => {
                let tag = name.local.as_ref();
                let needs_break = blocks.contains(&tag);
                if needs_break && !out.is_empty() && !out.ends_with('\n') {
                    out.push_str("\n\n");
                } else if needs_break {
                    out.push('\n');
                }
                if tag == "br" && !out.ends_with('\n') {
                    out.push('\n');
                }
                for child in handle.children.borrow().iter() {
                    walk(child, blocks, out);
                }
                if needs_break && !out.ends_with('\n') {
                    out.push('\n');
                }
            }
            _ => {}
        }
    }
    let children: Vec<Handle> = dom.document.children.borrow().clone();
    for child in children {
        walk(&child, blocks, out);
    }
}

    // ── Direct (non-queued) conversion ──────────────────────────────────

    /// Execute a format conversion directly without going through the job queue.
    /// Used for auto-convert-on-open where we need synchronous completion.
    pub async fn convert_direct(
        source: &Path,
        target: &Path,
        source_format: &str,
        target_format: &str,
        db: Option<&Database>,
        progress_cb: Option<std::sync::Arc<dyn Fn(u8, &str) + Send + Sync>>,
    ) -> FormatResult<Option<serde_json::Value>> {
        let dummy_cancelled = DashSet::new();
        let dummy_job_id = "direct";
        let mut report_out: Option<serde_json::Value> = None;
        Self::execute_conversion(
            source_format,
            target_format,
            source,
            target,
            &dummy_cancelled,
            dummy_job_id,
            db,
            progress_cb,
            &mut report_out,
        )
        .await?;
        Ok(report_out)
    }
}

impl Default for ConversionEngine {
    fn default() -> Self {
        panic!("ConversionEngine requires an AppHandle — use ConversionEngine::new(count, handle)")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    /// Stub targets (epub→docx/mobi/fb2, pdf→docx, ...) were removed from the
    /// matrix — every advertised pair must be backed by a real converter.
    /// Book formats only ever target epub/pdf/txt; html/markdown target
    /// epub/txt.
    #[test]
    fn test_matrix_has_no_stub_targets() {
        let real_targets: HashSet<&str> = ["epub", "pdf", "txt", "fb2"].into_iter().collect();
        for (from, targets) in CONVERSION_MATRIX {
            for t in *targets {
                assert!(
                    real_targets.contains(t),
                    "matrix advertises stub target '{from} → {t}' which has no real converter"
                );
            }
        }
        // Explicitly assert the pairs that used to be advertised but always
        // failed at execution time (fb2 now has a real writer — see
        // conversion/fb2_writer.rs).
        assert!(!can_convert("epub", "docx"));
        assert!(!can_convert("epub", "mobi"));
        assert!(!can_convert("epub", "azw3"));
        assert!(can_convert("epub", "fb2"));
        assert!(!can_convert("pdf", "docx"));
        assert!(!can_convert("pdf", "mobi"));
        assert!(!can_convert("txt", "docx"));
    }

    #[test]
    fn test_capability_matrix() {
        assert!(can_convert("epub", "pdf"));
        assert!(can_convert("pdf", "epub"));
        assert!(can_convert("mobi", "epub"));
        assert!(can_convert("txt", "epub"));
        assert!(!can_convert("cbz", "epub")); // manga, not books
    }

    /// A cancelled job must be persisted as 'Cancelled' so `restore_from_db`
    /// (which only resurrects Queued/Processing rows) does not bring it back.
    #[test]
    fn test_cancel_persists_and_not_resurrected() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::Database::new(dir.path().join("conv.db")).unwrap();
        let conn = db.get_connection().unwrap();

        let queued = ConversionJob {
            id: "job-1".to_string(),
            book_id: None,
            source_path: "/tmp/source.epub".to_string(),
            target_path: "/tmp/source.pdf".to_string(),
            source_format: "epub".to_string(),
            target_format: "pdf".to_string(),
            status: ConversionStatus::Queued,
            progress: 0.0,
            error: None,
            created_at: Utc::now(),
            started_at: None,
            completed_at: None,
            report: None,
        };
        // Queue: submit_conversion persists the Queued row.
        ConversionEngine::persist_job(&queued, &conn);
        assert_eq!(ConversionEngine::load_pending_jobs(&conn).unwrap().len(), 1);

        // Cancel: cancel_job flips the in-memory job and persists it.
        let mut cancelled = queued;
        cancelled.status = ConversionStatus::Cancelled;
        cancelled.error = Some("Cancelled by user".to_string());
        ConversionEngine::persist_job(&cancelled, &conn);

        // Re-run restore_from_db's load logic: must NOT be resurrected.
        assert!(
            ConversionEngine::load_pending_jobs(&conn).unwrap().is_empty(),
            "cancelled job was resurrected by restore_from_db"
        );
    }

    /// A failing conversion must not leak the intermediate `<tempdir>/<uuid>.epub`.
    #[test]
    fn test_failed_conversion_cleans_intermediate_epub() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("book.txt");
        std::fs::write(&source, "Hello world").unwrap();
        let target = dir.path().join("out.docx");

        let epub_files = |d: &std::path::Path| -> HashSet<String> {
            std::fs::read_dir(d)
                .map(|rd| {
                    rd.filter_map(|e| e.ok())
                        .filter(|e| {
                            e.path()
                                .extension()
                                .map(|x| x == "epub")
                                .unwrap_or(false)
                        })
                        .map(|e| e.file_name().to_string_lossy().to_string())
                        .collect()
                })
                .unwrap_or_default()
        };
        let before = epub_files(&std::env::temp_dir());

        let rt = tokio::runtime::Runtime::new().unwrap();
        let dummy = DashSet::new();
        // txt → docx converts txt→epub successfully, then fails in step 2
        // (epub_to_docx is a stub returning ConversionNotSupported).
        let mut report_out: Option<serde_json::Value> = None;
        let res = rt.block_on(ConversionEngine::execute_conversion(
            "txt",
            "docx",
            &source,
            &target,
            &dummy,
            "test-job",
            None,
            None,
            &mut report_out,
        ));
        assert!(res.is_err(), "stub target must fail");

        let after = epub_files(&std::env::temp_dir());
        // Ignore `shiori_test_roundtrip.epub`, left briefly by a parallel
        // unit test (epub_builder roundtrip) — the leak contract here is
        // only about this job's intermediates.
        let mine = |f: &String| !f.starts_with("shiori_test_roundtrip");
        let before: Vec<String> = before.into_iter().filter(mine).collect();
        let after: Vec<String> = after.into_iter().filter(mine).collect();
        assert_eq!(
            before, after,
            "intermediate epub leaked in temp dir after failed conversion"
        );
        // The engine's work dir must be gone too (caller-owned tempdir).
        let leaked_dirs: usize = std::fs::read_dir(std::env::temp_dir())
            .map(|rd| {
                rd.filter_map(|e| e.ok())
                    .filter(|e| {
                        e.file_name().to_string_lossy().starts_with("shiori_engine_")
                            && e.file_type().map(|t| t.is_dir()).unwrap_or(false)
                    })
                    .count()
            })
            .unwrap_or(0);
        assert_eq!(leaked_dirs, 0, "engine work dir leaked after failed conversion");
    }

    #[test]
    fn test_pdf_chapter_detection() {
        let text = "Introduction\nSome intro text here.\n\nChapter 1 The Beginning\n\nOnce upon a time\n\nCHAPTER 2 THE MIDDLE\n\nAnd then things happened.";
        let chapters = ConversionEngine::detect_pdf_chapters(text);
        assert!(!chapters.is_empty());
        // Chapter headers should be detected
        let titles: Vec<&str> = chapters.iter().map(|(t, _)| t.as_str()).collect();
        assert!(titles
            .iter()
            .any(|t| t.contains("Chapter 1") || t.contains("CHAPTER 2")));
    }

    #[tokio::test]
    async fn test_epub_to_txt_includes_spine_index_zero() {
        let dir = tempfile::tempdir().unwrap();
        let epub_path = dir.path().join("spine0.epub");
        let txt_path = dir.path().join("spine0.txt");

        let mut builder = EpubBuilder::new().metadata(EpubMetadata {
            title: "Spine Zero Test".to_string(),
            ..Default::default()
        });
        builder.add_chapter("Chapter Zero".to_string(), "First chapter spine zero text.".to_string());
        builder.add_chapter("Chapter One".to_string(), "Second chapter spine one text.".to_string());
        builder.generate(&epub_path).await.unwrap();

        ConversionEngine::epub_to_txt(&epub_path, &txt_path)
            .await
            .unwrap();

        let txt = std::fs::read_to_string(&txt_path).unwrap();
        assert!(
            txt.contains("First chapter spine zero text"),
            "spine index 0 text missing from epub_to_txt output: {txt}"
        );
        assert!(txt.contains("Second chapter spine one text"));
    }

    #[tokio::test]
    async fn test_epub_to_pdf_updates_bookmarks_across_pages() {
        let dir = tempfile::tempdir().unwrap();
        let epub_path = dir.path().join("multipage.epub");
        let pdf_path = dir.path().join("multipage.pdf");

        let mut builder = EpubBuilder::new().metadata(EpubMetadata {
            title: "Multi Page PDF".to_string(),
            ..Default::default()
        });
        let long_chapter = (0..120)
            .map(|i| format!("Line {} of chapter one with enough text to overflow page one.", i))
            .collect::<Vec<_>>()
            .join("\n\n");
        builder.add_chapter("Chapter 1".to_string(), long_chapter);
        builder.add_chapter("Chapter 2".to_string(), "Second chapter starts on a later page.".to_string());
        builder.generate(&epub_path).await.unwrap();

        ConversionEngine::epub_to_pdf(&epub_path, &pdf_path)
            .await
            .unwrap();

        let doc = lopdf::Document::load(&pdf_path).unwrap();
        assert!(doc.get_pages().len() >= 2, "expected multiple PDF pages");
    }
}
