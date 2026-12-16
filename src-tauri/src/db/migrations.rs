/// Database Migration System
///
/// Handles versioned schema migrations for adding new features like multi-format support,
/// RSS feeds, book sharing, and conversion tracking.
///
/// Each migration runs inside a SAVEPOINT so that if it fails, the database
/// is rolled back to its pre-migration state rather than left half-applied.
use rusqlite::{Connection, Result};
use sha2::{Digest, Sha256};

pub struct MigrationManager<'a> {
    conn: &'a Connection,
}

impl<'a> MigrationManager<'a> {
    pub fn new(conn: &'a Connection) -> Self {
        Self { conn }
    }

    /// Run all pending migrations
    pub fn run_migrations(&self) -> Result<()> {
        // Create migrations table if it doesn't exist
        self.ensure_migrations_table()?;

        let current_version = self.get_schema_version()?;
        log::info!("[Migration] Current schema version: {}", current_version);

        // Each migration is wrapped in run_in_savepoint so partial failures
        // roll back cleanly instead of leaving the DB in a broken state.
        if current_version < 2 {
            self.run_in_savepoint("v2", |mgr| mgr.migrate_to_v2())?;
        }
        if current_version < 3 {
            self.run_in_savepoint("v3", |mgr| mgr.migrate_to_v3())?;
        }
        if current_version < 4 {
            self.run_in_savepoint("v4", |mgr| mgr.migrate_to_v4())?;
        }
        if current_version < 5 {
            self.run_in_savepoint("v5", |mgr| mgr.migrate_to_v5())?;
        }
        if current_version < 6 {
            self.run_in_savepoint("v6", |mgr| mgr.migrate_to_v6())?;
        }
        if current_version < 7 {
            self.run_in_savepoint("v7", |mgr| mgr.migrate_to_v7())?;
        }
        if current_version < 8 {
            self.run_in_savepoint("v8", |mgr| mgr.migrate_to_v8())?;
        }
        if current_version < 9 {
            self.run_in_savepoint("v9", |mgr| mgr.migrate_to_v9())?;
        }
        if current_version < 10 {
            self.run_in_savepoint("v10", |mgr| mgr.migrate_to_v10())?;
        }
        if current_version < 11 {
            self.run_in_savepoint("v11", |mgr| mgr.migrate_to_v11())?;
        }
        if current_version < 12 {
            self.run_in_savepoint("v12", |mgr| mgr.migrate_to_v12())?;
        }
        if current_version < 13 {
            self.run_in_savepoint("v13", |mgr| mgr.migrate_to_v13())?;
        }
        if current_version < 14 {
            self.run_in_savepoint("v14", |mgr| mgr.migrate_to_v14())?;
        }
        if current_version < 15 {
            self.run_in_savepoint("v15", |mgr| mgr.migrate_to_v15())?;
        }
        if current_version < 16 {
            self.run_in_savepoint("v16", |mgr| mgr.migrate_to_v16())?;
        }
        if current_version < 17 {
            self.run_in_savepoint("v17", |mgr| mgr.migrate_to_v17())?;
        }
        if current_version < 18 {
            self.run_in_savepoint("v18", |mgr| mgr.migrate_to_v18())?;
        }
        if current_version < 19 {
            self.run_in_savepoint("v19", |mgr| mgr.migrate_to_v19())?;
        }
        if current_version < 20 {
            self.run_in_savepoint("v20", |mgr| mgr.migrate_to_v20())?;
        }
        if current_version < 21 {
            self.run_in_savepoint("v21", |mgr| mgr.migrate_to_v21())?;
        }
        if current_version < 22 {
            self.run_in_savepoint("v22", |mgr| mgr.migrate_to_v22())?;
        }
        if current_version < 23 {
            self.run_in_savepoint("v23", |mgr| mgr.migrate_to_v23())?;
        }
        if current_version < 24 {
            self.run_in_savepoint("v24", |mgr| mgr.migrate_to_v24())?;
        }
        if current_version < 25 {
            self.run_in_savepoint("v25", |mgr| mgr.migrate_to_v25())?;
        }
        if current_version < 26 {
            self.run_in_savepoint("v26", |mgr| mgr.migrate_to_v26())?;
        }
        if current_version < 27 {
            self.run_in_savepoint("v27", |mgr| mgr.migrate_to_v27())?;
        }
        if current_version < 28 {
            self.run_in_savepoint("v28", |mgr| mgr.migrate_to_v28())?;
        }
        if current_version < 29 {
            self.run_in_savepoint("v29", |mgr| mgr.migrate_to_v29())?;
        }
        if current_version < 30 {
            self.run_in_savepoint("v30", |mgr| mgr.migrate_to_v30())?;
        }
        if current_version < 31 {
            self.run_in_savepoint("v31", |mgr| mgr.migrate_v31())?;
        }
        if current_version < 32 {
            self.run_in_savepoint("v32", |mgr| mgr.migrate_to_v32())?;
        }
        if current_version < 33 {
            self.run_in_savepoint("v33", |mgr| mgr.migrate_to_v33())?;
        }
        if current_version < 34 {
            self.run_in_savepoint("v34", |mgr| mgr.migrate_to_v34())?;
        }
        if current_version < 35 {
            self.run_in_savepoint("v35", |mgr| mgr.migrate_to_v35())?;
        }
        if current_version < 36 {
            self.run_in_savepoint("v36", |mgr| mgr.migrate_to_v36())?;
        }
        if current_version < 37 {
            self.run_in_savepoint("v37", |mgr| mgr.migrate_to_v37())?;
        }
        if current_version < 38 {
            self.run_in_savepoint("v38", |mgr| mgr.migrate_to_v38())?;
        }
        if current_version < 39 {
            self.run_in_savepoint("v39", |mgr| mgr.migrate_to_v39())?;
        }
        if current_version < 40 {
            self.run_in_savepoint("v40", |mgr| mgr.migrate_to_v40())?;
        }
        if current_version < 41 {
            self.run_in_savepoint("v41", |mgr| mgr.migrate_to_v41())?;
        }
        if current_version < 42 {
            self.run_in_savepoint("v42", |mgr| mgr.migrate_to_v42())?;
        }
        if current_version < 43 {
            self.run_in_savepoint("v43", |mgr| mgr.migrate_to_v43())?;
        }
        if current_version < 44 {
            self.run_in_savepoint("v44", |mgr| mgr.migrate_to_v44())?;
        }
        if current_version < 45 {
            self.run_in_savepoint("v45", |mgr| mgr.migrate_to_v45())?;
        }
        if current_version < 46 {
            self.run_in_savepoint("v46", |mgr| mgr.migrate_to_v46())?;
        }
        if current_version < 47 {
            self.run_in_savepoint("v47", |mgr| mgr.migrate_to_v47())?;
        }
        if current_version < 48 {
            self.run_in_savepoint("v48", |mgr| mgr.migrate_to_v48())?;
        }
        if current_version < 49 {
            self.run_in_savepoint("v49", |mgr| mgr.migrate_to_v49())?;
        }
        if current_version < 50 {
            self.run_in_savepoint("v50", |mgr| mgr.migrate_to_v50())?;
        }
        if current_version < 51 {
            self.run_in_savepoint("v51", |mgr| mgr.migrate_to_v51())?;
        }
        if current_version < 52 {
            self.run_in_savepoint("v52", |mgr| mgr.migrate_to_v52())?;
        }
        if current_version < 53 {
            self.run_in_savepoint("v53", |mgr| mgr.migrate_to_v53())?;
        }
        if current_version < 54 {
            self.run_in_savepoint("v54", |mgr| mgr.migrate_to_v54())?;
        }
        if current_version < 55 {
            self.run_in_savepoint("v55", |mgr| mgr.migrate_to_v55())?;
        }

        // Always ensure the FTS table has the correct schema.
        // Previous buggy code in initialize_schema would drop and recreate
        // the FTS table with only 3 columns on every startup, breaking the
        // 6-column schema created by v3 migration.
        self.ensure_fts_schema()?;

        // Sync PRAGMA user_version to the highest applied migration. v2..v30
        // called set_schema_version inside their bodies but v31+ never did, so
        // user_version was stuck at 30 and v31..v44 re-ran on every startup
        // (idempotent today, but a landmine for future non-idempotent
        // migrations). Tracked via schema_migrations so this never hardcodes
        // the latest version — a future v45 records itself and is picked up
        // automatically. Never downgrade: only bump when a higher version was
        // recorded this run (or earlier).
        let max_recorded: i32 = self
            .conn
            .query_row("SELECT COALESCE(MAX(version), 0) FROM schema_migrations", [], |row| {
                row.get(0)
            })?;
        if max_recorded > current_version {
            self.set_schema_version(max_recorded)?;
            log::info!(
                "[Migration] Synced PRAGMA user_version {} → {}",
                current_version,
                max_recorded
            );
        }

        log::info!("[Migration] All migrations applied successfully");
        Ok(())
    }

    /// Run a closure inside a SAVEPOINT. If the closure fails, the savepoint
    /// is rolled back so the database is not left in a half-migrated state.
    fn run_in_savepoint<F>(&self, name: &str, f: F) -> Result<()>
    where
        F: FnOnce(&MigrationManager) -> Result<()>,
    {
        let sp_name = format!("migration_{}", name);
        self.conn.execute_batch(&format!("SAVEPOINT {}", sp_name))?;

        match f(self) {
            Ok(()) => {
                self.conn
                    .execute_batch(&format!("RELEASE SAVEPOINT {}", sp_name))?;
                Ok(())
            }
            Err(e) => {
                log::error!("[Migration] {} failed: {}, rolling back", name, e);
                self.conn
                    .execute_batch(&format!("ROLLBACK TO SAVEPOINT {}", sp_name))?;
                // Release after rollback to clean up the savepoint
                self.conn
                    .execute_batch(&format!("RELEASE SAVEPOINT {}", sp_name))?;
                Err(e)
            }
        }
    }

    /// Ensure FTS5 table has the correct 6-column schema.
    /// If it exists with wrong columns, drop and recreate it.
    ///
    /// The drop + create + triggers + backfill run inside ONE transaction, so
    /// a mid-backfill failure (disk full, concurrent write) rolls the whole
    /// rebuild back instead of leaving a partially populated index that would
    /// silently drop books from search.
    fn ensure_fts_schema(&self) -> Result<()> {
        // Check if books_fts exists and has the right columns
        let has_publisher: bool = {
            let mut stmt = self.conn.prepare(
                "SELECT COUNT(*) FROM pragma_table_info('books_fts') WHERE name = 'publisher'",
            )?;
            let count: i32 = stmt.query_row([], |row| row.get(0))?;
            count > 0
        };

        let fts_exists = self.table_exists("books_fts")?;

        if !fts_exists || !has_publisher {
            log::info!("[Migration] Recreating FTS5 table with correct schema");

            // Drop + create + triggers + backfill run inside ONE transaction
            // (DDL is transactional in SQLite). If anything fails mid-way the
            // tx is dropped -> ROLLBACK, so the previous index stays intact
            // and the next startup retries cleanly.
            let tx = self.conn.unchecked_transaction()?;

            // Drop old table and all triggers
            tx.execute_batch(
                r#"
                DROP TRIGGER IF EXISTS books_fts_insert;
                DROP TRIGGER IF EXISTS books_fts_update;
                DROP TRIGGER IF EXISTS books_fts_delete;
                DROP TRIGGER IF EXISTS books_ai;
                DROP TRIGGER IF EXISTS books_ad;
                DROP TRIGGER IF EXISTS books_au;
                DROP TABLE IF EXISTS books_fts;
            "#,
            )?;

            // Create with correct schema
            self.conn.execute_batch(
                r#"
                CREATE VIRTUAL TABLE books_fts USING fts5(
                    title,
                    authors,
                    publisher,
                    description,
                    tags,
                    isbn,
                    tokenize='porter unicode61'
                );

                CREATE TRIGGER books_ai AFTER INSERT ON books BEGIN
                    INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                    SELECT new.id, new.title, 
                           (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a 
                            JOIN books_authors ba ON a.id = ba.author_id 
                            WHERE ba.book_id = new.id),
                           new.publisher,
                           new.notes,
                           (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t 
                            JOIN books_tags bt ON t.id = bt.tag_id 
                            WHERE bt.book_id = new.id),
                           new.isbn;
                END;
                
                CREATE TRIGGER books_ad AFTER DELETE ON books BEGIN
                    DELETE FROM books_fts WHERE rowid = old.id;
                END;
                
                CREATE TRIGGER books_au AFTER UPDATE ON books
                WHEN old.title IS NOT new.title
                  OR old.publisher IS NOT new.publisher
                  OR old.notes IS NOT new.notes
                  OR old.isbn IS NOT new.isbn
                BEGIN
                    DELETE FROM books_fts WHERE rowid = old.id;
                    INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                    SELECT new.id, new.title, 
                           (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a 
                            JOIN books_authors ba ON a.id = ba.author_id 
                            WHERE ba.book_id = new.id),
                           new.publisher,
                           new.notes,
                           (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t 
                            JOIN books_tags bt ON t.id = bt.tag_id 
                            WHERE bt.book_id = new.id),
                           new.isbn;
                END;

                -- Author/tag edits reindex the affected book (books_au cannot
                -- see junction-table changes; without these triggers FTS
                -- author/tag data went stale on edit).
                CREATE TRIGGER books_authors_ai AFTER INSERT ON books_authors BEGIN
                    DELETE FROM books_fts WHERE rowid = new.book_id;
                    INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                    SELECT b.id, b.title,
                           (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a
                            JOIN books_authors ba ON a.id = ba.author_id
                            WHERE ba.book_id = b.id),
                           b.publisher,
                           b.notes,
                           (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t
                            JOIN books_tags bt ON t.id = bt.tag_id
                            WHERE bt.book_id = b.id),
                           b.isbn
                    FROM books b WHERE b.id = new.book_id;
                END;

                CREATE TRIGGER books_authors_ad AFTER DELETE ON books_authors BEGIN
                    DELETE FROM books_fts WHERE rowid = old.book_id;
                    INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                    SELECT b.id, b.title,
                           (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a
                            JOIN books_authors ba ON a.id = ba.author_id
                            WHERE ba.book_id = b.id),
                           b.publisher,
                           b.notes,
                           (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t
                            JOIN books_tags bt ON t.id = bt.tag_id
                            WHERE bt.book_id = b.id),
                           b.isbn
                    FROM books b WHERE b.id = old.book_id;
                END;

                CREATE TRIGGER books_tags_ai AFTER INSERT ON books_tags BEGIN
                    DELETE FROM books_fts WHERE rowid = new.book_id;
                    INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                    SELECT b.id, b.title,
                           (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a
                            JOIN books_authors ba ON a.id = ba.author_id
                            WHERE ba.book_id = b.id),
                           b.publisher,
                           b.notes,
                           (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t
                            JOIN books_tags bt ON t.id = bt.tag_id
                            WHERE bt.book_id = b.id),
                           b.isbn
                    FROM books b WHERE b.id = new.book_id;
                END;

                CREATE TRIGGER books_tags_ad AFTER DELETE ON books_tags BEGIN
                    DELETE FROM books_fts WHERE rowid = old.book_id;
                    INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                    SELECT b.id, b.title,
                           (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a
                            JOIN books_authors ba ON a.id = ba.author_id
                            WHERE ba.book_id = b.id),
                           b.publisher,
                           b.notes,
                           (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t
                            JOIN books_tags bt ON t.id = bt.tag_id
                            WHERE bt.book_id = b.id),
                           b.isbn
                    FROM books b WHERE b.id = old.book_id;
                END;
            "#,
            )?;

            // Re-index existing books.
            //
            // Deliberately keep the column-mapped backfill instead of the
            // canonical `INSERT INTO books_fts(books_fts) VALUES('rebuild')`:
            // this is a REGULAR (non external-content) FTS5 table fed by
            // triggers with a custom mapping (books.notes -> description,
            // authors/tags via junction subqueries). The `rebuild` directive
            // only re-reads the freshly-created table's own (empty) shadow
            // content — it can never consult `books` — so it would leave the
            // index empty. The explicit backfill is the only way to rehydrate
            // it, and the surrounding transaction makes it atomic.
            if let Err(e) = tx.execute_batch(
                r#"
                INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                SELECT b.id, b.title,
                       (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a 
                        JOIN books_authors ba ON a.id = ba.author_id 
                        WHERE ba.book_id = b.id),
                       b.publisher,
                       b.notes,
                       (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t 
                        JOIN books_tags bt ON t.id = bt.tag_id 
                        WHERE bt.book_id = b.id),
                       b.isbn
                FROM books b;
            "#,
            ) {
                // tx drops here -> automatic ROLLBACK: never a partial FTS.
                log::error!(
                    "[Migration] FTS5 backfill failed: {} — rolling back; previous index left intact, next startup retries",
                    e
                );
                return Err(e);
            }

            tx.commit()?;
        }

        Ok(())
    }

