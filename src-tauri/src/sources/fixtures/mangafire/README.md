# MangaFire public metadata probe, 2026-11-26

Bounded unauthenticated GETs only; no account endpoints or catalog traversal.

- `https://mangafire.to/filter?keyword=naruto`: HTML React shell, not catalog HTML.
- `https://mangafire.to/api/titles?keyword=naruto&page=1&limit=1`: HTTP 403.
- `https://mangafire.to/api/titles?keyword=naruto&limit=1`: HTTP 403.
- Shell's published main module: `https://s.mfcdn.nl/build/mf/assets/main-to9r6n-B7h3oPSn.js`.
- Shell's published polyfill module: `https://s.mfcdn.nl/build/mf/assets/polyfill-to9r6n-CrkErVq0.js`.

Main imports `{a as r}` from that polyfill and calls `r(Lo)` on its Axios
instance (baseURL `/api`, credentials enabled, JSON Accept and X-Requested-With).
Polyfill exports `{b as a,S as i,re as n,x as r,O as t}`; its runtime session
implementation is site-owned. No keys or decryption implementation are copied.
Main's public API helpers call `/titles` with keyword/page/limit, `/titles/${e}`,
`/titles/${e}/chapters` with language/sort/order/page/limit, and `/chapters/${e}`.
Title response uses `.data`, chapter-list response `.items` and `.meta`, chapter
detail response `.data`. Search posters use `poster.medium` in the current UI.

The HTML fixture is a captured structural excerpt with session/config values
omitted. Rust JSON cases are synthetic contract/error regressions, **not** claimed
live successful API captures. API schema success, session refresh, image CDN
referrer requirements and Linux/Windows/macOS/Android native verification/read/
download smoke remain unverified behind the live metadata 403.
