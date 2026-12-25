//! Opt-in live checks. Uses an empty session directory, never imports or downloads books.
use super::*;
use crate::cloudflare::{client::CfClient, session::SessionStore};
use std::{sync::Arc, time::Duration};

#[tokio::test]
#[ignore = "contacts external catalogs; run explicitly with --ignored --nocapture"]
async fn live_catalogs() {
    let dir = tempfile::tempdir().unwrap();
    let store = SessionStore::new(dir.path()).unwrap();
    let cf = |site: &str| Arc::new(CfClient::new(site, store.clone()).unwrap());
    let tg = toongod::ToonGodSource::new().unwrap();
    tg.set_cf_client(cf("https://www.toongod.org")).await;
    let sources: Vec<Arc<dyn Source>> = vec![
        Arc::new(mangadex::MangaDexSource::new().unwrap()),
        Arc::new(mangafire::MangaFireSource::new()),
        Arc::new(manhwahub::ManhwahubSource::new().unwrap()),
        Arc::new(manhwaread::ManhwaReadSource::new().unwrap()),
        Arc::new(weebrook::WeebrookManhwaSource::new().unwrap()),
        Arc::new(toontop::ToonTopSource::new().unwrap()),
        Arc::new(tg),
        Arc::new(toonily::ToonilySource::new().unwrap()),
        Arc::new(royalroad::RoyalRoad::new(cf("https://www.royalroad.com")).unwrap()),
        Arc::new(scribblehub::ScribbleHub::new(cf("https://www.scribblehub.com")).unwrap()),
        Arc::new(libgen::LibgenSource::new().unwrap()),
        Arc::new(annas_archive::AnnasArchiveSource::new().unwrap()),
        Arc::new(nyaa::NyaaSource::new().unwrap()),
        Arc::new(torrent_csv::TorrentCsvSource::new().unwrap()),
    ];
    let checks = sources.into_iter().map(|s| async move {
        let meta = s.meta();
        let id = meta.id.as_str();
        let query = match id {
            "royalroad" | "scribblehub" => "dragon",
            "libgen" | "annas-archive" | "torrents-csv" => "The Time Machine",
            "mangadex" => "Yotsuba",
            "nyaa" | "mangafire" => "One Piece",
            _ => "love",
        };
        if matches!(id, "manhwaread" | "mangafire") {
            println!("LIVE {id}: requires the running app WebView");
            return;
        }
        let mut stage = "search";
        let mut outcome = String::new();
        let check = async {
            let hits = s.search(query, 1).await?;
            let Some(first) = hits.first() else {
                return Ok::<_, ShioriError>("no matches".to_string());
            };
            outcome = format!("{} results", hits.len());
            if meta.content_type == ContentType::Manga && id != "nyaa" {
                stage = "chapters";
                let mut chapters = s.get_chapters(&first.id).await?;
                if id == "mangadex" && chapters.is_empty() {
                    for other in hits.iter().skip(1).take(2) {
                        chapters = s.get_chapters(&other.id).await?;
                        if !chapters.is_empty() {
                            break;
                        }
                    }
                }
                outcome.push_str(&format!(", {} chapters", chapters.len()));
                if let Some(first) = chapters.first() {
                    stage = "page list";
                    let pages = s.get_pages(&first.id).await?;
                    outcome.push_str(&format!(", {} pages", pages.len()));
                }
            } else if matches!(id, "royalroad" | "scribblehub") {
                stage = "manifest";
                let manifest = s.get_serial_manifest(&first.id).await?;
                outcome.push_str(&format!(", {} chapters", manifest.chapters.len()));
            }
            Ok(outcome.clone())
        };
        match tokio::time::timeout(Duration::from_secs(45), check).await {
            Ok(Ok(summary)) => println!("LIVE {id}: {summary}"),
            Ok(Err(e)) => println!("LIVE {id} {outcome} {stage}: {e}"),
            Err(_) => println!("LIVE {id} {outcome} {stage}: timeout"),
        }
    });
    futures::future::join_all(checks).await;
}
