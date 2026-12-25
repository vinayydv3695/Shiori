//! Native catalog fallback for devices where Gutendex is unavailable.
use scraper::{Html, Selector};
use serde_json::{json, Value};

fn parse_catalog(body: &str, page: u32) -> Result<Value, String> {
    let html = Html::parse_document(body);
    let links = Selector::parse("li.booklink a.link").unwrap();
    let title = Selector::parse(".title").unwrap();
    let author = Selector::parse(".subtitle").unwrap();
    let mut books = Vec::new();
    for link in html.select(&links) {
        let Some(id) = link
            .value()
            .attr("href")
            .and_then(|url| url.strip_prefix("/ebooks/"))
            .and_then(|n| n.parse::<u64>().ok())
        else {
            continue;
        };
        let Some(name) = link.select(&title).next() else {
            continue;
        };
        let authors:Vec<_>=link.select(&author).map(|a|json!({"name":a.text().collect::<String>().trim(),"birth_year":null,"death_year":null})).collect();
        books.push(json!({
            "id":id,"title":name.text().collect::<String>().trim(),"authors":authors,
            "formats":{"application/epub+zip":format!("https://www.gutenberg.org/cache/epub/{id}/pg{id}-images.epub"),
                       "image/jpeg":format!("https://www.gutenberg.org/cache/epub/{id}/pg{id}.cover.medium.jpg")},
            "languages":[], "subjects":[], "bookshelves":[], "translators":[], "media_type":"Text"
        }));
    }
    if books.is_empty() && !body.contains("No records found") && !body.contains("No results found")
    {
        return Err("Gutenberg catalog did not return a book list.".into());
    }
    let next = html
        .select(&Selector::parse("link[rel=next]").unwrap())
        .next()
        .and_then(|l| l.value().attr("href"));
    Ok(
        json!({"count":books.len(),"results":books,"next":next,"previous":(page>1).then_some("previous")}),
    )
}

#[tauri::command]
pub async fn search_gutenberg_catalog(query: String, page: u32) -> Result<Value, String> {
    let mut url = reqwest::Url::parse("https://www.gutenberg.org/ebooks/search/").unwrap();
    if query.trim().is_empty() {
        url.query_pairs_mut().append_pair("sort_order", "downloads");
    } else {
        url.query_pairs_mut().append_pair("query", query.trim());
    }
    if page > 1 {
        url.query_pairs_mut()
            .append_pair("start_index", &(25 * (page as u64 - 1) + 1).to_string());
    }
    let unavailable = "Gutenberg is unavailable. Check your connection and retry.";
    let body = tokio::time::timeout(std::time::Duration::from_secs(9), async {
        let response = crate::guarded_get(&reqwest::Client::new(), url.as_str())
            .await
            .map_err(|_| unavailable)?;
        response
            .error_for_status()
            .map_err(|_| unavailable)?
            .text()
            .await
            .map_err(|_| unavailable)
    })
    .await
    .map_err(|_| unavailable)??;
    parse_catalog(&body, page)
}

#[test]
fn catalog_only_uses_numeric_book_links() {
    let html = r#"<link rel="next" href="?start_index=26"><li class="booklink"><a class="link" href="/ebooks/35"><span class="title">The Time Machine</span><span class="subtitle">H. G. Wells</span></a><a class="link" href="/ebooks/../../1"><span class="title">No</span></a></li>"#;
    let data = parse_catalog(html, 1).unwrap();
    assert_eq!(data["count"], 1);
    assert_eq!(
        data["results"][0]["formats"]["application/epub+zip"],
        "https://www.gutenberg.org/cache/epub/35/pg35-images.epub"
    );
    assert_eq!(data["results"][0]["authors"][0]["name"], "H. G. Wells");
    assert!(data["next"].is_string());
    assert!(parse_catalog("<html>Service unavailable</html>", 1).is_err());
}

#[tokio::test]
#[ignore = "live catalog request"]
async fn live_gutenberg() {
    let result = search_gutenberg_catalog("the time machine".into(), 1)
        .await
        .unwrap();
    assert!(result["results"]
        .as_array()
        .unwrap()
        .iter()
        .any(|b| b["id"] == 35));
}
