# Phase 5 online source report

**Release status — partially verified.** The live checks used the Linux source adapters with an empty session. They exercise catalog requests, chapter metadata and page lists. A successful page list does not establish that every image will load, and search success does not establish that a book can be downloaded. Availability can change by session, network and region.

## Live results

| Source | What the check reached |
| --- | --- |
| Project Gutenberg | Gutendex timed out. The new direct catalog fallback found *The Time Machine* (ID 35). Its 305,802-byte EPUB passed ZIP integrity testing in a separate request. |
| Open Library | The trending endpoint returned 100 works. This catalog identifies titles for edition lookup. |
| Royal Road | 20 search results and a 6-chapter manifest. EPUB assembly still needs a live test. |
| LibGen | 20 search results. The previously reported download mirror failure remains unverified. |
| Anna’s Archive | Initial search returned no matches. After rejecting non-catalog pages, no configured mirror supplied a usable catalog. |
| Scribble Hub | Browser verification required. |
| MangaDex | 20 search results. A sampled title returned one hosted chapter with a 56-page list. The original external-only chapter returned 404 before filtering. |
| ToonTop | 24 results, 32 chapters and a 30-page list. |
| Toonily | 18 results, 6 chapters and a 69-page list. |
| ManhwaRead | Requires Shiori’s WebView. A separate HTTP check returned 403. |
| MangaFire | Requires Shiori’s WebView. Remains opt-in on Android. |
| ToonGod | Browser verification required. |
| ManhwaHub | The host returned HTTP 200 with an error page and also served a redirect placeholder. Shiori now rejects both. |
| Weebrook | Provider returned HTTP 525 during search. |
| Torrents CSV | 25 search results. Torrent providers use the separate torrent workflow. |
| Nyaa | All configured mirrors failed during this run. |

## Behavior to test in Shiori

- Check the status dots beside enabled sources. A failed check shows degraded status and repeated failures show unavailable. A successful check restores working status. These indicators cover catalog availability, not individual files.
- Search for a title, tap Download twice and confirm a single transfer, progress, import and Open. Test a previously imported title and a removed file. Resume support varies by source. A transient Gutenberg transfer or manga page-list request gets one retry.
- Open two manga titles quickly. Only the last title’s chapters should appear. MangaDex lists hosted English chapters and excludes zero-page or external entries. A title with only external releases may have no readable chapters.
- Enable notifications on a numbered series. Checks run while Shiori is visible and online, at most once per series every 30 minutes. A higher chapter number triggers an in-app alert. There are no background OS push notifications.
- Enable automatic downloads on a series and open a chapter from the detail screen. Shiori queues the next higher chapter number. Check the queue, cancel a waiting chapter, reopen the series and verify the offline count. Offline tracking begins with imports recorded by this build and checks them against the library.
- On Android and desktop, verify challenged sources in the app, retry, load images, save a permitted chapter, restart and open it offline. Check Wi-Fi loss during a transfer and confirm the queue recovers. Android layout tests use mocked platform flags. Android compilation stopped at the missing aarch64-linux-android-clang tool, and no device was available.

## Automated coverage

The frontend suite passed 525 tests across 79 files, including simulated mobile and desktop layouts. TypeScript checks and the Vite production build passed. The focused Rust suite passed 157 tests covering the source adapters, Gutenberg parser and transfer services. Live checks are opt-in and separate from these tests.

## Reproduction

Run from the repository root. The last command contacts providers. Inspect each LIVE line because the diagnostic runner records individual failures without aborting the other checks.

```sh
node_modules/.bin/tsc -b
node_modules/.bin/vitest run --maxWorkers=3
cd src-tauri
cargo test --offline -j 3 --lib -- sources:: commands::gutenberg commands::sources services::source_downloads
cargo test --offline --lib live_ -- --ignored --nocapture live_catalogs live_gutenberg
```
