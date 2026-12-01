/// EPUB 3 ZIP assembler.
///
/// Consumes an `OebBook` and writes a standards-compliant `.epub` file.
/// Follows the EPUB 3.3 spec:
///   - `mimetype` entry: Stored (no compression), no extra fields, MUST be first.
///   - All other entries: Deflated.
///   - Package document (content.opf) at OEBPS/content.opf.
///   - EPUB 2 compatibility: toc.ncx included alongside nav.xhtml.
use std::io::{BufWriter, Seek, Write};
use std::path::Path;
use zip::write::FileOptions;
use zip::CompressionMethod;

use super::error::ConversionError;
use super::oeb::{escape_xml, ImageSource, OebBook};
use super::report::ConversionReport;

// ──────────────────────────────────────────────────────────────────────────
// PUBLIC API
// ──────────────────────────────────────────────────────────────────────────

/// Build options controlling deterministic output (IR-SPEC §5).
///
/// Same input + same options ⇒ byte-identical file.
#[derive(Debug, Clone, Default)]
pub struct BuildOptions {
    /// SHA-256 of the source file. Derives the stable `dc:identifier`.
    pub source_sha256: Option<[u8; 32]>,
    /// `dcterms:modified` value. Should be the source file's mtime (UTC,
    /// ISO-8601). Falls back to a fixed epoch when absent — never wall-clock.
    pub modified: Option<String>,
}

/// Build an EPUB 3 file from the given `OebBook` and write it to `output_path`,
/// recording report items into `report`.
///
/// The archive is written straight to disk through a `BufWriter` (no
/// in-memory `Vec<u8>` assembly) and page images are streamed from their
/// `ImageSource` one at a time, so a 1 GB CBZ conversion costs bounded RAM.
pub fn build_epub_with_report(
    book: &OebBook,
    output_path: &Path,
    opts: &BuildOptions,
    report: &mut ConversionReport,
) -> Result<(), ConversionError> {
    build_epub_with_chapter_files(
        book,
        output_path,
        opts,
        report,
        &std::collections::HashMap::new(),
    )
}

