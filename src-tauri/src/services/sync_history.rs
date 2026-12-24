use anyhow::{ensure, Result};
use rusqlite::{Connection, Transaction};
use serde::Serialize;

#[derive(Serialize)]
pub struct Revision {
    id: i64,
    title: String,
    kind: String,
    saved_at: String,
    previous: String,
    current: String,
}

fn initialize(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS sync_revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
        annotation_id INTEGER REFERENCES annotations(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        saved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        snapshot TEXT NOT NULL
    )",
    )?;
    Ok(())
}

// TEMP triggers are connection-local. Install and remove inside the write
// transaction so rollback removes them too, including on pooled connections.
pub fn begin(tx: &Transaction) -> Result<()> {
    initialize(tx)?;
    tx.execute_batch("CREATE TEMP TRIGGER capture_progress BEFORE UPDATE ON main.reading_progress
    WHEN OLD.current_location IS NOT NEW.current_location OR OLD.progress_percent IS NOT NEW.progress_percent
        OR OLD.current_page IS NOT NEW.current_page OR OLD.cfi_location IS NOT NEW.cfi_location
    BEGIN
        INSERT INTO sync_revisions(book_id,kind,snapshot) VALUES (OLD.book_id,'progress',
        json_object('location',OLD.current_location,'percent',OLD.progress_percent,'page',OLD.current_page,
            'total',OLD.total_pages,'cfi',OLD.cfi_location,'status',(SELECT reading_status FROM books WHERE id=OLD.book_id)));
    END;
    CREATE TEMP TRIGGER capture_annotation BEFORE UPDATE ON main.annotations
    WHEN OLD.note_content IS NOT NEW.note_content OR OLD.selected_text IS NOT NEW.selected_text
        OR OLD.color IS NOT NEW.color OR OLD.location IS NOT NEW.location OR OLD.cfi_range IS NOT NEW.cfi_range
    BEGIN
        INSERT INTO sync_revisions(book_id,annotation_id,kind,snapshot) VALUES (OLD.book_id,OLD.id,OLD.type,
        json_object('location',OLD.location,'cfi',OLD.cfi_range,'text',OLD.selected_text,'note',OLD.note_content,'color',OLD.color));
    END;")?;
    Ok(())
}

pub fn finish(tx: &Transaction) -> Result<()> {
    tx.execute_batch("DROP TRIGGER temp.capture_progress; DROP TRIGGER temp.capture_annotation;
      DELETE FROM sync_revisions WHERE id IN (SELECT id FROM sync_revisions ORDER BY id DESC LIMIT -1 OFFSET 200)")?;
    Ok(())
}

pub fn list(conn: &Connection) -> Result<Vec<Revision>> {
    initialize(conn)?;
    let mut stmt = conn.prepare(
        "SELECT h.id,b.title,h.kind,h.saved_at,
    CASE WHEN h.annotation_id IS NULL THEN printf('%.2f%%',snapshot->>'percent')
        ELSE coalesce(nullif(snapshot->>'note',''),snapshot->>'text',snapshot->>'location','') END,
    CASE WHEN h.annotation_id IS NULL THEN printf('%.2f%%',p.progress_percent)
        ELSE coalesce(nullif(a.note_content,''),a.selected_text,a.location,'') END
    FROM sync_revisions h JOIN books b ON b.id=h.book_id
    LEFT JOIN annotations a ON a.id=h.annotation_id AND a.book_id=b.id
    LEFT JOIN reading_progress p ON p.book_id=b.id
    WHERE b.in_trash=0 AND ((h.annotation_id IS NULL AND p.id IS NOT NULL) OR a.id IS NOT NULL)
    ORDER BY h.id DESC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(Revision {
            id: r.get(0)?,
            title: r.get(1)?,
            kind: r.get(2)?,
            saved_at: r.get(3)?,
            previous: r.get(4)?,
            current: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

pub fn restore(conn: &mut Connection, id: i64) -> Result<()> {
    let tx = conn.transaction()?;
    begin(&tx)?;
    let (book,annotation,data):(i64,Option<i64>,String)=tx.query_row(
        "SELECT book_id,annotation_id,snapshot FROM sync_revisions JOIN books b ON b.id=book_id WHERE sync_revisions.id=? AND b.in_trash=0",
        [id],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
    let now = chrono::Utc::now()
        .format("%Y-%m-%d %H:%M:%S%.3f")
        .to_string();
    if let Some(a) = annotation {
        ensure!(tx.execute("UPDATE annotations SET location=?1->>'location', cfi_range=?1->>'cfi',
            selected_text=?1->>'text', note_content=?1->>'note',color=?1->>'color',updated_at=?2 WHERE id=?3 AND book_id=?4",
            rusqlite::params![data,now,a,book])?==1,"Annotation no longer exists");
    } else {
        ensure!(tx.execute("UPDATE reading_progress SET current_location=?1->>'location',progress_percent=?1->>'percent',
            current_page=?1->>'page',total_pages=?1->>'total',cfi_location=?1->>'cfi',last_read=?2 WHERE book_id=?3",
            rusqlite::params![data,now,book])?==1,"Reading position no longer exists");
        tx.execute(
            "UPDATE books SET last_opened=?1,reading_status=?2->>'status' WHERE id=?3",
            rusqlite::params![now, data, book],
        )?;
    }
    finish(&tx)?;
    tx.commit()?;
    Ok(())
}
