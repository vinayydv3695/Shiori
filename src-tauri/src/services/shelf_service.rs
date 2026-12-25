use crate::error::Result;
use crate::models::{Book, Shelf, SmartRule};
use chrono::Utc;
use rusqlite::{params, Connection, Row};
use serde_json;

/// Escape LIKE wildcards (`%`, `_`) and the escape character itself so a
/// user-supplied rule value is matched literally inside a `LIKE ? ESCAPE '\'`
/// pattern. Backslash must be escaped FIRST: otherwise a literal `\` before
/// `%`/`_` would be reinterpreted as an escape sequence.
fn escape_like(s: &str) -> String {
    s.replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_")
}

pub struct ShelfService;

impl ShelfService {
    // ==================== Shelf CRUD ====================

    // Avoid evaluating every smart shelf to populate typeahead.
    pub fn search_names(conn: &Connection, query: &str) -> Result<Vec<Shelf>> {
        let mut stmt = conn.prepare(
            "SELECT id, name, description, parent_id, is_smart, smart_rules, icon, color,
                    shelf_type, sort_order, created_at, updated_at
             FROM shelves WHERE instr(lower(name), lower(?1)) > 0
             ORDER BY instr(lower(name), lower(?1)), name COLLATE NOCASE LIMIT 4",
        )?;
        let rows = stmt.query_map([query.trim()], Self::shelf_from_row)?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    pub fn get_shelves(conn: &Connection) -> Result<Vec<Shelf>> {
        let mut stmt = conn.prepare(
            "SELECT c.id, c.name, c.description, c.parent_id, c.is_smart, c.smart_rules, c.icon, c.color, 
                    c.shelf_type, c.sort_order, c.created_at, c.updated_at,
                    CASE 
                        WHEN c.is_smart = 0 THEN (
                            SELECT COUNT(*) FROM shelf_books WHERE shelf_id = c.id
                        )
                        ELSE NULL
                    END as book_count
             FROM shelves c
             ORDER BY c.sort_order ASC, c.name ASC",
        )?;

        let mut shelves = stmt
            .query_map([], |row| Self::shelf_from_row_with_count(row))?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        // For smart shelves, calculate book count separately (unavoidable due to complex rule evaluation)
        for shelf in &mut shelves {
            if shelf.is_smart && shelf.book_count.is_none() {
                shelf.book_count = Some(Self::get_smart_shelf_book_count(
                    conn,
                    shelf.id.unwrap(),
                )?);
            }
        }

        Ok(shelves)
    }

    pub fn get_shelf(conn: &Connection, id: i64) -> Result<Shelf> {
        let mut stmt = conn.prepare(
            "SELECT c.id, c.name, c.description, c.parent_id, c.is_smart, c.smart_rules, c.icon, c.color,
                    c.shelf_type, c.sort_order, c.created_at, c.updated_at,
                    CASE 
                        WHEN c.is_smart = 0 THEN (
                            SELECT COUNT(*) FROM shelf_books WHERE shelf_id = c.id
                        )
                        ELSE NULL
                    END as book_count
             FROM shelves c
             WHERE c.id = ?1",
        )?;

        let mut shelf =
            stmt.query_row(params![id], |row| Self::shelf_from_row_with_count(row))?;

        if shelf.is_smart && shelf.book_count.is_none() {
            shelf.book_count = Some(Self::get_smart_shelf_book_count(conn, id)?);
        }

        Ok(shelf)
    }

    pub fn create_shelf(
        conn: &Connection,
        name: &str,
        description: Option<&str>,
        parent_id: Option<i64>,
        is_smart: bool,
        smart_rules: Option<&str>,
        icon: Option<&str>,
        color: Option<&str>,
        shelf_type: Option<&str>,
    ) -> Result<Shelf> {
        let now = Utc::now().to_rfc3339();
        let coll_type = shelf_type.unwrap_or("regular");

        conn.execute(
            "INSERT INTO shelves (name, description, parent_id, is_smart, smart_rules, icon, color, shelf_type, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![name, description, parent_id, is_smart, smart_rules, icon, color, coll_type, now, now],
        )?;

        let id = conn.last_insert_rowid();
        Self::get_shelf(conn, id)
    }

    pub fn update_shelf(
        conn: &Connection,
        id: i64,
        name: &str,
        description: Option<&str>,
        parent_id: Option<i64>,
        smart_rules: Option<&str>,
        icon: Option<&str>,
        color: Option<&str>,
    ) -> Result<()> {
        let now = Utc::now().to_rfc3339();

        conn.execute(
            "UPDATE shelves 
             SET name = ?1, description = ?2, parent_id = ?3, smart_rules = ?4, 
                 icon = ?5, color = ?6, updated_at = ?7
             WHERE id = ?8",
            params![
                name,
                description,
                parent_id,
                smart_rules,
                icon,
                color,
                now,
                id
            ],
        )?;

        Ok(())
    }

    pub fn delete_shelf(conn: &Connection, id: i64) -> Result<()> {
        conn.execute("DELETE FROM shelves WHERE id = ?1", params![id])?;
        Ok(())
    }

    // ==================== Book Management ====================

    pub fn add_book_to_shelf(
        conn: &Connection,
        shelf_id: i64,
        book_id: i64,
    ) -> Result<()> {
        let now = Utc::now().to_rfc3339();

        // Check if shelf is smart
        let is_smart: i64 = conn.query_row(
            "SELECT is_smart FROM shelves WHERE id = ?1",
            params![shelf_id],
            |row| row.get(0),
        )?;

        if is_smart == 1 {
            return Err(crate::error::ShioriError::InvalidOperation(
                "Cannot manually add books to smart shelves".to_string(),
            ));
        }

        conn.execute(
            "INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at)
             VALUES (?1, ?2, ?3)",
            params![shelf_id, book_id, now],
        )?;

        Ok(())
    }

    pub fn remove_book_from_shelf(
        conn: &Connection,
        shelf_id: i64,
        book_id: i64,
    ) -> Result<()> {
        conn.execute(
            "DELETE FROM shelf_books WHERE shelf_id = ?1 AND book_id = ?2",
            params![shelf_id, book_id],
        )?;

        Ok(())
    }

    pub fn add_books_to_shelf(
        conn: &Connection,
        shelf_id: i64,
        book_ids: Vec<i64>,
    ) -> Result<()> {
        let now = Utc::now().to_rfc3339();

        let tx = conn.unchecked_transaction()?;

        for book_id in book_ids {
            tx.execute(
                "INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at)
                 VALUES (?1, ?2, ?3)",
                params![shelf_id, book_id, now],
            )?;
        }

        tx.commit()?;
        Ok(())
    }

    pub fn get_shelf_books(conn: &Connection, shelf_id: i64) -> Result<Vec<Book>> {
        // Check if smart shelf
        let shelf = Self::get_shelf(conn, shelf_id)?;

        let mut books = if shelf.is_smart {
            // Parse smart rules and build query
            if let Some(rules_json) = &shelf.smart_rules {
                Self::get_books_by_smart_rules(conn, rules_json)?
            } else {
                Vec::new()
            }
        } else {
            // Get books from junction table
            Self::get_books_from_junction(conn, shelf_id)?
        };

        crate::services::library_service::attach_authors_and_tags(conn, &mut books)?;

        Ok(books)
    }

    fn get_books_from_junction(conn: &Connection, shelf_id: i64) -> Result<Vec<Book>> {
        let mut stmt = conn.prepare(
            "SELECT b.id, b.uuid, b.title, b.sort_title, b.isbn, b.isbn13, b.publisher, 
                    b.pubdate, b.series, b.series_index, b.rating, b.file_path, b.file_format,
                    b.file_size, b.file_hash, b.cover_path, b.page_count, b.word_count,
                    b.language, b.added_date, b.modified_date, b.last_opened, b.notes,
                    b.online_metadata_fetched, b.metadata_source, b.metadata_last_sync, b.anilist_id,
                    b.is_favorite, b.reading_status, b.domain, b.is_wishlist, b.in_trash, b.deleted_at
             FROM books b
             JOIN shelf_books cb ON b.id = cb.book_id
             WHERE cb.shelf_id = ?1
             ORDER BY cb.sort_order ASC, b.title ASC",
        )?;

        let books = stmt
            .query_map(params![shelf_id], |row| {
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
                    language: row.get(18)?,
                    added_date: row.get(19)?,
                    modified_date: row.get(20)?,
                    last_opened: row.get(21)?,
                    notes: row.get(22)?,
                    online_metadata_fetched: row.get::<_, i64>(23).unwrap_or(0) != 0,
                    metadata_source: row.get(24).ok().flatten(),
                    metadata_last_sync: row.get(25).ok().flatten(),
                    anilist_id: row.get(26).ok().flatten(),
                    is_favorite: row.get::<_, i64>(27).unwrap_or(0) != 0,
                    reading_status: row.get(28)?,
                    domain: row.get(29).ok().flatten(),
                    is_wishlist: row.get::<_, i64>(30).unwrap_or(0) != 0,
                    in_trash: row.get::<_, i64>(31).unwrap_or(0) != 0,
                    deleted_at: row.get(32).ok().flatten(),
                    metadata_locked: None,
                    // ponytail: slice 2/3 will populate is_managed/origin/managed_relpath.
                    is_managed: false,
                    origin: None,
                    managed_relpath: None,
                    authors: Vec::new(),
                    tags: Vec::new(),
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        Ok(books)
    }

    fn get_books_by_smart_rules(conn: &Connection, rules_json: &str) -> Result<Vec<Book>> {
        let rules: Vec<SmartRule> = serde_json::from_str(rules_json).map_err(|e| {
            crate::error::ShioriError::InvalidOperation(format!("Invalid smart rules: {}", e))
        })?;

        if rules.is_empty() {
            return Ok(Vec::new());
        }

        let mut where_clauses = Vec::new();
        let mut params_vec: Vec<Box<dyn rusqlite::ToSql>> = Vec::new();

        let match_type = rules
            .first()
            .and_then(|r| r.match_type.clone())
            .unwrap_or_else(|| "all".to_string());

        for rule in &rules {
            let clause = match (rule.field.as_str(), rule.operator.as_str()) {
                ("format", "equals") => {
                    params_vec.push(Box::new(rule.value.clone()));
                    "b.file_format = ?".to_string()
                }
                ("format", "not_equals") => {
                    params_vec.push(Box::new(rule.value.clone()));
                    "b.file_format != ?".to_string()
                }
                ("rating", "equals") => {
                    if let Ok(val) = rule.value.parse::<i32>() {
                        params_vec.push(Box::new(val));
                        "b.rating = ?".to_string()
                    } else {
                        continue;
                    }
                }
                ("rating", "greater_than") => {
                    if let Ok(val) = rule.value.parse::<i32>() {
                        params_vec.push(Box::new(val));
                        "b.rating > ?".to_string()
                    } else {
                        continue;
                    }
                }
                ("rating", "less_than") => {
                    if let Ok(val) = rule.value.parse::<i32>() {
                        params_vec.push(Box::new(val));
                        "b.rating < ?".to_string()
                    } else {
                        continue;
                    }
                }
                ("rating", "is_empty") => "b.rating IS NULL".to_string(),
                ("series", "equals") => {
                    params_vec.push(Box::new(rule.value.clone()));
                    "b.series = ?".to_string()
                }
                ("series", "contains") => {
                    params_vec.push(Box::new(format!("%{}%", escape_like(&rule.value))));
                    "b.series LIKE ? ESCAPE '\\'".to_string()
                }
                ("series", "is_empty") => "b.series IS NULL".to_string(),
                ("series", "is_not_empty") => "b.series IS NOT NULL".to_string(),
                ("title", "contains") => {
                    params_vec.push(Box::new(format!("%{}%", escape_like(&rule.value))));
                    "b.title LIKE ? ESCAPE '\\'".to_string()
                }
                ("title", "equals") => {
                    params_vec.push(Box::new(rule.value.clone()));
                    "b.title = ?".to_string()
                }
                ("title", "not_equals") => {
                    params_vec.push(Box::new(rule.value.clone()));
                    "b.title != ?".to_string()
                }
                ("title", "starts_with") => {
                    params_vec.push(Box::new(format!("{}%", escape_like(&rule.value))));
                    "b.title LIKE ? ESCAPE '\\'".to_string()
                }
                ("title", "ends_with") => {
                    params_vec.push(Box::new(format!("%{}", escape_like(&rule.value))));
                    "b.title LIKE ? ESCAPE '\\'".to_string()
                }
                ("publisher", "contains") => {
                    params_vec.push(Box::new(format!("%{}%", escape_like(&rule.value))));
                    "b.publisher LIKE ? ESCAPE '\\'".to_string()
                }
                ("publisher", "equals") => {
                    params_vec.push(Box::new(rule.value.clone()));
                    "b.publisher = ?".to_string()
                }
                ("publisher", "is_empty") => "b.publisher IS NULL".to_string(),
                ("publisher", "is_not_empty") => "b.publisher IS NOT NULL".to_string(),
                ("language", "equals") => {
                    params_vec.push(Box::new(rule.value.clone()));
                    "b.language = ?".to_string()
                }
                ("language", "not_equals") => {
                    params_vec.push(Box::new(rule.value.clone()));
                    "b.language != ?".to_string()
                }
                ("language", "is_empty") => "b.language IS NULL OR b.language = ''".to_string(),
                ("reading_status", "equals") => {
                    params_vec.push(Box::new(rule.value.clone()));
                    "b.reading_status = ?".to_string()
                }
                ("reading_status", "not_equals") => {
                    params_vec.push(Box::new(rule.value.clone()));
                    "b.reading_status != ?".to_string()
                }
                ("reading_status", "is_one_of") => {
                    let statuses: Vec<&str> = rule.value.split(',').collect();
                    let placeholders = statuses.iter().map(|_| "?").collect::<Vec<_>>().join(",");
                    for status in statuses {
                        params_vec.push(Box::new(status.to_string()));
                    }
                    format!("b.reading_status IN ({})", placeholders)
                }
                ("is_favorite", "equals") => {
                    let is_fav = rule.value == "true";
                    params_vec.push(Box::new(if is_fav { 1 } else { 0 }));
                    "b.is_favorite = ?".to_string()
                }
                ("tag", "contains") => {
                    params_vec.push(Box::new(rule.value.clone()));
                    "EXISTS (SELECT 1 FROM books_tags bt JOIN tags t ON bt.tag_id = t.id WHERE bt.book_id = b.id AND t.name = ?)".to_string()
                }
                ("tag", "is_empty") => {
                    "NOT EXISTS (SELECT 1 FROM books_tags WHERE book_id = b.id)".to_string()
                }
                ("author", "contains") => {
                    params_vec.push(Box::new(format!("%{}%", escape_like(&rule.value))));
                    "EXISTS (SELECT 1 FROM books_authors ba JOIN authors a ON ba.author_id = a.id WHERE ba.book_id = b.id AND a.name LIKE ? ESCAPE '\\')".to_string()
                }
                ("author", "equals") => {
                    params_vec.push(Box::new(rule.value.clone()));
                    "EXISTS (SELECT 1 FROM books_authors ba JOIN authors a ON ba.author_id = a.id WHERE ba.book_id = b.id AND a.name = ?)".to_string()
                }
                ("author", "not_equals") => {
                    params_vec.push(Box::new(rule.value.clone()));
                    "NOT EXISTS (SELECT 1 FROM books_authors ba JOIN authors a ON ba.author_id = a.id WHERE ba.book_id = b.id AND a.name = ?)".to_string()
                }
                ("author", "is_empty") => {
                    "NOT EXISTS (SELECT 1 FROM books_authors WHERE book_id = b.id)".to_string()
                }
                ("author", "is_not_empty") => {
                    "EXISTS (SELECT 1 FROM books_authors WHERE book_id = b.id)".to_string()
                }
                ("added_date", "in_last_days") => {
                    if let Ok(days) = rule.value.parse::<i32>() {
                        params_vec.push(Box::new(days));
                        "CAST((julianday('now') - julianday(b.added_date)) AS INTEGER) <= ?"
                            .to_string()
                    } else {
                        continue;
                    }
                }
                _ => continue,
            };

            where_clauses.push(clause);
        }

        if where_clauses.is_empty() {
            return Ok(Vec::new());
        }

        let connector = if match_type == "any" { " OR " } else { " AND " };
        let where_sql = where_clauses.join(connector);

        let query = format!(
            "SELECT b.id, b.uuid, b.title, b.sort_title, b.isbn, b.isbn13, b.publisher,
                    b.pubdate, b.series, b.series_index, b.rating, b.file_path, b.file_format,
                    b.file_size, b.file_hash, b.cover_path, b.page_count, b.word_count,
                    b.language, b.added_date, b.modified_date, b.last_opened, b.notes,
                    b.online_metadata_fetched, b.metadata_source, b.metadata_last_sync, b.anilist_id,
                    b.is_favorite, b.reading_status, b.domain, b.is_wishlist, b.in_trash, b.deleted_at
             FROM books b
             WHERE b.in_trash = 0 AND ({})
             ORDER BY b.title ASC",
            where_sql
        );

        let mut stmt = conn.prepare(&query)?;

        let books = stmt
            .query_map(rusqlite::params_from_iter(params_vec.iter()), |row| {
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
                    language: row.get(18)?,
                    added_date: row.get(19)?,
                    modified_date: row.get(20)?,
                    last_opened: row.get(21)?,
                    notes: row.get(22)?,
                    online_metadata_fetched: row.get::<_, i64>(23).unwrap_or(0) != 0,
                    metadata_source: row.get(24).ok().flatten(),
                    metadata_last_sync: row.get(25).ok().flatten(),
                    anilist_id: row.get(26).ok().flatten(),
                    is_favorite: row.get::<_, i64>(27).unwrap_or(0) != 0,
                    reading_status: row.get(28)?,
                    domain: row.get(29).ok().flatten(),
                    is_wishlist: row.get::<_, i64>(30).unwrap_or(0) != 0,
                    in_trash: row.get::<_, i64>(31).unwrap_or(0) != 0,
                    deleted_at: row.get(32).ok().flatten(),
                    metadata_locked: None,
                    // ponytail: slice 2/3 will populate is_managed/origin/managed_relpath.
                    is_managed: false,
                    origin: None,
                    managed_relpath: None,
                    authors: Vec::new(),
                    tags: Vec::new(),
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        Ok(books)
    }

    // ==================== Helpers ====================

    fn shelf_from_row(row: &Row) -> rusqlite::Result<Shelf> {
        Ok(Shelf {
            id: row.get(0)?,
            name: row.get(1)?,
            description: row.get(2)?,
            parent_id: row.get(3)?,
            is_smart: row.get::<_, i64>(4)? == 1,
            smart_rules: row.get(5)?,
            icon: row.get(6)?,
            color: row.get(7)?,
            shelf_type: row.get(8)?,
            sort_order: row.get(9)?,
            created_at: row.get(10)?,
            updated_at: row.get(11)?,
            book_count: None,
            children: Vec::new(),
        })
    }

    fn shelf_from_row_with_count(row: &Row) -> rusqlite::Result<Shelf> {
        Ok(Shelf {
            id: row.get(0)?,
            name: row.get(1)?,
            description: row.get(2)?,
            parent_id: row.get(3)?,
            is_smart: row.get::<_, i64>(4)? == 1,
            smart_rules: row.get(5)?,
            icon: row.get(6)?,
            color: row.get(7)?,
            shelf_type: row.get(8)?,
            sort_order: row.get(9)?,
            created_at: row.get(10)?,
            updated_at: row.get(11)?,
            book_count: row.get(12).ok(),
            children: Vec::new(),
        })
    }

    fn get_smart_shelf_book_count(conn: &Connection, shelf_id: i64) -> Result<i64> {
        let smart_rules: Option<String> = conn.query_row(
            "SELECT smart_rules FROM shelves WHERE id = ?1 AND is_smart = 1",
            params![shelf_id],
            |row| row.get(0),
        )?;

        if let Some(rules) = smart_rules {
            let books = Self::get_books_by_smart_rules(conn, &rules)?;
            Ok(books.len() as i64)
        } else {
            Ok(0)
        }
    }

    fn get_book_count(conn: &Connection, shelf_id: i64) -> Result<i64> {
        let shelf = conn.query_row(
            "SELECT is_smart, smart_rules FROM shelves WHERE id = ?1",
            params![shelf_id],
            |row| Ok((row.get::<_, i64>(0)? == 1, row.get::<_, Option<String>>(1)?)),
        )?;

        if shelf.0 {
            if let Some(rules) = shelf.1 {
                let books = Self::get_books_by_smart_rules(conn, &rules)?;
                Ok(books.len() as i64)
            } else {
                Ok(0)
            }
        } else {
            let count: i64 = conn.query_row(
                "SELECT COUNT(*) FROM shelf_books WHERE shelf_id = ?1",
                params![shelf_id],
                |row| row.get(0),
            )?;
            Ok(count)
        }
    }

    pub fn get_book_shelf_ids(conn: &Connection, book_id: i64) -> Result<Vec<i64>> {
        let mut stmt = conn.prepare("SELECT shelf_id FROM shelf_books WHERE book_id = ?1")?;
        let rows = stmt.query_map(params![book_id], |row| row.get(0))?;
        
        let mut ids = Vec::new();
        for id_result in rows {
            ids.push(id_result?);
        }
        Ok(ids)
    }

    pub fn get_nested_shelves(conn: &Connection) -> Result<Vec<Shelf>> {
        use std::collections::{HashMap, HashSet};

        // Already ordered by sort_order ASC, name ASC.
        let all_shelves = Self::get_shelves(conn)?;
        let ordered_ids: Vec<i64> = all_shelves.iter().filter_map(|s| s.id).collect();
        let id_set: HashSet<i64> = ordered_ids.iter().copied().collect();

        let mut shelf_map: HashMap<i64, Shelf> = all_shelves
            .into_iter()
            .filter_map(|s| s.id.map(|id| (id, s)))
            .collect();

        let mut children_map: HashMap<i64, Vec<i64>> = HashMap::new();
        let mut root_ids: Vec<i64> = Vec::new();

        for &id in &ordered_ids {
            let parent_id = shelf_map.get(&id).and_then(|s| s.parent_id);
            match parent_id {
                Some(pid) if pid != id && id_set.contains(&pid) => {
                    children_map.entry(pid).or_default().push(id);
                }
                _ => root_ids.push(id),
            }
        }

        fn build_subtree(
            id: i64,
            shelf_map: &mut HashMap<i64, Shelf>,
            children_map: &HashMap<i64, Vec<i64>>,
            visiting: &mut HashSet<i64>,
        ) -> Option<Shelf> {
            if !visiting.insert(id) {
                return None;
            }
            let mut shelf = shelf_map.remove(&id)?;
            if let Some(child_ids) = children_map.get(&id) {
                for &cid in child_ids {
                    if let Some(child) = build_subtree(cid, shelf_map, children_map, visiting) {
                        shelf.children.push(child);
                    }
                }
            }
            visiting.remove(&id);
            Some(shelf)
        }

        let mut visiting = HashSet::new();
        let mut root_shelves = Vec::with_capacity(root_ids.len());
        for root_id in root_ids {
            if let Some(shelf) = build_subtree(root_id, &mut shelf_map, &children_map, &mut visiting)
            {
                root_shelves.push(shelf);
            }
        }

        // Break any remaining multi-node parent_id cycles safely so no shelf is lost.
        for id in ordered_ids {
            if shelf_map.contains_key(&id) {
                if let Some(shelf) = build_subtree(id, &mut shelf_map, &children_map, &mut visiting)
                {
                    root_shelves.push(shelf);
                }
            }
        }

        Ok(root_shelves)
    }

    pub fn get_shelves_by_type(
        conn: &Connection,
        shelf_type: &str,
    ) -> Result<Vec<Shelf>> {
        let mut stmt = conn.prepare(
            "SELECT c.id, c.name, c.description, c.parent_id, c.is_smart, c.smart_rules, c.icon, c.color,
                    c.shelf_type, c.sort_order, c.created_at, c.updated_at,
                    CASE 
                        WHEN c.is_smart = 0 THEN (
                            SELECT COUNT(*) FROM shelf_books WHERE shelf_id = c.id
                        )
                        ELSE NULL
                    END as book_count
             FROM shelves c
             WHERE c.shelf_type = ?1
             ORDER BY c.sort_order ASC, c.name ASC",
        )?;

        let mut shelves = stmt
            .query_map(params![shelf_type], |row| {
                Self::shelf_from_row_with_count(row)
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        for shelf in &mut shelves {
            if shelf.is_smart && shelf.book_count.is_none() {
                shelf.book_count = Some(Self::get_smart_shelf_book_count(
                    conn,
                    shelf.id.unwrap(),
                )?);
            }
        }

        Ok(shelves)
    }

    pub fn get_favorites_shelf(conn: &Connection) -> Result<Shelf> {
        let result = conn.query_row(
            "SELECT id, name, description, parent_id, is_smart, smart_rules, icon, color,
                    shelf_type, sort_order, created_at, updated_at
             FROM shelves
             WHERE shelf_type = 'favorites'
             LIMIT 1",
            [],
            |row| Self::shelf_from_row(row),
        );

        match result {
            Ok(mut shelf) => {
                shelf.book_count = Some(Self::get_book_count(conn, shelf.id.unwrap())?);
                Ok(shelf)
            }
            Err(_) => {
                let now = Utc::now().to_rfc3339();
                conn.execute(
                    "INSERT INTO shelves (name, description, is_smart, shelf_type, icon, sort_order, created_at, updated_at)
                     VALUES ('Favorites', 'Your favorite books', 0, 'favorites', '❤️', -1, ?1, ?2)",
                    params![now, now],
                )?;
                let id = conn.last_insert_rowid();
                Self::get_shelf(conn, id)
            }
        }
    }

    pub fn toggle_book_favorite(conn: &Connection, book_id: i64) -> Result<bool> {
        let current: bool = conn.query_row(
            "SELECT is_favorite FROM books WHERE id = ?1",
            params![book_id],
            |row| Ok(row.get::<_, i64>(0)? != 0),
        )?;

        let new_state = !current;
        conn.execute(
            "UPDATE books SET is_favorite = ?1 WHERE id = ?2",
            params![if new_state { 1 } else { 0 }, book_id],
        )?;

        let favorites = Self::get_favorites_shelf(conn)?;
        let fav_id = favorites.id.unwrap();
        if new_state {
            conn.execute(
                "INSERT OR IGNORE INTO shelf_books (shelf_id, book_id, added_at) VALUES (?1, ?2, ?3)",
                params![fav_id, book_id, Utc::now().to_rfc3339()],
            )?;
        } else {
            conn.execute(
                "DELETE FROM shelf_books WHERE shelf_id = ?1 AND book_id = ?2",
                params![fav_id, book_id],
            )?;
        }

        Ok(new_state)
    }

    pub fn get_favorite_book_ids(conn: &Connection) -> Result<Vec<i64>> {
        let mut stmt = conn.prepare("SELECT id FROM books WHERE is_favorite = 1")?;
        let ids = stmt
            .query_map([], |row| row.get(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(ids)
    }

    pub fn preview_smart_shelf(conn: &Connection, smart_rules: &str) -> Result<i64> {
        let books = Self::get_books_by_smart_rules(conn, smart_rules)?;
        Ok(books.len() as i64)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_escape_like_matches_only_literal_value() {
        // A value containing '%' or '_' must match only the literal string,
        // never act as a LIKE wildcard; a literal backslash must survive as
        // itself (not escape the following character).
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE t (v TEXT);
             INSERT INTO t VALUES ('50% off'), ('50X off'), ('a_b'), ('axb'), ('a\\b'), ('ab'), ('plain'), ('日本語');",
        )
        .unwrap();

        let check = |pattern: &str| {
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM t WHERE v LIKE ?1 ESCAPE '\\'",
                    params![pattern],
                    |row| row.get(0),
                )
                .unwrap();
            assert_eq!(count, 1, "pattern {pattern:?} must match exactly one row");
        };

        check(&format!("%{}%", escape_like("50% off")));
        check(&format!("%{}%", escape_like("a_b")));
        check(&format!("%{}%", escape_like("a\\b")));
        // Normal values (letters, spaces, CJK) keep their semantics.
        assert_eq!(escape_like("plain"), "plain");
        assert_eq!(escape_like("日本語"), "日本語");
        check(&format!("%{}%", escape_like("plain")));
        check(&format!("%{}%", escape_like("日本語")));
    }

    #[test]
    fn test_get_nested_shelves_is_order_independent_and_preserves_hierarchy() {
        let dir = tempfile::tempdir().unwrap();
        let db = crate::db::Database::new(dir.path().join("shelves.db")).unwrap();
        let conn = db.get_connection().unwrap();

        // Create child BEFORE parent or across arbitrary IDs to test order independence.
        for trial in 0..20 {
            let root = ShelfService::create_shelf(
                &conn,
                &format!("Root-{trial}"),
                None,
                None,
                false,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            let child = ShelfService::create_shelf(
                &conn,
                &format!("Child-{trial}"),
                None,
                root.id,
                false,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            let grandchild = ShelfService::create_shelf(
                &conn,
                &format!("Grandchild-{trial}"),
                None,
                child.id,
                false,
                None,
                None,
                None,
                None,
            )
            .unwrap();
            assert!(grandchild.id.is_some());
        }

        // Also test a parent whose ID is larger than its child's ID.
        let orphan_first = ShelfService::create_shelf(
            &conn,
            "EarlyChild",
            None,
            None,
            false,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let later_parent = ShelfService::create_shelf(
            &conn,
            "LaterParent",
            None,
            None,
            false,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        ShelfService::update_shelf(
            &conn,
            orphan_first.id.unwrap(),
            "EarlyChild",
            None,
            later_parent.id,
            None,
            None,
            None,
        )
        .unwrap();

        let nested = ShelfService::get_nested_shelves(&conn).unwrap();
        assert_eq!(
            nested.len(),
            21,
            "only the 20 Roots + LaterParent should be at top level"
        );
        let lp = nested.iter().find(|s| s.name == "LaterParent").unwrap();
        assert_eq!(lp.children.len(), 1);
        assert_eq!(lp.children[0].name, "EarlyChild");

        let r0 = nested.iter().find(|s| s.name == "Root-0").unwrap();
        assert_eq!(r0.children.len(), 1);
        assert_eq!(r0.children[0].name, "Child-0");
        assert_eq!(r0.children[0].children.len(), 1);
        assert_eq!(r0.children[0].children[0].name, "Grandchild-0");
    }
}

#[test]
fn smart_membership_changes_without_manual_assignment() {
    let temp = tempfile::tempdir().unwrap();
    let db = crate::db::Database::new(temp.path().join("library.db")).unwrap();
    let conn = db.get_connection().unwrap();
    let rules = r#"[{"field":"reading_status","operator":"equals","value":"reading","matchType":"all"}]"#;
    let shelf = ShelfService::create_shelf(&conn, "Reading 100%", None, None, true,
        Some(rules), None, None, Some("mixed")).unwrap();
    let matches = ShelfService::search_names(&conn, "READING 100%").unwrap();
    assert_eq!(matches[0].id, shelf.id);
    assert!(ShelfService::search_names(&conn, "_").unwrap().is_empty());
    conn.execute_batch("INSERT INTO books(uuid,title,file_path,file_format,reading_status)
        VALUES ('sample','Sample','sample.epub','epub','reading');").unwrap();
    assert_eq!(ShelfService::preview_smart_shelf(&conn, rules).unwrap(), 1);
    conn.execute("UPDATE books SET in_trash=1", []).unwrap();
    assert_eq!(ShelfService::preview_smart_shelf(&conn, rules).unwrap(), 0);
}
