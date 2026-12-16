use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{Emitter, State};

use crate::error::ShioriError;
use crate::services::calibre_service::{self, CalibreProfile};
use crate::services::conversion_engine::{ConversionEngine, ConversionJob, CONVERSION_MATRIX};
use crate::services::reader_service;
use crate::utils::validate;
use crate::AppState;

/// Submit a conversion job (path-based, generic)
#[tauri::command]
pub async fn convert_file(
    engine: State<'_, Arc<ConversionEngine>>,
    input_path: String,
    output_format: String,
    output_dir: Option<String>,
    book_id: Option<i64>,
) -> crate::error::Result<String> {
    validate::require_safe_path(&input_path, "input_path")?;
    validate::require_simple_format(&output_format, "output_format")?;
    if let Some(ref dir) = output_dir {
        validate::require_safe_path(dir, "output_dir")?;
    }
    if let Some(id) = book_id {
        validate::require_positive_id(id, "book_id")?;
    }
    engine
        .submit_conversion(
            PathBuf::from(&input_path),
            &output_format,
            output_dir.map(PathBuf::from),
            book_id,
        )
        .await
        .map_err(|e| ShioriError::Other(e.to_string()))
}

/// Get conversion job status
#[tauri::command]
pub async fn get_conversion_status(
    engine: State<'_, Arc<ConversionEngine>>,
    job_id: String,
) -> crate::error::Result<ConversionJob> {
    validate::require_non_empty(&job_id, "job_id")?;
    engine
        .get_job_status(&job_id)
        .ok_or_else(|| ShioriError::Other("Job not found".to_string()))
}

/// List all in-memory conversion jobs
#[tauri::command]
pub async fn list_conversion_jobs(
    engine: State<'_, Arc<ConversionEngine>>,
) -> crate::error::Result<Vec<ConversionJob>> {
    Ok(engine.get_all_jobs())
}

/// Cancel a conversion job (works for both Queued and Processing)
#[tauri::command]
pub async fn cancel_conversion(
    engine: State<'_, Arc<ConversionEngine>>,
    job_id: String,
) -> crate::error::Result<()> {
    validate::require_non_empty(&job_id, "job_id")?;
    engine
        .cancel_job(&job_id)
        .await
        .map_err(|e| ShioriError::Other(e.to_string()))
}

/// Get supported conversions — derived from the CONVERSION_MATRIX constant
#[tauri::command]
pub async fn get_supported_conversions() -> crate::error::Result<Vec<serde_json::Value>> {
    let result = CONVERSION_MATRIX
        .iter()
        .map(|(from, targets)| {
            serde_json::json!({
                "from": from,
                "to": targets,
            })
        })
        .collect();
    Ok(result)
}

// ==================== Calibre Conversion ====================

/// Response for Calibre conversion
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CalibreConversionResult {
    pub success: bool,
    pub output_path: String,
    pub message: String,
}

/// Check if Calibre's ebook-convert is available on the system
#[tauri::command]
pub async fn check_calibre_available(state: State<'_, AppState>) -> crate::error::Result<bool> {
    Ok(calibre_service::is_available(&state.db).await)
}

