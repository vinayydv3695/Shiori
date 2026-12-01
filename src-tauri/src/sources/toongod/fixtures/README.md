# Probe provenance (2026-11-26)

Public GET `https://www.toongod.org/?s=solo&post_type=wp-manga`: HTTP 403 with `Just a moment...` title, no redirect reported. Webfetch GET `https://www.toongod.org` also reported HTTP 403 Cloudflare challenge. `challenge.html` is a reduced title-only recording, without dynamic tokens.

Live search/detail/AJAX/reader selectors and current redirects remain **unknown** behind verification. Reader edge-case fixtures are explicitly synthetic regressions for the existing selector contract, not a claim that the live site works. No reader/image/download probes were made.