/// File values are XHTML body fragments; descriptors retain only chapter metadata.
pub fn build_epub_with_chapter_files(
    book: &OebBook,
    output_path: &Path,
    opts: &BuildOptions,
    report: &mut ConversionReport,
    chapter_files: &std::collections::HashMap<String, std::path::PathBuf>,
) -> Result<(), ConversionError> {
    let result = (|| {
        let mut file = std::fs::File::create(output_path)?;
        build_epub_to_file(book, &mut file, opts, report, chapter_files)
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(output_path);
    }
    result
}

/// Assemble into an already exclusively created, empty staging file.
/// The caller owns cleanup and publication; no output path is reopened.
pub fn build_epub_to_file<W: Write + Seek>(
    book: &OebBook,
    file: &mut W,
    opts: &BuildOptions,
    report: &mut ConversionReport,
    chapter_files: &std::collections::HashMap<String, std::path::PathBuf>,
) -> Result<(), ConversionError> {
    // Validate the TOC against the chapter set; dead entries are dropped
    // with a report item so the nav can never contain broken links
    // (IR-SPEC §3). Chapters may legitimately carry `#anchor` suffixes.
    let chapter_ids: std::collections::HashSet<&str> =
        book.chapters.iter().map(|c| c.id.as_str()).collect();
    let valid = |href: &str| -> bool {
        let file_part = href.split('#').next().unwrap_or(href);
        file_part.is_empty() || chapter_ids.contains(file_part)
    };
    fn prune(entries: &[super::oeb::TocEntry], valid: &dyn Fn(&str) -> bool, dropped: &mut usize) -> Vec<super::oeb::TocEntry> {
        entries
            .iter()
            .filter_map(|e| {
                if !valid(&e.href) {
                    *dropped += 1;
                    return None;
                }
                let mut kept = e.clone();
                kept.children = prune(&e.children, valid, dropped);
                Some(kept)
            })
            .collect()
    }
    let mut dropped = 0usize;
    let toc = prune(&book.toc, &valid, &mut dropped);
    if dropped > 0 {
        report.warn(
            "toc_dead_links_removed",
            format!("Removed {dropped} table-of-contents entries pointing at missing chapters."),
        );
    }

    (|| {
        let mut zip = zip::ZipWriter::new(BufWriter::new(file));
        assemble_epub_zip(book, &toc, opts, &mut zip, chapter_files)?;
        let mut inner = zip
            .finish()
            .map_err(|e| ConversionError::Other(e.to_string()))?;
        // Explicit flush: a silent drop-flush failure would leave a
        // truncated (unreadable) EPUB behind.
        inner
            .flush()
            .map_err(|e| ConversionError::Other(e.to_string()))?;
        Ok(())
    })()
}

/// Backward-compatible wrapper with deterministic defaults.
pub fn build_epub(book: &OebBook, output_path: &Path) -> Result<(), ConversionError> {
    build_epub_with_report(book, output_path, &BuildOptions::default(), &mut ConversionReport::new("", 0))
}

/// Stable, deterministic `urn:uuid:` from a source digest.
///
/// Derives v5-style UUID bits from the first 16 bytes of the SHA-256; the
/// same source file always produces the same identifier.
pub fn stable_book_uuid(source_sha256: &[u8; 32], fallback_seed: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    let mut hasher = Sha256::new();
    hasher.update(source_sha256);
    hasher.update(fallback_seed);
    let digest = hasher.finalize();
    let mut b = [0u8; 16];
    b.copy_from_slice(&digest[..16]);
    b[6] = (b[6] & 0x0F) | 0x50; // version 5
    b[8] = (b[8] & 0x3F) | 0x80; // RFC 4122 variant
    let h = b.iter().map(|x| format!("{:02x}", x)).collect::<Vec<_>>();
    format!(
        "{}-{}-{}-{}-{}",
        &h[0..4].concat(),
        &h[4..6].concat(),
        &h[6..8].concat(),
        &h[8..10].concat(),
        &h[10..16].concat()
    )
}

/// Fixed ZIP entry timestamp (1980-01-01) — deterministic archives.
fn pinned_zip_time() -> zip::DateTime {
    zip::DateTime::default()
}

// ──────────────────────────────────────────────────────────────────────────
// ZIP ASSEMBLY
// ──────────────────────────────────────────────────────────────────────────

fn assemble_epub_zip<W: Write + Seek>(
    book: &OebBook,
    toc: &[super::oeb::TocEntry],
    opts: &BuildOptions,
    zip: &mut zip::ZipWriter<W>,
    chapter_files: &std::collections::HashMap<String, std::path::PathBuf>,
) -> Result<(), ConversionError> {
    // Deterministic archives (IR-SPEC §5): every entry pinned to 1980-01-01.
    let pinned = pinned_zip_time();
    let stored: FileOptions<()> = FileOptions::default()
        .compression_method(CompressionMethod::Stored)
        .last_modified_time(pinned)
        .large_file(false);
    let deflated: FileOptions<()> = FileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .last_modified_time(pinned);

    // 1. mimetype — MUST be first, MUST be Stored
    zip.start_file("mimetype", stored)
        .map_err(|e| ConversionError::Other(e.to_string()))?;
    zip.write_all(b"application/epub+zip")
        .map_err(|e| ConversionError::Other(e.to_string()))?;

    // 2. META-INF/container.xml
    zip.start_file("META-INF/container.xml", deflated)
        .map_err(|e| ConversionError::Other(e.to_string()))?;
    zip.write_all(CONTAINER_XML.as_bytes())
        .map_err(|e| ConversionError::Other(e.to_string()))?;

    // 3. OEBPS/content.opf
    zip.start_file("OEBPS/content.opf", deflated)
        .map_err(|e| ConversionError::Other(e.to_string()))?;
    zip.write_all(build_content_opf(book, opts).as_bytes())
        .map_err(|e| ConversionError::Other(e.to_string()))?;

    // 4. OEBPS/toc.ncx (EPUB 2 compatibility)
    zip.start_file("OEBPS/toc.ncx", deflated)
        .map_err(|e| ConversionError::Other(e.to_string()))?;
    zip.write_all(build_toc_ncx(book, toc, opts).as_bytes())
        .map_err(|e| ConversionError::Other(e.to_string()))?;

    // 5. OEBPS/nav.xhtml (EPUB 3 navigation document)
    zip.start_file("OEBPS/nav.xhtml", deflated)
        .map_err(|e| ConversionError::Other(e.to_string()))?;
    zip.write_all(build_nav_xhtml(book, toc).as_bytes())
        .map_err(|e| ConversionError::Other(e.to_string()))?;

    // 6. OEBPS/Styles/stylesheet.css
    let stylesheet = book
        .custom_stylesheet
        .as_deref()
        .unwrap_or(DEFAULT_STYLESHEET);
    zip.start_file("OEBPS/Styles/stylesheet.css", deflated)
        .map_err(|e| ConversionError::Other(e.to_string()))?;
    zip.write_all(stylesheet.as_bytes())
        .map_err(|e| ConversionError::Other(e.to_string()))?;

    // 7. Cover XHTML page (if cover image present)
    if let Some(ref cover) = book.cover_image {
        zip.start_file("OEBPS/Text/cover.xhtml", deflated)
            .map_err(|e| ConversionError::Other(e.to_string()))?;
        zip.write_all(build_cover_xhtml(book, &cover.filename).as_bytes())
            .map_err(|e| ConversionError::Other(e.to_string()))?;
    }

    // 8. Chapter XHTML files
    for chapter in &book.chapters {
        let filename = format!("OEBPS/Text/{}.xhtml", chapter.id);
        zip.start_file(&filename, deflated)
            .map_err(|e| ConversionError::Other(e.to_string()))?;
        let title = chapter.title.as_deref().unwrap_or(&book.title);
        let body = chapter_files
            .get(&chapter.id)
            .map(std::fs::read_to_string)
            .transpose()?;
        let xhtml = build_chapter_xhtml(
            &book.language,
            title,
            body.as_deref().unwrap_or(&chapter.html),
        );
        zip.write_all(xhtml.as_bytes())
            .map_err(|e| ConversionError::Other(e.to_string()))?;
    }

    // 9. Cover image
    if let Some(ref cover) = book.cover_image {
        write_image(zip, cover)?;
    }

    // 10. Inline images
    for img in &book.images {
        write_image(zip, img)?;
    }

    Ok(())
}

/// Stream one image into the EPUB zip from its `ImageSource`, without ever
/// holding more than one page in memory.
fn write_image<W: Write + Seek>(
    zip: &mut zip::ZipWriter<W>,
    img: &super::oeb::OebImage,
) -> Result<(), ConversionError> {
    let deflated: FileOptions<()> = FileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .last_modified_time(pinned_zip_time());
    zip.start_file(&format!("OEBPS/Images/{}", img.filename), deflated)
        .map_err(|e| ConversionError::Other(e.to_string()))?;
    match &img.source {
        ImageSource::Bytes(data) => zip
            .write_all(data)
            .map_err(|e| ConversionError::Other(e.to_string())),
        ImageSource::Path(p) => {
            let mut f = std::fs::File::open(p)?;
            std::io::copy(&mut f, zip)
                .map_err(|e| ConversionError::Other(e.to_string()))?;
            Ok(())
        }
        ImageSource::ZipEntry { archive, entry } => {
            let f = std::fs::File::open(archive)?;
            let mut src = zip::ZipArchive::new(f).map_err(|e| ConversionError::ParseError {
                format: "CBZ".to_string(),
                detail: format!("Cannot reopen '{}': {}", archive.display(), e),
            })?;
            let mut entry_f = src.by_name(entry).map_err(|e| ConversionError::ParseError {
                format: "CBZ".to_string(),
                detail: format!("Cannot read '{}': {}", entry, e),
            })?;
            std::io::copy(&mut entry_f, zip)
                .map_err(|e| ConversionError::Other(e.to_string()))?;
            Ok(())
        }
    }
}

// ──────────────────────────────────────────────────────────────────────────
// OPF (Package Document)
// ──────────────────────────────────────────────────────────────────────────

fn build_content_opf(book: &OebBook, opts: &BuildOptions) -> String {
    // Deterministic identifier (IR-SPEC §5): derived from the source digest
    // (or a content seed) — same input always yields the same uuid.
    let seed: Vec<u8> = book
        .chapters
        .iter()
        .flat_map(|c| c.id.as_bytes())
        .chain(book.title.as_bytes())
        .copied()
        .collect();
    let uid = match opts.source_sha256 {
        Some(h) => stable_book_uuid(&h, &seed),
        None => {
            use sha2::{Digest, Sha256};
            let mut h = Sha256::new();
            h.update(&seed);
            let digest = h.finalize();
            stable_book_uuid(&digest.into(), b"seed")
        }
    };
    // Deterministic `dcterms:modified` (source mtime, never wall-clock).
    let modified = opts
        .modified
        .clone()
        .unwrap_or_else(|| "1980-01-01T00:00:00Z".to_string());

    // ── Metadata section ──
    let mut meta_lines: Vec<String> = vec![
        format!("    <dc:identifier id=\"uid\">urn:uuid:{uid}</dc:identifier>"),
        format!("    <dc:title>{}</dc:title>", escape_xml(&book.title)),
        format!(
            "    <dc:language>{}</dc:language>",
            escape_xml(&book.language)
        ),
        format!("    <meta property=\"dcterms:modified\">{modified}</meta>"),
    ];

    for author in &book.authors {
        meta_lines.push(format!(
            "    <dc:creator>{}</dc:creator>",
            escape_xml(author)
        ));
    }
    if let Some(ref p) = book.publisher {
        meta_lines.push(format!(
            "    <dc:publisher>{}</dc:publisher>",
            escape_xml(p)
        ));
    }
    if let Some(ref d) = book.description {
        meta_lines.push(format!(
            "    <dc:description>{}</dc:description>",
            escape_xml(d)
        ));
    }
    if let Some(ref i) = book.isbn {
        meta_lines.push(format!(
            "    <dc:identifier id=\"isbn\">{}</dc:identifier>",
            escape_xml(i)
        ));
    }
    if let Some(ref date) = book.published_date {
        meta_lines.push(format!("    <dc:date>{}</dc:date>", escape_xml(date)));
    }
    if book.cover_image.is_some() {
        meta_lines.push("    <meta name=\"cover\" content=\"cover-image\"/>".to_string());
    }

    // ── Manifest section ──
    let mut manifest_items: Vec<String> = vec![
        "    <item id=\"ncx\" href=\"toc.ncx\" media-type=\"application/x-dtbncx+xml\"/>".to_string(),
        "    <item id=\"nav\" href=\"nav.xhtml\" media-type=\"application/xhtml+xml\" properties=\"nav\"/>".to_string(),
        "    <item id=\"stylesheet\" href=\"Styles/stylesheet.css\" media-type=\"text/css\"/>".to_string(),
    ];

    // Cover page & image
    if let Some(ref cover) = book.cover_image {
        manifest_items.push(
            "    <item id=\"cover-page\" href=\"Text/cover.xhtml\" media-type=\"application/xhtml+xml\"/>".to_string()
        );
        manifest_items.push(format!(
            "    <item id=\"cover-image\" href=\"Images/{}\" media-type=\"{}\" properties=\"cover-image\"/>",
            cover.filename, cover.mime_type
        ));
    }

    // Chapters
    for chapter in &book.chapters {
        manifest_items.push(format!(
            "    <item id=\"{id}\" href=\"Text/{id}.xhtml\" media-type=\"application/xhtml+xml\"/>",
            id = chapter.id
        ));
    }

    // Inline images
    for img in &book.images {
        manifest_items.push(format!(
            "    <item id=\"{}\" href=\"Images/{}\" media-type=\"{}\"/>",
            img.id, img.filename, img.mime_type
        ));
    }

    // ── Spine ──
    let mut spine_items: Vec<String> = Vec::new();
    if book.cover_image.is_some() {
        spine_items.push("    <itemref idref=\"cover-page\"/>".to_string());
    }
    for chapter in &book.chapters {
        spine_items.push(format!("    <itemref idref=\"{}\"/>", chapter.id));
    }

    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="uid">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
{meta}
  </metadata>
  <manifest>
{manifest}
  </manifest>
  <spine toc="ncx">
{spine}
  </spine>
</package>"#,
        meta = meta_lines.join("\n"),
        manifest = manifest_items.join("\n"),
        spine = spine_items.join("\n"),
    )
}