/// Convert a book using Calibre's ebook-convert CLI
/// This provides higher quality conversion than the built-in converters,
/// especially for PDF → EPUB conversion.
///
/// Arguments:
/// - input_path: Path to the source file (PDF, MOBI, AZW3, etc.)
/// - output_format: Target format (typically "epub")
/// - replace_original: If true, replaces the original file with the converted one
/// - book_id: Optional book ID to update the database record after conversion
#[tauri::command]
pub async fn convert_with_calibre(
    input_path: String,
    output_format: String,
    replace_original: bool,
    book_id: Option<i64>,
    state: State<'_, AppState>,
) -> crate::error::Result<CalibreConversionResult> {
    validate::require_safe_path(&input_path, "input_path")?;
    validate::require_simple_format(&output_format, "output_format")?;
    if let Some(id) = book_id {
        validate::require_positive_id(id, "book_id")?;
    }

    let input = PathBuf::from(&input_path);

    // Verify input file exists
    if !input.exists() {
        return Err(ShioriError::Other(format!(
            "Input file not found: {}",
            input_path
        )));
    }

    // Check Calibre is available
    if !calibre_service::is_available(&state.db).await {
        return Err(ShioriError::Other(
            "Calibre's ebook-convert is not installed or not in PATH. Please install Calibre."
                .to_string(),
        ));
    }

    // Build output path
    let stem = input
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("converted");
    let output = input.with_file_name(format!("{}.{}", stem, output_format));

    log::info!(
        "[Calibre] Converting {} → {}",
        input.display(),
        output.display()
    );

    let profile = match input
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase()
        .as_str()
    {
        "pdf" => CalibreProfile::Pdf,
        "txt" | "rtf" => CalibreProfile::TxtRtf,
        _ => CalibreProfile::GenericBook,
    };

    calibre_service::convert_to_epub(
        &input,
        &output,
        &state.db,
        profile,
        || false,
        None::<fn(u8, &str)>,
    )
    .await
    .map_err(|e| ShioriError::Other(format!("Calibre conversion failed: {}", e)))?;

    log::info!("[Calibre] Conversion successful: {}", output.display());

    let final_path = if replace_original {
        let original_stem = input.file_stem().and_then(|s| s.to_str()).unwrap_or("book");
        let final_name = format!("{}.{}", original_stem, output_format);
        let final_path = input.parent().unwrap_or(&input).join(&final_name);

        // Rename output to final path if they differ (before DB update or deleting original)
        if output != final_path {
            tokio::fs::rename(&output, &final_path).await.map_err(|e| {
                ShioriError::Other(format!("Failed to rename converted file: {}", e))
            })?;
        }

        final_path
    } else {
        output.clone()
    };

    // Update database BEFORE deleting original so a DB error never leaves the
    // book row pointing at a deleted file.
    if let Some(id) = book_id {
        let conn = state.db.get_connection()?;
        update_book_after_calibre_conversion(&conn, id, &final_path, &output_format)?;
        log::info!(
            "[Calibre] Updated book {} with new path: {}",
            id,
            final_path.display()
        );
    }

    if replace_original && input.extension() != final_path.extension() && input != final_path {
        if let Err(e) = tokio::fs::remove_file(&input).await {
            log::warn!("[Calibre] Could not remove original file: {}", e);
        }
    }

    Ok(CalibreConversionResult {
        success: true,
        output_path: final_path.to_string_lossy().to_string(),
        message: format!("Successfully converted to {}", output_format.to_uppercase()),
    })
}

// ==================== Explicit Convert to EPUB (non-destructive) ====================

/// Explicit, user-triggered conversion of a book to EPUB.
///
/// Non-destructive: the original file and the DB row are NEVER modified.
/// The converted EPUB is written to a fresh temp cache directory and its path
/// is returned to the caller. Emits the same `conversion:progress` events
/// (`id: "direct"`) that the frontend conversion UI already listens to.
#[tauri::command]
pub async fn convert_book(
    book_id: i64,
    state: State<'_, AppState>,
    app_handle: tauri::AppHandle,
) -> crate::error::Result<reader_service::ConvertResult> {
    validate::require_positive_id(book_id, "book_id")?;
    reader_service::convert_book_to_epub(&state.db, book_id, Some(&app_handle)).await
}

// ==================== Auto-Convert on Open ====================

/// Response for the auto-convert-and-replace operation
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConvertAndReplaceResult {
    pub new_path: String,
    pub new_format: String,
    pub title: String,
    pub cover_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub report: Option<serde_json::Value>,
}

