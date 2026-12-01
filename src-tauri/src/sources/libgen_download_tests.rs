use super::*;
use std::time::Duration;

#[test]
fn libgen_verified_session_headers_are_paired_and_host_scoped() {
    use crate::cloudflare::session::{CfSession, StoredCookie};
    let source = LibgenSource::new().unwrap();
    let url = reqwest::Url::parse("https://libgen.li/ads.php").unwrap();
    assert_eq!(
        source.request_headers(&url, Some("manual=value")),
        (USER_AGENT.into(), Some("manual=value".into()))
    );
    let directory = tempfile::tempdir().unwrap();
    let store = SessionStore::new(directory.path()).unwrap();
    source.set_session_store(store.clone());
    let mut session = CfSession::new(
        "libgen.li",
        vec![StoredCookie {
            name: "cf_clearance".into(),
            value: "verified".into(),
            domain: "libgen.li".into(),
            path: "/".into(),
            expires: 0,
            http_only: true,
            secure: true,
            same_site: None,
        }],
        "verified-browser-agent",
    );
    store.save(session.clone()).unwrap();
    assert_eq!(
        source.request_headers(&url, Some("manual=value")),
        (
            "verified-browser-agent".into(),
            Some("cf_clearance=verified".into())
        )
    );
    for foreign in [
        "https://library.lol/main/test",
        "https://download.library.lol/book.epub",
        "http://libgen.li/get.php",
    ] {
        assert_eq!(
            source.request_headers(&reqwest::Url::parse(foreign).unwrap(), Some("manual=value")),
            (USER_AGENT.into(), None)
        );
    }
    session.valid_for_secs = -1;
    store.save(session.clone()).unwrap();
    assert_eq!(
        source.request_headers(&url, Some("manual=value")),
        (USER_AGENT.into(), Some("manual=value".into()))
    );
    session.valid_for_secs = 3600;
    session.cookies[0].expires = 1;
    store.save(session).unwrap();
    assert_eq!(
        source.request_headers(&url, None),
        (USER_AGENT.into(), None)
    );
}

#[test]
fn libgen_relative_mirrors_are_resolved_and_untrusted_links_rejected() {
    let links = LibgenSource::download_links(
        "https://libgen.li/dir/ads.php",
        include_str!("fixtures/libgen_download.html"),
    )
    .unwrap();
    assert_eq!(
        links,
        vec![
            "https://libgen.li/get.php?md5=0123456789abcdef0123456789abcdef&key=test",
            "https://download.library.lol/main/0123456789abcdef0123456789abcdef/book.pdf",
        ]
    );
    assert_eq!(
        LibgenSource::normalize_href("magnet:?xt=test"),
        "magnet:?xt=test"
    );
    assert_eq!(
        LibgenSource::normalize_href("//library.lol/main/test"),
        "https://library.lol/main/test"
    );
}

#[test]
fn libgen_invalid_ids_and_missing_candidates_fail_explicitly() {
    for id in [
        "",
        "../../etc/passwd",
        "0123456789abcdef0123456789abcde",
        "0123456789abcdef0123456789abcdef0",
    ] {
        assert!(LibgenSource::validate_md5(id).is_err());
    }
    assert!(LibgenSource::validate_md5("0123456789abcdef0123456789ABCDEF").is_ok());
    for body in [
        "",
        "<html>Verify you are human</html>",
        "<a href='/index.php'>Home</a>",
    ] {
        assert!(LibgenSource::download_links(LIBGEN_BASE_URL, body).is_err());
    }
}

#[tokio::test]
async fn libgen_http_redirect_status_and_challenge_regression() {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = listener.local_addr().unwrap();
    let server = std::thread::spawn(move || {
        for response in [
            "HTTP/1.1 302 Found\r\nLocation: /challenge\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 33\r\nConnection: close\r\n\r\n<html>Verify you are human</html>",
            "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
        ] {
            let (mut socket, _) = listener.accept().unwrap();
            let mut request = [0; 4096];
            socket.read(&mut request).unwrap();
            socket.write_all(response.as_bytes()).unwrap();
        }
    });
    // Exercise HTTP parsing locally, without weakening the production SSRF guard.
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(3))
        .build()
        .unwrap();
    let response = client
        .get(format!("http://{address}/redirect"))
        .send()
        .await
        .unwrap();
    assert_eq!(response.url().path(), "/challenge");
    let body = LibgenSource::read_metadata(LibgenSource::check_status(response).unwrap())
        .await
        .unwrap();
    assert!(LibgenSource::download_links(LIBGEN_BASE_URL, &body).is_err());
    let response = client
        .get(format!("http://{address}/forbidden"))
        .send()
        .await
        .unwrap();
    assert!(LibgenSource::check_status(response)
        .unwrap_err()
        .to_string()
        .contains("403"));
    server.join().unwrap();
}