// ──────────────────────────────────────────────────────────────────────────
// NCX (EPUB 2 Table of Contents)
// ──────────────────────────────────────────────────────────────────────────

fn build_toc_ncx(book: &OebBook, toc: &[super::oeb::TocEntry], opts: &BuildOptions) -> String {
    // Same deterministic id as the OPF (EPUB 2 mirror).
    let seed: Vec<u8> = book
        .chapters
        .iter()
        .flat_map(|c| c.id.as_bytes())
        .chain(book.title.as_bytes())
        .copied()
        .collect();
    let uid = match opts.source_sha256 {
        Some(h) => stable_book_uuid(&h, &seed),
        None => {
            use sha2::{Digest, Sha256};
            let mut h = Sha256::new();
            h.update(&seed);
            let digest = h.finalize();
            stable_book_uuid(&digest.into(), b"seed")
        }
    };

    // Helper to recursively build NCX navPoints
    fn build_nav_points(entries: &[super::oeb::TocEntry], play_order: &mut usize) -> String {
        let mut result = String::new();
        for entry in entries {
            *play_order += 1;
            let id = format!("navpoint-{}", play_order);
            let mut point = format!(
                "    <navPoint id=\"{id}\" playOrder=\"{order}\">\n      <navLabel><text>{title}</text></navLabel>\n      <content src=\"Text/{href}\"/>",
                id = id,
                order = play_order,
                title = escape_xml(&entry.title),
                href = escape_xml(&entry.href),
            );
            if !entry.children.is_empty() {
                point.push('\n');
                point.push_str(&build_nav_points(&entry.children, play_order));
            }
            point.push_str("\n    </navPoint>\n");
            result.push_str(&point);
        }
        result
    }

    let points = if !toc.is_empty() {
        let mut order = 0;
        build_nav_points(toc, &mut order)
    } else {
        // Fallback to flat chapter list
        book.chapters.iter().enumerate().map(|(i, ch)| {
            let title = ch.title.as_deref().unwrap_or(&book.title);
            format!(
                "    <navPoint id=\"navpoint-{n}\" playOrder=\"{n}\">\n      <navLabel><text>{title}</text></navLabel>\n      <content src=\"Text/{id}.xhtml\"/>\n    </navPoint>\n",
                n = i + 1,
                title = escape_xml(title),
                id = ch.id,
            )
        }).collect::<String>()
    };

    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
  <head>
    <meta name="dtb:uid" content="urn:uuid:{uid}"/>
    <meta name="dtb:depth" content="1"/>
    <meta name="dtb:totalPageCount" content="0"/>
    <meta name="dtb:maxPageNumber" content="0"/>
  </head>
  <docTitle><text>{title}</text></docTitle>
  <navMap>
{points}  </navMap>
</ncx>"#,
        uid = uid,
        title = escape_xml(&book.title),
        points = points,
    )
}

