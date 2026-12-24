use super::backup_service;
use crate::{
    db::Database,
    models::{BackupCategory, BackupSelection, RestoreSelection},
};
use anyhow::{ensure, Result};
use std::{fs, path::Path};

fn dates(dir: &Path) -> Result<Vec<String>> {
    let mut dates = Vec::new();
    for entry in fs::read_dir(dir)? {
        let entry = entry?;
        if !entry.file_type()?.is_file() {
            continue;
        }
        let name = entry.file_name();
        if let Some(day) = name.to_str().and_then(|s| s.strip_suffix(".shiori")) {
            if day.len() == 10 && chrono::NaiveDate::parse_from_str(day, "%Y-%m-%d").is_ok() {
                dates.push(day.to_owned());
            }
        }
    }
    dates.sort_unstable_by(|a, b| b.cmp(a));
    Ok(dates)
}

pub fn snapshot(db: &Database, root: &Path) -> Result<Vec<String>> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOCK
        .lock()
        .map_err(|_| anyhow::anyhow!("Backup unavailable"))?;
    let dir = root.join("reading-backups");
    fs::create_dir_all(&dir)?;
    let day = chrono::Local::now().date_naive().to_string();
    let path = dir.join(format!("{day}.shiori"));
    if !path.exists()
        && db.get_connection()?.query_row(
            "SELECT EXISTS(SELECT 1 FROM reading_progress)
        OR EXISTS(SELECT 1 FROM annotations) OR EXISTS(SELECT 1 FROM reading_sessions)",
            [],
            |r| r.get::<_, bool>(0),
        )?
    {
        let selection = BackupSelection {
            categories: vec![BackupCategory::Annotations, BackupCategory::Progress],
            ..Default::default()
        };
        let temp = dir.join("pending.tmp");
        backup_service::create_backup(db, root, &temp, &selection, None)?;
        fs::rename(temp, path)?;
    }
    let mut days = dates(&dir)?;
    for day in days.iter().skip(7) {
        fs::remove_file(dir.join(format!("{day}.shiori")))?;
    }
    days.truncate(7);
    Ok(days)
}

pub fn recover(db: &Database, root: &Path, day: &str) -> Result<u64> {
    let dir = root.join("reading-backups");
    ensure!(dates(&dir)?.iter().any(|s| s == day), "Backup not found");
    let report = backup_service::restore_backup(
        db,
        root,
        &dir.join(format!("{day}.shiori")),
        &RestoreSelection {
            categories: vec![BackupCategory::Annotations, BackupCategory::Progress],
            ..Default::default()
        },
    )?;
    ensure!(
        report.errors.is_empty(),
        "Some entries could not be recovered"
    );
    Ok(report.restored.values().sum())
}

#[test]
fn restores_missing_progress_without_overwriting_changes() {
    let t = tempfile::tempdir().unwrap();
    let db = Database::new(t.path().join("test.db")).unwrap();
    assert!(snapshot(&db, t.path()).unwrap().is_empty());
    let c = db.get_connection().unwrap();
    c.execute_batch("INSERT INTO books(uuid,title,file_path,file_format) VALUES('id','Sample','file.epub','epub');
        INSERT INTO reading_progress(book_id,current_location,progress_percent) SELECT id,'chapter',45 FROM books;
        INSERT INTO annotations(book_id,type,location,note_content) SELECT id,'note','ch1','sample note' FROM books;").unwrap();
    let days = snapshot(&db, t.path()).unwrap();
    c.execute_batch("DELETE FROM reading_progress; UPDATE annotations SET note_content='new';")
        .unwrap();
    assert_eq!(snapshot(&db, t.path()).unwrap(), days);
    assert!(recover(&db, t.path(), "../invalid").is_err());
    recover(&db, t.path(), &days[0]).unwrap();
    assert_eq!(
        c.query_row("SELECT current_location FROM reading_progress", [], |r| {
            r.get::<_, String>(0)
        })
        .unwrap(),
        "chapter"
    );
    assert_eq!(
        c.query_row("SELECT note_content FROM annotations", [], |r| r
            .get::<_, String>(0))
            .unwrap(),
        "new"
    );
}
