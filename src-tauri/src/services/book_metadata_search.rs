use super::*;
use crate::services::manga_metadata_service::{MangaMetadata, MangaMetadataService};
use std::collections::HashSet;

fn providers(input: Option<Vec<String>>) -> Result<HashSet<String>> {
    let input =
        input.unwrap_or_else(|| vec!["openlibrary".into(), "anilist".into(), "wikipedia".into()]);
    let mut selected = HashSet::new();
    for provider in input {
        let provider = provider.trim().to_ascii_lowercase();
        if !matches!(provider.as_str(), "openlibrary" | "anilist" | "wikipedia") {
            return Err(ShioriError::Other(format!(
                "Unknown metadata provider: {provider}"
            )));
        }
        selected.insert(provider);
    }
    if selected.is_empty() {
        return Err(ShioriError::Other(
            "Select at least one metadata provider".into(),
        ));
    }
    Ok(selected)
}

impl BookMetadataService {
    async fn search_anilist_books(&self, title: &str) -> Result<Vec<BookMetadata>> {
        let service = MangaMetadataService::new()?;
        Ok(service
            .search_books(title)
            .await?
            .into_iter()
            .map(anilist_book)
            .collect())
    }

    async fn search_wikipedia(
        &self,
        title: &str,
        author: Option<&str>,
    ) -> Result<Vec<BookMetadata>> {
        let mut url = reqwest::Url::parse("https://en.wikipedia.org/w/api.php")
            .map_err(|error| ShioriError::Other(error.to_string()))?;
        let query = match author.filter(|value| !value.trim().is_empty()) {
            Some(author) => format!("{title} {author}"),
            None => title.to_owned(),
        };
        url.query_pairs_mut().extend_pairs([
            ("action", "query"),
            ("generator", "search"),
            ("gsrsearch", query.as_str()),
            ("gsrnamespace", "0"),
            ("gsrlimit", "5"),
            ("prop", "extracts|pageimages|info|pageprops"),
            ("exintro", "1"),
            ("explaintext", "1"),
            ("piprop", "thumbnail"),
            ("pithumbsize", "600"),
            ("inprop", "url"),
            ("format", "json"),
            ("formatversion", "2"),
        ]);
        let agent = format!(
            "Shiori/{} (https://github.com/vinayydv3695/Shiori; metadata)",
            env!("CARGO_PKG_VERSION")
        );
        let response = crate::guarded_get_with(&self.client, url.as_str(), |request| {
            request.header(reqwest::header::USER_AGENT, &agent)
        })
        .await?
        .error_for_status()
        .map_err(|error| ShioriError::Other(format!("Wikipedia request failed: {error}")))?;
        wikipedia_books(Self::bounded_json(response, 8 * 1024 * 1024, "Wikipedia metadata").await?)
    }

    pub async fn search_selected(
        &self,
        title: &str,
        author: Option<&str>,
        input: Option<Vec<String>>,
    ) -> Result<Vec<BookMetadata>> {
        let selected = providers(input)?;
        let (openlibrary, anilist, wikipedia) = tokio::join!(
            async {
                if selected.contains("openlibrary") {
                    self.search_book(title, author).await
                } else {
                    Ok(Vec::new())
                }
            },
            async {
                if selected.contains("anilist") {
                    self.search_anilist_books(title).await
                } else {
                    Ok(Vec::new())
                }
            },
            async {
                if selected.contains("wikipedia") {
                    self.search_wikipedia(title, author).await
                } else {
                    Ok(Vec::new())
                }
            },
        );
        merge_provider_results(
            &selected,
            [
                ("openlibrary", openlibrary),
                ("anilist", anilist),
                ("wikipedia", wikipedia),
            ],
        )
    }
}

fn merge_provider_results(
    selected: &HashSet<String>,
    responses: [(&str, Result<Vec<BookMetadata>>); 3],
) -> Result<Vec<BookMetadata>> {
    let mut results = Vec::new();
    let mut failures = Vec::new();
    let mut succeeded = false;
    for (provider, response) in responses {
        if !selected.contains(provider) {
            continue;
        }
        match response {
            Ok(mut books) => {
                succeeded = true;
                results.append(&mut books);
            }
            Err(error) => failures.push(format!("{provider}: {error}")),
        }
    }
    if !succeeded {
        return Err(ShioriError::Other(failures.join("; ")));
    }
    let mut seen = HashSet::new();
    results.retain(|book| seen.insert((book.source.clone(), book.open_library_id.clone())));
    Ok(results)
}

fn anilist_book(metadata: MangaMetadata) -> BookMetadata {
    let id = metadata.anilist_id;
    let title = metadata
        .title_english
        .clone()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(|| metadata.title_romaji.clone());
    let description = metadata.description.map(|html| {
        scraper::Html::parse_fragment(&html)
            .root_element()
            .text()
            .collect::<Vec<_>>()
            .join(" ")
            .trim()
            .to_owned()
    });
    let cover = (!metadata.cover_url_large.trim().is_empty()).then_some(metadata.cover_url_large);
    let large_cover = (!metadata.cover_url_extra_large.trim().is_empty())
        .then_some(metadata.cover_url_extra_large)
        .or_else(|| cover.clone());
    BookMetadata {
        open_library_id: format!("anilist:{id}"),
        source: "anilist".into(),
        source_url: Some(format!("https://anilist.co/manga/{id}")),
        title,
        subtitle: None,
        authors: metadata
            .authors
            .into_iter()
            .map(|name| AuthorInfo { name, key: None })
            .collect(),
        cover_url_small: cover.clone(),
        cover_url_medium: cover,
        cover_url_large: large_cover,
        description,
        publish_date: metadata.start_year.map(|year| year.to_string()),
        publishers: Vec::new(),
        subjects: metadata.genres,
        isbn_10: Vec::new(),
        isbn_13: Vec::new(),
        number_of_pages: None,
        languages: Vec::new(),
    }
}