// ──────────────────────────────────────────────────────────────────────────
// NAV (EPUB 3 Navigation Document)
// ──────────────────────────────────────────────────────────────────────────

fn build_nav_xhtml(book: &OebBook, toc: &[super::oeb::TocEntry]) -> String {
    // Helper to recursively build HTML lists
    fn build_nav_list(entries: &[super::oeb::TocEntry]) -> String {
        let mut result = String::new();
        for entry in entries {
            result.push_str(&format!(
                "        <li><a href=\"Text/{}\">{}</a>",
                escape_xml(&entry.href),
                escape_xml(&entry.title)
            ));
            if !entry.children.is_empty() {
                result.push_str("\n          <ol>\n");
                result.push_str(&build_nav_list(&entry.children));
                result.push_str("          </ol>\n        ");
            }
            result.push_str("</li>\n");
        }
        result
    }

    let items = if !toc.is_empty() {
        build_nav_list(toc)
    } else {
        // Fallback to flat chapter list
        book.chapters
            .iter()
            .map(|ch| {
                let title = ch.title.as_deref().unwrap_or(&book.title);
                format!(
                    "        <li><a href=\"Text/{id}.xhtml\">{title}</a></li>\n",
                    id = ch.id,
                    title = escape_xml(title),
                )
            })
            .collect::<String>()
    };

    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" lang="{lang}">
<head><title>Table of Contents</title></head>
<body>
  <nav epub:type="toc" id="toc">
    <h1>Contents</h1>
    <ol>
{items}
    </ol>
  </nav>
</body>
</html>"#,
        lang = escape_xml(&book.language),
        items = items,
    )
}

