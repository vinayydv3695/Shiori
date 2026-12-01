use super::validate_direct_book;
use lopdf::dictionary;
use std::io::Write;

#[tokio::test]
async fn libgen_direct_book_rejects_empty_html_and_fake_epub() {
    for bytes in [
        b"".as_slice(),
        b"  <!doctype html><html>challenge</html>",
        b"PK\x03\x04not a ZIP",
        b"not a book",
    ] {
        let mut file = tempfile::NamedTempFile::new().unwrap();
        file.write_all(bytes).unwrap();
        assert!(validate_direct_book(file.path()).await.is_err());
    }
    let mut file = tempfile::NamedTempFile::new().unwrap();
    {
        let mut zip = zip::ZipWriter::new(file.as_file_mut());
        zip.start_file(
            "word/document.xml",
            zip::write::SimpleFileOptions::default(),
        )
        .unwrap();
        zip.write_all(b"not an epub").unwrap();
        zip.finish().unwrap();
    }
    assert!(validate_direct_book(file.path()).await.is_err());
}

#[tokio::test]
async fn libgen_direct_book_detects_pdf_and_epub_from_contents() {
    let mut pdf = tempfile::NamedTempFile::new().unwrap();
    let mut document = lopdf::Document::with_version("1.4");
    let pages = document.add_object(lopdf::dictionary! {
        "Type" => "Pages", "Kids" => Vec::<lopdf::Object>::new(), "Count" => 0,
    });
    let root = document.add_object(lopdf::dictionary! { "Type" => "Catalog", "Pages" => pages });
    document.trailer.set("Root", root);
    document.save_to(pdf.as_file_mut()).unwrap();
    assert_eq!(validate_direct_book(pdf.path()).await.unwrap(), "pdf");
    let mut epub = tempfile::NamedTempFile::new().unwrap();
    {
        let mut zip = zip::ZipWriter::new(epub.as_file_mut());
        let options = zip::write::SimpleFileOptions::default();
        for (name, contents) in [
            ("mimetype", "application/epub+zip"),
            (
                "META-INF/container.xml",
                r#"<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#,
            ),
            (
                "content.opf",
                r#"<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" version="2.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Fixture</dc:title><dc:identifier id="id">test</dc:identifier><dc:language>en</dc:language></metadata><manifest><item id="chapter" href="chapter.xhtml" media-type="application/xhtml+xml"/></manifest><spine><itemref idref="chapter"/></spine></package>"#,
            ),
            (
                "chapter.xhtml",
                "<html xmlns=\"http://www.w3.org/1999/xhtml\"><body>Fixture</body></html>",
            ),
        ] {
            zip.start_file(name, options).unwrap();
            zip.write_all(contents.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
    }
    assert_eq!(validate_direct_book(epub.path()).await.unwrap(), "epub");
}
