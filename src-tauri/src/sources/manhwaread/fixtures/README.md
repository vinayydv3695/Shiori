# Probe provenance (2026-11-26)

Public GET `https://www.manhwaread.com/?s=solo&post_type=wp-manga`: HTTP 403 with `Just a moment...` title, no redirect reported. Webfetch GET `https://www.manhwaread.com` also reported HTTP 403 Cloudflare challenge. `challenge.html` is a reduced title-only recording, without dynamic tokens.

Live search/detail/chapter/reader selectors and current redirects remain **unknown** behind verification. Reader edge-case fixtures and inline legacy-theme chapter test responses are synthetic, not proof of live success. No reader/image/download probes were made. Existing navigation fallback remains for RPC transport errors; actual RPC HTTP/challenge errors are propagated.