fn wikipedia_books(value: serde_json::Value) -> Result<Vec<BookMetadata>> {
    if let Some(error) = value.get("error") {
        return Err(ShioriError::Other(format!(
            "Wikipedia: {}",
            error
                .get("info")
                .and_then(|v| v.as_str())
                .unwrap_or("API error")
        )));
    }
    let Some(pages) = value.pointer("/query/pages").and_then(|v| v.as_array()) else {
        return Ok(Vec::new());
    };
    Ok(pages
        .iter()
        .filter_map(|page| {
            let id = page.get("pageid")?.as_i64().filter(|id| *id > 0)?;
            let title = page.get("title")?.as_str()?.trim();
            if title.is_empty()
                || page
                    .get("missing")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
            {
                return None;
            }
            let article = page
                .get("fullurl")
                .and_then(|v| v.as_str())
                .and_then(|url| reqwest::Url::parse(url).ok())
                .filter(|url| {
                    url.scheme() == "https"
                        && url.host_str() == Some("en.wikipedia.org")
                        && url.username().is_empty()
                        && url.password().is_none()
                })
                .map(|url| url.to_string())
                .unwrap_or_else(|| format!("https://en.wikipedia.org/?curid={id}"));
            let cover = page
                .pointer("/thumbnail/source")
                .and_then(|v| v.as_str())
                .and_then(|url| reqwest::Url::parse(url).ok())
                .filter(|url| {
                    url.scheme() == "https"
                        && url.host_str() == Some("upload.wikimedia.org")
                        && url.username().is_empty()
                        && url.password().is_none()
                })
                .map(|url| url.to_string());
            Some(BookMetadata {
                open_library_id: format!("wikipedia:{id}"),
                source: "wikipedia".into(),
                source_url: Some(article),
                title: title.to_owned(),
                subtitle: None,
                description: page
                    .get("extract")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_owned),
                cover_url_small: cover.clone(),
                cover_url_medium: cover.clone(),
                cover_url_large: cover,
                authors: Vec::new(),
                publishers: Vec::new(),
                publish_date: None,
                subjects: Vec::new(),
                isbn_10: Vec::new(),
                isbn_13: Vec::new(),
                number_of_pages: None,
                languages: Vec::new(),
            })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn provider_selection_is_explicit_and_validated() {
        assert_eq!(providers(None).unwrap().len(), 3);
        assert_eq!(
            providers(Some(vec![" Wikipedia ".into(), "wikipedia".into()])).unwrap(),
            HashSet::from(["wikipedia".to_string()])
        );
        assert!(providers(Some(Vec::new())).is_err());
        assert!(providers(Some(vec!["unknown".into()])).is_err());
    }

    #[test]
    fn partial_provider_failure_keeps_other_results_and_deduplicates_by_identity() {
        let books =
            wikipedia_books(json!({"query":{"pages":[{"pageid":42,"title":"A novel"}]}})).unwrap();
        let mut duplicate = books.clone();
        duplicate.extend(books);
        let results = merge_provider_results(
            &providers(None).unwrap(),
            [
                ("openlibrary", Err(ShioriError::Other("offline".into()))),
                ("anilist", Ok(Vec::new())),
                ("wikipedia", Ok(duplicate)),
            ],
        )
        .unwrap();
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].source, "wikipedia");
    }

    #[test]
    fn explicit_provider_failure_is_not_an_empty_success() {
        let selected = providers(Some(vec!["wikipedia".into()])).unwrap();
        assert!(merge_provider_results(
            &selected,
            [
                ("openlibrary", Ok(Vec::new())),
                ("anilist", Ok(Vec::new())),
                ("wikipedia", Err(ShioriError::Other("rate limited".into()))),
            ]
        )
        .is_err());
    }

    #[test]
    fn wikipedia_maps_only_verified_fields_and_safe_links() {
        let books = wikipedia_books(json!({"query":{"pages":[{
            "pageid":42,"title":"日本語の小説","extract":"A book & its history.",
            "fullurl":"javascript:alert(1)","thumbnail":{"source":"https://upload.wikimedia.org/book.jpg"}
        }]}})).unwrap();
        let book = &books[0];
        assert_eq!(book.source, "wikipedia");
        assert_eq!(book.open_library_id, "wikipedia:42");
        assert_eq!(book.title, "日本語の小説");
        assert_eq!(
            book.source_url.as_deref(),
            Some("https://en.wikipedia.org/?curid=42")
        );
        assert!(book.cover_url_large.is_some());
        assert!(book.authors.is_empty() && book.publishers.is_empty() && book.isbn_13.is_empty());
        assert!(wikipedia_books(json!({"batchcomplete":true}))
            .unwrap()
            .is_empty());
        assert!(wikipedia_books(json!({"error":{"info":"rate limited"}})).is_err());
    }

    #[test]
    fn anilist_novel_maps_to_book_without_invented_isbn() {
        let novel: MangaMetadata = serde_json::from_value(json!({
            "anilist_id":7,"title_romaji":"Example novel","genres":["Fantasy"],"start_year":2020,
            "cover_url_large":"https://example.com/cover.jpg","cover_url_extra_large":"",
            "authors":["Example Author"],"status":"FINISHED"
        }))
        .unwrap();
        let book = anilist_book(novel);
        assert_eq!(book.source, "anilist");
        assert_eq!(book.open_library_id, "anilist:7");
        assert_eq!(book.publish_date.as_deref(), Some("2020"));
        assert!(book.isbn_10.is_empty() && book.isbn_13.is_empty());
    }
}