/// Synchronously convert a book to EPUB using the built-in conversion engine,
/// update the DB record, and delete the original file.
///
/// This is used when opening a non-EPUB book — the user confirms conversion
/// and we convert+replace before handing off to the EPUB reader.
#[tauri::command]
pub async fn convert_and_replace_book(
    book_id: i64,
    state: State<'_, AppState>,
    app_handle: tauri::AppHandle,
) -> crate::error::Result<ConvertAndReplaceResult> {
    validate::require_positive_id(book_id, "book_id")?;

    // 1. Look up the book
    let conn = state.db.get_connection()?;
    let (title, file_path, file_format, cover_path): (String, String, String, Option<String>) =
        conn.query_row(
            "SELECT title, file_path, file_format, cover_path FROM books WHERE id = ?1",
            rusqlite::params![book_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .map_err(|_| ShioriError::BookNotFound(format!("Book {} not found", book_id)))?;
    drop(conn);

    let source = PathBuf::from(&file_path);
    let source_format = file_format.to_lowercase();

    // 2. Validate source exists
    if !source.exists() {
        return Err(ShioriError::FileNotFound { path: file_path });
    }

    // 3. Format already EPUB — no-op
    if source_format == "epub" {
        return Ok(ConvertAndReplaceResult {
            new_path: file_path,
            new_format: "epub".to_string(),
            report: None,
            title,
            cover_path,
        });
    }

    // 4. Check conversion is supported
    if !crate::services::conversion_engine::can_convert(&source_format, "epub") {
        return Err(ShioriError::Other(format!(
            "Conversion from {} to EPUB is not supported",
            source_format.to_uppercase()
        )));
    }

    // 5. Build output path (use a unique temp directory to avoid permission issues)
    let temp_dir = std::env::temp_dir().join(format!("shiori_conv_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).map_err(|e| ShioriError::Other(e.to_string()))?;

    let target = temp_dir
        .join(source.file_stem().unwrap_or_default())
        .with_extension("epub");

    log::info!(
        "[AutoConvert] Converting book {} ({}) from {} → EPUB",
        book_id,
        title,
        source_format.to_uppercase()
    );

    // 6. Run conversion (synchronous — wraps blocking work on Tokio)
    let src_clone = source.clone();
    let out_clone = target.clone();

    let fmt_for_cb = source_format.clone();
    let app = app_handle.clone();
    let progress_cb = std::sync::Arc::new(move |progress: u8, message: &str| {
        let payload = serde_json::json!({
            "id": "direct",
            "book_id": book_id,
            "source_format": fmt_for_cb,
            "target_format": "epub",
            "status": "Processing",
            "progress": progress,
            "message": message,
        });
        let _ = app.emit("conversion:progress", payload);
    }) as std::sync::Arc<dyn Fn(u8, &str) + Send + Sync>;

    let convert_result = crate::services::conversion_engine::ConversionEngine::convert_direct(
        &src_clone,
        &out_clone,
        &source_format,
        "epub",
        Some(&state.db),
        Some(progress_cb),
    )
    .await;

    let conversion_report = convert_result.as_ref().ok().and_then(|r| r.clone());
    if let Err(e) = convert_result {
        // Cleanup on failure — remove incomplete output if it exists
        let _ = tokio::fs::remove_file(&target).await;

        let err_msg = e.to_string();
        let msg = if err_msg.starts_with("Conversion failed:") {
            err_msg
        } else {
            format!("Conversion failed: {}", err_msg)
        };
        return Err(ShioriError::Other(msg));
    }

    // 7. Verify output was created
    if !target.exists() {
        return Err(ShioriError::Other(
            "Conversion completed but output file was not created".to_string(),
        ));
    }

    // 8. Move to final destination (fallback to AppData if source directory is read-only)
    let mut final_dest = source.with_extension("epub");

    if let Err(e) = tokio::fs::copy(&target, &final_dest).await {
        log::warn!(
            "[AutoConvert] Failed to copy to original directory: {}. Falling back to AppData.",
            e
        );

        let app_data_dir = state.covers_dir.parent().unwrap_or(&state.covers_dir);
        let converted_dir = app_data_dir.join("converted");
        let _ = std::fs::create_dir_all(&converted_dir);

        let safe_name = format!(
            "{}_{}",
            book_id,
            final_dest.file_name().unwrap_or_default().to_string_lossy()
        );
        final_dest = converted_dir.join(safe_name);

        if let Err(e2) = tokio::fs::copy(&target, &final_dest).await {
            let _ = tokio::fs::remove_file(&target).await;
            return Err(ShioriError::Other(format!(
                "Failed to save converted file: {}",
                e2
            )));
        }
    }

    // Clean up temporary file
    let _ = tokio::fs::remove_file(&target).await;

    // 9. Canonicalize the new path for DB storage
    let canonical_path = std::fs::canonicalize(&final_dest).unwrap_or_else(|_| final_dest.clone());
    let new_path_str = canonical_path.to_string_lossy().to_string();

    // 9. Update DB
    let new_size = std::fs::metadata(&final_dest)?.len();

    let conn = state.db.get_connection()?;
    // Check if the filesystem watcher already added the new file to the DB.
    // If so, delete that new row to preempt a UNIQUE constraint failure.
    // We want to retain the original book_id (so progress is preserved).
    conn.execute(
        "DELETE FROM books WHERE file_path = ?1 AND id != ?2",
        rusqlite::params![new_path_str, book_id],
    )?;

    conn.execute(
        "UPDATE books SET file_path = ?1, file_format = 'epub', file_size = ?2, modified_date = CURRENT_TIMESTAMP WHERE id = ?3",
        rusqlite::params![new_path_str, new_size, book_id],
    )?;
    drop(conn);

    log::info!(
        "[AutoConvert] DB updated for book {}. New path: {}",
        book_id,
        new_path_str
    );

    // 10. Delete original file (only if different from output)
    if source != final_dest {
        if let Err(e) = tokio::fs::remove_file(&source).await {
            log::warn!(
                "[AutoConvert] Could not delete original file {}: {}",
                source.display(),
                e
            );
            // Non-fatal — conversion succeeded, just couldn't clean up
        } else {
            log::info!("[AutoConvert] Deleted original: {}", source.display());
        }
    }

    Ok(ConvertAndReplaceResult {
        new_path: new_path_str,
        new_format: "epub".to_string(),
        report: conversion_report,
        title,
        cover_path,
    })
}

// ==================== New Auto-Convert on Open (v2.1) ====================

/// Open a book for reading.
///
/// Every native-readable format (epub/pdf/mobi/azw3/cbz/cbr/docx/fb2/txt/html/htm/md)
/// is returned as-is — the ORIGINAL file path, no conversion, no DB rewrite.
/// Only formats with no native reader fall back to the legacy convert-to-EPUB
/// pipeline (which emits `conversion-progress` events to the window).
///
/// # SHIORI-FIX: migrated window param to tauri::WebviewWindow (Tauri 2 API);
///   wired convert_to_epub_new with a per-stage progress callback so the
///   ConversionProgress UI receives intermediate events instead of jumping 0→100%.
#[tauri::command]
pub async fn open_book_for_reading(
    book_id: i64,
    state: State<'_, AppState>,
    // SHIORI-FIX: tauri::Window was renamed to tauri::WebviewWindow in Tauri 2
    window: tauri::WebviewWindow,
) -> crate::error::Result<String> {
    validate::require_positive_id(book_id, "book_id")?;

    match reader_service::resolve_book_open_path(&state.db, book_id)? {
        reader_service::BookOpenPath::Native(path) => {
            log::info!(
                "[open_book_for_reading] Opening original file natively: {}",
                path
            );
            return Ok(path);
        }
        reader_service::BookOpenPath::NeedsConversion { path, format } => {
            log::info!(
                "[open_book_for_reading] Format '{}' has no native reader — legacy conversion fallback",
                format
            );

            // Check file exists
            if !path.exists() {
                return Err(ShioriError::FileNotFound {
                    path: path.to_string_lossy().to_string(),
                });
            }

            // SHIORI-FIX: Use convert_to_epub_new instead of convert_direct so we can
            // wire a ProgressCallback that emits granular conversion-progress events to
            // the window *during* conversion (not only once at the very end).
            let window_for_cb = window.clone();
            let progress_cb: crate::conversion::ProgressCallback = Box::new(move |prog| {
                if let Err(e) = window_for_cb.emit(
                    "conversion-progress",
                    serde_json::json!({
                        "stage": prog.stage,
                        "percent": prog.percent,
                    }),
                ) {
                    log::warn!(
                        "[open_book_for_reading] Failed to emit conversion-progress: {}",
                        e
                    );
                }
            });

            // Emit initial event so the UI shows something immediately
            if let Err(e) = window.emit(
                "conversion-progress",
                serde_json::json!({
                    "stage": "Starting conversion…",
                    "percent": 0,
                }),
            ) {
                log::warn!(
                    "[open_book_for_reading] Failed to emit initial conversion-progress: {}",
                    e
                );
            }

            let output =
                crate::conversion::convert_to_epub_new(&path, Some(progress_cb), Some(&state.db))
                    .await
                    .map_err(|e| ShioriError::Other(format!("Conversion failed: {}", e)))?;

            if !output.exists() {
                return Err(ShioriError::Other(
                    "Conversion completed but output file was not created".to_string(),
                ));
            }

            Ok(output.to_string_lossy().to_string())
        }
    }
}

/// Returns true if the book at the given path needs conversion before reading.
///
/// Only formats with no native reader need conversion; every format the renderer
/// pipeline supports natively returns false.
/// Call this before `open_book_for_reading` to decide whether to show the
/// conversion progress overlay.
#[tauri::command]
pub fn book_needs_conversion(book_path: String) -> bool {
    let ext = std::path::Path::new(&book_path)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    !reader_service::is_native_readable_format(&ext)
}

fn update_book_after_calibre_conversion(
    conn: &rusqlite::Connection,
    book_id: i64,
    final_path: &std::path::Path,
    output_format: &str,
) -> crate::error::Result<()> {
    let new_path = final_path.to_string_lossy().to_string();
    let normalized_fmt = output_format.to_lowercase();
    conn.execute(
        "UPDATE books SET file_path = ?1, file_format = ?2, modified_date = CURRENT_TIMESTAMP WHERE id = ?3",
        rusqlite::params![new_path, normalized_fmt, book_id],
    )?;
    Ok(())
}

/// Delete all converted EPUBs in the Shiori temp cache directory.
///
/// Call this when the user clicks "Clear Cache" or on app exit.
#[tauri::command]
pub fn cleanup_converted_cache() -> crate::error::Result<()> {
    crate::conversion::cleanup_converted_cache().map_err(|e| ShioriError::Other(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn calibre_db_update_sets_modified_date_and_new_path() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::Database::new(dir.path().join("calibre.db")).unwrap();
        let conn = db.get_connection().unwrap();
        conn.execute(
            "INSERT INTO books (id, uuid, title, file_path, file_format, modified_date)
             VALUES (1, 'u1', 'Book', '/tmp/book.mobi', 'mobi', '2020-01-01 00:00:00')",
            [],
        )
        .unwrap();

        update_book_after_calibre_conversion(&conn, 1, std::path::Path::new("/tmp/book.epub"), "EPUB")
            .unwrap();

        let (path, fmt, modified): (String, String, String) = conn
            .query_row(
                "SELECT file_path, file_format, modified_date FROM books WHERE id = 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap();

        assert_eq!(path, "/tmp/book.epub");
        assert_eq!(fmt, "epub");
        assert_ne!(modified, "2020-01-01 00:00:00");
    }
}
