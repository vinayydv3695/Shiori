use crate::db::Database;
use crate::error::{Result, ShioriError};
use crate::models::{
    Annotation, AnnotationCategory, AnnotationExportData, AnnotationExportOptions,
    AnnotationSearchResult, BookReadingStats, DailyReadingStats, ReaderSettings, ReadingGoal,
    ReadingProgress, ReadingSession, ReadingStreak, ReadingWrappedData, WrappedGenreStat,
    WrappedHourlyBucket, WrappedTopBook, WrappedWeekdayBucket,
};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use tauri::{Emitter, Manager};

pub struct ReaderService;

impl ReaderService {
    // ==================== Reading Progress ====================

    pub fn get_reading_progress(
        conn: &Connection,
        book_id: i64,
    ) -> Result<Option<ReadingProgress>> {
        let mut stmt = conn.prepare(
            "SELECT id, book_id, current_location, progress_percent, current_page, total_pages, cfi_location, last_read
             FROM reading_progress
             WHERE book_id = ?1"
        )?;

        let result = stmt.query_row(params![book_id], |row| {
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
        });

        match result {
            Ok(progress) => Ok(Some(progress)),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    pub fn get_reading_progress_batch(
        conn: &Connection,
        book_ids: &[i64],
    ) -> Result<std::collections::HashMap<i64, ReadingProgress>> {
        if book_ids.is_empty() {
            return Ok(std::collections::HashMap::new());
        }

        let placeholders = vec!["?"; book_ids.len()].join(",");
        let query = format!(
            "SELECT id, book_id, current_location, progress_percent, current_page, total_pages, cfi_location, last_read
             FROM reading_progress
             WHERE book_id IN ({})",
            placeholders
        );

        let mut stmt = conn.prepare(&query)?;

        let params: Vec<&dyn rusqlite::ToSql> = book_ids
            .iter()
            .map(|id| id as &dyn rusqlite::ToSql)
            .collect();

        let rows = stmt.query_map(rusqlite::params_from_iter(params), |row| {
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
        })?;

        let mut map = std::collections::HashMap::new();
        for row in rows {
            if let Ok(progress) = row {
                map.insert(progress.book_id, progress);
            }
        }

        Ok(map)
    }

    pub fn save_reading_progress(
        conn: &Connection,
        book_id: i64,
        current_location: &str,
        progress_percent: f64,
        current_page: Option<i32>,
        total_pages: Option<i32>,
        cfi_location: Option<&str>,
    ) -> Result<ReadingProgress> {
        let now = Utc::now().to_rfc3339();

        let existing = Self::get_reading_progress(conn, book_id)?;

        let book_page_count: Option<i32> = conn
            .query_row(
                "SELECT page_count FROM books WHERE id = ?1",
                params![book_id],
                |row| row.get(0),
            )
            .ok()
            .flatten();

        let total_pages = total_pages
            .or(book_page_count)
            .or(existing.as_ref().and_then(|e| e.total_pages));

        let current_page = current_page
            .or_else(|| existing.as_ref().and_then(|e| e.current_page))
            .or_else(|| {
                total_pages.map(|tp| ((progress_percent / 100.0) * tp as f64).round() as i32)
            });

        let id = if let Some(existing_progress) = &existing {
            conn.execute(
                "UPDATE reading_progress 
                 SET current_location = ?1, progress_percent = ?2, current_page = ?3, 
                     total_pages = ?4, cfi_location = ?5, last_read = ?6
                 WHERE book_id = ?7",
                params![
                    current_location,
                    progress_percent,
                    current_page,
                    total_pages,
                    cfi_location,
                    now,
                    book_id
                ],
            )?;
            existing_progress.id
        } else {
            conn.execute(
                "INSERT INTO reading_progress (book_id, current_location, progress_percent, current_page, total_pages, cfi_location, last_read)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    book_id,
                    current_location,
                    progress_percent,
                    current_page,
                    total_pages,
                    cfi_location,
                    now
                ],
            )?;
            Some(conn.last_insert_rowid())
        };

        // Completion: only at/near the actual end of the book. When page info is
        // available we additionally require the last page to be reached; without
        // page info (EPUB/MOBI report chapter/scroll percentages only) the 98%
        // bar is the strictest signal available. 95%-mid-book no longer counts.
        let last_page_reached = match (current_page, total_pages) {
            (Some(cp), Some(tp)) => tp > 0 && cp >= tp,
            _ => false,
        };
        let is_finished = progress_percent >= 98.0
            && (total_pages.is_none() || last_page_reached);

        let current_status: Option<String> = conn
            .query_row(
                "SELECT reading_status FROM books WHERE id = ?1",
                params![book_id],
                |row| row.get(0),
            )
            .ok();

        // "on_hold"/"dropped" are manual-only statuses: never auto-flipped.
        // "completed" is preserved while progress still sits at the end of the
        // book, but a clearly diverged progress (re-read opened at an earlier
        // position, or a session that starts mid-book) flips it back to
        // "reading".
        let new_status = if is_finished {
            "completed"
        } else if matches!(
            current_status.as_deref(),
            Some("completed" | "on_hold" | "dropped")
        ) && progress_percent >= 95.0
        {
            // still at/near the end — preserve manual (or prior auto) status
            current_status.as_deref().unwrap()
        } else if matches!(current_status.as_deref(), Some("on_hold" | "dropped")) {
            current_status.as_deref().unwrap()
        } else if progress_percent > 0.0 {
            "reading"
        } else {
            current_status.as_deref().unwrap_or("planning")
        };

        conn.execute(
            "UPDATE books SET last_opened = ?1, reading_status = ?2 WHERE id = ?3",
            params![now, new_status, book_id],
        )?;

        Ok(ReadingProgress {
            id,
            book_id,
            current_location: current_location.to_string(),
            progress_percent,
            current_page,
            total_pages,
            cfi_location: cfi_location.map(|s| s.to_string()),
            last_read: now,
        })
    }

    // ==================== Annotations ====================

    pub fn get_annotations(conn: &Connection, book_id: i64) -> Result<Vec<Annotation>> {
        let mut stmt = conn.prepare(
            "SELECT id, book_id, type, location, cfi_range, selected_text, 
                    note_content, color, category_id, chapter_title, created_at, updated_at
             FROM annotations
             WHERE book_id = ?1
             ORDER BY created_at DESC",
        )?;

        let annotations = stmt
            .query_map(params![book_id], |row| {
                Ok(Annotation {
                    id: row.get(0)?,
                    book_id: row.get(1)?,
                    annotation_type: row.get(2)?,
                    location: row.get(3)?,
                    cfi_range: row.get(4)?,
                    selected_text: row.get(5)?,
                    note_content: row.get(6)?,
                    color: row.get(7)?,
                    category_id: row.get(8)?,
                    chapter_title: row.get(9)?,
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        Ok(annotations)
    }

    pub fn create_annotation(
        conn: &Connection,
        book_id: i64,
        annotation_type: &str,
        location: &str,
        cfi_range: Option<&str>,
        selected_text: Option<&str>,
        note_content: Option<&str>,
        color: &str,
        category_id: Option<i64>,
        chapter_title: Option<&str>,
    ) -> Result<Annotation> {
        let now = Utc::now().to_rfc3339();

        conn.execute(
            "INSERT INTO annotations 
             (book_id, type, location, cfi_range, selected_text, note_content, color, category_id, chapter_title, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
            params![
                book_id,
                annotation_type,
                location,
                cfi_range,
                selected_text,
                note_content,
                color,
                category_id,
                chapter_title,
                now,
                now
            ],
        )?;

        let id = conn.last_insert_rowid();

        Self::trigger_auto_sync(conn, book_id);

        Ok(Annotation {
            id: Some(id),
            book_id,
            annotation_type: annotation_type.to_string(),
            location: location.to_string(),
            cfi_range: cfi_range.map(String::from),
            selected_text: selected_text.map(String::from),
            note_content: note_content.map(String::from),
            color: color.to_string(),
            category_id,
            chapter_title: chapter_title.map(String::from),
            created_at: now.clone(),
            updated_at: now,
        })
    }

    pub fn update_annotation(
        conn: &Connection,
        id: i64,
        note_content: Option<&str>,
        color: Option<&str>,
        category_id: Option<i64>,
    ) -> Result<()> {
        let now = Utc::now().to_rfc3339();

        if let Some(content) = note_content {
            conn.execute(
                "UPDATE annotations SET note_content = ?1, updated_at = ?2 WHERE id = ?3",
                params![content, now, id],
            )?;
        }

        if let Some(c) = color {
            conn.execute(
                "UPDATE annotations SET color = ?1, updated_at = ?2 WHERE id = ?3",
                params![c, now, id],
            )?;
        }

        if let Some(cat_id) = category_id {
            conn.execute(
                "UPDATE annotations SET category_id = ?1, updated_at = ?2 WHERE id = ?3",
                params![cat_id, now, id],
            )?;
        }

        let book_id = conn
            .query_row(
                "SELECT book_id FROM annotations WHERE id = ?1",
                params![id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap_or(-1);
        if book_id != -1 {
            Self::trigger_auto_sync(conn, book_id);
        }

        Ok(())
    }

    pub fn delete_annotation(conn: &Connection, id: i64) -> Result<()> {
        let book_id = conn
            .query_row(
                "SELECT book_id FROM annotations WHERE id = ?1",
                params![id],
                |row| row.get::<_, i64>(0),
            )
            .unwrap_or(-1);
        conn.execute("DELETE FROM annotations WHERE id = ?1", params![id])?;

        if book_id != -1 {
            Self::trigger_auto_sync(conn, book_id);
        }

        Ok(())
    }

    // ==================== Annotation Categories ====================

    pub fn get_annotation_categories(conn: &Connection) -> Result<Vec<AnnotationCategory>> {
        let mut stmt = conn.prepare(
            "SELECT id, name, color, icon, sort_order, created_at
             FROM annotation_categories
             ORDER BY sort_order ASC",
        )?;

        let categories = stmt
            .query_map([], |row| {
                Ok(AnnotationCategory {
                    id: row.get(0)?,
                    name: row.get(1)?,
                    color: row.get(2)?,
                    icon: row.get(3)?,
                    sort_order: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        Ok(categories)
    }

    pub fn create_annotation_category(
        conn: &Connection,
        name: &str,
        color: &str,
        icon: Option<&str>,
    ) -> Result<AnnotationCategory> {
        let now = Utc::now().to_rfc3339();

        let max_order: i32 = conn
            .query_row(
                "SELECT COALESCE(MAX(sort_order), 0) FROM annotation_categories",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);

        conn.execute(
            "INSERT INTO annotation_categories (name, color, icon, sort_order, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![name, color, icon, max_order + 1, now],
        )?;

        let id = conn.last_insert_rowid();

        Ok(AnnotationCategory {
            id: Some(id),
            name: name.to_string(),
            color: color.to_string(),
            icon: icon.map(String::from),
            sort_order: max_order + 1,
            created_at: now,
        })
    }

    pub fn update_annotation_category(
        conn: &Connection,
        id: i64,
        name: Option<&str>,
        color: Option<&str>,
        icon: Option<&str>,
    ) -> Result<()> {
        if let Some(n) = name {
            conn.execute(
                "UPDATE annotation_categories SET name = ?1 WHERE id = ?2",
                params![n, id],
            )?;
        }
        if let Some(c) = color {
            conn.execute(
                "UPDATE annotation_categories SET color = ?1 WHERE id = ?2",
                params![c, id],
            )?;
        }
        if let Some(i) = icon {
            conn.execute(
                "UPDATE annotation_categories SET icon = ?1 WHERE id = ?2",
                params![i, id],
            )?;
        }
        Ok(())
    }

    pub fn delete_annotation_category(conn: &Connection, id: i64) -> Result<()> {
        conn.execute(
            "UPDATE annotations SET category_id = NULL WHERE category_id = ?1",
            params![id],
        )?;
        conn.execute(
            "DELETE FROM annotation_categories WHERE id = ?1",
            params![id],
        )?;
        Ok(())
    }

    // ==================== Global Annotation Search ====================

    pub fn search_annotations_global(
        conn: &Connection,
        query: &str,
        book_id: Option<i64>,
        annotation_type: Option<&str>,
        category_id: Option<i64>,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<AnnotationSearchResult>> {
        let fts_query = format!("\"{}\"", query.replace('"', "\"\""));

        let sql = r#"
            SELECT a.id, a.book_id, a.type, a.location, a.cfi_range, a.selected_text,
                   a.note_content, a.color, a.category_id, a.chapter_title, a.created_at, a.updated_at,
                   b.title,
                   COALESCE(
                       (SELECT GROUP_CONCAT(au.name, ', ') FROM authors au
                        JOIN books_authors ba ON au.id = ba.author_id
                        WHERE ba.book_id = b.id), ''
                   ) as author_names
            FROM annotations a
            JOIN annotations_fts fts ON a.id = fts.rowid
            JOIN books b ON a.book_id = b.id
            WHERE annotations_fts MATCH ?1 AND b.in_trash = 0
              AND (?2 IS NULL OR a.book_id = ?2)
              AND (?3 IS NULL OR a.type = ?3)
              AND (?4 IS NULL OR a.category_id = ?4)
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT ?5 OFFSET ?6
        "#;

        let mut stmt = conn.prepare(sql)?;
        let results = stmt
            .query_map(
                params![
                    fts_query,
                    book_id,
                    annotation_type,
                    category_id,
                    limit,
                    offset
                ],
                |row| {
                    Ok(AnnotationSearchResult {
                        annotation: Annotation {
                            id: row.get(0)?,
                            book_id: row.get(1)?,
                            annotation_type: row.get(2)?,
                            location: row.get(3)?,
                            cfi_range: row.get(4)?,
                            selected_text: row.get(5)?,
                            note_content: row.get(6)?,
                            color: row.get(7)?,
                            category_id: row.get(8)?,
                            chapter_title: row.get(9)?,
                            created_at: row.get(10)?,
                            updated_at: row.get(11)?,
                        },
                        book_title: row.get(12)?,
                        book_author: row.get(13)?,
                    })
                },
            )?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        Ok(results)
    }

    pub fn get_all_annotations(
        conn: &Connection,
        book_id: Option<i64>,
        annotation_type: Option<&str>,
        category_id: Option<i64>,
        limit: i64,
        offset: i64,
    ) -> Result<Vec<AnnotationSearchResult>> {
        let sql = r#"
            SELECT a.id, a.book_id, a.type, a.location, a.cfi_range, a.selected_text,
                   a.note_content, a.color, a.category_id, a.chapter_title, a.created_at, a.updated_at,
                   b.title,
                   COALESCE(
                       (SELECT GROUP_CONCAT(au.name, ', ') FROM authors au
                        JOIN books_authors ba ON au.id = ba.author_id
                        WHERE ba.book_id = b.id), ''
                   ) as author_names
            FROM annotations a
            JOIN books b ON a.book_id = b.id
            WHERE (?1 IS NULL OR a.book_id = ?1)
              AND (?2 IS NULL OR a.type = ?2)
              AND (?3 IS NULL OR a.category_id = ?3)
            ORDER BY a.created_at DESC, a.id DESC
            LIMIT ?4 OFFSET ?5
        "#;

        let mut stmt = conn.prepare(sql)?;
        let results = stmt
            .query_map(
                params![book_id, annotation_type, category_id, limit, offset],
                |row| {
                    Ok(AnnotationSearchResult {
                        annotation: Annotation {
                            id: row.get(0)?,
                            book_id: row.get(1)?,
                            annotation_type: row.get(2)?,
                            location: row.get(3)?,
                            cfi_range: row.get(4)?,
                            selected_text: row.get(5)?,
                            note_content: row.get(6)?,
                            color: row.get(7)?,
                            category_id: row.get(8)?,
                            chapter_title: row.get(9)?,
                            created_at: row.get(10)?,
                            updated_at: row.get(11)?,
                        },
                        book_title: row.get(12)?,
                        book_author: row.get(13)?,
                    })
                },
            )?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        Ok(results)
    }

    // ==================== Annotation Export ====================

    pub fn export_annotations(
        conn: &Connection,
        options: &AnnotationExportOptions,
    ) -> Result<AnnotationExportData> {
        let results = Self::get_all_annotations(conn, options.book_id, None, None, 10000, 0)?;

        let filtered: Vec<&AnnotationSearchResult> = results
            .iter()
            .filter(|r| {
                if let Some(ref types) = options.annotation_types {
                    if !types.contains(&r.annotation.annotation_type) {
                        return false;
                    }
                }
                if let Some(ref cats) = options.category_ids {
                    if let Some(cat_id) = r.annotation.category_id {
                        if !cats.contains(&cat_id) {
                            return false;
                        }
                    } else {
                        return false;
                    }
                }
                true
            })
            .collect();

        let annotation_count = filtered.len();

        let content = match options.format.as_str() {
            "json" => Self::export_as_json(&filtered, options.include_book_info),
            "text" => Self::export_as_text(&filtered, options.include_book_info),
            _ => Self::export_as_markdown(&filtered, options.include_book_info),
        };

        Ok(AnnotationExportData {
            content,
            format: options.format.clone(),
            annotation_count,
        })
    }

    fn export_as_markdown(
        annotations: &[&AnnotationSearchResult],
        include_book_info: bool,
    ) -> String {
        let mut output = String::from("# Annotations Export\n\n");
        let mut current_book = String::new();

        for result in annotations {
            if include_book_info && result.book_title != current_book {
                current_book = result.book_title.clone();
                output.push_str(&format!("## {}\n", result.book_title));
                if !result.book_author.is_empty() {
                    output.push_str(&format!("*by {}*\n", result.book_author));
                }
                output.push('\n');
            }

            if let Some(ref chapter) = result.annotation.chapter_title {
                output.push_str(&format!("### {}\n\n", chapter));
            }

            match result.annotation.annotation_type.as_str() {
                "highlight" => {
                    if let Some(ref text) = result.annotation.selected_text {
                        output.push_str(&format!("> {}\n\n", text));
                    }
                }
                "note" => {
                    if let Some(ref text) = result.annotation.selected_text {
                        output.push_str(&format!("> {}\n\n", text));
                    }
                    if let Some(ref note) = result.annotation.note_content {
                        output.push_str(&format!("**Note:** {}\n\n", note));
                    }
                }
                "bookmark" => {
                    output.push_str(&format!("Bookmark at {}\n\n", result.annotation.location));
                }
                _ => {}
            }

            output.push_str(&format!("*{}*\n\n---\n\n", result.annotation.created_at));
        }

        output
    }

    fn export_as_json(annotations: &[&AnnotationSearchResult], include_book_info: bool) -> String {
        let items: Vec<serde_json::Value> = annotations
            .iter()
            .map(|r| {
                let mut obj = serde_json::json!({
                    "type": r.annotation.annotation_type,
                    "text": r.annotation.selected_text,
                    "note": r.annotation.note_content,
                    "color": r.annotation.color,
                    "location": r.annotation.location,
                    "chapter": r.annotation.chapter_title,
                    "created_at": r.annotation.created_at,
                });
                if include_book_info {
                    obj["book_title"] = serde_json::json!(r.book_title);
                    obj["book_author"] = serde_json::json!(r.book_author);
                }
                obj
            })
            .collect();

        serde_json::to_string_pretty(&items).unwrap_or_else(|_| "[]".to_string())
    }

    fn export_as_text(annotations: &[&AnnotationSearchResult], include_book_info: bool) -> String {
        let mut output = String::from("ANNOTATIONS EXPORT\n==================\n\n");
        let mut current_book = String::new();

        for result in annotations {
            if include_book_info && result.book_title != current_book {
                current_book = result.book_title.clone();
                output.push_str(&format!("{}\n", result.book_title));
                if !result.book_author.is_empty() {
                    output.push_str(&format!("by {}\n", result.book_author));
                }
                output.push_str(&"-".repeat(40));
                output.push('\n');
            }

            let type_label = match result.annotation.annotation_type.as_str() {
                "highlight" => "HIGHLIGHT",
                "note" => "NOTE",
                "bookmark" => "BOOKMARK",
                other => other,
            };

            output.push_str(&format!("[{}] ", type_label));

            if let Some(ref text) = result.annotation.selected_text {
                output.push_str(&format!("\"{}\"", text));
            }

            if let Some(ref note) = result.annotation.note_content {
                output.push_str(&format!("\n  Note: {}", note));
            }

            output.push_str(&format!("\n  Date: {}\n\n", result.annotation.created_at));
        }

        output
    }

    // ==================== Reading Sessions & Statistics ====================

    pub fn start_reading_session(
        conn: &Connection,
        book_id: i64,
        pages_start: Option<i32>,
    ) -> Result<ReadingSession> {
        // Best-effort housekeeping: close sessions the app never ended (killed)
        // so they neither accumulate nor pollute future stats. Runs on every
        // new session start — the reader service has no other startup hook.
        Self::cleanup_stale_sessions(conn);

        let id = uuid::Uuid::new_v4().to_string();
        let now = Utc::now().to_rfc3339();

        // Backfill pages_start from the book's latest reading progress when not provided.
        let pages_start = match pages_start {
            Some(p) => Some(p),
            None => Self::latest_progress_page(conn, book_id)?,
        };

        conn.execute(
            "INSERT INTO reading_sessions (id, book_id, started_at, duration_seconds, pages_start, created_at)
             VALUES (?1, ?2, ?3, 0, ?4, ?5)",
            params![id, book_id, now, pages_start, now],
        )?;

        Ok(ReadingSession {
            id,
            book_id,
            started_at: now.clone(),
            ended_at: None,
            duration_seconds: 0,
            pages_start,
            pages_end: None,
            created_at: now,
        })
    }

    pub fn end_reading_session(
        conn: &Connection,
        session_id: &str,
        pages_end: Option<i32>,
    ) -> Result<()> {
        let now = Utc::now().to_rfc3339();

        // Backfill pages_end from the session's book's latest reading progress when not provided.
        let pages_end = match pages_end {
            Some(p) => Some(p),
            None => {
                let book_id: Option<i64> = conn
                    .query_row(
                        "SELECT book_id FROM reading_sessions WHERE id = ?1",
                        params![session_id],
                        |row| row.get(0),
                    )
                    .optional()?;
                match book_id {
                    Some(bid) => Self::latest_progress_page(conn, bid)?,
                    None => None,
                }
            }
        };

        // Calculate actual elapsed duration if duration_seconds wasn't updated or was smaller
        let (started_at, current_duration): (Option<String>, i64) = conn
            .query_row(
                "SELECT started_at, duration_seconds FROM reading_sessions WHERE id = ?1",
                params![session_id],
                |row| Ok((row.get(0)?, row.get(1).unwrap_or(0))),
            )
            .unwrap_or((None, 0));

        let final_duration = if let Some(started_str) = started_at {
            if let Ok(started_dt) = chrono::DateTime::parse_from_rfc3339(&started_str) {
                let elapsed = Utc::now().signed_duration_since(started_dt).num_seconds();
                if elapsed > 0 {
                    current_duration.max(elapsed.min(86400))
                } else {
                    current_duration
                }
            } else {
                current_duration
            }
        } else {
            current_duration
        };

        conn.execute(
            "UPDATE reading_sessions SET ended_at = ?1, pages_end = ?2, duration_seconds = ?3 WHERE id = ?4 AND ended_at IS NULL",
            params![now, pages_end, final_duration, session_id],
        )?;

        Ok(())
    }

    /// Close sessions left with `ended_at IS NULL` (app killed mid-reading)
    /// that started more than 12h ago. One statement, best-effort — failures
    /// are logged, never propagated. `ended_at = started_at` (zero duration)
    /// is the simplest honest value: we simply don't know how long it ran.
    fn cleanup_stale_sessions(conn: &Connection) {
        // started_at is stored as rfc3339; compute the cutoff in the same
        // format so the string comparison stays lexicographically valid.
        let cutoff = (Utc::now() - chrono::Duration::hours(12)).to_rfc3339();
        match conn.execute(
            "UPDATE reading_sessions
             SET ended_at = started_at
             WHERE ended_at IS NULL AND started_at < ?1",
            params![cutoff],
        ) {
            Ok(closed) if closed > 0 => {
                log::info!(
                    "Closed {} stale reading session(s) (ended_at IS NULL, >12h old)",
                    closed
                );
            }
            Ok(_) => {}
            Err(e) => log::warn!("Failed to close stale reading sessions: {}", e),
        }
    }

    /// Returns the latest `current_page` from reading_progress for a book, or None.
    fn latest_progress_page(conn: &Connection, book_id: i64) -> Result<Option<i32>> {
        let page: Option<i32> = conn
            .query_row(
                "SELECT current_page FROM reading_progress WHERE book_id = ?1",
                params![book_id],
                |row| row.get(0),
            )
            .optional()?;
        Ok(page)
    }

    pub fn heartbeat_reading_session(
        conn: &Connection,
        session_id: &str,
        duration_seconds: i64,
    ) -> Result<()> {
        conn.execute(
            "UPDATE reading_sessions SET duration_seconds = ?1 WHERE id = ?2 AND ended_at IS NULL",
            params![duration_seconds, session_id],
        )?;

        Ok(())
    }

    pub fn get_daily_reading_stats(conn: &Connection, days: i32) -> Result<Vec<DailyReadingStats>> {
        let sql = r#"
            SELECT
                date(s.started_at, 'localtime') as read_date,
                SUM(s.duration_seconds) as total_seconds,
                COUNT(DISTINCT s.book_id) as books_count,
                COUNT(*) as sessions_count,
                SUM(CASE WHEN NOT (COALESCE(b.domain, '') IN ('manga', 'comics', 'manga_comics') OR LOWER(COALESCE(b.file_format, '')) IN ('cbz', 'cbr', 'zip', 'rar', '7z'))
                    THEN MAX(
                        COALESCE(s.pages_end, 0) - COALESCE(s.pages_start, 0),
                        CASE WHEN s.duration_seconds >= 60 THEN s.duration_seconds / 120 ELSE 0 END
                    )
                    ELSE 0 END) as book_pages_read,
                SUM(CASE WHEN (COALESCE(b.domain, '') IN ('manga', 'comics', 'manga_comics') OR LOWER(COALESCE(b.file_format, '')) IN ('cbz', 'cbr', 'zip', 'rar', '7z'))
                    THEN MAX(
                        COALESCE(s.pages_end, 0) - COALESCE(s.pages_start, 0),
                        CASE WHEN s.duration_seconds >= 30 THEN s.duration_seconds / 30 ELSE 0 END
                    )
                    ELSE 0 END) as manga_pages_read
            FROM reading_sessions s
            JOIN books b ON b.id = s.book_id
            WHERE s.started_at >= date('now', 'localtime', ?1 || ' days')
              AND (s.duration_seconds > 0 OR COALESCE(s.pages_end, 0) - COALESCE(s.pages_start, 0) > 0)
            GROUP BY date(s.started_at, 'localtime')
            ORDER BY read_date ASC
        "#;

        let days_param = format!("-{}", days);
        let mut stmt = conn.prepare(sql)?;
        let results = stmt
            .query_map(params![days_param], |row| {
                Ok(DailyReadingStats {
                    date: row.get(0)?,
                    total_seconds: row.get(1)?,
                    books_count: row.get(2)?,
                    sessions_count: row.get(3)?,
                    book_pages_read: row.get(4)?,
                    manga_pages_read: row.get(5)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        Ok(results)
    }

    pub fn get_book_reading_stats(conn: &Connection, book_id: i64) -> Result<BookReadingStats> {
        let sql = r#"
            SELECT
                COALESCE(SUM(duration_seconds), 0) as total_seconds,
                COUNT(*) as sessions_count,
                MAX(started_at) as last_read,
                CASE WHEN COUNT(*) > 0
                    THEN CAST(SUM(duration_seconds) AS REAL) / COUNT(*) / 60.0
                    ELSE 0.0
                END as average_session_minutes
            FROM reading_sessions
            WHERE book_id = ?1 AND duration_seconds > 0
        "#;

        let result = conn.query_row(sql, params![book_id], |row| {
            Ok(BookReadingStats {
                book_id,
                total_seconds: row.get(0)?,
                sessions_count: row.get(1)?,
                last_read: row.get(2)?,
                average_session_minutes: row.get(3)?,
            })
        })?;

        Ok(result)
    }

    pub fn get_reading_streak(conn: &Connection) -> Result<ReadingStreak> {
        let total_days: i32 = conn.query_row(
            "SELECT COUNT(DISTINCT date(started_at, 'localtime')) FROM reading_sessions WHERE duration_seconds > 0",
            [],
            |row| row.get(0),
        )?;

        let current_streak: i32 = conn.query_row(
            r#"
            WITH RECURSIVE dates AS (
                SELECT date('now', 'localtime') as d
                UNION ALL
                SELECT date(d, '-1 day') FROM dates
                WHERE EXISTS (
                    SELECT 1 FROM reading_sessions
                    WHERE date(started_at, 'localtime') = date(dates.d, '-1 day')
                      AND duration_seconds > 0
                )
            )
            SELECT COUNT(*) FROM dates
            WHERE EXISTS (
                SELECT 1 FROM reading_sessions
                WHERE date(started_at, 'localtime') = dates.d AND duration_seconds > 0
            )
            "#,
            [],
            |row| row.get(0),
        )?;

        let longest_streak: i32 = conn.query_row(
            r#"
            WITH reading_days AS (
                SELECT DISTINCT date(started_at, 'localtime') as d
                FROM reading_sessions
                WHERE duration_seconds > 0
            ),
            numbered AS (
                SELECT d, ROW_NUMBER() OVER (ORDER BY d) as rn
                FROM reading_days
            ),
            groups AS (
                SELECT d, date(d, '-' || rn || ' days') as grp
                FROM numbered
            )
            SELECT COALESCE(MAX(streak_len), 0) FROM (
                SELECT COUNT(*) as streak_len FROM groups GROUP BY grp
            )
            "#,
            [],
            |row| row.get(0),
        )?;

        Ok(ReadingStreak {
            current_streak,
            longest_streak,
            total_reading_days: total_days,
        })
    }

    pub fn get_reading_goal(conn: &Connection) -> Result<ReadingGoal> {
        let result = conn.query_row(
            "SELECT id, daily_minutes_target, is_active, created_at, updated_at, yearly_books_target
             FROM reading_goals WHERE is_active = 1 ORDER BY id DESC LIMIT 1",
            [],
            |row| {
                Ok(ReadingGoal {
                    id: row.get(0)?,
                    daily_minutes_target: row.get(1)?,
                    is_active: row.get::<_, i32>(2)? != 0,
                    created_at: row.get(3)?,
                    updated_at: row.get(4)?,
                    yearly_books_target: row.get(5).unwrap_or(None),
                })
            },
        );

        match result {
            Ok(goal) => Ok(goal),
            Err(rusqlite::Error::QueryReturnedNoRows) => Ok(ReadingGoal {
                id: None,
                daily_minutes_target: 30,
                yearly_books_target: None,
                is_active: true,
                created_at: Utc::now().to_rfc3339(),
                updated_at: Utc::now().to_rfc3339(),
            }),
            Err(e) => Err(e.into()),
        }
    }

    pub fn update_reading_goal(
        conn: &Connection,
        daily_minutes_target: i32,
        yearly_books_target: Option<i32>,
    ) -> Result<ReadingGoal> {
        let now = Utc::now().to_rfc3339();

        let updated = conn.execute(
            "UPDATE reading_goals SET daily_minutes_target = ?1, yearly_books_target = ?2, updated_at = ?3 WHERE is_active = 1",
            params![daily_minutes_target, yearly_books_target, now],
        )?;

        if updated == 0 {
            conn.execute(
                "INSERT INTO reading_goals (daily_minutes_target, yearly_books_target, is_active, created_at, updated_at)
                 VALUES (?1, ?2, 1, ?3, ?3)",
                params![daily_minutes_target, yearly_books_target, now],
            )?;
        }

        Self::get_reading_goal(conn)
    }

    pub fn get_today_reading_time(conn: &Connection) -> Result<i64> {
        let seconds: i64 = conn
            .query_row(
                "SELECT COALESCE(SUM(duration_seconds), 0)
                 FROM reading_sessions
                 WHERE date(started_at, 'localtime') = date('now', 'localtime') AND duration_seconds > 0",
                [],
                |row| row.get(0),
            )
            .unwrap_or(0);

        Ok(seconds)
    }

    pub fn get_reading_wrapped(conn: &Connection, year: i32) -> Result<ReadingWrappedData> {
        let start_str = if year <= 0 {
            "2000-01-01 00:00:00".to_string()
        } else {
            format!("{:04}-01-01 00:00:00", year)
        };
        let end_str = if year <= 0 {
            "2099-12-31 23:59:59".to_string()
        } else {
            format!("{:04}-12-31 23:59:59", year)
        };

        // 1. Overview metrics
        let overview_sql = r#"
            SELECT
                COALESCE(SUM(s.duration_seconds), 0) as total_seconds,
                COUNT(*) as total_sessions,
                COUNT(DISTINCT date(s.started_at, 'localtime')) as total_days,
                COALESCE(SUM(
                    CASE WHEN NOT (COALESCE(b.domain, '') IN ('manga', 'comics', 'manga_comics') OR LOWER(COALESCE(b.file_format, '')) IN ('cbz', 'cbr', 'zip', 'rar', '7z'))
                    THEN MAX(COALESCE(s.pages_end, 0) - COALESCE(s.pages_start, 0), CASE WHEN s.duration_seconds >= 60 THEN s.duration_seconds / 120 ELSE 0 END)
                    ELSE MAX(COALESCE(s.pages_end, 0) - COALESCE(s.pages_start, 0), CASE WHEN s.duration_seconds >= 30 THEN s.duration_seconds / 30 ELSE 0 END)
                    END
                ), 0) as total_pages
            FROM reading_sessions s
            LEFT JOIN books b ON b.id = s.book_id
            WHERE s.started_at >= ?1 AND s.started_at <= ?2 AND (s.duration_seconds > 0 OR COALESCE(s.pages_end, 0) - COALESCE(s.pages_start, 0) > 0)
        "#;

        let (total_seconds, total_sessions, total_reading_days, total_pages_read): (i64, i64, i64, i64) = conn.query_row(
            overview_sql,
            params![start_str, end_str],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )?;

        // 2. Books completed in that year
        let completed_sql = r#"
            SELECT COUNT(*)
            FROM books
            WHERE reading_status = 'completed'
              AND (
                (modified_date >= ?1 AND modified_date <= ?2)
                OR (last_opened >= ?1 AND last_opened <= ?2)
                OR (added_date >= ?1 AND added_date <= ?2)
              )
        "#;
        let books_completed: i64 = conn.query_row(completed_sql, params![start_str, end_str], |row| row.get(0))?;

        // 3. Top Books
        let top_books_sql = r#"
            SELECT
                b.id,
                b.title,
                (SELECT a.name FROM authors a JOIN books_authors ba ON ba.author_id = a.id WHERE ba.book_id = b.id ORDER BY ba.author_order ASC LIMIT 1) as author,
                b.cover_path,
                b.domain,
                b.file_format,
                COALESCE(SUM(s.duration_seconds), 0) as book_seconds,
                COUNT(s.id) as sessions_count,
                CASE WHEN b.reading_status = 'completed' THEN 1 ELSE 0 END as is_completed
            FROM reading_sessions s
            JOIN books b ON b.id = s.book_id
            WHERE s.started_at >= ?1 AND s.started_at <= ?2 AND s.duration_seconds > 0
            GROUP BY b.id
            ORDER BY book_seconds DESC
            LIMIT 5
        "#;

        let mut top_stmt = conn.prepare(top_books_sql)?;
        let top_books = top_stmt.query_map(params![start_str, end_str], |row| {
            Ok(WrappedTopBook {
                book_id: row.get(0)?,
                title: row.get(1)?,
                author: row.get(2)?,
                cover_path: row.get(3)?,
                domain: row.get(4)?,
                file_format: row.get(5)?,
                total_seconds: row.get(6)?,
                sessions_count: row.get(7)?,
                completed: row.get::<_, i32>(8)? != 0,
            })
        })?.collect::<std::result::Result<Vec<_>, _>>()?;

        // 4. Hourly distribution (24 buckets)
        let mut hourly_map = std::collections::HashMap::new();
        let hourly_sql = r#"
            SELECT
                CAST(strftime('%H', started_at) AS INTEGER) as h,
                COALESCE(SUM(duration_seconds), 0) as total_sec,
                COUNT(*) as count
            FROM reading_sessions
            WHERE started_at >= ?1 AND started_at <= ?2 AND duration_seconds > 0
            GROUP BY h
        "#;
        let mut h_stmt = conn.prepare(hourly_sql)?;
        let h_rows = h_stmt.query_map(params![start_str, end_str], |row| {
            Ok((row.get::<_, u32>(0)?, row.get::<_, i64>(1)?, row.get::<_, i64>(2)?))
        })?;
        for r in h_rows {
            if let Ok((h, sec, cnt)) = r {
                hourly_map.insert(h, (sec, cnt));
            }
        }

        let mut hourly_distribution = Vec::with_capacity(24);
        for h in 0..24 {
            let (sec, cnt) = hourly_map.get(&h).cloned().unwrap_or((0, 0));
            hourly_distribution.push(WrappedHourlyBucket {
                hour: h,
                total_seconds: sec,
                sessions_count: cnt,
            });
        }

        // 5. Weekday distribution (Sunday = 0 .. Saturday = 6)
        let day_names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
        let mut weekday_map = std::collections::HashMap::new();
        let weekday_sql = r#"
            SELECT
                CAST(strftime('%w', started_at) AS INTEGER) as w,
                COALESCE(SUM(duration_seconds), 0) as total_sec
            FROM reading_sessions
            WHERE started_at >= ?1 AND started_at <= ?2 AND duration_seconds > 0
            GROUP BY w
        "#;
        let mut w_stmt = conn.prepare(weekday_sql)?;
        let w_rows = w_stmt.query_map(params![start_str, end_str], |row| {
            Ok((row.get::<_, u32>(0)?, row.get::<_, i64>(1)?))
        })?;
        for r in w_rows {
            if let Ok((w, sec)) = r {
                weekday_map.insert(w, sec);
            }
        }

        let mut weekday_distribution = Vec::with_capacity(7);
        for w in 0..7 {
            let sec = weekday_map.get(&w).cloned().unwrap_or(0);
            weekday_distribution.push(WrappedWeekdayBucket {
                day: w,
                day_name: day_names[w as usize].to_string(),
                total_seconds: sec,
            });
        }

        // 6. Genre / Tag distribution
        let genre_sql = r#"
            SELECT
                t.name,
                COUNT(DISTINCT b.id) as book_count,
                COALESCE(SUM(s.duration_seconds), 0) as total_sec
            FROM reading_sessions s
            JOIN books b ON b.id = s.book_id
            JOIN books_tags bt ON bt.book_id = b.id
            JOIN tags t ON t.id = bt.tag_id
            WHERE s.started_at >= ?1 AND s.started_at <= ?2 AND s.duration_seconds > 0
            GROUP BY t.id
            ORDER BY total_sec DESC
            LIMIT 6
        "#;
        let mut g_stmt = conn.prepare(genre_sql)?;
        let mut genre_distribution = g_stmt.query_map(params![start_str, end_str], |row| {
            Ok(WrappedGenreStat {
                name: row.get(0)?,
                count: row.get(1)?,
                total_seconds: row.get(2)?,
            })
        })?.collect::<std::result::Result<Vec<_>, _>>()?;

        // Fallback if no tags were assigned: categorize by domain/format
        if genre_distribution.is_empty() {
            let domain_sql = r#"
                SELECT
                    CASE
                        WHEN COALESCE(b.domain, '') IN ('manga', 'comics', 'manga_comics') OR LOWER(COALESCE(b.file_format, '')) IN ('cbz', 'cbr', 'zip') THEN 'Manga & Comics'
                        WHEN LOWER(COALESCE(b.file_format, '')) = 'pdf' THEN 'PDF Documents'
                        WHEN LOWER(COALESCE(b.file_format, '')) IN ('mobi', 'azw3') THEN 'MOBI / Kindle'
                        ELSE 'EPUB Novels'
                    END as category,
                    COUNT(DISTINCT b.id) as book_count,
                    COALESCE(SUM(s.duration_seconds), 0) as total_sec
                FROM reading_sessions s
                JOIN books b ON b.id = s.book_id
                WHERE s.started_at >= ?1 AND s.started_at <= ?2 AND s.duration_seconds > 0
                GROUP BY category
                ORDER BY total_sec DESC
            "#;
            let mut d_stmt = conn.prepare(domain_sql)?;
            genre_distribution = d_stmt.query_map(params![start_str, end_str], |row| {
                Ok(WrappedGenreStat {
                    name: row.get(0)?,
                    count: row.get(1)?,
                    total_seconds: row.get(2)?,
                })
            })?.collect::<std::result::Result<Vec<_>, _>>()?;
        }

        // 7. Longest streak in the year
        let streak_sql = r#"
            WITH reading_days AS (
                SELECT DISTINCT date(started_at, 'localtime') as d
                FROM reading_sessions
                WHERE duration_seconds > 0 AND started_at >= ?1 AND started_at <= ?2
            ),
            numbered AS (
                SELECT d, ROW_NUMBER() OVER (ORDER BY d) as rn
                FROM reading_days
            ),
            groups AS (
                SELECT d, date(d, '-' || rn || ' days') as grp
                FROM numbered
            )
            SELECT COALESCE(MAX(streak_len), 0) FROM (
                SELECT COUNT(*) as streak_len FROM groups GROUP BY grp
            )
        "#;
        let longest_streak: i32 = conn.query_row(streak_sql, params![start_str, end_str], |row| row.get(0)).unwrap_or(0);

        // 8. Calculate Rhythm & Persona
        let night_sec: i64 = hourly_distribution.iter().filter(|b| b.hour >= 22 || b.hour <= 4).map(|b| b.total_seconds).sum();
        let morning_sec: i64 = hourly_distribution.iter().filter(|b| b.hour >= 5 && b.hour <= 11).map(|b| b.total_seconds).sum();
        let afternoon_sec: i64 = hourly_distribution.iter().filter(|b| b.hour >= 12 && b.hour <= 16).map(|b| b.total_seconds).sum();
        let evening_sec: i64 = hourly_distribution.iter().filter(|b| b.hour >= 17 && b.hour <= 21).map(|b| b.total_seconds).sum();

        let max_sec = night_sec.max(morning_sec).max(afternoon_sec).max(evening_sec);
        let primary_rhythm = if max_sec == 0 {
            "Daytime Voyager".to_string()
        } else if max_sec == night_sec {
            "Night Owl".to_string()
        } else if max_sec == morning_sec {
            "Early Bird".to_string()
        } else if max_sec == afternoon_sec {
            "Afternoon Reader".to_string()
        } else {
            "Evening Luminary".to_string()
        };

        // Weekend vs Weekday ratio
        let weekend_sec = weekday_map.get(&0).cloned().unwrap_or(0) + weekday_map.get(&6).cloned().unwrap_or(0);
        let weekend_ratio = if total_seconds > 0 { weekend_sec as f64 / total_seconds as f64 } else { 0.0 };

        let (persona_title, persona_description) = if primary_rhythm == "Night Owl" && night_sec > 1800 {
            (
                "The Night Owl Scholar".to_string(),
                "You do your best reading under the quiet glow of midnight when the rest of the world has gone to sleep.".to_string(),
            )
        } else if weekend_ratio >= 0.55 && total_seconds > 3600 {
            (
                "The Weekend Binge-Reader".to_string(),
                "Busy weekdays, but when Saturday arrives you dive headfirst into stories and lose track of time.".to_string(),
            )
        } else if longest_streak >= 14 {
            (
                "The Daily Devotee".to_string(),
                "Unstoppable dedication. Reading is woven naturally into every single day of your life.".to_string(),
            )
        } else if books_completed >= 15 {
            (
                "The Voracious Marathoner".to_string(),
                "You conquer libraries at breakneck speed, devouring worlds and characters volume by volume.".to_string(),
            )
        } else if genre_distribution.len() >= 3 {
            (
                "The Eclectic Polymath".to_string(),
                "From immersive novels to rich visual manga, your literary appetite knows no boundaries.".to_string(),
            )
        } else {
            (
                "The Mindful Explorer".to_string(),
                "You savor every chapter and page, finding deep immersion and calm in your reading journeys.".to_string(),
            )
        };

        Ok(ReadingWrappedData {
            year,
            total_seconds,
            total_sessions,
            total_reading_days,
            total_pages_read,
            books_completed,
            top_books,
            hourly_distribution,
            weekday_distribution,
            genre_distribution,
            longest_streak,
            primary_rhythm,
            persona_title,
            persona_description,
        })
    }

    // ==================== Reader Settings ====================

    pub fn get_reader_settings(conn: &Connection, user_id: &str) -> Result<ReaderSettings> {
        let mut stmt = conn.prepare(
            "SELECT user_id, font_family, font_size, line_height, theme, page_mode, margin_size, updated_at
             FROM reader_settings
             WHERE user_id = ?1"
        )?;

        let result = stmt.query_row(params![user_id], |row| {
            Ok(ReaderSettings {
                id: None, // reader_settings uses user_id as primary key, no separate id column
                user_id: row.get(0)?,
                font_family: row.get(1)?,
                font_size: row.get(2)?,
                line_height: row.get(3)?,
                theme: row.get(4)?,
                page_mode: row.get(5)?,
                margin_size: row.get(6)?,
                updated_at: row.get(7)?,
            })
        });

        match result {
            Ok(settings) => Ok(settings),
            Err(rusqlite::Error::QueryReturnedNoRows) => {
                // Return default settings
                Ok(ReaderSettings {
                    id: None,
                    user_id: user_id.to_string(),
                    font_family: "serif".to_string(),
                    font_size: 16,
                    line_height: 1.6,
                    theme: "light".to_string(),
                    page_mode: "paginated".to_string(),
                    margin_size: 2,
                    updated_at: Utc::now().to_rfc3339(),
                })
            }
            Err(e) => Err(e.into()),
        }
    }

    pub fn save_reader_settings(
        conn: &Connection,
        user_id: &str,
        font_family: &str,
        font_size: i32,
        line_height: f64,
        theme: &str,
        page_mode: &str,
        margin_size: i32,
    ) -> Result<ReaderSettings> {
        let now = Utc::now().to_rfc3339();

        // Check if settings exist
        let existing = conn
            .query_row(
                "SELECT user_id FROM reader_settings WHERE user_id = ?1",
                params![user_id],
                |row| row.get::<_, String>(0),
            )
            .ok();

        if existing.is_some() {
            // Update existing
            conn.execute(
                "UPDATE reader_settings 
                 SET font_family = ?1, font_size = ?2, line_height = ?3, theme = ?4, 
                     page_mode = ?5, margin_size = ?6, updated_at = ?7
                 WHERE user_id = ?8",
                params![
                    font_family,
                    font_size,
                    line_height,
                    theme,
                    page_mode,
                    margin_size,
                    now,
                    user_id
                ],
            )?;
        } else {
            // Insert new
            conn.execute(
                "INSERT INTO reader_settings 
                 (user_id, font_family, font_size, line_height, theme, page_mode, margin_size, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    user_id,
                    font_family,
                    font_size,
                    line_height,
                    theme,
                    page_mode,
                    margin_size,
                    now
                ],
            )?;
        }

        Ok(ReaderSettings {
            id: None, // reader_settings uses user_id as primary key, no separate id column
            user_id: user_id.to_string(),
            font_family: font_family.to_string(),
            font_size,
            line_height,
            theme: theme.to_string(),
            page_mode: page_mode.to_string(),
            margin_size,
            updated_at: now,
        })
    }

    // ==================== Auto-Sync Logic ====================

    pub fn trigger_auto_sync(conn: &Connection, book_id: i64) {
        let prefs_result = conn.query_row(
            "SELECT auto_export_annotations, annotations_export_path, annotations_export_format FROM user_preferences WHERE id = 1",
            [],
            |row| Ok((
                row.get::<_, bool>(0).unwrap_or(false),
                row.get::<_, String>(1).unwrap_or_default(),
                row.get::<_, String>(2).unwrap_or_else(|_| "markdown".to_string()),
            ))
        );

        if let Ok((enabled, path, format)) = prefs_result {
            if enabled && !path.is_empty() {
                let options = AnnotationExportOptions {
                    format: format.clone(),
                    book_id: Some(book_id),
                    annotation_types: None,
                    category_ids: None,
                    include_book_info: true,
                };

                if let Ok(export_data) = Self::export_annotations(conn, &options) {
                    if let Ok(book_title) = conn.query_row(
                        "SELECT title FROM books WHERE id = ?1",
                        params![book_id],
                        |row| row.get::<_, String>(0),
                    ) {
                        let safe_title = book_title
                            .replace(|c: char| !c.is_alphanumeric() && c != ' ' && c != '-', "_");
                        let ext = match format.as_str() {
                            "json" => "json",
                            "text" => "txt",
                            _ => "md",
                        };

                        let file_path =
                            std::path::Path::new(&path).join(format!("{}.{}", safe_title, ext));

                        if let Err(e) = std::fs::write(&file_path, export_data.content) {
                            log::error!(
                                "Failed to auto-sync annotations to {:?}: {}",
                                file_path,
                                e
                            );
                        } else {
                            log::info!("Auto-synced annotations to {:?}", file_path);
                        }
                    }
                }
            }
        }
    }
}

// ==================== Native Open Path + Explicit Conversion ====================

/// Formats the renderer pipeline can open natively (no conversion, no DB rewrite).
///
/// Mirrors the frontend NATIVE_READER_FORMATS map: epub → PremiumEpubReader,
/// pdf → PdfReader, cbz/cbr/zip/rar → MangaReader, everything else → GenericHtmlReader.
pub fn is_native_readable_format(ext: &str) -> bool {
    matches!(
        ext,
        "epub"
            | "pdf"
            | "mobi"
            | "azw"
            | "azw3"
            | "cbz"
            | "cbr"
            | "zip"
            | "rar"
            | "docx"
            | "doc"
            | "fb2"
            | "txt"
            | "text"
            | "html"
            | "htm"
            | "xhtml"
            | "md"
            | "markdown"
            | "mp3"
            | "m4b"
            | "m4a"
            | "ogg"
            | "flac"
            | "wav"
            | "audio"
    )
}

/// Decision produced by `resolve_book_open_path`.
#[derive(Debug, Clone)]
pub enum BookOpenPath {
    /// Return this path to the renderer as-is — the original file.
    Native(String),
    /// Format has no native reader — the command layer may run the legacy
    /// convert-to-EPUB fallback.
    NeedsConversion {
        path: std::path::PathBuf,
        format: String,
    },
}

/// Resolve the path a book should be opened with.
///
/// For every native-readable format this returns the ORIGINAL file path and
/// never rewrites the DB row. Only formats outside the native set fall through
/// to `NeedsConversion`.
pub fn resolve_book_open_path(db: &Database, book_id: i64) -> Result<BookOpenPath> {
    let conn = db.get_connection()?;
    let (file_path, file_format): (String, String) = conn
        .query_row(
            "SELECT file_path, file_format FROM books WHERE id = ?1",
            params![book_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|_| ShioriError::BookNotFound(format!("Book {} not found", book_id)))?;

    let ext = file_format.to_lowercase();
    if is_native_readable_format(&ext) {
        Ok(BookOpenPath::Native(file_path))
    } else {
        Ok(BookOpenPath::NeedsConversion {
            path: std::path::PathBuf::from(&file_path),
            format: ext,
        })
    }
}

/// Result of an explicit, non-destructive conversion.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ConvertResult {
    pub new_path: String,
    pub new_format: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub report: Option<serde_json::Value>,
}

/// Explicit "convert to EPUB" — user-triggered only.
///
/// Runs the existing conversion engine synchronously (same path as the legacy
/// `convert_and_replace_book`), emits the same `conversion:progress` events the
/// frontend ConversionJobTracker/AutoConvertDialog already listen to, and NEVER
/// touches the DB row or the original file. The output lands in a fresh temp
/// cache directory.
///
/// `app_handle` is optional so unit tests can exercise this without a Tauri app;
/// when `None` no progress events are emitted.
pub async fn convert_book_to_epub(
    db: &Database,
    book_id: i64,
    app_handle: Option<&tauri::AppHandle>,
) -> Result<ConvertResult> {
    let conn = db.get_connection()?;
    let (title, file_path, file_format): (String, String, String) = conn
        .query_row(
            "SELECT title, file_path, file_format FROM books WHERE id = ?1",
            params![book_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|_| ShioriError::BookNotFound(format!("Book {} not found", book_id)))?;
    drop(conn);

    let source = std::path::PathBuf::from(&file_path);
    let source_format = file_format.to_lowercase();

    if !source.exists() {
        return Err(ShioriError::FileNotFound { path: file_path });
    }

    if !crate::services::conversion_engine::can_convert(&source_format, "epub") {
        return Err(ShioriError::Other(format!(
            "Conversion from {} to EPUB is not supported",
            source_format.to_uppercase()
        )));
    }

    // Durable output dir under the app-data "converted" folder — the
    // converted EPUB is auto-imported into the library, so it must survive
    // reboots (unlike /tmp). Unique subfolder per run to avoid collisions.
    let app_data = app_handle
        .map(|h| h.path().app_data_dir().ok())
        .flatten()
        .unwrap_or_else(std::env::temp_dir);
    let converted_root = app_data.join("converted");
    std::fs::create_dir_all(&converted_root).map_err(|e| ShioriError::Other(e.to_string()))?;
    let temp_dir = converted_root.join(format!("conv_{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&temp_dir).map_err(|e| ShioriError::Other(e.to_string()))?;

    let target = temp_dir
        .join(source.file_stem().unwrap_or_default())
        .with_extension("epub");

    log::info!(
        "[ConvertBook] Converting book {} ({}) from {} → EPUB (non-destructive)",
        book_id,
        title,
        source_format.to_uppercase()
    );

    let progress_cb = app_handle.map(|app| {
        let app = app.clone();
        let fmt_for_cb = source_format.clone();
        std::sync::Arc::new(move |progress: u8, message: &str| {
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
        }) as std::sync::Arc<dyn Fn(u8, &str) + Send + Sync>
    });

    let convert_result = crate::services::conversion_engine::ConversionEngine::convert_direct(
        &source,
        &target,
        &source_format,
        "epub",
        Some(db),
        progress_cb,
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

    if !target.exists() {
        return Err(ShioriError::Other(
            "Conversion completed but output file was not created".to_string(),
        ));
    }

    log::info!("[ConvertBook] Done: {}", target.display());

    Ok(ConvertResult {
        new_path: target.to_string_lossy().to_string(),
        new_format: "epub".to_string(),
        report: conversion_report,
    })
}