    /// Ensure migrations tracking table exists
    fn ensure_migrations_table(&self) -> Result<()> {
        self.conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations (
                version INTEGER PRIMARY KEY,
                name TEXT NOT NULL,
                applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                checksum TEXT
            )",
            [],
        )?;
        Ok(())
    }

    /// Get current schema version
    fn get_schema_version(&self) -> Result<i32> {
        // Try to get from PRAGMA first
        let version: i32 = self
            .conn
            .pragma_query_value(None, "user_version", |row| row.get(0))?;

        if version > 0 {
            return Ok(version);
        }

        // Fall back to checking migrations table
        let result: Result<i32> = self.conn.query_row(
            "SELECT COALESCE(MAX(version), 1) FROM schema_migrations",
            [],
            |row| row.get(0),
        );

        Ok(result.unwrap_or(1))
    }

    /// Set schema version
    fn set_schema_version(&self, version: i32) -> Result<()> {
        self.conn.pragma_update(None, "user_version", version)?;
        Ok(())
    }

    /// Record migration application
    fn record_migration(&self, version: i32, name: &str, checksum: &str) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO schema_migrations (version, name, checksum) VALUES (?, ?, ?)",
            [&version.to_string(), name, checksum],
        )?;
        Ok(())
    }

    /// Calculate checksum for migration validation
    #[allow(dead_code)]
    fn calculate_checksum(sql: &str) -> String {
        let mut hasher = Sha256::new();
        hasher.update(sql.as_bytes());
        hex::encode(hasher.finalize())
    }

    /// Check if a column exists in a table
    fn column_exists(&self, table: &str, column: &str) -> Result<bool> {
        let mut stmt = self
            .conn
            .prepare(&format!("PRAGMA table_info({})", table))?;
        let exists = stmt
            .query_map([], |row| {
                let name: String = row.get(1)?;
                Ok(name)
            })?
            .any(|r| r.map(|n| n == column).unwrap_or(false));
        Ok(exists)
    }

    /// Check if a table exists
    fn table_exists(&self, table: &str) -> Result<bool> {
        let count: i32 = self.conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?",
            [table],
            |row| row.get(0),
        )?;
        Ok(count > 0)
    }

    /// Migration to v2: Multi-format support
    fn migrate_to_v2(&self) -> Result<()> {
        log::info!("[Migration] Applying v2: Multi-format support");

        // Add primary_format column if it doesn't exist (SQLite has no IF NOT EXISTS for ADD COLUMN)
        if !self.column_exists("books", "primary_format")? {
            self.conn.execute(
                "ALTER TABLE books ADD COLUMN primary_format TEXT DEFAULT 'epub'",
                [],
            )?;
        }

        // Update primary_format based on existing file_format
        self.conn.execute(
            "UPDATE books SET primary_format = file_format WHERE primary_format IS NULL OR primary_format = 'epub'",
            [],
        )?;

        // Create book_formats table for multi-format support
        let create_table_sql = r#"
            CREATE TABLE IF NOT EXISTS book_formats (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                book_id INTEGER NOT NULL,
                format TEXT NOT NULL CHECK(format IN (
                    'epub', 'pdf', 'mobi', 'azw3', 'fb2', 
                    'docx', 'txt', 'html', 'cbz', 'cbr'
                )),
                file_path TEXT NOT NULL,
                file_size INTEGER NOT NULL,
                file_hash TEXT NOT NULL UNIQUE,
                page_count INTEGER,
                word_count INTEGER,
                is_primary INTEGER DEFAULT 0,
                added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
            );
            
            CREATE INDEX IF NOT EXISTS idx_book_formats_book_id ON book_formats(book_id);
            CREATE INDEX IF NOT EXISTS idx_book_formats_format ON book_formats(format);
            CREATE INDEX IF NOT EXISTS idx_book_formats_hash ON book_formats(file_hash);
            CREATE INDEX IF NOT EXISTS idx_book_formats_primary ON book_formats(book_id, is_primary);
        "#;

        self.conn.execute_batch(create_table_sql)?;

        // Migrate existing books to book_formats table (only if not already migrated)
        if !self.table_exists("book_formats")? {
            // Table was just created, this shouldn't happen, but guard anyway
        } else {
            let count: i32 =
                self.conn
                    .query_row("SELECT COUNT(*) FROM book_formats", [], |row| row.get(0))?;
            if count == 0 {
                self.conn.execute_batch(
                    r#"
                    INSERT INTO book_formats (book_id, format, file_path, file_size, file_hash, 
                                              page_count, word_count, is_primary, added_at)
                    SELECT 
                        id, 
                        file_format, 
                        file_path, 
                        COALESCE(file_size, 0),
                        COALESCE(file_hash, ''),
                        page_count,
                        word_count,
                        1,
                        added_date
                    FROM books;
                "#,
                )?;
            }
        }

        self.set_schema_version(2)?;
        self.record_migration(2, "multi_format_support", "v2_multi_format_idempotent")?;

        log::info!("[Migration] v2 applied successfully");
        Ok(())
    }

    /// Migration to v3: RSS, Sharing, and Conversion
    fn migrate_to_v3(&self) -> Result<()> {
        log::info!("[Migration] Applying v3: RSS, Sharing, Conversion");

        // Step 1: RSS tables

        self.conn.execute_batch(r#"
            CREATE TABLE IF NOT EXISTS rss_feeds (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                url TEXT NOT NULL UNIQUE,
                title TEXT,
                description TEXT,
                last_checked TEXT,
                next_check TEXT,
                check_interval_hours INTEGER DEFAULT 12,
                failure_count INTEGER DEFAULT 0,
                is_active INTEGER DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            
            CREATE TABLE IF NOT EXISTS rss_articles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                feed_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                author TEXT,
                url TEXT,
                content TEXT NOT NULL DEFAULT '',
                summary TEXT,
                published TEXT,
                guid TEXT NOT NULL,
                is_read INTEGER DEFAULT 0,
                epub_book_id INTEGER,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (feed_id) REFERENCES rss_feeds(id) ON DELETE CASCADE,
                FOREIGN KEY (epub_book_id) REFERENCES books(id) ON DELETE SET NULL
            );
            
            CREATE INDEX IF NOT EXISTS idx_rss_articles_feed ON rss_articles(feed_id);
            CREATE INDEX IF NOT EXISTS idx_rss_articles_guid ON rss_articles(guid);
            CREATE INDEX IF NOT EXISTS idx_rss_feeds_active ON rss_feeds(is_active) WHERE is_active = 1;
        "#)?;

        // Step 2: Sharing tables

        self.conn.execute_batch(r#"
            CREATE TABLE IF NOT EXISTS shares (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                token TEXT NOT NULL UNIQUE,
                book_id INTEGER NOT NULL,
                format TEXT NOT NULL,
                password_hash TEXT,
                expires_at TEXT NOT NULL,
                max_accesses INTEGER,
                access_count INTEGER DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                revoked_at TEXT,
                FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
            );
            
            CREATE TABLE IF NOT EXISTS share_access_log (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                share_token TEXT NOT NULL,
                accessed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                ip_address TEXT,
                user_agent TEXT,
                success INTEGER DEFAULT 1,
                failure_reason TEXT
            );
            
            CREATE INDEX IF NOT EXISTS idx_shares_token ON shares(token);
            CREATE INDEX IF NOT EXISTS idx_shares_expires ON shares(expires_at);
            CREATE INDEX IF NOT EXISTS idx_shares_active ON shares(token, revoked_at) WHERE revoked_at IS NULL;
            CREATE INDEX IF NOT EXISTS idx_share_access_token ON share_access_log(share_token);
            CREATE INDEX IF NOT EXISTS idx_share_access_time ON share_access_log(accessed_at DESC);
        "#)?;

        // Step 3: Conversion tables

        self.conn.execute_batch(r#"
            CREATE TABLE IF NOT EXISTS conversion_jobs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                uuid TEXT NOT NULL UNIQUE,
                book_id INTEGER NOT NULL,
                source_format TEXT NOT NULL,
                target_format TEXT NOT NULL,
                source_path TEXT NOT NULL,
                target_path TEXT,
                status TEXT NOT NULL CHECK(status IN ('queued', 'processing', 'completed', 'failed', 'cancelled')),
                progress REAL DEFAULT 0.0,
                error_message TEXT,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                started_at TEXT,
                completed_at TEXT,
                FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
            );
            
            CREATE INDEX IF NOT EXISTS idx_conversion_jobs_uuid ON conversion_jobs(uuid);
            CREATE INDEX IF NOT EXISTS idx_conversion_jobs_status ON conversion_jobs(status);
            CREATE INDEX IF NOT EXISTS idx_conversion_jobs_book ON conversion_jobs(book_id);
            CREATE INDEX IF NOT EXISTS idx_conversion_jobs_queued ON conversion_jobs(status, created_at) 
                WHERE status = 'queued';
        "#)?;

        // Step 4: Cover cache table

        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS cover_cache (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                book_id INTEGER NOT NULL,
                size TEXT NOT NULL CHECK(size IN ('thumb', 'medium', 'full')),
                file_path TEXT NOT NULL,
                file_size INTEGER NOT NULL,
                width INTEGER NOT NULL,
                height INTEGER NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                last_accessed TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
            );
            
            CREATE INDEX IF NOT EXISTS idx_cover_cache_book ON cover_cache(book_id);
            CREATE INDEX IF NOT EXISTS idx_cover_cache_size ON cover_cache(book_id, size);
            CREATE INDEX IF NOT EXISTS idx_cover_cache_accessed ON cover_cache(last_accessed);
        "#,
        )?;

        // Step 5: Drop old FTS table and triggers, recreate with richer standalone schema

        self.conn.execute_batch(
            r#"
            DROP TRIGGER IF EXISTS books_fts_insert;
            DROP TRIGGER IF EXISTS books_fts_update;
            DROP TRIGGER IF EXISTS books_fts_delete;
            DROP TRIGGER IF EXISTS books_ai;
            DROP TRIGGER IF EXISTS books_ad;
            DROP TRIGGER IF EXISTS books_au;
            DROP TABLE IF EXISTS books_fts;
        "#,
        )?;

        self.conn.execute_batch(
            r#"
            CREATE VIRTUAL TABLE IF NOT EXISTS books_fts USING fts5(
                title,
                authors,
                publisher,
                description,
                tags,
                isbn,
                tokenize='porter unicode61'
            );
        "#,
        )?;

        // Step 6: FTS triggers

        self.conn.execute_batch(
            r#"
            CREATE TRIGGER IF NOT EXISTS books_ai AFTER INSERT ON books BEGIN
                INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                SELECT new.id, new.title, 
                       (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a 
                        JOIN books_authors ba ON a.id = ba.author_id 
                        WHERE ba.book_id = new.id),
                       new.publisher,
                       new.notes,
                       (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t 
                        JOIN books_tags bt ON t.id = bt.tag_id 
                        WHERE bt.book_id = new.id),
                       new.isbn;
            END;
            
            CREATE TRIGGER IF NOT EXISTS books_ad AFTER DELETE ON books BEGIN
                DELETE FROM books_fts WHERE rowid = old.id;
            END;
            
            CREATE TRIGGER IF NOT EXISTS books_au AFTER UPDATE ON books BEGIN
                DELETE FROM books_fts WHERE rowid = old.id;
                INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                SELECT new.id, new.title, 
                       (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a 
                        JOIN books_authors ba ON a.id = ba.author_id 
                        WHERE ba.book_id = new.id),
                       new.publisher,
                       new.notes,
                       (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t 
                        JOIN books_tags bt ON t.id = bt.tag_id 
                        WHERE bt.book_id = new.id),
                       new.isbn;
            END;
        "#,
        )?;

        self.set_schema_version(3)?;
        self.record_migration(3, "rss_sharing_conversion", "v3_rss_sharing_conversion")?;

        log::info!("[Migration] v3 applied successfully");
        Ok(())
    }

    /// Migration to v4: User Preferences & Onboarding System
    fn migrate_to_v4(&self) -> Result<()> {
        log::info!("[Migration] Applying v4: User Preferences & Onboarding");

        // Step 1: Onboarding state (singleton table)
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS onboarding_state (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                completed BOOLEAN DEFAULT 0,
                completed_at TEXT,
                version INTEGER DEFAULT 1,
                skipped_steps TEXT DEFAULT '[]'
            );
            
            INSERT OR IGNORE INTO onboarding_state (id) VALUES (1);
        "#,
        )?;

        // Step 2: User preferences (singleton table)
        self.conn.execute_batch(r#"
            CREATE TABLE IF NOT EXISTS user_preferences (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                
                -- Theme
                theme TEXT DEFAULT 'sepia' CHECK(theme IN ('black', 'white', 'rose-pine-moon', 'catppuccin-mocha', 'nord', 'dracula', 'tokyo-night', 'light', 'dark', 'system', 'sepia', 'high-contrast')),
                
                -- Book reading defaults
                book_font_family TEXT DEFAULT 'Merriweather',
                book_font_size INTEGER DEFAULT 18 CHECK(book_font_size BETWEEN 12 AND 32),
                book_line_height REAL DEFAULT 1.6 CHECK(book_line_height BETWEEN 1.2 AND 2.0),
                book_page_width INTEGER DEFAULT 720 CHECK(book_page_width BETWEEN 600 AND 900),
                book_scroll_mode TEXT DEFAULT 'paged' CHECK(book_scroll_mode IN ('paged', 'continuous')),
                book_justification TEXT DEFAULT 'justify' CHECK(book_justification IN ('left', 'justify')),
                book_paragraph_spacing INTEGER DEFAULT 16,
                book_animation_speed INTEGER DEFAULT 300 CHECK(book_animation_speed BETWEEN 100 AND 500),
                book_hyphenation BOOLEAN DEFAULT 1,
                book_custom_css TEXT DEFAULT '',
                
                -- Manga reading defaults
                manga_mode TEXT DEFAULT 'single' CHECK(manga_mode IN ('long-strip', 'single', 'double')),
                manga_direction TEXT DEFAULT 'ltr' CHECK(manga_direction IN ('ltr', 'rtl')),
                manga_margin_size INTEGER DEFAULT 0 CHECK(manga_margin_size BETWEEN 0 AND 100),
                manga_fit_width BOOLEAN DEFAULT 1,
                manga_background_color TEXT DEFAULT '#000000',
                manga_progress_bar TEXT DEFAULT 'bottom' CHECK(manga_progress_bar IN ('top', 'bottom', 'hidden')),
                manga_image_smoothing BOOLEAN DEFAULT 1,
                manga_preload_count INTEGER DEFAULT 3 CHECK(manga_preload_count BETWEEN 1 AND 5),
                manga_gpu_acceleration BOOLEAN DEFAULT 1,
                
                -- General settings
                auto_start BOOLEAN DEFAULT 0,
                default_import_path TEXT DEFAULT '',
                ui_density TEXT DEFAULT 'comfortable' CHECK(ui_density IN ('compact', 'comfortable')),
                accent_color TEXT DEFAULT '#4A9EFF',
                
                -- Metadata
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                version INTEGER DEFAULT 1
            );
            
            INSERT OR IGNORE INTO user_preferences (id) VALUES (1);
            
            -- Trigger: Update timestamp on change
            CREATE TRIGGER IF NOT EXISTS user_preferences_update
            AFTER UPDATE ON user_preferences
            BEGIN
                UPDATE user_preferences SET updated_at = CURRENT_TIMESTAMP WHERE id = 1;
            END;
        "#)?;

        // Step 3: Book preference overrides (per-book)
        self.conn.execute_batch(r#"
            CREATE TABLE IF NOT EXISTS book_preference_overrides (
                book_id INTEGER PRIMARY KEY,
                
                -- Only store overridden fields (sparse table)
                font_family TEXT,
                font_size INTEGER,
                line_height REAL,
                page_width INTEGER,
                scroll_mode TEXT,
                justification TEXT,
                paragraph_spacing INTEGER,
                animation_speed INTEGER,
                hyphenation BOOLEAN,
                custom_css TEXT,
                
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                
                FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
            );
            
            CREATE INDEX IF NOT EXISTS idx_book_overrides_book ON book_preference_overrides(book_id);
            
            -- Trigger: Update timestamp
            CREATE TRIGGER IF NOT EXISTS book_preference_overrides_update
            AFTER UPDATE ON book_preference_overrides
            BEGIN
                UPDATE book_preference_overrides 
                SET updated_at = CURRENT_TIMESTAMP 
                WHERE book_id = NEW.book_id;
            END;
        "#)?;

        // Step 4: Manga preference overrides (per-book)
        self.conn.execute_batch(r#"
            CREATE TABLE IF NOT EXISTS manga_preference_overrides (
                book_id INTEGER PRIMARY KEY,
                
                -- Only store overridden fields
                mode TEXT,
                direction TEXT,
                margin_size INTEGER,
                fit_width BOOLEAN,
                background_color TEXT,
                progress_bar TEXT,
                image_smoothing BOOLEAN,
                preload_count INTEGER,
                gpu_acceleration BOOLEAN,
                
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                
                FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
            );
            
            CREATE INDEX IF NOT EXISTS idx_manga_overrides_book ON manga_preference_overrides(book_id);
            
            -- Trigger: Update timestamp
            CREATE TRIGGER IF NOT EXISTS manga_preference_overrides_update
            AFTER UPDATE ON manga_preference_overrides
            BEGIN
                UPDATE manga_preference_overrides 
                SET updated_at = CURRENT_TIMESTAMP 
                WHERE book_id = NEW.book_id;
            END;
        "#)?;

        // Step 5: Library settings
        self.conn.execute_batch(r#"
            CREATE TABLE IF NOT EXISTS library_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                
                auto_scan_folders TEXT DEFAULT '[]',
                duplicate_detection_mode TEXT DEFAULT 'hash' CHECK(duplicate_detection_mode IN ('hash', 'isbn', 'title', 'off')),
                default_sort_field TEXT DEFAULT 'added_date',
                default_sort_order TEXT DEFAULT 'desc' CHECK(default_sort_order IN ('asc', 'desc')),
                
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
            
            INSERT OR IGNORE INTO library_settings (id) VALUES (1);
        "#)?;

        // Step 6: RSS settings
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS rss_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                
                auto_download BOOLEAN DEFAULT 0,
                download_schedule TEXT DEFAULT '0 * * * *',
                article_cleanup_days INTEGER DEFAULT 30,
                max_articles_per_feed INTEGER DEFAULT 100,
                
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
            
            INSERT OR IGNORE INTO rss_settings (id) VALUES (1);
        "#,
        )?;

        // Step 7: Conversion settings
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS conversion_settings (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                
                default_output_format TEXT DEFAULT 'epub',
                worker_thread_count INTEGER DEFAULT 2 CHECK(worker_thread_count BETWEEN 1 AND 8),
                profile_presets TEXT DEFAULT '{}',
                
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP
            );
            
            INSERT OR IGNORE INTO conversion_settings (id) VALUES (1);
        "#,
        )?;

        self.set_schema_version(4)?;
        self.record_migration(
            4,
            "user_preferences_onboarding",
            "v4_preferences_onboarding",
        )?;

        log::info!("[Migration] v4 applied successfully");
        Ok(())
    }

    /// Migration v5: Conversion job persistence + profiles
    ///
    /// v3 created `conversion_jobs` with `id INTEGER PRIMARY KEY AUTOINCREMENT`
    /// plus a separate `uuid TEXT UNIQUE` column. v5 needs `id TEXT PRIMARY KEY`
    /// (the UUID *is* the PK). If the old v3 schema exists, we migrate data
    /// into the new schema. `CREATE TABLE IF NOT EXISTS` would silently keep
    /// the old incompatible schema, so we must detect and handle the conflict.
    fn migrate_to_v5(&self) -> Result<()> {
        log::info!("[Migration] Applying v5: conversion_jobs + conversion_profiles");

        // Detect if conversion_jobs already exists with the old v3 schema
        // (v3 has a `uuid` column; v5 does not — it uses `id TEXT` as PK)
        let has_old_schema = self.table_exists("conversion_jobs")?
            && self.column_exists("conversion_jobs", "uuid")?;

        if has_old_schema {
            log::info!("[Migration] Detected old v3 conversion_jobs schema, migrating...");

            // Drop old indexes that reference the old table
            self.conn.execute_batch(
                r#"
                DROP INDEX IF EXISTS idx_conversion_jobs_uuid;
                DROP INDEX IF EXISTS idx_conversion_jobs_status;
                DROP INDEX IF EXISTS idx_conversion_jobs_book;
                DROP INDEX IF EXISTS idx_conversion_jobs_queued;
                "#,
            )?;

            // Rename old table, create new one, migrate data, drop old
            self.conn.execute_batch(
                r#"
                ALTER TABLE conversion_jobs RENAME TO _conversion_jobs_v3;

                CREATE TABLE conversion_jobs (
                    id             TEXT PRIMARY KEY,
                    book_id        INTEGER,
                    source_path    TEXT NOT NULL,
                    target_path    TEXT NOT NULL,
                    source_format  TEXT NOT NULL,
                    target_format  TEXT NOT NULL,
                    status         TEXT NOT NULL DEFAULT 'Queued',
                    progress       REAL NOT NULL DEFAULT 0.0,
                    error_message  TEXT,
                    created_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE SET NULL
                );

                INSERT OR IGNORE INTO conversion_jobs
                    (id, book_id, source_path, target_path, source_format, target_format,
                     status, progress, error_message, created_at, updated_at)
                SELECT
                    uuid, book_id, source_path,
                    COALESCE(target_path, ''),
                    source_format, target_format,
                    -- v3 stored lowercase statuses ('queued'/'processing'/...)
                    -- but the engine reads 'Queued'/'Processing' (see
                    -- conversion_engine::load_pending_jobs). Normalize so old
                    -- queued/processing jobs resume after the upgrade instead
                    -- of being invisible forever.
                    CASE status
                        WHEN 'queued' THEN 'Queued'
                        WHEN 'processing' THEN 'Processing'
                        WHEN 'completed' THEN 'Completed'
                        WHEN 'failed' THEN 'Failed'
                        WHEN 'cancelled' THEN 'Cancelled'
                        ELSE status
                    END,
                    progress, error_message,
                    created_at, created_at
                FROM _conversion_jobs_v3;

                DROP TABLE _conversion_jobs_v3;
                "#,
            )?;
        } else if !self.table_exists("conversion_jobs")? {
            // Fresh install — create new schema directly
            self.conn.execute_batch(
                r#"
                CREATE TABLE conversion_jobs (
                    id             TEXT PRIMARY KEY,
                    book_id        INTEGER,
                    source_path    TEXT NOT NULL,
                    target_path    TEXT NOT NULL,
                    source_format  TEXT NOT NULL,
                    target_format  TEXT NOT NULL,
                    status         TEXT NOT NULL DEFAULT 'Queued',
                    progress       REAL NOT NULL DEFAULT 0.0,
                    error_message  TEXT,
                    created_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at     TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE SET NULL
                );
                "#,
            )?;
        }
        // else: table exists with correct v5 schema already (idempotent re-run)

        // Create indexes (idempotent)
        self.conn.execute_batch(
            r#"
            CREATE INDEX IF NOT EXISTS idx_conv_jobs_status
                ON conversion_jobs(status);

            CREATE INDEX IF NOT EXISTS idx_conv_jobs_book
                ON conversion_jobs(book_id);
            "#,
        )?;

        // conversion_profiles: named presets for repeated conversions
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS conversion_profiles (
                id            INTEGER PRIMARY KEY AUTOINCREMENT,
                name          TEXT NOT NULL UNIQUE,
                source_format TEXT NOT NULL,
                target_format TEXT NOT NULL,
                options_json  TEXT NOT NULL DEFAULT '{}',
                created_at    TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            "#,
        )?;

        self.set_schema_version(5)?;
        self.record_migration(5, "conversion_jobs_profiles", "v5_conversion_persistence")?;

        log::info!("[Migration] v5 applied successfully");
        Ok(())
    }

    /// Migration v6: Online metadata enrichment
    fn migrate_to_v6(&self) -> Result<()> {
        log::info!("[Migration] Applying v6: online_metadata fields and metadata_cache");

        // Add metadata tracking fields to books
        if !self.column_exists("books", "anilist_id")? {
            self.conn.execute(
                "ALTER TABLE books ADD COLUMN anilist_id TEXT DEFAULT NULL",
                [],
            )?;
        }
        if !self.column_exists("books", "online_metadata_fetched")? {
            self.conn.execute(
                "ALTER TABLE books ADD COLUMN online_metadata_fetched INTEGER DEFAULT 0",
                [],
            )?;
        }
        if !self.column_exists("books", "metadata_source")? {
            self.conn.execute(
                "ALTER TABLE books ADD COLUMN metadata_source TEXT DEFAULT NULL",
                [],
            )?;
        }
        if !self.column_exists("books", "metadata_last_sync")? {
            self.conn.execute(
                "ALTER TABLE books ADD COLUMN metadata_last_sync TEXT DEFAULT NULL",
                [],
            )?;
        }

        // Create metadata cache table
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS metadata_cache (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                provider TEXT NOT NULL,
                query_hash TEXT NOT NULL,
                response_json TEXT NOT NULL,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                expires_at TEXT NOT NULL
            );

            CREATE UNIQUE INDEX IF NOT EXISTS idx_metadata_cache_lookup ON metadata_cache(provider, query_hash);
            CREATE INDEX IF NOT EXISTS idx_metadata_cache_expiry ON metadata_cache(expires_at);
            "#,
        )?;

        self.set_schema_version(6)?;
        self.record_migration(6, "online_metadata", "v6_online_metadata")?;

        log::info!("[Migration] v6 applied successfully");
        Ok(())
    }

    /// Migration v7: Onboarding and Advanced User Preferences
    fn migrate_to_v7(&self) -> Result<()> {
        log::info!("[Migration] Applying v7: Advanced Onboarding Preferences");

        // Add new onboarding columns to user_preferences
        let columns_to_add = vec![
            ("preferred_content_type", "TEXT DEFAULT 'both'"),
            ("ui_scale", "REAL DEFAULT 1.0"),
            ("performance_mode", "TEXT DEFAULT 'standard'"),
            ("metadata_mode", "TEXT DEFAULT 'online'"),
            ("auto_scan_enabled", "BOOLEAN DEFAULT TRUE"),
            ("default_manga_path", "TEXT DEFAULT NULL"),
        ];

        for (col_name, col_def) in columns_to_add {
            if !self.column_exists("user_preferences", col_name)? {
                let sql = format!(
                    "ALTER TABLE user_preferences ADD COLUMN {} {}",
                    col_name, col_def
                );
                match self.conn.execute(&sql, []) {
                    Ok(_) => log::debug!("Added column {} to user_preferences", col_name),
                    Err(e) => {
                        log::warn!("Failed to add column {}: {}", col_name, e);
                    }
                }
            }
        }

        self.set_schema_version(7)?;
        self.record_migration(7, "onboarding_preferences", "v7_onboarding")?;

        log::info!("[Migration] v7 applied successfully");
        Ok(())
    }

    /// Migration v8: Doodle overlay & enhanced reader preferences
    fn migrate_to_v8(&self) -> Result<()> {
        log::info!("[Migration] Applying v8: Doodles & Reader Enhancement Preferences");

        // Step 1: Doodle strokes storage
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS doodles (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                book_id INTEGER NOT NULL,
                page_number TEXT NOT NULL,
                strokes_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
            );

            CREATE UNIQUE INDEX IF NOT EXISTS idx_doodles_book_page
                ON doodles(book_id, page_number);

            CREATE INDEX IF NOT EXISTS idx_doodles_book
                ON doodles(book_id);

            CREATE TRIGGER IF NOT EXISTS doodles_update
            AFTER UPDATE ON doodles
            BEGIN
                UPDATE doodles SET updated_at = CURRENT_TIMESTAMP
                WHERE id = NEW.id;
            END;
            "#,
        )?;

        // Step 2: Add reader enhancement columns to user_preferences
        let columns_to_add = vec![
            ("page_flip_enabled", "BOOLEAN DEFAULT 1"),
            ("page_flip_speed", "INTEGER DEFAULT 400"),
            ("paper_theme_enabled", "BOOLEAN DEFAULT 0"),
            ("paper_texture_intensity", "REAL DEFAULT 0.08"),
            ("doodle_enabled", "BOOLEAN DEFAULT 1"),
            ("adaptive_mode", "TEXT DEFAULT 'auto'"),
        ];

        for (col_name, col_def) in columns_to_add {
            if !self.column_exists("user_preferences", col_name)? {
                let sql = format!(
                    "ALTER TABLE user_preferences ADD COLUMN {} {}",
                    col_name, col_def
                );
                match self.conn.execute(&sql, []) {
                    Ok(_) => log::debug!("Added column {} to user_preferences", col_name),
                    Err(e) => {
                        log::warn!("Failed to add column {}: {}", col_name, e);
                    }
                }
            }
        }

        self.set_schema_version(8)?;
        self.record_migration(8, "doodles_reader_enhancements", "v8_doodles_reader_prefs")?;

        log::info!("[Migration] v8 applied successfully");
        Ok(())
    }

    /// Migration v9: Fix RSS schema mismatch
    ///
    /// v3 created rss_feeds with columns (fetch_interval_hours, last_fetched, last_success)
    /// and rss_articles with (link, published_at, fetched_at) but RssService queries for
    /// (check_interval_hours, last_checked, next_check) and inserts (url, published, summary, created_at).
    /// This migration reconciles the schema by recreating both tables with the correct column names.
    fn migrate_to_v9(&self) -> Result<()> {
        log::info!("[Migration] Applying v9: Fix RSS schema mismatch");

        // --- Fix rss_feeds ---
        // Rename columns: fetch_interval_hours -> check_interval_hours,
        //                  last_fetched -> last_checked,
        //                  last_success -> next_check
        if self.table_exists("rss_feeds")? {
            let needs_fix = self.column_exists("rss_feeds", "fetch_interval_hours")?
                && !self.column_exists("rss_feeds", "check_interval_hours")?;

            if needs_fix {
                self.conn.execute_batch(r#"
                    ALTER TABLE rss_feeds RENAME TO _rss_feeds_v3;

                    CREATE TABLE rss_feeds (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        url TEXT NOT NULL UNIQUE,
                        title TEXT,
                        description TEXT,
                        last_checked TEXT,
                        next_check TEXT,
                        check_interval_hours INTEGER DEFAULT 12,
                        failure_count INTEGER DEFAULT 0,
                        is_active INTEGER DEFAULT 1,
                        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                    );

                    INSERT INTO rss_feeds (id, url, title, description, last_checked, next_check,
                                           check_interval_hours, failure_count, is_active, created_at)
                    SELECT id, url, title, description, last_fetched, last_success,
                           fetch_interval_hours, failure_count, is_active, created_at
                    FROM _rss_feeds_v3;

                    DROP TABLE _rss_feeds_v3;

                    CREATE INDEX IF NOT EXISTS idx_rss_feeds_active ON rss_feeds(is_active) WHERE is_active = 1;
                "#)?;
                log::info!("[Migration] v9: rss_feeds columns renamed");
            }
        }

        // --- Fix rss_articles ---
        // The v3 schema has: guid UNIQUE, link, published_at, fetched_at
        // RssService expects: guid (not unique by itself), url, published, summary, created_at
        if self.table_exists("rss_articles")? {
            let needs_fix = self.column_exists("rss_articles", "link")?
                && !self.column_exists("rss_articles", "url")?;

            if needs_fix {
                self.conn.execute_batch(r#"
                    ALTER TABLE rss_articles RENAME TO _rss_articles_v3;

                    CREATE TABLE rss_articles (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        feed_id INTEGER NOT NULL,
                        title TEXT NOT NULL,
                        author TEXT,
                        url TEXT,
                        content TEXT NOT NULL DEFAULT '',
                        summary TEXT,
                        published TEXT,
                        guid TEXT NOT NULL,
                        is_read INTEGER DEFAULT 0,
                        epub_book_id INTEGER,
                        created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        FOREIGN KEY (feed_id) REFERENCES rss_feeds(id) ON DELETE CASCADE,
                        FOREIGN KEY (epub_book_id) REFERENCES books(id) ON DELETE SET NULL
                    );

                    INSERT INTO rss_articles (id, feed_id, title, author, url, content,
                                              summary, published, guid, is_read, epub_book_id, created_at)
                    SELECT id, feed_id, title, author, link, content,
                           NULL, published_at, guid, is_read, epub_book_id, fetched_at
                    FROM _rss_articles_v3;

                    DROP TABLE _rss_articles_v3;

                    CREATE INDEX IF NOT EXISTS idx_rss_articles_feed ON rss_articles(feed_id);
                    CREATE INDEX IF NOT EXISTS idx_rss_articles_guid ON rss_articles(guid);
                "#)?;
                log::info!("[Migration] v9: rss_articles columns renamed");
            }
        }

        self.set_schema_version(9)?;
        self.record_migration(9, "fix_rss_schema_mismatch", "v9_rss_schema_fix")?;

        log::info!("[Migration] v9 applied successfully");
        Ok(())
    }

    /// Migration v10: Enhanced annotations — categories, FTS5, chapter tracking
    fn migrate_to_v10(&self) -> Result<()> {
        log::info!(
            "[Migration] Applying v10: Enhanced annotations (categories, FTS5, chapter tracking)"
        );

        // Step 1: Annotation categories table
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS annotation_categories (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                color TEXT NOT NULL DEFAULT '#6B7280',
                icon TEXT,
                sort_order INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            "#,
        )?;

        // Insert default categories (idempotent via OR IGNORE)
        self.conn.execute_batch(
            r#"
            INSERT OR IGNORE INTO annotation_categories (name, color, icon, sort_order) VALUES ('Important', '#EF4444', 'star', 1);
            INSERT OR IGNORE INTO annotation_categories (name, color, icon, sort_order) VALUES ('Question', '#F59E0B', 'help-circle', 2);
            INSERT OR IGNORE INTO annotation_categories (name, color, icon, sort_order) VALUES ('Vocabulary', '#10B981', 'book-open', 3);
            INSERT OR IGNORE INTO annotation_categories (name, color, icon, sort_order) VALUES ('Quote', '#8B5CF6', 'quote', 4);
            INSERT OR IGNORE INTO annotation_categories (name, color, icon, sort_order) VALUES ('Reference', '#3B82F6', 'link', 5);
            "#,
        )?;

        // Step 2: Add new columns to annotations table
        if !self.column_exists("annotations", "category_id")? {
            self.conn.execute(
                "ALTER TABLE annotations ADD COLUMN category_id INTEGER DEFAULT NULL REFERENCES annotation_categories(id) ON DELETE SET NULL",
                [],
            )?;
        }

        if !self.column_exists("annotations", "chapter_title")? {
            self.conn.execute(
                "ALTER TABLE annotations ADD COLUMN chapter_title TEXT DEFAULT NULL",
                [],
            )?;
        }

        // Step 3: Index on category_id
        self.conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_annotations_category ON annotations(category_id);",
        )?;

        // Step 4: FTS5 virtual table for annotation full-text search
        if !self.table_exists("annotations_fts")? {
            self.conn.execute_batch(
                r#"
                CREATE VIRTUAL TABLE annotations_fts USING fts5(
                    selected_text,
                    note_content,
                    chapter_title,
                    content='annotations',
                    content_rowid='id',
                    tokenize='unicode61 remove_diacritics 2'
                );
                "#,
            )?;
        }

        // Step 5: Triggers to keep FTS in sync
        self.conn.execute_batch(
            r#"
            DROP TRIGGER IF EXISTS annotations_fts_insert;
            CREATE TRIGGER annotations_fts_insert AFTER INSERT ON annotations BEGIN
                INSERT INTO annotations_fts(rowid, selected_text, note_content, chapter_title)
                VALUES (new.id, COALESCE(new.selected_text, ''), COALESCE(new.note_content, ''), COALESCE(new.chapter_title, ''));
            END;

            DROP TRIGGER IF EXISTS annotations_fts_delete;
            CREATE TRIGGER annotations_fts_delete AFTER DELETE ON annotations BEGIN
                INSERT INTO annotations_fts(annotations_fts, rowid, selected_text, note_content, chapter_title)
                VALUES ('delete', old.id, COALESCE(old.selected_text, ''), COALESCE(old.note_content, ''), COALESCE(old.chapter_title, ''));
            END;

            DROP TRIGGER IF EXISTS annotations_fts_update;
            CREATE TRIGGER annotations_fts_update AFTER UPDATE ON annotations BEGIN
                INSERT INTO annotations_fts(annotations_fts, rowid, selected_text, note_content, chapter_title)
                VALUES ('delete', old.id, COALESCE(old.selected_text, ''), COALESCE(old.note_content, ''), COALESCE(old.chapter_title, ''));
                INSERT INTO annotations_fts(rowid, selected_text, note_content, chapter_title)
                VALUES (new.id, COALESCE(new.selected_text, ''), COALESCE(new.note_content, ''), COALESCE(new.chapter_title, ''));
            END;
            "#,
        )?;

        // Step 6: Backfill existing annotations into FTS table
        self.conn.execute_batch(
            r#"
            INSERT OR IGNORE INTO annotations_fts(rowid, selected_text, note_content, chapter_title)
            SELECT id, COALESCE(selected_text, ''), COALESCE(note_content, ''), COALESCE(chapter_title, '')
            FROM annotations;
            "#,
        )?;

        self.set_schema_version(10)?;
        self.record_migration(10, "enhanced_annotations", "v10_annotations_categories_fts")?;

        log::info!("[Migration] v10 applied successfully");
        Ok(())
    }

    /// Migration v11: Reading sessions & reading goals (Phase 3 — Reading Statistics)
    fn migrate_to_v11(&self) -> Result<()> {
        log::info!("[Migration] Applying v11: Reading sessions & goals (statistics)");

        // Step 1: Reading sessions table — one row per reading session
        if !self.table_exists("reading_sessions")? {
            self.conn.execute_batch(
                r#"
                CREATE TABLE reading_sessions (
                    id TEXT PRIMARY KEY,
                    book_id INTEGER NOT NULL,
                    started_at TEXT NOT NULL,
                    ended_at TEXT,
                    duration_seconds INTEGER NOT NULL DEFAULT 0,
                    pages_start INTEGER,
                    pages_end INTEGER,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY(book_id) REFERENCES books(id) ON DELETE CASCADE
                );

                CREATE INDEX idx_reading_sessions_book_id ON reading_sessions(book_id);
                CREATE INDEX idx_reading_sessions_started_at ON reading_sessions(started_at);
                "#,
            )?;
        }

        // Step 2: Reading goals table — singleton active goal
        if !self.table_exists("reading_goals")? {
            self.conn.execute_batch(
                r#"
                CREATE TABLE reading_goals (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    daily_minutes_target INTEGER NOT NULL DEFAULT 30,
                    is_active INTEGER NOT NULL DEFAULT 1,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );

                INSERT INTO reading_goals (daily_minutes_target, is_active) VALUES (30, 1);
                "#,
            )?;
        }

        self.set_schema_version(11)?;
        self.record_migration(11, "reading_sessions_goals", "v11_reading_statistics")?;

        log::info!("[Migration] v11 applied successfully");
        Ok(())
    }

    /// V12: Text-to-Speech preferences columns on user_preferences
    fn migrate_to_v12(&self) -> Result<()> {
        log::info!("[Migration] Applying v12: TTS preferences columns");

        // Add TTS voice preference (voice URI string)
        if !self.column_exists("user_preferences", "tts_voice")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN tts_voice TEXT NOT NULL DEFAULT 'default'",
                [],
            )?;
        }

        // Add TTS speech rate (0.5 to 4.0, default 1.0)
        if !self.column_exists("user_preferences", "tts_rate")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN tts_rate REAL NOT NULL DEFAULT 1.0",
                [],
            )?;
        }

        // Add TTS auto-advance (continue to next chapter when page is done)
        if !self.column_exists("user_preferences", "tts_auto_advance")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN tts_auto_advance INTEGER NOT NULL DEFAULT 1",
                [],
            )?;
        }

        // Add TTS highlight color for current sentence
        if !self.column_exists("user_preferences", "tts_highlight_color")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN tts_highlight_color TEXT NOT NULL DEFAULT '#f3a6a68c'",
                [],
            )?;
        }

        self.set_schema_version(12)?;
        self.record_migration(12, "tts_preferences", "v12_tts_preferences")?;

        log::info!("[Migration] v12 applied successfully");
        Ok(())
    }

    /// Migration v13: Collection types and book favorites
    fn migrate_to_v13(&self) -> Result<()> {
        log::info!("[Migration] Applying v13: Collection types and book favorites");

        // Add collection_type column: 'regular', 'shelf', 'favorites'
        if self.table_exists("collections")?
            && !self.column_exists("collections", "collection_type")?
        {
            self.conn.execute(
                "ALTER TABLE collections ADD COLUMN collection_type TEXT NOT NULL DEFAULT 'regular'",
                [],
            )?;
        }

        // Add is_favorite column to books table for quick toggle
        if !self.column_exists("books", "is_favorite")? {
            self.conn.execute(
                "ALTER TABLE books ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }

        // Create the built-in Favorites collection if it doesn't exist.
        // SHIORI-FIX: `collections` was renamed to `shelves` (v40) and is never
        // created on fresh databases — guard both statements so new installs
        // don't die on a missing table (this also unblocks fresh-DB tests).
        let favorites_exists: bool = if self.table_exists("collections")? {
            self.conn.query_row(
                "SELECT COUNT(*) > 0 FROM collections WHERE collection_type = 'favorites'",
                [],
                |row| row.get(0),
            )?
        } else {
            false
        };

        if !favorites_exists && self.table_exists("collections")? {
            let now = chrono::Utc::now().to_rfc3339();
            self.conn.execute(
                "INSERT INTO collections (name, description, is_smart, collection_type, icon, sort_order, created_at, updated_at) VALUES ('Favorites', 'Your favorite books', 0, 'favorites', '❤️', -1, ?1, ?2)",
                rusqlite::params![now, now],
            )?;
        }

        self.set_schema_version(13)?;
        self.record_migration(
            13,
            "collection_types_favorites",
            "v13_collection_types_favorites",
        )?;

        log::info!("[Migration] v13 applied successfully");
        Ok(())
    }

    /// Migration v14: Translation target language preference
    fn migrate_to_v14(&self) -> Result<()> {
        log::info!("[Migration] Applying v14: Translation target language preference");

        if !self.column_exists("user_preferences", "translation_target_language")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN translation_target_language TEXT NOT NULL DEFAULT 'en'",
                [],
            )?;
        }

        self.set_schema_version(14)?;
        self.record_migration(
            14,
            "translation_target_language",
            "v14_translation_target_language",
        )?;

        log::info!("[Migration] v14 applied successfully");
        Ok(())
    }

    /// Migration v15: Reading status field
    fn migrate_to_v15(&self) -> Result<()> {
        log::info!("[Migration] Applying v15: Reading status field");

        // Add reading_status column with default 'planning'
        if !self.column_exists("books", "reading_status")? {
            self.conn.execute(
                "ALTER TABLE books ADD COLUMN reading_status TEXT NOT NULL DEFAULT 'planning'",
                [],
            )?;
        }

        // Backfill: set reading_status to 'reading' for books that have been opened
        self.conn.execute(
            "UPDATE books SET reading_status = 'reading' WHERE last_opened IS NOT NULL",
            [],
        )?;

        let hash = Self::calculate_checksum("v15_reading_status");
        self.set_schema_version(15)?;
        self.record_migration(15, "reading_status", &hash)?;

        log::info!("[Migration] v15 applied successfully");
        Ok(())
    }

    /// Migration v16: Domain column for comics/manga/books separation
    fn migrate_to_v16(&self) -> Result<()> {
        log::info!("[Migration] Applying v16: Domain column for comics/manga/books");

        // Add domain column
        if !self.column_exists("books", "domain")? {
            self.conn
                .execute("ALTER TABLE books ADD COLUMN domain TEXT DEFAULT NULL", [])?;
        }

        // Backfill domain based on file format
        // CBZ/CBR files default to manga (existing behavior)
        self.conn.execute(
            "UPDATE books SET domain = 'manga' WHERE file_format IN ('cbz', 'cbr') AND domain IS NULL",
            [],
        )?;

        // All other formats are books
        self.conn.execute(
            "UPDATE books SET domain = 'books' WHERE file_format NOT IN ('cbz', 'cbr') AND domain IS NULL",
            [],
        )?;

        let hash = Self::calculate_checksum("v16_domain_column");
        self.set_schema_version(16)?;
        self.record_migration(16, "domain_column", &hash)?;

        log::info!("[Migration] v16 applied successfully");
        Ok(())
    }

    /// Migration v17: Manga series grouping
    fn migrate_to_v17(&self) -> Result<()> {
        log::info!("[Migration] Applying v17: Manga series grouping");

        // Create manga_series table for grouping manga volumes
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS manga_series (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                title TEXT NOT NULL UNIQUE,
                sort_title TEXT,
                cover_path TEXT,
                status TEXT DEFAULT 'ongoing',
                added_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS idx_manga_series_title ON manga_series(title COLLATE NOCASE);
            "#,
        )?;

        // Add manga_series_id foreign key to books table
        if !self.column_exists("books", "manga_series_id")? {
            self.conn.execute(
                "ALTER TABLE books ADD COLUMN manga_series_id INTEGER REFERENCES manga_series(id) ON DELETE SET NULL",
                [],
            )?;
        }

        // Create index on manga_series_id for efficient lookups
        self.conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_books_manga_series ON books(manga_series_id);",
        )?;

        let hash = Self::calculate_checksum("v17_manga_series_grouping");
        self.set_schema_version(17)?;
        self.record_migration(17, "manga_series_grouping", &hash)?;

        log::info!("[Migration] v17 applied successfully");
        Ok(())
    }

    /// Migration v18: Add performance indexes for frequently queried columns
    fn migrate_to_v18(&self) -> Result<()> {
        log::info!("[Migration] Applying v18: Performance indexes");

        self.conn.execute_batch(
            r#"
            CREATE INDEX IF NOT EXISTS idx_books_is_favorite ON books(is_favorite) WHERE is_favorite = 1;
            CREATE INDEX IF NOT EXISTS idx_books_reading_status ON books(reading_status);
            CREATE INDEX IF NOT EXISTS idx_books_last_opened ON books(last_opened DESC);
            "#,
        )?;

        let hash = Self::calculate_checksum("v18_performance_indexes");
        self.set_schema_version(18)?;
        self.record_migration(18, "performance_indexes", &hash)?;

        log::info!("[Migration] v18 applied successfully");
        Ok(())
    }

    /// Migration v19: Metadata lock system (per-field locks to prevent auto-overwrite)
    fn migrate_to_v19(&self) -> Result<()> {
        log::info!("[Migration] Applying v19: Metadata lock system");

        // Add metadata_locked column to store JSON object mapping field names to lock states
        // Format: {"title": true, "author": true, "description": false, ...}
        // NULL means no locks (all fields unlocked)
        if !self.column_exists("books", "metadata_locked")? {
            self.conn.execute(
                "ALTER TABLE books ADD COLUMN metadata_locked TEXT DEFAULT NULL",
                [],
            )?;
        }

        let hash = Self::calculate_checksum("v19_metadata_lock_system");
        self.set_schema_version(19)?;
        self.record_migration(19, "metadata_lock_system", &hash)?;

        log::info!("[Migration] v19 applied successfully");
        Ok(())
    }

    /// Migration v20: Add CFI (Canonical Fragment Identifier) for precise EPUB position tracking
    fn migrate_to_v20(&self) -> Result<()> {
        log::info!("[Migration] Applying v20: CFI location tracking for EPUB");

        // Add cfi_location column for precise EPUB position tracking
        // NULL indicates legacy page-based progress (backward compatible)
        if !self.column_exists("reading_progress", "cfi_location")? {
            self.conn.execute(
                "ALTER TABLE reading_progress ADD COLUMN cfi_location TEXT DEFAULT NULL",
                [],
            )?;
        }

        let hash = Self::calculate_checksum("v20_cfi_location_tracking");
        self.set_schema_version(20)?;
        self.record_migration(20, "cfi_location_tracking", &hash)?;

        log::info!("[Migration] v20 applied successfully");
        Ok(())
    }

    /// Migration v21: Add auto_group_manga preference
    fn migrate_to_v21(&self) -> Result<()> {
        log::info!("[Migration] Applying v21: Auto-group manga preference");

        // Add auto_group_manga column to user_preferences
        if !self.column_exists("user_preferences", "auto_group_manga")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN auto_group_manga BOOLEAN DEFAULT 1",
                [],
            )?;
        }

        let hash = Self::calculate_checksum("v21_auto_group_manga_preference");
        self.set_schema_version(21)?;
        self.record_migration(21, "auto_group_manga_preference", &hash)?;

        log::info!("[Migration] v21 applied successfully");
        Ok(())
    }

    fn migrate_to_v22(&self) -> Result<()> {
        log::info!("[Migration] Applying v22: Remove theme CHECK constraint");

        // Rebuild user_preferences with an explicit schema instead of
        // `CREATE TABLE ... AS SELECT *`: CTAS silently drops the PRIMARY KEY,
        // all CHECK constraints (id = 1, font-size ranges, theme whitelist,
        // …) and NOT NULL flags, leaving a constraint-less table behind.
        // The explicit column list also guarantees the rebuild never picks up
        // (or drops) columns the pre-v22 schema did not have.
        self.conn.execute_batch(
            r#"
            PRAGMA foreign_keys=off;
            
            CREATE TABLE user_preferences_new (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                
                -- Theme
                theme TEXT DEFAULT 'black' CHECK(theme IN ('black', 'white', 'rose-pine-moon', 'catppuccin-mocha', 'nord', 'dracula', 'tokyo-night', 'light', 'dark', 'system', 'sepia', 'high-contrast')),
                
                -- Book reading defaults
                book_font_family TEXT DEFAULT 'Merriweather',
                book_font_size INTEGER DEFAULT 18 CHECK(book_font_size BETWEEN 12 AND 32),
                book_line_height REAL DEFAULT 1.6 CHECK(book_line_height BETWEEN 1.2 AND 2.0),
                book_page_width INTEGER DEFAULT 720 CHECK(book_page_width BETWEEN 600 AND 900),
                book_scroll_mode TEXT DEFAULT 'paged' CHECK(book_scroll_mode IN ('paged', 'continuous')),
                book_justification TEXT DEFAULT 'justify' CHECK(book_justification IN ('left', 'justify')),
                book_paragraph_spacing INTEGER DEFAULT 16,
                book_animation_speed INTEGER DEFAULT 300 CHECK(book_animation_speed BETWEEN 100 AND 500),
                book_hyphenation BOOLEAN DEFAULT 1,
                book_custom_css TEXT DEFAULT '',
                
                -- Manga reading defaults
                manga_mode TEXT DEFAULT 'single' CHECK(manga_mode IN ('long-strip', 'single', 'double')),
                manga_direction TEXT DEFAULT 'ltr' CHECK(manga_direction IN ('ltr', 'rtl')),
                manga_margin_size INTEGER DEFAULT 0 CHECK(manga_margin_size BETWEEN 0 AND 100),
                manga_fit_width BOOLEAN DEFAULT 1,
                manga_background_color TEXT DEFAULT '#000000',
                manga_progress_bar TEXT DEFAULT 'bottom' CHECK(manga_progress_bar IN ('top', 'bottom', 'hidden')),
                manga_image_smoothing BOOLEAN DEFAULT 1,
                manga_preload_count INTEGER DEFAULT 3 CHECK(manga_preload_count BETWEEN 1 AND 5),
                manga_gpu_acceleration BOOLEAN DEFAULT 1,
                
                -- General settings
                auto_start BOOLEAN DEFAULT 0,
                default_import_path TEXT DEFAULT '',
                ui_density TEXT DEFAULT 'comfortable' CHECK(ui_density IN ('compact', 'comfortable')),
                accent_color TEXT DEFAULT '#4A9EFF',
                
                -- v7 onboarding
                preferred_content_type TEXT DEFAULT 'both',
                ui_scale REAL DEFAULT 1.0,
                performance_mode TEXT DEFAULT 'standard',
                metadata_mode TEXT DEFAULT 'online',
                auto_scan_enabled BOOLEAN DEFAULT TRUE,
                default_manga_path TEXT DEFAULT NULL,
                
                -- v8 reader enhancements
                page_flip_enabled BOOLEAN DEFAULT 1,
                page_flip_speed INTEGER DEFAULT 400,
                paper_theme_enabled BOOLEAN DEFAULT 0,
                paper_texture_intensity REAL DEFAULT 0.08,
                doodle_enabled BOOLEAN DEFAULT 1,
                adaptive_mode TEXT DEFAULT 'auto',
                
                -- v12 TTS
                tts_voice TEXT NOT NULL DEFAULT 'default',
                tts_rate REAL NOT NULL DEFAULT 1.0,
                tts_auto_advance INTEGER NOT NULL DEFAULT 1,
                tts_highlight_color TEXT NOT NULL DEFAULT '#f3a6a68c',
                
                -- v14 translation
                translation_target_language TEXT NOT NULL DEFAULT 'en',
                
                -- v21 auto-group manga
                auto_group_manga BOOLEAN DEFAULT 1,
                
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                version INTEGER DEFAULT 1
            );
            
            INSERT OR IGNORE INTO user_preferences_new (
                id, theme, book_font_family, book_font_size, book_line_height, book_page_width,
                book_scroll_mode, book_justification, book_paragraph_spacing, book_animation_speed,
                book_hyphenation, book_custom_css, manga_mode, manga_direction, manga_margin_size,
                manga_fit_width, manga_background_color, manga_progress_bar, manga_image_smoothing,
                manga_preload_count, manga_gpu_acceleration, auto_start, default_import_path,
                ui_density, accent_color, preferred_content_type, ui_scale, performance_mode,
                metadata_mode, auto_scan_enabled, default_manga_path, page_flip_enabled,
                page_flip_speed, paper_theme_enabled, paper_texture_intensity, doodle_enabled,
                adaptive_mode, tts_voice, tts_rate, tts_auto_advance, tts_highlight_color,
                translation_target_language, auto_group_manga, created_at, updated_at, version
            ) SELECT 
                id, theme, book_font_family, book_font_size, book_line_height, book_page_width,
                book_scroll_mode, book_justification, book_paragraph_spacing, book_animation_speed,
                book_hyphenation, book_custom_css, manga_mode, manga_direction, manga_margin_size,
                manga_fit_width, manga_background_color, manga_progress_bar, manga_image_smoothing,
                manga_preload_count, manga_gpu_acceleration, auto_start, default_import_path,
                ui_density, accent_color, preferred_content_type, ui_scale, performance_mode,
                metadata_mode, auto_scan_enabled, default_manga_path, page_flip_enabled,
                page_flip_speed, paper_theme_enabled, paper_texture_intensity, doodle_enabled,
                adaptive_mode, tts_voice, tts_rate, tts_auto_advance, tts_highlight_color,
                translation_target_language, auto_group_manga, created_at, updated_at, version
            FROM user_preferences;
            
            DROP TABLE user_preferences;
            
            ALTER TABLE user_preferences_new RENAME TO user_preferences;
            
            CREATE TRIGGER IF NOT EXISTS user_preferences_update
            AFTER UPDATE ON user_preferences
            BEGIN
                UPDATE user_preferences SET updated_at = CURRENT_TIMESTAMP WHERE id = 1;
            END;
            
            PRAGMA foreign_keys=on;
        "#,
        )?;

        let hash = Self::calculate_checksum("v22_remove_theme_check_constraint");
        self.set_schema_version(22)?;
        self.record_migration(22, "remove_theme_check_constraint", &hash)?;

        log::info!("[Migration] v22 applied successfully - theme CHECK constraint removed");
        Ok(())
    }

    fn migrate_to_v23(&self) -> Result<()> {
        log::info!("[Migration] Applying v23: Add calibre conversion settings");

        if !self.column_exists("conversion_settings", "calibre_enabled")? {
            self.conn.execute(
                "ALTER TABLE conversion_settings ADD COLUMN calibre_enabled BOOLEAN DEFAULT 1",
                [],
            )?;
        }

        if !self.column_exists("conversion_settings", "calibre_path")? {
            self.conn.execute(
                "ALTER TABLE conversion_settings ADD COLUMN calibre_path TEXT",
                [],
            )?;
        }

        if !self.column_exists("conversion_settings", "calibre_timeout_sec")? {
            self.conn.execute(
                "ALTER TABLE conversion_settings ADD COLUMN calibre_timeout_sec INTEGER DEFAULT 300 CHECK(calibre_timeout_sec BETWEEN 30 AND 3600)",
                [],
            )?;
        }

        // Ensure singleton row exists and defaults are populated.
        self.conn.execute(
            "INSERT OR IGNORE INTO conversion_settings (id) VALUES (1)",
            [],
        )?;
        self.conn.execute(
            "UPDATE conversion_settings
             SET calibre_enabled = COALESCE(calibre_enabled, 1),
                 calibre_timeout_sec = COALESCE(calibre_timeout_sec, 300)
             WHERE id = 1",
            [],
        )?;

        self.set_schema_version(23)?;
        self.record_migration(23, "calibre_settings", "v23_calibre_settings")?;

        log::info!("[Migration] v23 applied successfully");
        Ok(())
    }

    /// Rollback to a specific version (for development/testing)
    #[allow(dead_code)]
    pub fn rollback_to(&self, target_version: i32) -> Result<()> {
        let current_version = self.get_schema_version()?;

        if target_version >= current_version {
            log::warn!("[Migration] Already at or below target version");
            return Ok(());
        }

        log::warn!(
            "[Migration] Rolling back from v{} to v{}",
            current_version,
            target_version
        );

        // Note: Rollback logic would go here
        // For now, we only support forward migrations

        Ok(())
    }

    /// Migration v24: Prowlarr integration settings
    fn migrate_to_v24(&self) -> Result<()> {
        log::info!("[Migration] Applying v24: Prowlarr integration settings");

        // Add Prowlarr config columns to user_preferences if they don't already exist
        // (SQLite ALTER TABLE ADD COLUMN is idempotent when guarded by column_exists)
        if !self.column_exists("user_preferences", "prowlarr_enabled")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN prowlarr_enabled BOOLEAN DEFAULT 0",
                [],
            )?;
        }
        if !self.column_exists("user_preferences", "prowlarr_url")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN prowlarr_url TEXT DEFAULT ''",
                [],
            )?;
        }
        if !self.column_exists("user_preferences", "prowlarr_api_key")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN prowlarr_api_key TEXT DEFAULT ''",
                [],
            )?;
        }
        if !self.column_exists("user_preferences", "prowlarr_categories")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN prowlarr_categories TEXT DEFAULT '[7000,8000]'",
                [],
            )?;
        }

        self.set_schema_version(24)?;
        self.record_migration(24, "prowlarr_integration", "v24_prowlarr_settings")?;

        log::info!("[Migration] v24 applied successfully");
        Ok(())
    }

    /// Migration v25: Extended onboarding/app preference fields
    fn migrate_to_v25(&self) -> Result<()> {
        log::info!("[Migration] Applying v25: extended onboarding preferences");

        let columns_to_add = vec![
            ("auto_translate", "BOOLEAN DEFAULT 0"),
            ("cache_size_limit_mb", "INTEGER DEFAULT 500"),
            ("library_size_limit", "INTEGER DEFAULT 10000"),
            ("send_analytics", "BOOLEAN DEFAULT 0"),
            ("send_crash_reports", "BOOLEAN DEFAULT 0"),
            ("debug_logging", "BOOLEAN DEFAULT 0"),
            ("enable_cloud_sync", "BOOLEAN DEFAULT 0"),
            ("enable_notifications", "BOOLEAN DEFAULT 1"),
        ];

        for (col_name, col_def) in columns_to_add {
            if !self.column_exists("user_preferences", col_name)? {
                let sql = format!(
                    "ALTER TABLE user_preferences ADD COLUMN {} {}",
                    col_name, col_def
                );
                self.conn.execute(&sql, [])?;
            }
        }

        self.conn.execute(
            "UPDATE user_preferences
             SET auto_translate = COALESCE(auto_translate, 0),
                 cache_size_limit_mb = COALESCE(cache_size_limit_mb, 500),
                 library_size_limit = COALESCE(library_size_limit, 10000),
                 send_analytics = COALESCE(send_analytics, 0),
                 send_crash_reports = COALESCE(send_crash_reports, 0),
                 debug_logging = COALESCE(debug_logging, 0),
                 enable_cloud_sync = COALESCE(enable_cloud_sync, 0),
                 enable_notifications = COALESCE(enable_notifications, 1)
             WHERE id = 1",
            [],
        )?;

        self.set_schema_version(25)?;
        self.record_migration(
            25,
            "onboarding_preferences_extended",
            "v25_onboarding_prefs_extended",
        )?;

        log::info!("[Migration] v25 applied successfully");
        Ok(())
    }

    /// Migration v26: Add smart_query to collections
    fn migrate_to_v26(&self) -> Result<()> {
        log::info!("[Migration] Applying v26: Add smart_query to collections");

        if self.table_exists("collections")? && !self.column_exists("collections", "smart_query")? {
            self.conn
                .execute("ALTER TABLE collections ADD COLUMN smart_query TEXT", [])?;
        }

        self.set_schema_version(26)?;
        self.record_migration(26, "smart_collections", "v26_smart_collections")?;

        log::info!("[Migration] v26 applied successfully");
        Ok(())
    }

    /// Migration v27: Add discord_rpc_enabled to user_preferences
    fn migrate_to_v27(&self) -> Result<()> {
        log::info!("[Migration] Applying v27: Add discord_rpc_enabled");

        if !self.column_exists("user_preferences", "discord_rpc_enabled")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN discord_rpc_enabled BOOLEAN DEFAULT 1",
                [],
            )?;
        }

        self.set_schema_version(27)?;
        self.record_migration(27, "discord_rpc_enabled", "v27_discord_rpc_enabled")?;

        log::info!("[Migration] v27 applied successfully");
        Ok(())
    }

    /// Migration v28: Add annotation auto-sync fields to user_preferences
    fn migrate_to_v28(&self) -> Result<()> {
        log::info!("[Migration] Applying v28: Add annotation auto-sync fields");

        if !self.column_exists("user_preferences", "auto_export_annotations")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN auto_export_annotations BOOLEAN DEFAULT 0",
                [],
            )?;
        }
        if !self.column_exists("user_preferences", "annotations_export_path")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN annotations_export_path TEXT DEFAULT ''",
                [],
            )?;
        }
        if !self.column_exists("user_preferences", "annotations_export_format")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN annotations_export_format TEXT DEFAULT 'markdown'",
                [],
            )?;
        }

        self.set_schema_version(28)?;
        self.record_migration(28, "annotation_auto_sync", "v28_annotation_auto_sync")?;

        log::info!("[Migration] v28 applied successfully");
        Ok(())
    }
    /// Migration v29: Relax constraints on user_preferences
    fn migrate_to_v29(&self) -> Result<()> {
        log::info!("[Migration] Applying v29: Update user_preferences check constraints");

        self.conn.execute_batch("PRAGMA foreign_keys = OFF;")?;

        self.conn.execute_batch(r#"
            CREATE TABLE IF NOT EXISTS user_preferences_v29 (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                
                theme TEXT DEFAULT 'sepia',
                book_font_family TEXT DEFAULT 'EB Garamond',
                book_font_size INTEGER DEFAULT 24,
                book_line_height REAL DEFAULT 1.6,
                book_page_width INTEGER DEFAULT 1400,
                book_scroll_mode TEXT DEFAULT 'paged',
                book_justification TEXT DEFAULT 'justify',
                book_paragraph_spacing INTEGER DEFAULT 16,
                book_animation_speed INTEGER DEFAULT 300,
                book_hyphenation BOOLEAN DEFAULT 1,
                book_custom_css TEXT DEFAULT '',
                
                manga_mode TEXT DEFAULT 'long-strip',
                manga_direction TEXT DEFAULT 'ltr',
                manga_margin_size INTEGER DEFAULT 0,
                manga_fit_width BOOLEAN DEFAULT 1,
                manga_background_color TEXT DEFAULT '#000000',
                manga_progress_bar TEXT DEFAULT 'bottom',
                manga_image_smoothing BOOLEAN DEFAULT 1,
                manga_preload_count INTEGER DEFAULT 5,
                manga_gpu_acceleration BOOLEAN DEFAULT 1,
                
                auto_start BOOLEAN DEFAULT 0,
                default_import_path TEXT DEFAULT '',
                ui_density TEXT DEFAULT 'comfortable',
                accent_color TEXT DEFAULT '#4A9EFF',
                preferred_content_type TEXT DEFAULT 'both',
                ui_scale REAL DEFAULT 1.0,
                performance_mode TEXT DEFAULT 'standard',
                metadata_mode TEXT DEFAULT 'online',
                auto_scan_enabled BOOLEAN DEFAULT 1,
                default_manga_path TEXT,
                
                -- v8 reader enhancements (restored: v29's original rebuild
                -- omitted these six columns, silently dropping the settings)
                page_flip_enabled BOOLEAN DEFAULT 1,
                page_flip_speed INTEGER DEFAULT 400,
                paper_theme_enabled BOOLEAN DEFAULT 0,
                paper_texture_intensity REAL DEFAULT 0.08,
                doodle_enabled BOOLEAN DEFAULT 1,
                adaptive_mode TEXT DEFAULT 'auto',
                
                tts_voice TEXT NOT NULL DEFAULT 'default',
                tts_rate REAL NOT NULL DEFAULT 1.0,
                tts_auto_advance INTEGER NOT NULL DEFAULT 1,
                tts_highlight_color TEXT NOT NULL DEFAULT '#f3a6a68c',
                
                translation_target_language TEXT NOT NULL DEFAULT 'en',
                auto_group_manga BOOLEAN DEFAULT 1,
                auto_translate BOOLEAN DEFAULT 0,
                cache_size_limit_mb INTEGER DEFAULT 500,
                library_size_limit INTEGER DEFAULT 10000,
                
                send_analytics BOOLEAN DEFAULT 0,
                send_crash_reports BOOLEAN DEFAULT 0,
                debug_logging BOOLEAN DEFAULT 0,
                enable_cloud_sync BOOLEAN DEFAULT 0,
                enable_notifications BOOLEAN DEFAULT 1,
                
                prowlarr_enabled BOOLEAN DEFAULT 0,
                prowlarr_url TEXT DEFAULT '',
                prowlarr_api_key TEXT DEFAULT '',
                prowlarr_categories TEXT DEFAULT '[7000,8000]',
                
                discord_rpc_enabled BOOLEAN DEFAULT 1,
                
                auto_export_annotations BOOLEAN DEFAULT 0,
                annotations_export_path TEXT DEFAULT '',
                annotations_export_format TEXT DEFAULT 'markdown',
                
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
                version INTEGER DEFAULT 1
            );
            
            INSERT OR IGNORE INTO user_preferences_v29 (
                id, theme, book_font_family, book_font_size, book_line_height, book_page_width,
                book_scroll_mode, book_justification, book_paragraph_spacing, book_animation_speed,
                book_hyphenation, book_custom_css, manga_mode, manga_direction, manga_margin_size,
                manga_fit_width, manga_background_color, manga_progress_bar, manga_image_smoothing,
                manga_preload_count, manga_gpu_acceleration, auto_start, default_import_path,
                ui_density, accent_color, preferred_content_type, ui_scale, performance_mode,
                metadata_mode, auto_scan_enabled, default_manga_path, page_flip_enabled,
                page_flip_speed, paper_theme_enabled, paper_texture_intensity, doodle_enabled,
                adaptive_mode, tts_voice, tts_rate,
                tts_auto_advance, tts_highlight_color, translation_target_language, auto_group_manga,
                auto_translate, cache_size_limit_mb, library_size_limit, send_analytics,
                send_crash_reports, debug_logging, enable_cloud_sync, enable_notifications,
                prowlarr_enabled, prowlarr_url, prowlarr_api_key, prowlarr_categories,
                discord_rpc_enabled, auto_export_annotations, annotations_export_path,
                annotations_export_format, created_at, updated_at, version
            ) SELECT 
                id, theme, book_font_family, book_font_size, book_line_height, book_page_width,
                book_scroll_mode, book_justification, book_paragraph_spacing, book_animation_speed,
                book_hyphenation, book_custom_css, manga_mode, manga_direction, manga_margin_size,
                manga_fit_width, manga_background_color, manga_progress_bar, manga_image_smoothing,
                manga_preload_count, manga_gpu_acceleration, auto_start, default_import_path,
                ui_density, accent_color, preferred_content_type, ui_scale, performance_mode,
                metadata_mode, auto_scan_enabled, default_manga_path, page_flip_enabled,
                page_flip_speed, paper_theme_enabled, paper_texture_intensity, doodle_enabled,
                adaptive_mode, tts_voice, tts_rate,
                tts_auto_advance, tts_highlight_color, translation_target_language, auto_group_manga,
                auto_translate, cache_size_limit_mb, library_size_limit, send_analytics,
                send_crash_reports, debug_logging, enable_cloud_sync, enable_notifications,
                prowlarr_enabled, prowlarr_url, prowlarr_api_key, prowlarr_categories,
                discord_rpc_enabled, auto_export_annotations, annotations_export_path,
                annotations_export_format, created_at, updated_at, version
            FROM user_preferences;
            DROP TABLE user_preferences;
            ALTER TABLE user_preferences_v29 RENAME TO user_preferences;
            
            CREATE TRIGGER IF NOT EXISTS user_preferences_update
            AFTER UPDATE ON user_preferences
            BEGIN
                UPDATE user_preferences SET updated_at = CURRENT_TIMESTAMP WHERE id = 1;
            END;
        "#)?;

        self.conn.execute_batch("PRAGMA foreign_keys = ON;")?;

        self.set_schema_version(29)?;
        self.record_migration(
            29,
            "relax_user_preferences_constraints",
            "v29_relax_constraints",
        )?;

        log::info!("[Migration] v29 applied successfully");
        Ok(())
    }

    /// Migration v30: Domain index for performance
    fn migrate_to_v30(&self) -> Result<()> {
        log::info!("[Migration] Applying v30: domain index");

        self.conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_books_domain ON books(domain, added_date DESC);",
        )?;

        self.set_schema_version(30)?;
        self.record_migration(30, "domain_index", "v30_domain_index")?;

        log::info!("[Migration] v30 applied successfully");
        Ok(())
    }

    /// Migration v31: Add torrent network config columns to user_preferences
    fn migrate_v31(&self) -> Result<()> {
        if !self.column_exists("user_preferences", "torrent_proxy_url")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN torrent_proxy_url TEXT DEFAULT NULL",
                [],
            )?;
        }

        if !self.column_exists("user_preferences", "torrent_timeout_seconds")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN torrent_timeout_seconds INTEGER DEFAULT 30",
                [],
            )?;
        }

        if !self.column_exists("user_preferences", "torrent_max_retries")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN torrent_max_retries INTEGER DEFAULT 2",
                [],
            )?;
        }

        let hash = Self::calculate_checksum("v31_torrent_network_config");
        self.record_migration(31, "torrent_network_config", &hash)?;
        self.set_schema_version(31)?;

        log::info!("[Migration] v31 applied successfully");
        Ok(())
    }

    /// Migration v32: Add is_wishlist to books
    fn migrate_to_v32(&self) -> Result<()> {
        log::info!("[Migration] Applying v32: Add is_wishlist to books");

        if !self.column_exists("books", "is_wishlist")? {
            self.conn.execute(
                "ALTER TABLE books ADD COLUMN is_wishlist INTEGER NOT NULL DEFAULT 0",
                [],
            )?;
        }

        let hash = Self::calculate_checksum("v32_add_wishlist");
        self.record_migration(32, "add_wishlist", &hash)?;
        Ok(())
    }

    /// Migration v33: Add recycle_bin support
    fn migrate_to_v33(&self) -> Result<()> {
        log::info!("[Migration] Applying v33: Add recycle_bin support");

        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS recycle_bin (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                book_id INTEGER NOT NULL,
                original_path TEXT NOT NULL,
                deleted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
            );
            "#,
        )?;

        let hash = Self::calculate_checksum("v33_add_recycle_bin");
        self.record_migration(33, "add_recycle_bin", &hash)?;
        Ok(())
    }

    /// Migration v34: Add legacy_library_migration_status to user_preferences
    fn migrate_to_v34(&self) -> Result<()> {
        log::info!("[Migration] Applying v34: Add legacy_library_migration_status");

        if !self.column_exists("user_preferences", "legacy_library_migration_status")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN legacy_library_migration_status TEXT DEFAULT 'unmigrated'",
                [],
            )?;
        }

        let hash = Self::calculate_checksum("v34_add_migration_status");
        self.record_migration(34, "add_migration_status", &hash)?;
        Ok(())
    }

    /// Migration v35: Add deleted_at to books
    fn migrate_to_v35(&self) -> Result<()> {
        log::info!("[Migration] Applying v35: Add deleted_at to books");

        if !self.column_exists("books", "deleted_at")? {
            self.conn
                .execute("ALTER TABLE books ADD COLUMN deleted_at TEXT", [])?;
        }

        let hash = Self::calculate_checksum("v35_add_deleted_at");
        self.record_migration(35, "add_deleted_at", &hash)?;
        Ok(())
    }

    /// Migration v36: Add enable_recycle_bin to user_preferences
    fn migrate_to_v36(&self) -> Result<()> {
        log::info!("[Migration] Applying v36: Add enable_recycle_bin to user_preferences");

        if !self.column_exists("user_preferences", "enable_recycle_bin")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN enable_recycle_bin BOOLEAN DEFAULT 1",
                [],
            )?;
        }

        let hash = Self::calculate_checksum("v36_add_enable_recycle_bin");
        self.record_migration(36, "add_enable_recycle_bin", &hash)?;
        Ok(())
    }
    /// Migration v37: Add anilist_token to user_preferences
    fn migrate_to_v37(&self) -> Result<()> {
        log::info!("[Migration] Applying v37: Add anilist_token to user_preferences");

        if !self.column_exists("user_preferences", "anilist_token")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN anilist_token TEXT",
                [],
            )?;
        }

        let hash = Self::calculate_checksum("v37_add_anilist_token");
        self.record_migration(37, "add_anilist_token", &hash)?;
        Ok(())
    }

    /// Migration v38: Add compound indexes for query performance optimization
    fn migrate_to_v38(&self) -> Result<()> {
        log::info!("[Migration] Applying v38: Performance indexes for library queries");

        self.conn.execute_batch(
            r#"
            CREATE INDEX IF NOT EXISTS idx_manga_series_status_date ON manga_series(status, added_date DESC);
            CREATE INDEX IF NOT EXISTS idx_books_status_date ON books(reading_status, added_date DESC);
            "#,
        )?;

        let hash = Self::calculate_checksum("v38_performance_indexes");
        self.record_migration(38, "v38_performance_indexes", &hash)?;
        Ok(())
    }

    /// Migration v39: Add yearly_books_target to reading_goals
    fn migrate_to_v39(&self) -> Result<()> {
        log::info!("[Migration] Applying v39: Add yearly_books_target to reading_goals");

        if !self.column_exists("reading_goals", "yearly_books_target")? {
            self.conn.execute(
                "ALTER TABLE reading_goals ADD COLUMN yearly_books_target INTEGER DEFAULT NULL",
                [],
            )?;
        }

        let hash = Self::calculate_checksum("v39_yearly_reading_goals");
        self.record_migration(39, "yearly_reading_goals", &hash)?;
        Ok(())
    }

    /// Migration v40: Rename collections to shelves
    fn migrate_to_v40(&self) -> Result<()> {
        log::info!("[Migration] Applying v40: Rename collections to shelves safely");

        let migrate_collections = self.table_exists("collections")?;

        if migrate_collections {
            // Recreate shelves table to avoid ALTER TABLE RENAME TO constraints on old SQLite
            self.conn.execute(
                "CREATE TABLE IF NOT EXISTS shelves (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    name TEXT NOT NULL,
                    description TEXT,
                    parent_id INTEGER,
                    is_smart INTEGER DEFAULT 0 CHECK(is_smart IN (0, 1)),
                    smart_rules TEXT,
                    icon TEXT,
                    color TEXT,
                    shelf_type TEXT NOT NULL DEFAULT 'regular',
                    sort_order INTEGER DEFAULT 0,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    FOREIGN KEY (parent_id) REFERENCES shelves(id) ON DELETE CASCADE
                )",
                [],
            )?;

            self.conn.execute(
                "INSERT INTO shelves (id, name, description, parent_id, is_smart, smart_rules, icon, color, shelf_type, sort_order, created_at)
                 SELECT id, name, description, parent_id, is_smart, smart_rules, icon, color, collection_type, sort_order, created_at
                 FROM collections",
                [],
            )?;
        }

        // To avoid RENAME COLUMN which is not supported on Android's older system SQLite,
        // we recreate shelf_books from collections_books.
        if self.table_exists("collections_books")? {
            self.conn.execute(
                "CREATE TABLE IF NOT EXISTS shelf_books (
                    shelf_id INTEGER NOT NULL,
                    book_id INTEGER NOT NULL,
                    added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    sort_order INTEGER DEFAULT 0,
                    PRIMARY KEY (shelf_id, book_id),
                    FOREIGN KEY (shelf_id) REFERENCES shelves(id) ON DELETE CASCADE,
                    FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
                )",
                [],
            )?;

            self.conn.execute(
                "INSERT INTO shelf_books (shelf_id, book_id, added_at, sort_order)
                 SELECT collection_id, book_id, added_at, sort_order
                 FROM collections_books",
                [],
            )?;
        }

        // Only after data is copied we can safely drop the old tables in correct order
        if migrate_collections {
            if self.table_exists("collections_books")? {
                self.conn.execute("DROP TABLE collections_books", [])?;
            }
            if self.table_exists("collections")? {
                self.conn.execute("DROP TABLE collections", [])?;
            }
        }

        let hash = Self::calculate_checksum("v40_rename_collections_to_shelves");
        self.record_migration(40, "rename_collections_to_shelves", &hash)?;
        Ok(())
    }

    /// Migration v41: Add shelf_type to shelves
    fn migrate_to_v41(&self) -> Result<()> {
        log::info!("[Migration] Applying v41: Add shelf_type to shelves");

        if self.table_exists("shelves")? && !self.column_exists("shelves", "shelf_type")? {
            self.conn.execute(
                "ALTER TABLE shelves ADD COLUMN shelf_type TEXT NOT NULL DEFAULT 'regular'",
                [],
            )?;
        }

        let hash = Self::calculate_checksum("v41_add_shelf_type_to_shelves");
        self.record_migration(41, "add_shelf_type_to_shelves", &hash)?;
        Ok(())
    }

    /// Migration v42: Add updated_at column to shelves for upgraded databases
    fn migrate_to_v42(&self) -> Result<()> {
        log::info!("[Migration] Applying v42: Add updated_at to shelves");

        if self.table_exists("shelves")? && !self.column_exists("shelves", "updated_at")? {
            // SQLite forbids non-constant defaults (like CURRENT_TIMESTAMP) on
            // ALTER TABLE ADD COLUMN when the table already contains rows (e.g.
            // 'Favorites' migrated from collections). Add with a constant default
            // and backfill from created_at.
            self.conn.execute(
                "ALTER TABLE shelves ADD COLUMN updated_at TEXT NOT NULL DEFAULT ''",
                [],
            )?;
            self.conn.execute(
                "UPDATE shelves SET updated_at = COALESCE(NULLIF(created_at, ''), datetime('now')) WHERE updated_at = ''",
                [],
            )?;
        }

        let hash = Self::calculate_checksum("v42_add_updated_at_to_shelves");
        self.record_migration(42, "add_updated_at_to_shelves", &hash)?;
        Ok(())
    }

    /// Migration v43: Tombstoned deletion + managed books foundation.
    ///
    /// Creates the `deleted_books` tombstone table and adds three fields to
    /// `books` for managed (Shiori-owned) books. The ALTERs are guarded with
    /// column_exists because `user_version` is stuck at 30 (migrations v31+
    /// never call set_schema_version), so v31+ re-run on every startup and an
    /// unguarded ALTER would fail with "duplicate column name" on the second
    /// launch.
    fn migrate_to_v43(&self) -> Result<()> {
        log::info!("[Migration] Applying v43: deleted_books table + managed book fields");

        self.conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS deleted_books (
                id          INTEGER PRIMARY KEY,
                file_hash   TEXT,
                file_path   TEXT,
                reason      TEXT,   -- 'user_delete' | 'trash_purge' | 'auto_purge'
                deleted_at  TEXT DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_deleted_books_hash ON deleted_books(file_hash);
            CREATE INDEX IF NOT EXISTS idx_deleted_books_path ON deleted_books(file_path);",
        )?;
        if !self.column_exists("books", "is_managed")? {
            self.conn.execute(
                "ALTER TABLE books ADD COLUMN is_managed INTEGER NOT NULL DEFAULT 0",
                [],
            )?; // 1 = Shiori owns the file
        }
        if !self.column_exists("books", "origin")? {
            self.conn.execute(
                "ALTER TABLE books ADD COLUMN origin TEXT",
                [],
            )?; // 'scanned' | 'open_with' | 'download' | 'converted'
        }
        if !self.column_exists("books", "managed_relpath")? {
            self.conn.execute(
                "ALTER TABLE books ADD COLUMN managed_relpath TEXT",
                [],
            )?; // path relative to library root when managed
        }

        let hash = Self::calculate_checksum("v43_deleted_books_and_managed_fields");
        self.record_migration(43, "deleted_books_and_managed_fields", &hash)?;
        Ok(())
    }

    /// Migration v44: Managed-library root mode (Slice 3, Mode B).
    ///
    /// Adds the SAF library-root preference columns to `user_preferences`.
    /// `library_mode` is 'app' (default — app_data_dir/Library) or 'saf'
    /// (user-chosen durable folder via Android SAF); `library_root_uri` is
    /// the ACTION_OPEN_DOCUMENT_TREE tree URI when mode is 'saf'. The ALTERs
    /// are guarded with column_exists for the same reason as v43:
    /// `user_version` is stuck at 30, so v31+ re-run on every startup and an
    /// unguarded ALTER would fail with "duplicate column name" on the second
    /// launch.
    fn migrate_to_v44(&self) -> Result<()> {
        log::info!("[Migration] Applying v44: library_mode + library_root_uri preferences");

        if !self.column_exists("user_preferences", "library_mode")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN library_mode TEXT DEFAULT 'app'",
                [],
            )?; // 'app' | 'saf'
        }
        if !self.column_exists("user_preferences", "library_root_uri")? {
            self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN library_root_uri TEXT",
                [],
            )?; // SAF tree URI (content://...) when library_mode = 'saf'
        }

        let hash = Self::calculate_checksum("v44_library_root_mode");
        self.record_migration(44, "library_root_mode", &hash)?;
        Ok(())
    }

    /// Migration v45: Query-layer performance (Slice S-C).
    ///
    /// 1. Composite indexes for the hot listing/status/trash/history queries:
    ///    `idx_books_domain_added` (domain listing ORDER BY added_date DESC),
    ///    `idx_books_reading_status_modified` (HomePage status rows ORDER BY
    ///    modified_date DESC), `idx_books_in_trash` (purge: in_trash=1 AND
    ///    deleted_at <= …), `idx_reading_progress_last_read` (reading history
    ///    ORDER BY rp.last_read DESC). All `IF NOT EXISTS` — idempotent.
    /// 2. Normalize `file_format` to lowercase so the search format filter can
    ///    match `idx_books_format`/`idx_books_format_date` directly (a
    ///    `LOWER(column)` comparison would defeat the index). Idempotent.
    /// 3. Restrict the `books_au` FTS trigger to fire only when an
    ///    FTS-relevant column changed (title/publisher/notes/isbn). Previously
    ///    ANY update — including save_reading_progress's `last_opened` +
    ///    `reading_status` writes — did a DELETE+INSERT into books_fts with
    ///    correlated GROUP_CONCATs, churning FTS on every progress save.
    /// 4. Add AFTER INSERT/DELETE triggers on books_authors/books_tags so
    ///    author/tag edits reindex the affected book (none existed before).
    fn migrate_to_v45(&self) -> Result<()> {
        log::info!("[Migration] Applying v45: query-layer indexes + FTS write-amplification fix");

        self.conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_books_domain_added ON books(domain, added_date DESC);
             CREATE INDEX IF NOT EXISTS idx_books_reading_status_modified ON books(reading_status, modified_date DESC);
             CREATE INDEX IF NOT EXISTS idx_books_in_trash ON books(in_trash, deleted_at);
             CREATE INDEX IF NOT EXISTS idx_reading_progress_last_read ON reading_progress(last_read DESC);
             -- v30's idx_books_domain has the exact same columns as the new
             -- idx_books_domain_added; keep only one index so every write
             -- pays once. IF EXISTS keeps this idempotent on re-runs.
             DROP INDEX IF EXISTS idx_books_domain;",
        )?;

        // Replace the FTS update trigger + add junction reindex triggers FIRST
        // so the file_format backfill below does not churn books_fts.
        self.conn.execute_batch(
            r#"
            DROP TRIGGER IF EXISTS books_au;
            CREATE TRIGGER books_au AFTER UPDATE ON books
            WHEN old.title IS NOT new.title
              OR old.publisher IS NOT new.publisher
              OR old.notes IS NOT new.notes
              OR old.isbn IS NOT new.isbn
            BEGIN
                DELETE FROM books_fts WHERE rowid = old.id;
                INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                SELECT new.id, new.title,
                       (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a
                        JOIN books_authors ba ON a.id = ba.author_id
                        WHERE ba.book_id = new.id),
                       new.publisher,
                       new.notes,
                       (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t
                        JOIN books_tags bt ON t.id = bt.tag_id
                        WHERE bt.book_id = new.id),
                       new.isbn;
            END;

            DROP TRIGGER IF EXISTS books_authors_ai;
            CREATE TRIGGER books_authors_ai AFTER INSERT ON books_authors BEGIN
                DELETE FROM books_fts WHERE rowid = new.book_id;
                INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                SELECT b.id, b.title,
                       (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a
                        JOIN books_authors ba ON a.id = ba.author_id
                        WHERE ba.book_id = b.id),
                       b.publisher,
                       b.notes,
                       (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t
                        JOIN books_tags bt ON t.id = bt.tag_id
                        WHERE bt.book_id = b.id),
                       b.isbn
                FROM books b WHERE b.id = new.book_id;
            END;

            DROP TRIGGER IF EXISTS books_authors_ad;
            CREATE TRIGGER books_authors_ad AFTER DELETE ON books_authors BEGIN
                DELETE FROM books_fts WHERE rowid = old.book_id;
                INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                SELECT b.id, b.title,
                       (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a
                        JOIN books_authors ba ON a.id = ba.author_id
                        WHERE ba.book_id = b.id),
                       b.publisher,
                       b.notes,
                       (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t
                        JOIN books_tags bt ON t.id = bt.tag_id
                        WHERE bt.book_id = b.id),
                       b.isbn
                FROM books b WHERE b.id = old.book_id;
            END;

            DROP TRIGGER IF EXISTS books_tags_ai;
            CREATE TRIGGER books_tags_ai AFTER INSERT ON books_tags BEGIN
                DELETE FROM books_fts WHERE rowid = new.book_id;
                INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                SELECT b.id, b.title,
                       (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a
                        JOIN books_authors ba ON a.id = ba.author_id
                        WHERE ba.book_id = b.id),
                       b.publisher,
                       b.notes,
                       (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t
                        JOIN books_tags bt ON t.id = bt.tag_id
                        WHERE bt.book_id = b.id),
                       b.isbn
                FROM books b WHERE b.id = new.book_id;
            END;

            DROP TRIGGER IF EXISTS books_tags_ad;
            CREATE TRIGGER books_tags_ad AFTER DELETE ON books_tags BEGIN
                DELETE FROM books_fts WHERE rowid = old.book_id;
                INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                SELECT b.id, b.title,
                       (SELECT GROUP_CONCAT(a.name, ' ') FROM authors a
                        JOIN books_authors ba ON a.id = ba.author_id
                        WHERE ba.book_id = b.id),
                       b.publisher,
                       b.notes,
                       (SELECT GROUP_CONCAT(t.name, ' ') FROM tags t
                        JOIN books_tags bt ON t.id = bt.tag_id
                        WHERE bt.book_id = b.id),
                       b.isbn
                FROM books b WHERE b.id = old.book_id;
            END;
            "#,
        )?;

        // Lowercase stored formats (idempotent; runs after the trigger swap so
        // it does not touch books_fts).
        self.conn.execute(
            "UPDATE books SET file_format = lower(file_format) WHERE file_format <> lower(file_format)",
            [],
        )?;

        let hash = Self::calculate_checksum("v45_query_layer_indexes");
        self.record_migration(45, "query_layer_indexes", &hash)?;
        Ok(())
    }

    /// Migration v46: Restore the v8 reader-enhancement preference columns.
    ///
    /// v29's rebuild of `user_preferences` (CREATE + INSERT..SELECT) omitted
    /// the six columns v8 added (page_flip_enabled, page_flip_speed,
    /// paper_theme_enabled, paper_texture_intensity, doodle_enabled,
    /// adaptive_mode), so every DB that crossed v8→v29 — including fresh
    /// installs — lost those settings. v29's column lists now include them
    /// (fixes the fresh path); this migration repairs EXISTING DBs that
    /// already ran the buggy v29 by re-adding whatever is missing with the
    /// exact v8 defaults. The ALTERs are guarded with column_exists because
    /// `user_version` is stuck at 30 (migrations v31+ re-run on every
    /// startup) and an unguarded ALTER would fail with "duplicate column
    /// name" on the second launch.
    fn migrate_to_v46(&self) -> Result<()> {
        log::info!(
            "[Migration] Applying v46: restore v8 reader-enhancement preference columns"
        );

        let columns_to_add = vec![
            ("page_flip_enabled", "BOOLEAN DEFAULT 1"),
            ("page_flip_speed", "INTEGER DEFAULT 400"),
            ("paper_theme_enabled", "BOOLEAN DEFAULT 0"),
            ("paper_texture_intensity", "REAL DEFAULT 0.08"),
            ("doodle_enabled", "BOOLEAN DEFAULT 1"),
            ("adaptive_mode", "TEXT DEFAULT 'auto'"),
        ];

        for (col_name, col_def) in columns_to_add {
            if !self.column_exists("user_preferences", col_name)? {
                let sql = format!(
                    "ALTER TABLE user_preferences ADD COLUMN {} {}",
                    col_name, col_def
                );
                self.conn.execute(&sql, [])?;
                log::debug!("v46: restored column {} on user_preferences", col_name);
            }
        }

        let hash = Self::calculate_checksum("v46_restore_v8_preference_columns");
        self.record_migration(46, "restore_v8_preference_columns", &hash)?;
        Ok(())
    }

    fn migrate_to_v47(&self) -> Result<()> {
        log::info!("[Migration] Applying v47: high volume RSS performance indexes");

        self.conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_rss_articles_feed_guid ON rss_articles(feed_id, guid);
             CREATE INDEX IF NOT EXISTS idx_rss_articles_read_published ON rss_articles(is_read, published DESC);"
        )?;

        let hash = Self::calculate_checksum("v47_high_volume_rss_indexes");
        self.record_migration(47, "high_volume_rss_indexes", &hash)?;
        Ok(())
    }

    /// v48: search-performance indexes, profiled with EXPLAIN QUERY PLAN on a
    /// seeded 3000-book library — publisher and rating+date filters were doing
    /// full `SCAN books`, and format/language/status filtered residuals one row
    /// at a time on the status index.
    fn migrate_to_v48(&self) -> Result<()> {
        log::info!("[Migration] Applying v48: search composite indexes");

        self.conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_books_publisher ON books(publisher);
             CREATE INDEX IF NOT EXISTS idx_books_publisher_added ON books(publisher, added_date DESC);
             CREATE INDEX IF NOT EXISTS idx_books_rating ON books(rating);
             CREATE INDEX IF NOT EXISTS idx_books_status_format_lang ON books(reading_status, file_format, language);"
        )?;

        let hash = Self::calculate_checksum("v48_search_composite_indexes");
        self.record_migration(48, "search_composite_indexes", &hash)?;
        Ok(())
    }

    /// v49: composite index on books_authors(book_id, author_order) for the
    /// per-book author attach query. `attach_authors_and_tags` sorts by
    /// `book_id, author_order` — a single-column index cannot serve the sort,
    /// so author-list attachment was sorting one book at a time.
    fn migrate_to_v49(&self) -> Result<()> {
        log::info!("[Migration] Applying v49: books_authors composite index");

        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_books_authors_book_order
             ON books_authors(book_id, author_order)",
            [],
        )?;

        let hash = Self::calculate_checksum("v49_books_authors_book_order");
        self.record_migration(49, "books_authors_book_order", &hash)?;
        Ok(())
    }

    /// v50: AI provider API-key plaintext fallback table.
    ///
    /// Mirrors the `user_preferences` credential-fallback pattern: when the OS
    /// keyring is unavailable (Linux without Secret Service, locked wallet,
    /// Android/iOS where the keyring is compiled out) the AI keys are kept here
    /// so they survive restarts. The keyring remains the preferred store and
    /// clears this row on successful writes.
    fn migrate_to_v50(&self) -> Result<()> {
        log::info!("[Migration] Applying v50: ai_keys fallback table");

        self.conn.execute(
            "CREATE TABLE IF NOT EXISTS ai_keys (
                provider TEXT PRIMARY KEY,
                key TEXT NOT NULL,
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            )",
            [],
        )?;

        let hash = Self::calculate_checksum("v50_ai_keys_fallback");
        self.record_migration(50, "ai_keys_fallback", &hash)?;
        Ok(())
    }

    /// v51: conversion report column (IR-SPEC §4). The structured conversion
    /// report (warnings, heuristics, fallback, confidence, output digest) is
    /// stored as JSON so the UI can show it after the fact.
    fn migrate_to_v51(&self) -> Result<()> {
        log::info!("[Migration] Applying v51: conversion_jobs.report");

        if !self.column_exists("conversion_jobs", "report")? {
            self.conn.execute(
                "ALTER TABLE conversion_jobs ADD COLUMN report TEXT",
                [],
            )?;
        }

        let hash = Self::calculate_checksum("v51_conversion_jobs_report");
        self.record_migration(51, "conversion_jobs_report", &hash)?;
        Ok(())
    }

    fn migrate_to_v52(&self) -> Result<()> {
        log::info!("[Migration] Applying v52: books(manga_series_id, series_index) covering index");

        // Perf (slice F2-a): the series-page read (Q3) used idx_books_manga_series
        // plus a TEMP B-TREE for ORDER BY series_index. The composite index lets
        // SQLite serve the sorted series listing directly from the B-tree.
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_books_manga_series_idx ON books(manga_series_id, series_index)",
            [],
        )?;

        let hash = Self::calculate_checksum("v52_books_manga_series_idx");
        self.record_migration(52, "books_manga_series_idx", &hash)?;
        Ok(())
    }

    fn migrate_to_v53(&self) -> Result<()> {
        log::info!("[Migration] Applying v53: offline_dictionaries and dictionary_entries tables");

        self.conn.execute(
            "CREATE TABLE IF NOT EXISTS offline_dictionaries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                lang_src TEXT NOT NULL,
                lang_target TEXT NOT NULL,
                format TEXT NOT NULL,
                file_path TEXT,
                entry_count INTEGER DEFAULT 0,
                is_enabled INTEGER DEFAULT 1,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            )",
            [],
        )?;

        self.conn.execute(
            "CREATE TABLE IF NOT EXISTS dictionary_entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                dictionary_id INTEGER,
                word TEXT NOT NULL,
                clean_word TEXT NOT NULL,
                reading TEXT,
                definitions_json TEXT NOT NULL,
                jlpt_level INTEGER,
                source TEXT NOT NULL DEFAULT 'offline',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (dictionary_id) REFERENCES offline_dictionaries(id) ON DELETE CASCADE
            )",
            [],
        )?;

        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_dict_clean_word ON dictionary_entries(clean_word)",
            [],
        )?;
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_dict_reading ON dictionary_entries(reading)",
            [],
        )?;
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_dict_dict_id ON dictionary_entries(dictionary_id)",
            [],
        )?;

        let hash = Self::calculate_checksum("v53_offline_dictionaries");
        self.record_migration(53, "offline_dictionaries", &hash)?;
        Ok(())
    }

    fn migrate_to_v54(&self) -> Result<()> {
        log::info!("[Migration] Applying v54: book_maps, book_map_pins, and vocabulary_deck tables");

        self.conn.execute(
            "CREATE TABLE IF NOT EXISTS book_maps (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                book_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                image_url TEXT NOT NULL,
                width INTEGER,
                height INTEGER,
                is_auto_extracted INTEGER DEFAULT 0,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
            )",
            [],
        )?;

        self.conn.execute(
            "CREATE TABLE IF NOT EXISTS book_map_pins (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                map_id INTEGER NOT NULL,
                book_id INTEGER NOT NULL,
                label TEXT NOT NULL,
                notes TEXT,
                chapter_index INTEGER,
                x_percent REAL NOT NULL,
                y_percent REAL NOT NULL,
                color TEXT DEFAULT '#ef4444',
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                FOREIGN KEY (map_id) REFERENCES book_maps(id) ON DELETE CASCADE,
                FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE CASCADE
            )",
            [],
        )?;

        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_map_pins_map ON book_map_pins(map_id)",
            [],
        )?;
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_book_maps_book ON book_maps(book_id)",
            [],
        )?;

        self.conn.execute(
            "CREATE TABLE IF NOT EXISTS vocabulary_deck (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                book_id INTEGER,
                word TEXT NOT NULL,
                clean_word TEXT NOT NULL,
                reading TEXT,
                definition TEXT NOT NULL,
                sentence_context TEXT,
                chapter_title TEXT,
                tags TEXT DEFAULT 'reader',
                reps INTEGER DEFAULT 0,
                interval_days REAL DEFAULT 0,
                ease_factor REAL DEFAULT 2.5,
                due_date DATETIME DEFAULT CURRENT_TIMESTAMP,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                last_reviewed DATETIME,
                FOREIGN KEY (book_id) REFERENCES books(id) ON DELETE SET NULL
            )",
            [],
        )?;

        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_vocab_due ON vocabulary_deck(due_date)",
            [],
        )?;
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_vocab_book ON vocabulary_deck(book_id)",
            [],
        )?;
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_vocab_clean_word ON vocabulary_deck(clean_word)",
            [],
        )?;

        if self.table_exists("user_preferences")? && !self.column_exists("user_preferences", "marginalia_enabled")? {
            let _ = self.conn.execute(
                "ALTER TABLE user_preferences ADD COLUMN marginalia_enabled BOOLEAN DEFAULT 1",
                [],
            );
        }

        let hash = Self::calculate_checksum("v54_cartography_vocabulary_marginalia");
        self.record_migration(54, "cartography_vocabulary_marginalia", &hash)?;
        Ok(())
    }

    /// Migration v55: Persist extended UI, source, cache, and TTS pitch preferences.
    fn migrate_to_v55(&self) -> Result<()> {
        log::info!("[Migration] Applying v55: extended user_preferences columns");

        if self.table_exists("user_preferences")? {
            let columns_to_add = [
                ("linux_transparent_window", "BOOLEAN NOT NULL DEFAULT 0"),
                ("transparent_settings", "BOOLEAN NOT NULL DEFAULT 0"),
                ("cover_size", "TEXT NOT NULL DEFAULT 'medium'"),
                ("include_nsfw", "BOOLEAN NOT NULL DEFAULT 0"),
                ("cache_clear_policy", "TEXT NOT NULL DEFAULT 'manual'"),
                ("history_retention_days", "INTEGER NOT NULL DEFAULT -1"),
                ("default_manga_source", "TEXT DEFAULT NULL"),
                ("default_book_source", "TEXT DEFAULT NULL"),
                ("tts_pitch", "REAL NOT NULL DEFAULT 1.0"),
            ];

            for (col_name, col_def) in columns_to_add {
                if !self.column_exists("user_preferences", col_name)? {
                    let sql = format!(
                        "ALTER TABLE user_preferences ADD COLUMN {} {}",
                        col_name, col_def
                    );
                    self.conn.execute(&sql, [])?;
                }
            }
        }

        let hash = Self::calculate_checksum("v55_extended_user_preferences");
        self.record_migration(55, "extended_user_preferences", &hash)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::NamedTempFile;

    #[test]
    fn test_migration_system() {
        let temp_db = NamedTempFile::new().unwrap();
        let conn = Connection::open(temp_db.path()).unwrap();

        let migrator = MigrationManager::new(&conn);

        // Ensure migrations table exists
        migrator.ensure_migrations_table().unwrap();

        // Check initial version
        let version = migrator.get_schema_version().unwrap();
        assert!(version >= 1);
    }

    #[test]
    fn test_checksum_calculation() {
        let sql = "CREATE TABLE test (id INTEGER);";
        let checksum1 = MigrationManager::calculate_checksum(sql);
        let checksum2 = MigrationManager::calculate_checksum(sql);

        assert_eq!(checksum1, checksum2);
        assert_eq!(checksum1.len(), 64); // SHA256 produces 64 hex chars
    }

    /// Minimal subset of the schema (see db/mod.rs initialize_schema) that the
    /// FTS triggers and backfill read from.
    const FTS_MINIMAL_SCHEMA: &str = r#"
        CREATE TABLE books (
            id INTEGER PRIMARY KEY,
            title TEXT NOT NULL,
            publisher TEXT,
            notes TEXT,
            isbn TEXT
        );
        CREATE TABLE authors (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL UNIQUE
        );
        CREATE TABLE tags (
            id INTEGER PRIMARY KEY,
            name TEXT NOT NULL UNIQUE
        );
        CREATE TABLE books_authors (
            book_id INTEGER NOT NULL,
            author_id INTEGER NOT NULL,
            PRIMARY KEY (book_id, author_id)
        );
        CREATE TABLE books_tags (
            book_id INTEGER NOT NULL,
            tag_id INTEGER NOT NULL,
            PRIMARY KEY (book_id, tag_id)
        );
    "#;

    fn fts_match_count(conn: &Connection, term: &str) -> i32 {
        conn.query_row(
            "SELECT COUNT(*) FROM books_fts WHERE books_fts MATCH ?1",
            [term],
            |row| row.get(0),
        )
        .unwrap()
    }

    #[test]
    fn ensure_fts_schema_rebuilds_empty_db() {
        let temp_db = NamedTempFile::new().unwrap();
        let conn = Connection::open(temp_db.path()).unwrap();
        conn.execute_batch(FTS_MINIMAL_SCHEMA).unwrap();
        let migrator = MigrationManager::new(&conn);

        migrator.ensure_fts_schema().unwrap();

        // 6-column schema was created.
        let cols: Vec<String> = conn
            .prepare("SELECT name FROM pragma_table_info('books_fts')")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert!(
            cols.contains(&"publisher".to_string()),
            "created FTS missing publisher column: {:?}",
            cols
        );

        // Trigger-fed insert is searchable through the new index.
        conn.execute(
            "INSERT INTO books (id, title, publisher, notes, isbn)
             VALUES (1, 'Atomic Habits', 'Penguin', 'deep notes', '978-1')",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO authors (id, name) VALUES (1, 'James Clear')", [])
            .unwrap();
        conn.execute("INSERT INTO books_authors (book_id, author_id) VALUES (1, 1)", [])
            .unwrap();

        assert_eq!(fts_match_count(&conn, "atomic"), 1);
        let authors: String = conn
            .query_row("SELECT authors FROM books_fts WHERE rowid = 1", [], |r| r.get(0))
            .unwrap();
        assert_eq!(authors, "James Clear");
    }

    #[test]
    fn ensure_fts_schema_rolls_back_partial_rebuild() {
        let temp_db = NamedTempFile::new().unwrap();
        let conn = Connection::open(temp_db.path()).unwrap();
        conn.execute_batch(FTS_MINIMAL_SCHEMA).unwrap();

        // Simulate the pre-fix broken state: an existing, populated but
        // publisher-less (3-column) FTS index — the same shape the guard
        // `!fts_exists || !has_publisher` would rebuild.
        conn.execute_batch(
            "CREATE VIRTUAL TABLE books_fts USING fts5(title, authors, description);",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO books (id, title, publisher, notes, isbn)
             VALUES (1, 'Atomic Habits', 'Penguin', 'deep notes', '978-1')",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO books_fts(rowid, title, authors, description)
             VALUES (1, 'Atomic Habits', 'James Clear', 'deep notes')",
            [],
        )
        .unwrap();

        // Sabotage the backfill: renaming a column the backfill SELECT reads
        // (b.publisher) makes it fail mid-transaction — after the old index
        // was already dropped and the new one created.
        conn.execute_batch("ALTER TABLE books RENAME COLUMN publisher TO publisher_renamed;")
            .unwrap();

        let migrator = MigrationManager::new(&conn);
        let err = migrator.ensure_fts_schema().unwrap_err();
        assert!(
            err.to_string().contains("publisher"),
            "expected backfill failure, got: {:?}",
            err
        );

        // Rollback preserved the original index with every row.
        assert_eq!(
            fts_match_count(&conn, "atomic"),
            1,
            "failed rebuild must leave the previous index intact"
        );

        // Retry after fixing the schema succeeds and rehydrates from books.
        conn.execute_batch("ALTER TABLE books RENAME COLUMN publisher_renamed TO publisher;")
            .unwrap();
        migrator.ensure_fts_schema().unwrap();

        let cols: Vec<String> = conn
            .prepare("SELECT name FROM pragma_table_info('books_fts')")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert!(cols.contains(&"publisher".to_string()));
        assert_eq!(fts_match_count(&conn, "atomic"), 1);
    }

    #[test]
    fn upgrade_seeded_pre_v40_db_through_v42_and_latest() {
        let temp_db = NamedTempFile::new().unwrap();
        let conn = Connection::open(temp_db.path()).unwrap();

        // Seed a realistic pre-v40 schema (v39): collections seeded with
        // 'Favorites' (plus a book link) and NO shelves table yet.
        conn.execute_batch(
            r#"
            CREATE TABLE books (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                uuid TEXT UNIQUE NOT NULL,
                title TEXT NOT NULL,
                publisher TEXT,
                notes TEXT,
                isbn TEXT,
                file_path TEXT NOT NULL UNIQUE,
                file_format TEXT NOT NULL,
                language TEXT DEFAULT 'eng',
                added_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                modified_date TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                reading_status TEXT NOT NULL DEFAULT 'planning',
                domain TEXT DEFAULT NULL,
                series_index REAL,
                rating INTEGER,
                in_trash INTEGER NOT NULL DEFAULT 0,
                deleted_at TEXT,
                manga_series_id INTEGER
            );
            CREATE TABLE authors (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
            CREATE TABLE tags (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
            CREATE TABLE books_authors (book_id INTEGER NOT NULL, author_id INTEGER NOT NULL, author_order INTEGER DEFAULT 0, PRIMARY KEY (book_id, author_id));
            CREATE TABLE books_tags (book_id INTEGER NOT NULL, tag_id INTEGER NOT NULL, PRIMARY KEY (book_id, tag_id));
            CREATE TABLE reading_progress (id INTEGER PRIMARY KEY, book_id INTEGER NOT NULL UNIQUE, current_location TEXT NOT NULL, last_read TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
            CREATE TABLE rss_articles (id INTEGER PRIMARY KEY, feed_id INTEGER NOT NULL, guid TEXT NOT NULL, is_read INTEGER DEFAULT 0, published TEXT);
            CREATE TABLE conversion_jobs (id TEXT PRIMARY KEY, status TEXT NOT NULL);
            CREATE TABLE user_preferences (id INTEGER PRIMARY KEY CHECK (id = 1), theme TEXT DEFAULT 'sepia');
            INSERT INTO user_preferences (id, theme) VALUES (1, 'sepia');

            CREATE TABLE collections (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                description TEXT,
                parent_id INTEGER,
                is_smart INTEGER DEFAULT 0,
                smart_rules TEXT,
                icon TEXT,
                color TEXT,
                collection_type TEXT NOT NULL DEFAULT 'regular',
                sort_order INTEGER DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT '2025-01-01 00:00:00'
            );
            CREATE TABLE collections_books (
                collection_id INTEGER NOT NULL,
                book_id INTEGER NOT NULL,
                added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                sort_order INTEGER DEFAULT 0,
                PRIMARY KEY (collection_id, book_id)
            );
            INSERT INTO books (id, uuid, title, file_path, file_format) VALUES (1, 'u1', 'Book', '/tmp/b.epub', 'EPUB');
            CREATE VIRTUAL TABLE books_fts USING fts5(
                title,
                authors,
                publisher,
                description,
                tags,
                isbn,
                tokenize='porter unicode61'
            );
            INSERT INTO books_fts(rowid, title, authors, publisher, description, tags, isbn)
                VALUES (1, 'Book', NULL, NULL, NULL, NULL, NULL);
            INSERT INTO collections (id, name, collection_type, sort_order, created_at)
                VALUES (1, 'Favorites', 'favorites', -1, '2025-01-01 00:00:00');
            INSERT INTO collections (id, name, collection_type, sort_order, created_at)
                VALUES (2, 'Empty Created At', 'regular', 1, '');
            INSERT INTO collections_books (collection_id, book_id) VALUES (1, 1);

            PRAGMA user_version = 39;
            "#,
        )
        .unwrap();

        let migrator = MigrationManager::new(&conn);
        migrator.run_migrations().unwrap();

        // Confirm v42 succeeded on non-empty shelves and backfilled updated_at cleanly.
        let (fav_updated, empty_updated): (String, String) = {
            let fav: String = conn
                .query_row("SELECT updated_at FROM shelves WHERE id = 1", [], |r| r.get(0))
                .unwrap();
            let emp: String = conn
                .query_row("SELECT updated_at FROM shelves WHERE id = 2", [], |r| r.get(0))
                .unwrap();
            (fav, emp)
        };
        assert_eq!(fav_updated, "2025-01-01 00:00:00");
        assert!(!empty_updated.trim().is_empty());

        // Confirm latest migrations also applied (v55 + schema version synced).
        assert!(migrator.column_exists("user_preferences", "linux_transparent_window").unwrap());
        assert!(migrator.column_exists("user_preferences", "tts_pitch").unwrap());
        assert!(migrator.get_schema_version().unwrap() >= 55);
    }
}
