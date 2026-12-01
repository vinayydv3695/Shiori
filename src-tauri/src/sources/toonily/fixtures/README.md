# Probe provenance (2026-11-26)

- Direct public GET `https://toonily.com/?s=solo&post_type=wp-manga`: HTTP 403, `Just a moment...`; `challenge.html` is its reduced title-only response, with dynamic challenge tokens removed.
- Webfetch GET `https://toonily.com/`: successful HTML, current card links `/serie/<slug-with-hash>/`; `listing.html` retains one card (unrelated markup/attributes omitted).
- Webfetch GET `https://toonily.com/serie/the-beginning-after-the-end-54f5cb7c/`: successful HTML with inline `li.wp-manga-chapter` links; `detail.html` retains title and first two chapter entries.
- Webfetch GET `https://toonily.com/?s=beginning&post_type=wp-manga`: successful metadata, final URL `https://toonily.com/search/beginning`, three results. Webfetch does not expose a numeric success status.
- Reader edge-case fixture is **synthetic**, not proof of a working live reader. No reader pages, image payloads, or downloads were fetched.

Transport-dependent access is not an in-app verification result. Current hashed IDs work with `/serie/`; previously stored unhashed slugs may still require re-search.