// ──────────────────────────────────────────────────────────────────────────
// COVER PAGE
// ──────────────────────────────────────────────────────────────────────────

fn build_cover_xhtml(book: &OebBook, cover_filename: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xml:lang="{lang}">
<head>
  <title>{title}</title>
  <link rel="stylesheet" type="text/css" href="../Styles/stylesheet.css"/>
  <style type="text/css">
    body {{ margin: 0; padding: 0; }}
    div.cover {{ text-align: center; }}
    img.cover {{ max-width: 100%; max-height: 100vh; display: block; margin: 0 auto; }}
  </style>
</head>
<body>
  <div class="cover">
    <img class="cover" src="../Images/{filename}" alt="Cover"/>
  </div>
</body>
</html>"#,
        lang = escape_xml(&book.language),
        title = escape_xml(&book.title),
        filename = cover_filename,
    )
}

// ──────────────────────────────────────────────────────────────────────────
// CHAPTER XHTML TEMPLATE
// ──────────────────────────────────────────────────────────────────────────

fn build_chapter_xhtml(lang: &str, title: &str, body_html: &str) -> String {
    format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="{lang}">
<head>
  <meta charset="UTF-8"/>
  <title>{title}</title>
  <link rel="stylesheet" type="text/css" href="../Styles/stylesheet.css"/>
</head>
<body>
{body}
</body>
</html>"#,
        lang = escape_xml(lang),
        title = escape_xml(title),
        body = body_html,
    )
}

// ──────────────────────────────────────────────────────────────────────────
// STATIC CONTENT
// ──────────────────────────────────────────────────────────────────────────

const CONTAINER_XML: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles>
    <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
  </rootfiles>
</container>"#;

const DEFAULT_STYLESHEET: &str = r#"body {
  font-family: Georgia, serif;
  line-height: 1.6;
  margin: 5%;
  color: #1a1a1a;
}
h1, h2, h3, h4, h5, h6 {
  font-weight: bold;
  margin-top: 2em;
  margin-bottom: 0.5em;
  text-align: left;
  font-size: 1.25em;
  line-height: 1.3;
}
p {
  text-indent: 1.5em;
  margin: 0;
}
p:first-child, h1 + p, h2 + p, h3 + p {
  text-indent: 0;
}
blockquote {
  margin: 1em 2em;
  font-style: italic;
}
img {
  max-width: 100%;
  height: auto;
  display: block;
  margin: 1em auto;
}
pre, code {
  font-family: monospace;
  font-size: 0.9em;
}
.epigraph { margin: 1em 2em; font-style: italic; }
.poem { margin: 1em 2em; }
.scene-break { text-align: center; margin: 1.5em 0; }
/* Comic mode */
body.comic { margin: 0; padding: 0; background: #000; }
.comic-page { text-align: center; page-break-after: always; margin: 0; }
.comic-page img { max-width: 100%; max-height: 100vh; display: block; margin: 0 auto; }
"#;

const COMIC_STYLESHEET: &str = r#"body {
  margin: 0;
  padding: 0;
  background: #000;
}
.comic-page {
  text-align: center;
  page-break-after: always;
  margin: 0;
  padding: 0;
}
.comic-page img {
  max-width: 100%;
  max-height: 100vh;
  display: block;
  margin: 0 auto;
}
"#;

pub fn comic_stylesheet() -> &'static str {
    COMIC_STYLESHEET
}
