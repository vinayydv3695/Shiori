# Release Notes (v1.0.54)

## Online books and manga

- Search, source selection and filters now share a simpler layout across Books and Manga.
- ToonTop now loads the full chapter list for long series, including chapters older than the latest 50.
- Interrupted manga downloads retry up to three times and reuse pages already saved. The queue shows when the next attempt starts.

## Characters and sync

- Character tracking recognizes more names with Japanese honorifics and accounts for changes in name order.
- Automatic peer sync waits until you leave the reader and avoids overlapping sync attempts.

# Release Notes (v1.0.53)

## RSS reader

- Open an article to read the main text from its publisher when available. Shiori displays the feed copy while loading and keeps it if the full page is unavailable.
- Relative links and images now point to the publisher. The reader shows the article once and updates the reading time for the displayed text.

## Android

- Holding a page no longer starts automatic scrolling or turns the page on release.
- Home opens directly to your books and manga. Settings has a more compact category list.
- Book controls sit in a rounded floating bar, and the manga header spans the full screen.
- The Shiori logo animates during startup and respects reduced motion.

# Release Notes (v1.0.52)

## Home and Library

- Home, Library, and online results use more consistent spacing, cover treatments, and controls.
- Android book details show the full cover, reading progress, and book information. Saved definitions and translations appear as readable notes.
- Desktop tools such as RSS and statistics are grouped under More.

## Reading

- Select text on Android to open Note, Highlight, Translate, or Define. Copy is under More.
- Note and lookup panels stay centered and adjust to the space available above the keyboard.
- Translation retries temporary connection failures and handles longer multilingual selections. Switching to Define ignores late translation results.
- Book and manga readers have larger touch targets and updated settings panels.

# Release Notes (v1.0.51)

## Reading and library

- Shiori opens Home with less startup work and loads the full library grid when you open Library.
- Large libraries use less temporary memory when loading more books. Home clears the previous cover when you switch books.
- Paper turns release the previous page after the animation. Reading progress follows the final scroll position.
- Character portraits load as you approach them. The full cast remains searchable.

## Manga and background activity

- Continuous reading loads nearby pages and skips queued pages when you scroll ahead. Failed images now offer a retry.
- Android limits simultaneous image resizing and clears more caches when memory runs low.
- Manga update checks pause while Shiori is hidden or offline and stay idle when no enabled series is being watched.

# Release Notes (v1.0.50)

## Reader

- Character cards now keep the portrait, name and counts together. Use Excerpt to preview the first mention or tap the chapter link to go there.
- Choosing Paper under Page Transition turns it on and switches scrolling layouts to Paginated so the mouse wheel can turn pages. Switching layouts remembers your transition preference. A fallback fold supports WebViews without curved clipping.
- Page turns use the visible reading area when a sidebar is docked. Trackpad gestures allow more time for the fold to finish.

## Android

- Android builds now limit simultaneous compilation work. Release jobs verify the signed APK, version, processor architecture and published file digest for each build.

# Release Notes (v1.0.49)

## Reading

- Android has a slimmer header, clearer chapter headings and a chapter slider that previews your destination before you release it. Landscape controls fit on one row.
- EPUB page turns now use Paper at 750 ms by default. Change the transition in Display. Continuous scrolling and reduced motion skip the effect.
- Daylight, Night OLED and Speed Scroll use full reading width. Body paragraphs have consistent spacing. Find Recap under More options.

## Characters

- Characters shows the full cast by default. Turn on Avoid spoilers to limit characters and passages to your reading position.
- Online portraits are on by default. They use online lookups and can reveal spoilers even when text is limited. Turn them off independently in Characters.
- Use themed character menus to filter the timeline without closing the sidebar. Series memory now shows recent passages first and lets you jump to a shared scene.

## Home

- Continue Reading and Reading Overview have rounded controls, clearer progress and a daily goal ring.

# Release Notes (v1.0.48)

## Series memory

- In the EPUB reader, open Characters → Series memory. Review passages from earlier EPUBs in the same series marked completed. Set the series name and volume number in book metadata first.
- Follow returning characters, compare shared scenes across volumes, link alternate names and keep personal notes on this device. Names are estimates. You can undo links.
- Current-book evidence stops before the visible page when the layout supports it. Earlier books marked completed are treated as fully read.
- Recaps work offline. With local Ollama enabled, you can ask it to select highlights from the displayed excerpts.

## Reading, library and sync

- Save reader profiles, return from reference jumps, and keep your place when images load.
- Search the local library, use smart shelf presets and reconnect paired devices over Wi-Fi.

## Online books and manga

- See source health, retry interrupted transfers and open imported chapters offline. Gutenberg can fall back to its own catalog.
- Opt into in-app manga update alerts or download the next numbered chapter when opening a chapter. Some providers require browser verification or may be unavailable.

# Release Notes (v1.0.47)

## Reader characters and catch-up

- Open Characters to see first mentions, recent shared passages and the relationship web. Hide false matches and restore them in the same book.
- Filter the timeline by character or follow family links to the passages that support them. Names and relationships are estimates.
- Recap works offline. In supported text layouts, it stops before the current page. When the position is unavailable, it uses earlier chapters. Skipped chapters before your position count as read.
- Online portraits and searches are optional and may reveal spoilers. AI recaps require enabled AI and an explicit request. They use selected excerpts without searching the rest of the library.

# Release Notes (v1.0.46)

## Android Reader Sheet Centering & Top Bar Spacing Fix

- **Android Dictionary & Add Note Sheets** — Removed the inherited `translateX(-50%)` transform that shifted modal sheets 50% off the left edge of the screen, and resized them to compact centered floating sheets (`max-width: 420px`, `max-height: 62dvh`, tighter padding and textarea height) matching the bottom quick bar.
- **Android Top & Bottom Bar Spacing** — Added `flex: 0 0 auto` to `.premium-top-bar--android .premium-top-bar-right` and reduced side padding so the book title and chapter subtitle fill the full available width instead of leaving a large blank gap before the action icons; left-aligned the chapter title beside the `Ch. X / Y` badge in the Android bottom quick bar to remove the empty gap before `%`.

# Release Notes (v1.0.45)

## Android & Mobile UI Polish + Online Source Fixes

- **Android Reader Tap Screen, Dictionary & Add Note** — Upgraded the Android bottom quick bar into a floating glassmorphic dock with styled scrubber and icon+label actions; moved Dictionary/Translation and Add Note to proper mobile bottom sheets with fixed footer padding and safe-area support; redesigned the compact overflow menu into a quick-tile row (`Display`, `Sounds`, `Sleep`) plus a 2×2 grid (`Contents`, `Notes`, `Draw`, `Recap`) with `Book Map` and `Vocabulary Review Deck` hidden on Android and compact mobile viewports.
- **Android Book Details & Edit Metadata** — Converted both dialogs into native mobile bottom sheets with drag handles, symmetrical padding, full-width centered action buttons, stacked icon+label secondary actions (`Match`, `Enrich`, `Edit`, `Delete`), unclipped 3-column Reading Status pills, full-width `ISBN` card, compact 2-column form fields, and balanced 50/50 footer buttons while keeping desktop unchanged.
- **Mobile Manga Header & Spotlight Banner** — Aligned `Source`, `Filters`, and `Downloads` pills to a consistent `h-9` height and upgraded the mobile Hero Spotlight banner with a foreground poster card, ambient backdrop glow, compact `Read Now` pill, and inline carousel controls.
- **Online Books & Manga Fixes** — Included pending online browse/download error handling and LibGen/ToonTop/ManhwaRead fixes verified by `tsc -b`, `cargo check`, and the full Vitest suite.

# Release Notes (v1.0.44)

## Android Release Build Fix

- **Android Rust Compilation** — Removed the stray `.await` on synchronous `CfClient::has_session()` in `mangafire.rs`'s Android `health_check` path and gated desktop-only `tauri::Manager` imports in `cloudflare/commands.rs` and `commands/window.rs` to eliminate Android build errors and warnings.

# Release Notes (v1.0.43)

## TypeScript Build Fix (`tsc -b`)

- **Strict `tsc -b` Build Fixes** — Passed the `TouchEvent` argument to `handleHoldTouchCancel(e)` in `PremiumEpubReader.tsx` and wrapped the error message inside `{ description: getErrorMessage(err) }` for `sonner`'s `toast.error` in `AniListSettings.tsx` so `tsc -b && vite build` succeeds cleanly across all release targets.

# Release Notes (v1.0.42)

## EPUB Reader UI Overhaul, Stability Fixes & CI/Packaging Repairs

- **Android & Desktop EPUB Reader UI** — Fixed Android top safe-area insets, stacked double top padding, mobile paginated/two-page column sizing, overflow menu clipping, and mobile touch targets; added a tappable Android chapter/progress TOC pill, auto-hiding bottom scrubber bar, left-edge brightness drag gesture, compact `Aa` bottom sheet with reading profiles (`Daylight`, `Night OLED`, `Speed Scroll`), desktop `Ctrl+F` floating find bar, dockable/pinnable sidebar, hover chapter scrubber, and `1–4` highlight keyboard shortcuts.
- **Database, Backup, Sync, Share & Conversions** — Fixed `migrate_to_v42` non-constant default SQLite failure on upgraded pre-v40 DBs, Calibre `books.modified_date` column mismatch, `books_authors` auto-metadata query, startup `user_preferences`/`onboarding_state` flags, `FULL_TABLES` backup coverage, LAN Sync/Share bind & delta/URL fixes, `epub_to_txt` chapter 0 and `epub_to_pdf` bookmark pagination, and Edge TTS error propagation & sequential audiobook chunk flushing.
- **Android Plugins, Updater, Readers & Online Sources** — Fixed `android-saf` `set_keep_screen_on` / `open_url` / `request_storage_permission` ACLs and thread safety, Android `content://` export staging, `download_apk` byte cap + ABI/SHA-256 manual update matching, `ContinuousEpubView` scroll-yank, `GenericHtmlReader` touch chapter loading, `MangaReader` flush lock, PDF search off-by-1 navigation, MangaFire Android JS syntax & ManhwaRead Android UA parity, Anna's Archive IPFS/cookie isolation, SSRF guards across scrapers/downloaders, and `[object Object]` error messages.
- **CI, Flatpak & AUR Packaging** — Fixed macOS release artifact upload globs and `latest.json` updater publishing, aligned Flatpak `io.github.vinayydv3695.shiori` manifest/D-Bus IDs, updated AUR `GPL-3.0-only` license and `package.json`-based `pkgver()`, and excluded `venv/` from ESLint.

# Release Notes (v1.0.41)

## PDF Reader IPC Loading & Android Build Fix

- **PDF Reader IPC Loading & CSP Alignment** — Added book-scoped binary IPC commands (`get_pdf_file_size`, `read_pdf_range`) so `PdfReader` loads opened PDFs via Tauri IPC (`{ data }` inline up to 16 MiB, `PDFDataRangeTransport` for larger files) instead of failing on `asset://localhost` requests, and aligned `index.html` `connect-src` / `worker-src` CSP directives with `tauri.conf.json`.
- **Android CI Compilation Fixes** — Made `tauri::Manager` unconditional in `cloudflare/commands.rs` so `app.try_state` compiles cleanly on Android, gated desktop-only `BrowserVerifyTarget` helpers, and moved desktop-only `toongod` variables under `#[cfg(not(target_os = "android"))]` to eliminate Android build errors and warnings.

# Release Notes (v1.0.40)

## LibGen Streaming Downloads, BrowserRpc Concurrency & Cover Gating

- **LibGen & Book Download Streaming** — Added SSRF-guarded streaming requests (`connect_timeout` + idle `read_timeout` without a 30s total-body deadline) for LibGen and Gutenberg downloads, trusted `booksdl.lc` / `libgen.lc` CDN hosts while scoping `libgen.li` cookies, and added HTTP `Range` resume and retry handling for slow or interrupted CDN transfers.
- **MangaFire, Royal Road & Scribble Hub** — Serialized `BrowserRpc` per-request title ACKs and respawn recovery, bounded MangaFire DOM/API waits, added desktop `BrowserRpc` transport and `BrowserVerifyTarget` support for Royal Road and Scribble Hub (including cover proxy cookies and origin-filtered search links), and fixed `[object Object]` error surfaces and camelCase `contentType` plugin filtering.
- **Cover Gating & Local Font Boot** — Fixed `ModernBookCard` pre-populating unprobed cover URLs while offscreen, wired `coverHostHealth` gating and cooldown tracking into `OnlineBookSidePanel` and `ContentCarousel`, and removed external Google Fonts `<link>` tags so boot relies strictly on bundled local fonts and OS fallbacks.

# Release Notes (v1.0.39)

## Online Sources, Serial Downloads & Cover Loading Resilience

- **MangaFire & Cloudflare Browser RPC** — Updated MangaFire integration to its `v2` / `mf24` API contract, extended persistent `BrowserRpc` webview support to ToonGod and ManhwaRead, stabilized `BrowserRpc` initialization/recovery so stalled or timed-out webviews respawn cleanly, and tuned frontend row timeouts for BrowserRpc sources.
- **Online Books & Serial Fiction Sources** — Added Royal Road and Scribble Hub sources with chapter-to-EPUB job queueing, improved LibGen resolution and download progress reporting, unified download queue state/cancellation, and surfaced Cloudflare source warnings cleanly.
- **ManhwaHub & Source Timeouts** — Bounded ManhwaHub HTTP connect/request timeouts, skipped duplicate fallback waits on unreachable/blocked hosts, implemented health checks, and downgraded expected source challenge notifications from console error dumps to warnings.
- **Cover Host Circuit Breaker & Rate-Limit Protection** — Added `IntersectionObserver` gating and per-host 503/network cooldowns (with backend host preflight probing for Gutenberg), serialized/deduplicated fallback cover lookups with Google Books 429 exponential backoff, and delegated desktop online cover resolution to Rust.

# Release Notes (v1.0.38)

## External File Opening

- **Linux & Windows Launches** — Forward file arguments on cold launches and through the running instance, using the existing import pipeline. Linux desktop entries now pass selected files to Shiori.
- **Reliable Startup Delivery** — Subscribe before draining pending files, serialize processing, and retain native file-open events without depending on application-state readiness.
- **Automatic Reader Opening** — Open imported or existing books after successful ingestion, including Android content URIs. Preserve existing duplicate detection and import validation.
- **Regression Coverage** — Added tests for startup races, repeated notifications, multiple files, Unicode paths, Android content URIs, and Windows path handling.

# Release Notes (v1.0.37)

## Windows SDK Header Discovery & Build Stabilization

- **Windows SDK Header Discovery** — Removed the global `INCLUDE` environment variable overwrite in the Windows CI build step and normalized forward slashes in `/I`, preserving automatic `libclang` / `bindgen` discovery of Windows SDK UCRT headers (such as `stdio.h`) while supplying `msvc-compat.h` to MSVC and CMake.
- **Windows Release Pipeline** — Fixed `espeak-rs-sys` binding generation across both standard Windows and Microsoft Store release builds.

# Release Notes (v1.0.36)

## Windows MSVC Header Resolution & Build Reliability

- **MSVC Header Resolution** — Resolved C1083 include failures by adding the native directory to the `INCLUDE` environment variable and providing clean unquoted `/I` and `/FI` flags without embedded quotes or shell escaping artifacts.
- **Windows Release Builds** — Both standard installer and Microsoft Store Windows builds compile cleanly with the `msvc-compat.h` fallback for espeak's `__has_include_next` preprocessor check.

# Release Notes (v1.0.35)

## Windows TTS Build Compatibility

- **MSVC Compatibility** — Added a guarded fallback for the missing `__has_include_next` feature macro used by espeak's compatibility headers.
- **Windows Release Builds** — Apply the compatibility header to both standard Windows and Store builds while preserving existing compiler flags. Other platforms are unchanged.

# Release Notes (v1.0.34)

## Large-Library Desktop Home Performance

- **Bounded Home Previews** — Desktop Home builds its sections and manga-series previews from bounded dashboard results instead of subscribing to and grouping the loaded library. Complete series details load when opened.
- **Parallel Loading** — Independent dashboard requests start together, with stale-response guards for domain changes and unmounting.
- **Targeted Refreshes** — Library pagination no longer reloads the dashboard. Actual library changes trigger a debounced refresh with listener cleanup.
- **Indexed Status Queries** — Home filters reading-status results by domain before pagination and excludes trashed items. A partial ordering index speeds up these queries.
- **Scale Regression Coverage** — Added synthetic 50,000-item database and populated desktop Home tests for bounded rendering, query behavior, and concurrent loading.

# Release Notes (v1.0.33)

## Contextual Topbar Bulk Selection, Permanent Deletion, Character Search & Remap, and Japanese Typography

- **Contextual Topbar Bulk Selection Mode**:
  - **Zero-Obstruction Topbar Morph** — Selecting books or manga volumes smoothly replaces the topbar with a dedicated contextual selection toolbar (Google Drive / Apple Photos style), keeping the library grid completely unobstructed and eliminating long cursor travel to the bottom of the screen.
  - **Unified Bulk Operations** — One-click batch actions for Select all, Convert to EPUB, Add to Shelf, and Add to Series.
  - **Series-Aware Breakdown** — Intelligently detects and displays distinct series counts alongside volume totals.
  - **Dual Deletion Modes (Recycle Bin vs. Permanent)** — Fast, dedicated actions to either safely move selected books to the Recycle Bin or permanently purge files from disk (`permanent_delete_books`) with a detailed breakdown confirmation modal.
  - **Desktop Window Continuity** — Full support for window drag regions and window minimize/maximize/close controls directly in the contextual header.
  - **Responsive Mobile Contextual Header** — Graceful compact selection toolbar for mobile screens with notch and safe-area insets.

- **Reader Character Search & Remapping**:
  - **Misnamed Character Correction Modal** — Search and replace incorrect character entities across AniList, Fandom, Wikipedia, and custom character profiles directly from the reader character dossier.
  - **Real-Time Dossier Sync & Persistence** — Character overrides, descriptions, avatars, and name variants update immediately in memory and persist across reading sessions.
  - **Japanese Typography & CJK Font Fallback** — Bundled native Japanese glyph support (`NotoSansJP-Kana`) and refined font fallback chains, eliminating tofu glyph boxes (`[][][] · [][][]`) in original Japanese character names and light novel dialogue.
  - **Reader Aesthetic Refinements** — Enhanced deckle borders, subtle reading vignettes, folio frames, and margin rhythm beads for an authentic book reading experience.

# Release Notes (v1.0.31)

## Metadata Import, Library Health & Document Reliability

- **Metadata Import** — Preview JSON exports and fill missing metadata for matching local books without overwriting existing values or restoring files. Imports validate input, check preview fingerprints, and apply updates transactionally.
- **Library Health** — Added an on-demand, read-only desktop library check for missing and unreadable local files. Unsupported and remote paths are skipped.
- **RSS Digests** — Prevent concurrent duplicate digest generation, track delivered articles, surface library-import failures, and allow manual retries after repeated feed failures.
- **Document Adapters** — Read embedded PDF metadata with improved text fallbacks, retaining safe page-based navigation. Preserve DOCX table content and avoid decompressing unrelated entries in the ZIP fallback.
- **Export Compatibility** — Corrected author and reading-progress queries to match the database schema.
- **TTS Data Paths** — Normalize direct espeak data-directory overrides and reject incomplete data installations.

# Release Notes (v1.0.30)

## Background Audiobook Synthesis, ElevenLabs Integration, Edge Neural TTS Restoration & Reader Refinements

- **Background Audiobook Synthesis & Seamless Reading**:
  - **Non-blocking Background Conversion** — Convert entire books or selected chapters to audiobooks while continuing to read seamlessly. The conversion lifecycle is fully decoupled from the modal dialog.
  - **Discreet Floating Progress Pill** — An interactive tactile status pill pinned to the bottom of the reading canvas displays real-time chapter narration progress, percentage, and activity. Clicking restores the full conversion view; a dedicated abort button cancels gracefully.
  - **Large Book IPC Streaming & Chunked Disk Writes** — Audio data streams in 1MB slices directly to disk (`append_audiobook_chunk`), eliminating memory spikes and unexpected exits when generating massive 300MB+ multi-chapter audiobooks.
  - **Enhanced Edge Narrator Formatting** — Cleanly formats and displays all international edge voices with complete language and accent descriptors (e.g. German, Italian, Portuguese (Brazil), Korean, Hindi, US Audiobook Narrator).
  - **Auto-Import to Shiori Library** — Completed conversions automatically register in the library with extracted cover art and metadata, ready for playback in the dedicated Audiobook Player.

- **Dual-Engine TTS Architecture**:
  - **Microsoft Edge Neural TTS (Sec-MS-GEC v2)** — Restored high-speed, 100% free neural voice generation with updated Microsoft Edge authentication handshakes and backend emulation.
  - **ElevenLabs AI Voice Integration** — Studio-grade emotional synthesis with real-time monthly character quota tracking, custom voice models, and automatic fallback safeguards.

- **EPUB & Reader Experience Enhancements**:
  - **Tactile Reader Top Bar** — Streamlined and modernized reader navigation bar with responsive controls, quick-access popovers, and active background synthesis indicators.
  - **Mobi & PDF Engine Hardening** — Improved PalmDOC/Huffman decompression, geometry preservation, and cover extraction fallbacks.

# Release Notes (v1.0.29)

## Character Constellation & Semantic Bonds, Cartography HUD, POV Chronology & Spaced Repetition

- **Character Constellation & Semantic Relationship Web**:
  - **Semantic Relationship Classification** — Automatically detects dynamic character bonds from narrative dialogue and scene co-occurrence: **Love & Affection** (rose), **Rivals & Conflict** (terracotta carmine), **Comrades & Allies** (forest emerald), and **Fealty & Devotion** (warm bronze).
  - **Interactive Bond Legend & Filter Dock** — Quick-filter chips in the bottom dock allowing readers to isolate all romantic bonds, rivalries, or alliances across the cast with a single tap.
  - **Canvas Opacity & Zero Bleed Guarantee** — Hardened background opacity across the SVG canvas and modal viewport to prevent underlying desktop or home views from leaking through.
  - **Eliminated 5-Scene Bottleneck** — Uncapped scene extraction up to 250 verified quotes per relationship pair, indexing dialogue and shared scenes across the entire book.
  - **False-Positive Character Suppression** — Intelligent rejection of non-character nouns (e.g. food, anatomical terms, spells, abstract concepts) and plural collective honorifics.
  - **Antique Bookplate Avatars** — Replaced neon placeholder discs with rich embossed bookplate tones (antique gold, saddle bronze, burgundy wine, deep olive, slate).
  - **Tiered Escape Navigation** — Natural progressive dismissal on Escape (scenes drawer ➔ edge dossier ➔ pathfinder ➔ bond filter ➔ character focus ➔ fullscreen).

- **Interactive Cartography HUD & Map Discovery**:
  - **Automatic Fantasy Map Detection** — Automatically scans, identifies, and pins in-book fantasy/narrative maps.
  - **Interactive Map Viewer** — Full-pan, zoom, and location inspection HUD directly accessible from the reading environment.

- **POV Chronology & Multi-Perspective Navigator**:
  - **Perspective Tracking** — Automatically detects and indexes narrative point-of-view across chapters.
  - **Follow Character Arc** — Dedicated sequential route navigation mode that jumps between chapters told from a specific character's perspective.

- **Vocabulary Review & Spaced Repetition (SRS)**:
  - **Spaced Repetition Review** — SM-2 spaced repetition modal (Again, Hard, Good, Easy) for mastered vocabulary review.
  - **Grammar Tags & Structured Dictionaries** — Clean parsing of parts of speech (`[NOUN]`, `[VERB]`, etc.), meanings, and sample sentences.

# Release Notes (v1.0.28)

## Local Peer-to-Peer Sync (LocalSend-style) & Offline Dictionaries

- **Local Peer-to-Peer Sync (Desktop ⇄ Phone)**:
  - **Zero-Config Wi-Fi Sync (LocalSend-style)** — Shiori automatically detects companion desktop and phone devices via mDNS (`_shiori._tcp.local.`) without requiring cloud servers, accounts, or manual configuration.
  - **Instant Bi-Directional Resume Sync** — Synchronize reading progress, current page/chapter, EPUB CFI locations, reading status, bookmarks, and reading streaks in a single fast roundtrip.
  - **Robust Cross-Device Matching & LWW** — Multi-tier book resolution matching by `uuid`, `file_hash`, `isbn`, or normalized title, with Last-Write-Wins (LWW) conflict resolution based on `last_read`.
  - **Automatic Streak & Session Merging** — Merges reading sessions by UUID, keeping daily goals, reading streaks, and statistics perfectly synchronized across devices.
  - **Auto-Sync on App Open & Resume** — Automatically initiates a silent background resume sync whenever Shiori opens or refocuses while on the companion Wi-Fi network.
  - **Tactile Companion UI** — Live device radar showing detected machines with platform icons (Linux, Windows, macOS, Android), 1-tap "Sync Now" cards, relative timestamps, and QR code / manual IP fallbacks.
  - **Desktop Auto-Startup** — Desktop instances now automatically launch the sync server on port 8081 and start broadcasting on launch.

- **Local Offline Dictionary & Japanese / Furigana Tooling**:
  - **Built-in Offline Core Lexicon** — Integrated SQLite-backed offline English core lexicon and Japanese-English (JMdict core) dictionary with JLPT N1-N5 levels and Furigana/kana readings.
  - **Custom Dictionary Importers** — Import StarDict (`.idx`/`.dict`/`.dict.dz`), Yomichan (`.zip`), and custom JSON dictionaries directly into local storage.
  - **Resilient Reader Lookup & Caching** — Reader text selection strips punctuation and boundary quotes, queries local offline dictionaries with zero latency, falls back to Wiktionary/FreeDict when online, and caches online results locally.
  - **Dictionaries Settings Section** — Manage installed dictionaries, toggle lexicons on/off, import custom files, and test live queries.

# Release Notes (v1.0.27)

## Universal Series Assignment & Auto-Grouped Series Integration

- **Universal "Add to Series" Action** — Enabled series assignment across all book types (EPUB light novels, PDFs, CBZ/CBR, and Manga) from desktop book cards, modern list view, bulk selection action bar, and mobile home context menus.
- **Auto-Grouped Series Discovery** — The series assignment dialog now dynamically aggregates and lists automatically grouped series from library book titles alongside database manga series, complete with live book count badges and instant search.
- **Automatic Volume & Index Parsing** — When assigning a book to a series, the volume or chapter index is automatically parsed from the book title and saved as `series_index`.
- **Bulk Series Assignment** — Multi-select books in the library and assign them to any existing or newly created series in a single action.

# Release Notes (v1.0.26)

## CI Release Reliability & Android ARM64 Release Fix

- **CI Android Release Upload Race Condition Fix** — Ensured the release shell on `Shiori-releases` is automatically verified and created if an Android builder completes ahead of desktop runners, preventing missing arm64 APK uploads.
- **Windows Store Package Robustness** — Guarded bundle artifact directory checks in PowerShell to prevent failures during store package preparation.
- **Enhanced Release Retries** — Added multi-attempt retry logic for all GitHub Release asset uploads.

# Release Notes (v1.0.25)

## Android UI Overhaul: Tactile Domain Switcher, Modern More Screen & Reader Spacing

- **Tactile Android Home Domain Switcher** — Replaced the bulky "Explore our Collection" header with a sleek, recessed Books / Manga pill switch featuring custom SVG icons (`IconBooks` & `IconManga`), active terracotta spring indicator, and matching circular action shortcuts for Search and Favorites.
- **Modernized Android "More" Screen** — Redesigned the More section into a clean 2-column layout with tactile native-themed cards, inner specular highlights, and clean icon placement, eliminating walls of text and flat pastel buttons.
- **Quick Reading Snapshot & Storage Glance** — Added personal glance cards to the More screen displaying reading streaks, library counts, today's reading time (jumping directly to Statistics), alongside library disk usage with a quick one-tap cache cleaning tool.
- **Android Reader Topbar Polish** — Removed redundant top gaps and adjusted safe-area padding in manga and book reader navigation bars on Android devices.
- **Series & Grouped Library Optimizations** — Polished series volume sorting and grouping consistency across mobile and desktop views.

# Release Notes (v1.0.24)

## Mobile Home Enhancements, Real Metadata & UI Polish

- **Real Dynamic Book Metadata in Deep Dive** — Replaced hardcoded stats and placeholder descriptions in the Android book deep dive sheet with genuine database metadata (real page count, rating, reading progress %, format, file size, publication year, language, user notes count, and real synopsis/notes).
- **Reduced Text & Icon-Rich Experience** — Streamlined Recently Played and Trending Books on Android by replacing plain text with compact icon badges (`BookOpen`, `Star`, `Calendar`, `CheckCircle2`) and adding live thumbnail reading progress indicators.
- **Atmospheric Fade & Theme Contrast** — Refined the hero cover presentation with a gentle, soft atmospheric fog fade that blends seamlessly into the background while keeping the top cover art completely clear, vivid, and readable across both light and dark modes.
- **Streamlined Deep Dive Layout** — Removed the redundant reading status row and integrated quick metadata enrichment directly into the About this Book synopsis section.
- **More Section 2-Column Grid** — Transformed the Android More view into a spacious 2-column layout with circular bubbles, seamlessly integrating settings and eliminating top clutter.
- **Android Reader & Text Selection Redesign** — Streamlined topbar actions to minimalist Search and Bookmark buttons with an overflow menu, revamped the Add Note modal and Translation/Definition sheet with clean segmented switcher and safe-area layout, and fixed text selection handle ghosting.

# Release Notes (v1.0.23)

## Mobile Home Experience & Polish

- **Trending Books Card Carousel** — Introduced high-depth 2:3 vertical cards with full-bleed covers, format badges, and one-tap quick-play buttons on mobile Home.
- **Recently Played List & Context Actions** — Replaced legacy grids with an editorial Recently Played list featuring book metadata, reading progress, and a 3-dots action dropdown (`Open`, `View Details`, `Edit Metadata`, `Add to Shelf`, `Delete`).
- **Floating Quick-Resume Player Bar** — Added a dark capsule pill at the bottom of the home screen showing the active book and instant resume controls.
- **Navigation & Android Reader Usability** — Improved Android reader topbar contrast and accessibility, cleaned up the More view grid, and resolved dynamic module importing and type issues.

# Release Notes (v1.0.22)

## Online Manga & Online Books Mobile Redesign

- **Fitted Mobile Sources Bottom Sheet** — Replaced the floating desktop dropdown menu with a native, slide-up bottom sheet drawer with tactile source cards, descriptive tags, and instant touch feedback.
- **Sleek Android Category Switcher** — Redesigned the Books vs. Manga toggle with compact, elevated segmented pill controls and improved safe-area spacing.
- **Cinematic 16:9 Spotlight Banners** — Optimized Featured Spotlight banners for mobile viewports with soft ambient gradient scrims, compact typography, and responsive carousel controls.
- **Clean 2:3 Poster Cards** — Transitioned book and manga cards to modern 2:3 vertical posters with crisp typography and status badges neatly organized underneath the cover.
- **Redesigned Manga & Book Detail Views** — Overhauled the mobile detail experience with blurred cover backdrops, floating poster thumbnails, compact horizontal action pill bars (`Read`, `Save`, `Download`), collapsible synopses, and clean chapter lists.
- **Refined Book Details Panel** — Modernized the mobile book side panel with proper cover proportions and eliminated duplicate action buttons.

# Release Notes (v1.0.21)

## Reader Navigation & Passage Spotlight

- **Exact Passage & Scene Navigation** — In-book search results and Character Relationship Web ("Jump to scene") now navigate directly to the exact paragraph, passage, and line with precision.
- **Passage Spotlight & Glow Effect** — When jumping to a scene or search match, the target paragraph pulses with a glowing spotlight animation, and matching terms/quotes are highlighted directly in the live text.
- **Vertical Reader Scroll Fix** — Resolved an issue where single-chapter vertical reading mode was falsely categorized as horizontal pagination, fixing scroll positioning for in-book search and scene jumps.
- **Continuous Flow & HTML Readers** — Fixed scroll container targeting in continuous EPUB view and Generic HTML reader to ensure smooth scrolling to passages even across dynamically loaded chapters.
- **Native Zoom & Dropdown Menu Placement** — Switched UI zoom to native webview zoom API, fixing offset and broken placement of dropdown menus and tooltips in desktop environments (including Hyprland/Wayland).
- **Desktop "On Hold" Status & Series View** — Restored the "On Hold" shelf action on desktop platforms while keeping Android optimized, and fixed the Series View dialog close button.

# Release Notes (v1.0.18)

## Microsoft Store Edition & App Store Compliance

- **Dedicated Microsoft Store Package** — Added a dedicated CI build pipeline in `release.yml` producing compliant `Shiori-Store-Setup.exe` (and `.msi`) artifacts tailored for Microsoft Store Win32 distribution.
- **Store-Compliant Safe Mode** — Build-time flag (`VITE_STORE_BUILD=true`) purges shadow libraries (LibGen, Anna's Archive, Nyaa), torrent/debrid integrations (Torbox), and unlicensed manga scrapers from default sources, keeping only 100% legal public domain literature (Project Gutenberg) and local offline library management.
- **Store-Managed Auto-Update Handling** — Complies with Microsoft Store Policy 10.2.3 by gracefully suppressing third-party in-app updater notifications and linking updates to the Microsoft Store.
- **Privacy Policy Integration** — Added full Microsoft Store Policy 10.5-compliant `PRIVACY.md`, linked in README and accessible directly from the in-app Settings > About menu.

## Mobile & Android UI Polish

- **Android Safe-Area & Gesture Navigation** — Full edge-to-edge support with safe-area insets across navigation rails, drawers, modals, and reader overlays.
- **Book Reader Topbar Redesign** — Cleaned up cluttered topbar on Android/mobile layouts into a spacious 3-option bar with a secondary actions overflow menu.
- **Mobile Responsive Dialogs** — Native bottom-sheet styling, responsive touch targets (min 44px), and proper keyboard/viewport handling.

# Release Notes (v1.0.17)

## Performance — Large Libraries & Downloads

- **1000-Chapter Series Fixed** — The series page is now row-virtualized (~24 cards mounted instead of ~1000), loads the full chapter list in a single lean IPC call, and batches "mark all read" into one transaction.
- **Faster Downloads** — Pages download with bounded concurrency (3 in flight), progress events are coalesced (~20k events for a 1000-chapter batch reduced to a few per second), and chapters download 2 at a time.
- **Download Cancel & Resume** — Cancel any manga chapter from the Downloads panel; partial pages are kept and a retry resumes exactly where it stopped. Abandoned partial downloads older than 7 days are cleaned up automatically.
- **Faster Reader Page Turns** — The manga reader keeps one open ZIP archive per book, preloads pages in parallel, and uses a warm-disk fast path (extraction ~6.7x faster).
- **Startup Slimmed** — The reader/TTS/AI stack was split out of the entry bundle (1480 KB → 837 KB, -43%) and Cloudflare/webview warm-ups moved off the startup critical path.
- **Android Low-Effects Mode** — Backdrop blur and heavy shadows are flattened on Android; the download fallback writes to an app-local directory.

## Conversion Engine

- **Geometry-Aware PDF Reflow** — Two-column PDFs keep reading order, sidebars sort last, per-page headlines are stripped, and tables are reconstructed as real tables.
- **EPUB to FB2** — Valid FB2 2.1 output (round-trip tested); every book source now offers FB2 as a conversion target.
- **EPUB to PDF Polish** — Per-chapter outline/bookmarks, page-number footers, A4 margins preset, and embedded Liberation Serif.
- **Conversion Reports** — Per-file reports surface in the Batch Convert dialog; DRM-protected MOBI files are refused with a clear error before parsing; TXT table-of-contents residue fixed.

## Online & UI

- **Cloudflare Bypass UX** — Clear "bypassing Cloudflare..." states while MangaFire chapters load, plus a desktop prompt when a source needs verification.
- **Library Card Hover Redesign** — Cleaner gradient overlay with tactile Read, Details, Edit, and Delete actions.

## Fixes

- Fixed the 4 failing test suites (missing TooltipProvider in test renders); the full frontend suite is 294/294 green.
- RSS feed updates pause while the app is hidden or backgrounded (desktop unfocused, mobile suspended) to save battery.

## Under the Hood

- Rust test suite fully green (423 passed) including a network-free cancel → retry → assembly test for the download parts protocol.

# Release Notes (v1.0.16)

## Reader Polish & Fixes

- **EPUB Cover & First-Page Layout Restoration** — Fixed cover rendering across diverse EPUB schemas (including namespaced `<svg:svg>` and `<svg:image>` elements). Refined first-page layout styling so non-cover opening chapters retain full multi-column pagination without blank page collapses.
- **Classic Ribbon Bookmark Restored** — Reinstated the clean classic corner bookmark ribbon in the premium reader.
- **Focused Note Modal Backdrop Blur** — Added backdrop blur and centered dialog positioning on the note creation overlay for distraction-free writing.
- **Sleep Timer & Bedtime Night Veil** — Added sleep timer controls and ambient bedtime night veil adjustments for late-night reading sessions.
- **Clean Compiler Diagnostics** — Resolved dead code and unused field warnings in runtime extensions and ingest services.

# Release Notes (v1.0.15)

## Character Network & Relationship Web

- **Fix Missing Relationships & 0 Interactions on New Books** — Unified the character network scanning engine (`scanBookCharacterNetwork`) into a single-pass authoritative pipeline. Fixed cache desynchronization where characters loaded without interaction edges, and added an in-memory session cache alongside quota-safe localStorage persistence.
- **Expanded Character Token & Name Matching** — Enhanced character token matching to recognize 2–3 letter names (Ron, Tom, Ned, Jon, Sam, Law, Ace) with word boundary safety and surname disambiguation, resolving missed dialogue and paragraph co-occurrences.
- **Multi-Format Paragraph Extraction** — Extended DOM paragraph parser to support `<div>` and `<section>` text blocks in Calibre and converted EPUBs, plus chapter co-presence fallback ensuring relationships are never blank.
- **Smart Spoiler Guard Default** — When opening a new book or on Chapter 1, the network graph defaults to full-book relationships so alliances and connections are immediately visible, with 1-click "Show All" and "Sync Ch." toggle controls.
- **Ultra-Smooth 0.1s Staggered GPU Animations** — Added hardware-accelerated animations across expanded scenes, shared quotes, character relationship cards, and directory modals using cubic-bezier easing `[0.16, 1, 0.3, 1]`.
- **High-Definition Poster Export & Native File Dialog** — Replaced DOM SVG export with a 2.8K off-screen canvas exporter with theme-aware styling and native OS file picker save dialog.

# Release Notes (v1.0.10)

## Build & CI Fixes

- **Fix Android CI Build Action** — Upgraded `android-actions/setup-android` to `v4` and pinned `packages: 'platform-tools'` to prevent build failures from Google's deprecation of the legacy `tools` SDK component.
- **Fix Reading Progress Property Type in Book Details** — Resolved TypeScript property mismatch (`progress_percent` -> `progressPercent`) in `BookDetailsDialog.tsx` to restore clean production builds.
- **Desktop Book Details Dialog Redesign** — Refactored the book details dialog on desktop to a cohesive two-column layout with 100% solid opacity, tactile 3D cover showcase (spine crease, page-block depth, ambient cover glow), quick format pills, and seamless metadata integration.
- **Minimal & Simple Continue Reading Dialog** — Completely overhauled the "Continue Reading" popup to be minimal, clean, and distraction-free, highlighting the current checkpoint, inline progress bar, and auto-focused primary resume button without visual clutter.
- **Reading Wrapped & Enhanced Statistics** — Introduced the Reading Wrapped modal featuring canvas-rendered shareable summary cards, comprehensive pages read and book completion tracking, and improved statistics persistence across sessions.
- **Desktop Free Space Context Menu Suppressed** — Suppressed the default browser context menu ("Back, Forward, Reload, Inspect Element") when right-clicking on empty background space in production builds, while preserving custom in-app menus and maintaining full DevTools inspection in dev mode.

# Release Notes (v1.0.7)

## Reader & UI Improvements

- **First-Class Chapter Bookmarks** — Added a 1-click Bookmark toggle button to the reader top bar (turning filled rose when bookmarked), a visual corner bookmark ribbon on bookmarked chapters, and a dedicated Bookmarks tab in the reader sidebar with direct chapter jumping and 1-click deletion. Exporting annotations to Markdown now includes a structured Bookmarks section.
- **Minimal Desktop Context Menu** — Right-clicking anywhere in the desktop reader opens an opaque, minimal context menu with actions for Bookmarks, Table of Contents, Highlights & Notes, Search in Book, Focus Mode, and Fullscreen. Kept strictly on desktop so Android long-press gestures continue using the native mobile selection toolbar.
- **Sidebar Tabs Single-Line Layout** — Refactored the reader sidebar tabs into a 5-column grid layout so Search, TOC, Bookmarks, Notes, and Highlights always render cleanly on one line. Expanded desktop sidebar width to 420px for optimal spacing.
- **AniList Desktop Grid Expansion** — Expanded the AniList browse and shelf grid containers on desktop to render 6 to 7 title cards per row.
- **Content Security Policy & Pronunciation Audio** — Enhanced CSP directives to permit `shiori-epub://` protocols and audio pronunciation endpoints for instant dictionary lookups.

# Release Notes (v1.0.4)

## UI & Animation Polish

- **Smooth Library Entrance & Line-by-Line Cascading Book Reveals** — Staggered line-by-line card entrance animations with smooth cubic-bezier easing (`0.4s cubic-bezier(0.16, 1, 0.3, 1)`), cover image cross-fade transitions, and single-layer view transitions to eliminate duplicate transition delays.
- **Shelf View UI Scaling & Alignment** — Scaled controls, comfortable touch targets, responsive search/sort/view toggles with tooltips, centered floating multi-select action bar, and fixed duplicated button labels.
- **EPUB Full Reading Mode & Width Recalibration** — True edge-to-edge full reading mode with 4–8px edge spacing, recalibrated reading widths (narrow 720px, medium 960px, wide 1280px, full 100%), and adaptive positioning for translation, definition, and note popups near screen bounds.
- **History & Reading Insights Overhaul** — Default visual grid cards view mode with tooltip integration, clean monochrome metric capsules, 30-day activity heatmap tooltips, and "Continue Reading" hover overlay.
- **Translation & Dictionary Instant Loading** — Fixed mutable state warning and streamlined dictionary and translation lookup handling.

# Release Notes (v1.0.3)

## CI / Release Pipeline

- **Android APK build no longer dies on the runner** — the Release workflow built both ABIs in one shot while the runner had ~14 GB free (NDK + Gradle + two cargo target trees); the runner killed the job mid-build twice (44 min / 1h51 in). The Android job now installs only the two ABIs actually built (drops x86/x86_64 toolchain targets), caches Rust dependencies, and builds one ABI at a time with the finished ABI's target dir freed before the next — bounded peak disk. Added a disk-headroom diagnostic step.

## Bug Fixes & Performance (inherited from v1.0.2)

- **Library Books No Longer Disappear in Large Libraries** — deterministic `b.id` sort tie-breakers in all paginated library list queries, an insert-stable keyset pagination cursor (`before_added_date`/`before_id`), and a content-aware cover-reveal observer in LibraryGrid.
- **Android Animation Jank Reduced** — instant section switches, framer-motion transform snapping, and `.is-android` CSS neutralization of expensive animations.

# Release Notes (v1.0.2)

## New Features

### Android Conversion & PDF Reader
- **"Convert to EPUB?" popup now shows on Android** — opening a PDF/MOBI/FB2/DOCX/TXT/HTML book on a device previously skipped the convert-or-open prompt entirely (an old Android bypass in `useBookOpen.ts` shadowed the purpose-built touch-friendly overlay in `ConvertOrOpenDialog`). The popup now appears on Android exactly as on desktop: Convert to EPUB (auto-import + recycle-bin, reader swaps to the EPUB) or Open as-is, remembered per book per session.
- **PDF reader is usable on a phone** — on Android the top bar was unreachable (hidden by default with no keyboard to reveal it) and the floating page arrows are `display:none` on mobile CSS, so a PDF opened with zero controls. The reader now mirrors the EPUB touch scheme: horizontal swipe turns pages, left/right edge-taps turn pages in page view, a center tap / double-tap / swipe-down reveals the top bar (zoom, TOC, search, settings). Desktop behavior unchanged (`PdfReader.tsx`).
- **Paragraph reflow for PDF → EPUB** — pdf-extract emits one physical line per line, so converted books had every wrapped line as its own `<p>` and page-line garbage. `split_pages_into_chapters` now unwraps lines with a median-width + lowercase-continuation heuristic (same family as the poppler path): full-width lines that end mid-sentence merge, short final lines of a paragraph merge, headings and title-page lines stay separate, and paragraphs never merge across pages (`conversion/formats/pdf.rs`).
- **Bounded conversion memory on Android** — the conversion engine ran 4 worker threads on devices too; a phone doing four PDF parses at once (whole files in memory) could OOM. Android now serializes conversions with a single worker — measured flat ~230 MB PSS during a real PDF→EPUB conversion (`lib.rs`).

## New Features

### Action Log (Privacy & Data) — An opt-in diagnostic trail you can turn on from **Settings → Advanced → Privacy & Data**. When enabled it records a rolling **10-minute** window of your actions (clicked control labels) and how the app responded (log lines and toast messages), then lets you **download it as a `.txt` file**. The download button unlocks only while the toggle is on and after at least **1 minute** of logging. The log is bounded, stored locally, cleared when you turn it off, and deliberately captures element labels and app messages only — never input values, credentials, or search text (`actionLogStore.ts`, `SettingsDialog.tsx`).

## Bug Fixes — Reader, Library & Backup/Restore

### Reader
- **Resume no longer lands a chapter early (continuous flow)** — Reading progress in the scrolling EPUB view is now saved by the chapter at the **viewport top**, not the largest-visible-area chapter tracked by the IntersectionObserver. Just after crossing a boundary the previous chapter can still cover more pixels; the old heuristic saved `chapter_{N-1}` at ratio ~1.0, so reopening dropped the reader at the bottom of the previous chapter — pronounced on short chapters and late-loading images. `flushProgressNow` now finds the loaded chapter element straddling `scrollTop` and computes the ratio against it (`PremiumEpubReader.tsx`).
- **MOBI/AZW3 progress math corrected** — The intra-chapter scroll term was divided by the chapter count an extra time, so the progress bar crawled (~0.25%/chapter on a 20-chapter book) and never reached 100%. All three write paths and the UI `globalProgress` now use `((chapterIndex + scrollRatio) / totalChapters) * 100`, and the on-load formula was aligned so scroll-based and chapter-based writes agree (`MobiReader.tsx`).
- **EPUB chapter titles show real labels** — `get_chapter` now resolves the human-readable Table-of-Contents label for a spine item instead of returning the internal spine `idref` (e.g. `id123`, `chapter1`), falling back to the id and then `"Chapter N"` only when no TOC entry matches (`epub_adapter.rs`).
- **Continuous view no longer jumps when trimming while scrolling down** — Appending a chapter that pushed the window past its cap sliced chapters off the top (above the viewport) without re-anchoring, yanking the reading position. The down-scroll path now captures the scroll anchor before the trim, matching the up-scroll compensation (`ContinuousEpubView.tsx`).

### Backup & Restore
- **"Everything" backup now includes Sources** — The full-snapshot path archived the database, covers, books and settings but silently omitted `sources.json` and Cloudflare sessions while still stamping the manifest with the `sources` category. It now exports source configuration through the same helper the selective path uses, so an Everything backup no longer loses (or misreports) online-source setup (`backup_service.rs`).
- **"Everything" backup honors "include credentials" (privacy)** — The full path snapshotted the raw database, so AniList/Prowlarr tokens were archived and restored regardless of the credentials toggle. When credentials are excluded, the snapshot's credential columns are now nulled at backup time, source secrets are redacted, and restore applies the same credential guard — matching the selective path's contract.
- **Full-snapshot restore honors the conflict policy** — A full-archive restore always wiped the live library even under `Skip`/`Keep both`, contradicting the UI's promise that "Skip leaves existing data untouched." Only `Overwrite` now replaces the library; `Skip`/`Keep both` merge additively (`INSERT OR IGNORE`), keeping existing rows and adding only new ones.
- **Accurate restore counts** — Junction (`books_authors`/`books_tags`) and shelf-membership rows that already existed were counted as "restored" under `Overwrite`/`Keep both` even though nothing was written. Identity-only rows that already exist are now counted as skipped, and the full-snapshot merge counts only rows actually inserted.

### Library
- **`get_next_book_in_series` no longer errors on a missing index** — A book with a series name but a NULL `series_index` made the "next in series" lookup fail outright. The current index is read as optional (defaulting to `0.0`), the "next" query skips NULL indices, and ordering tie-breaks on title/id (`library.rs`).
### Library Pagination & Android Performance
- **Library Books No Longer Disappear in Large Libraries** — Fixed the "some books don't show up until reload/section switch" bug (Android + desktop). Three compounding causes were fixed: (1) library list queries lacked the deterministic `b.id` sort tie-breaker (bulk-imported books share second-resolution `added_date` timestamps, so offset pages skipped/duplicated rows); (2) `loadMoreBooks` paginated by client book-count offset, so imports mid-scroll left permanent holes — replaced with an insert-stable keyset cursor (`before_added_date`/`before_id`) for the added_date sort plus server-side offset tracking for other sorts; (3) LibraryGrid's cover-reveal IntersectionObserver only re-synced on row-index changes, so remounted cards stayed invisible (opacity 0) until the window shifted — the sync is now content-aware with an immediate on-screen reveal safety net.
- **Android Animation Jank Reduced** — Section switches are instant on Android (no full-viewport motion crossfade), framer-motion transform springs snap via global `reducedMotion="always"`, and `.is-android` CSS neutralizes blur/shadow/shimmer keyframe animations. Desktop behavior unchanged.


## Bug Fixes & Reader Hardening

- **EPUB Silent Chapter Loss Fixed** — `get_chapter` now returns a typed `ChapterReadFailed` error instead of an empty page when a spine item fails to decode, and in-book `search` logs and skips undecodable chapters instead of dropping them invisibly (`epub_adapter.rs`).
- **Table-of-Contents Resolution** — Unresolved nav targets no longer collapse to chapter 0; `parse_nav_points` resolves to `Option<usize>` and emits an empty, non-navigable location when a target can't be matched. All internal epubcfi locators were unified to a single `epubcfi(/{idx})` shape.
- **Correct Resource Serving** — Added a shared `resolve_zip_path` resolver with true segment-stack path normalization (`chapters/../images/x.jpg` → `images/x.jpg`) and a unique-basename guard that refuses ambiguous filename-only matches. `get_resource` and `get_resource_mime` now resolve through the same path so bytes and MIME always agree on the underlying archive entry.
- **Reading Progress Integrity** — Removed the fabricated `total_pages = 100` fallback; an unknown page count now relies on the 95% completion threshold and is never persisted as a bogus total. Manually-set `on_hold`/`dropped` statuses are preserved like `completed`, so opening a book at 0% no longer resets a user's shelving (`reader_service.rs`).
- **Canonical Library Domain Classifier** — Introduced one shared `domain_where_clause` predicate (mirroring `search_service`) across `get_book_summaries_by_domain`, `get_books_by_domain`, and `get_total_books_by_domain`, with an explicit `manga_comics` arm and a safe non-empty fallback. Fixes trashed books reappearing under Manga and cross-domain leakage. The Home screens and `isMangaDomain` now share an exported `MANGA_FILE_FORMATS` constant and classify domain-first, eliminating the Books↔Manga "Recently Added" flicker.
- **Reader Tap-to-Scroll** — Edge taps in the continuous EPUB view now scroll by ~90% of the viewport (left = up, right = down); center taps toggle the UI. Removed the dead, never-mounted `GestureZones.tsx`.

# Release Notes (v2.3.59)

## Features & Improvements

- **Android Status Bar Safe-Space & Seamless Blending** — Restored `bars.top` safe padding in `MainActivity.kt` so top app controls (`Books`, `Manga`, `Filter`) never collide with status bar clock or battery icons. Matched `window.statusBarColor` and `window.decorView.setBackgroundColor()` to active theme hex with transparent webview background for 100% seamless color blending with zero rounded corners or dividing lines.
- **Android Soft Keyboard Note Card Positioning** — Added `.text-selection-toolbar--note-active` positioning in `TextSelectionToolbar.tsx` and `premium-reader.css` so note cards float to the top of the screen when typing on Android, keeping text inputs fully visible above the virtual keyboard.

# Release Notes (v2.3.58)

## Features & Improvements

- **Optimized More Section Menu Stagger Animation** — Updated `staggerChildren` from `0.2s` to `0.1s` (2x faster staggered icon entrance) in `BottomNav.tsx` and `Layout.tsx` so items load swiftly while keeping smooth entrance motion.

# Release Notes (v2.3.57)

## Features & Improvements

- **Seamless Edge-to-Edge Android Status Bar Blending** — Removed padding from Android's `decorView` in `MainActivity.kt` so the app background flows continuously right to the top edge of the screen with zero rounded corners or dividing lines under the status bar. Added dynamic luminance calculation (`isColorLight`) in `preferencesStore.ts` so status bar icons (clock, battery, 4G) automatically render crisp dark icons on light themes (cream, paper) and white icons on dark themes.
- **Fixed Shelves Search Input Alignment** — Replaced invalid Tailwind class (`pl-8.5`) with standard `pl-9` in `ShelfGrid.tsx` so search placeholder text and input cursor never overlap the magnifying glass search icon.

# Release Notes (v2.3.56)

## Features & Improvements

- **Android Selection & Note Gesture Locking** — Added `isSelectionOrNoteActive` and `isTouchOnSelectionOrModal` selection-lock utilities across reader components (`PremiumEpubReader`, `GenericHtmlReader`, `MobiReader`, `MangaReader`, `TextSelectionToolbar`). When selecting text or typing a note/choosing options on Android, swiping gestures, page turns, and top bar toggles are locked so touches do not accidentally flip pages or dismiss notes.
- **Revamped Android Collection Homepage Header** — Redesigned the Shelves (`ShelfGrid.tsx`) header for Android and mobile screens. Unified title, shelf count badge, and `+ New Shelf` button into a single compact top row, reduced outer padding, and unified search and filter chips into a tight control bar to eliminate wasted top space.

# Release Notes (v2.3.55)

## Features & Improvements

- **Dynamic Android Status Bar Theme Matching** — Added `ShioriAndroidTheme` JavascriptInterface in `MainActivity.kt` and updated `syncThemeColor()` in `preferencesStore.ts` so the Android status bar background dynamically matches active app themes (light cream, dark, catppuccin, paper) with adaptive dark/light status bar icons (clock, battery, 4G).

# Release Notes (v2.3.54)

## Features & Improvements

- **Fixed RSS Feed Delete Modal Placement on Android** — Centered the Delete Feed inline confirmation modal and elevated its z-index (`z-[100] flex items-center justify-center`) to prevent the Android bottom navigation rail from obscuring the Cancel and Delete action buttons.

# Release Notes (v2.3.53)

## Features & Improvements

- **Fixed Manga ZoomPanContainer Store Import** — Resolved missing `useMangaUIStore` import in `ZoomPanContainer.tsx` that caused `beforeBuildCommand` (`tsc -b && vite build`) compilation failures during Tauri release builds.

# Release Notes (v2.3.52)

## Features & Improvements

- **Fixed Statistics Book Pages and Reading Duration Tracking** — Fixed issue where closing a reader session before the 30-second heartbeat cycle left `duration_seconds` at 0 and dropped logged reading pages from `get_daily_reading_stats`. `end_reading_session` now automatically computes elapsed time and credits all pages read.
- **Accurate Full-Library Overview Metrics in Statistics View** — Fixed `StatisticsView` relying on the paginated 50-book window in `libraryStore`. Statistics now fetch the full library catalog directly via IPC so books read, manga read, mean rating, and top-read titles accurately reflect the entire user collection.
- **Minimalist Elevated Annotations UI for Desktop & Android** — Upgraded individual annotation cards with solid elevated card styling, subtle drop shadows, inline audio playback buttons, and tooltip-guided navigation actions.

# Release Notes (v2.3.46)

## Features & Improvements

- **Floating Glassmorphic Onboarding Header** — Added a sticky floating glassmorphic header bar across onboarding steps displaying live step progress badges (`Step X of Y`) and interactive step progress dots.
- **Instant "Skip Setup" Action** — Added a top-right `Skip Setup →` action button allowing users to bypass remaining setup steps directly into the Shiori library anytime.
- **Touch Haptics & Mobile Layout Polish** — Integrated subtle haptic vibration ticks (`triggerHaptic(30)`) on card selections across content choices and added responsive safe-area spacing for Android displays.

# Release Notes (v2.3.45)

## Features & Improvements

- **Redesigned Android Settings Navigation & Top-Left Close Button** — Added a prominent top-left Close button on the Android settings main screen, a Back arrow + Category Title navigation bar on category detail screens, and a top-right Close button to exit settings instantly from any detail view.
- **Touch-Friendly Mobile Category Cards** — Upgraded category menu items on mobile screens to rounded card surfaces (`rounded-2xl border border-border/50 bg-card/60`), styled icon badges, and tactile haptic vibration feedback.
- **CI & Cross-Platform Build Permission Fix** — Made `tauri-plugin-tts` non-optional on non-Linux targets (`Cargo.toml`) so permission `tts:default` is always registered regardless of build flags.

# Release Notes (v2.3.39)

## Features & Improvements

- **Fixed Piper Audio Asset URL Protocol Handling** — Wrapped local synthesized Piper TTS audio file paths with `convertFileSrc()` to eliminate HTML5 `<audio>` playback errors in WebViews and browser contexts.
- **Automatic Fallback to Web Speech API** — Added automatic fallback to System / Web Speech TTS if a Piper voice fails to synthesize or play, guaranteeing unbroken text-to-speech reading.
- **IPC Access Control & Error Handling** — Added `try-catch` error boundaries around `save_reading_progress` and reading progress batch IPC invokes to gracefully catch protocol or CORS access control issues.

# Release Notes (v2.3.38)

## Features & Improvements

- **Sleek 100% Opaque Glassmorphic Pill Text Selection Toolbar** — Redesigned the text selection menu on Android and Desktop into a solid, 100% opaque floating pill bar (`var(--bg-elevated)`) with zero background transparency bleed-through.
- **Unified Single-Row Action Controls & Haptics** — Replaced multi-row expand dropdowns and sharp hairline dividers with a single horizontal action pill containing Translate, Note, Highlight, Aloud, Define, and Copy with touch-friendly spacing and tactile haptic feedback ticks.

# Release Notes (v2.3.37)

## Features & Improvements

- **Android Touch & Gesture Reader Controls** — Implemented tap left/right page turns, center toolbar toggle, swipe left/right navigation, and tactile haptic vibration ticks (`navigator.vibrate`) across all readers on Android.
- **2-Pass DOM Text Matching & Automatic Sentence Highlighting for TTS** — Built 2-pass normalized text node index mapping (`sentenceHighlighter.ts`) that matches spoken text across line breaks, hyphens, and whitespace, with theme-adaptive gold focus highlights and auto-scrolling line centering.
- **Redesigned Single-Page Book Loading Skeleton Screen** — Created a full-page, theme-adaptive single-page skeleton screen with silky `shiori-shimmer` wave animation, matching exact reader text line heights, chapter titles, side navigation arrows, and top/bottom floating controls.
- **Android Online Download Manager & View Queue Toasts** — Enabled the Download Queue manager on Mobile/Android with a dedicated header action button and added interactive "View Queue" toast notifications whenever a book or manga download begins.
- **Gutenberg Image Proxy & Google Books Rate Limit Protection** — Routed Project Gutenberg cover images through `shiori-proxy` to fix 503/504 CDN load errors, added image fallback handling, and implemented cover caching with 60s backoff for Google Books API lookups.

# Release Notes (v2.3.36)

## Features & Improvements

- **Smooth Floating Dynamic Island Pill Topbar on Mobile & Android** — Replaced full-width square bar with a rounded floating pill topbar across mobile devices and Android, eliminating sharp corners and integrating seamlessly into reading themes.
- **Unified Mobile Reading Controls** — Populated topbar with direct one-tap access to Search, Table of Contents, Appearance Settings, and secondary action dropdown, eliminating empty space on mobile reader topbars.
- **Reader Settings Dropdown Polish & Clean Typography** — Refined reader settings appearance modal with smooth circular aesthetics, removed redundant nested scroll tracks, and ensured opaque, theme-consistent backdrop styling.
- **In-Book Search Engine & Chapter Title Resolution** — Upgraded book search with robust internal manifest ID filtering (e.g. `id1051`, `item01`) and preceding TOC chapter matching, ensuring clean chapter names rather than raw file IDs.
- **Theme-Adaptive Search Highlight & Single-Click Jump** — Replaced harsh neon search boxes with soft rounded theme-adaptive highlights (`color-mix`), added luminous jump pulse animation, and fixed two-tap navigation bug to jump instantly to the matched line on the first click across paginated and continuous flow readers.
- **Doodle & Drawing Mode Polish** — Redesigned the floating drawing toolbar with a mobile-responsive pill layout, compact color swatches, and width slider, preventing off-screen toolbar cutoff. Fixed drawing coordinate alignment and touch capture on Android and desktop.
- **Sidebar Tab Bar Polish** — Redesigned sidebar tabs as an interactive segmented pill control with responsive equal grid distribution, preventing text truncation or overflow on any viewport size.

# Release Notes (v2.3.34)

## Features & Improvements

- **Mobile Reader Menu & Android Fullscreen Cleanup** — Removed redundant fullscreen toggles on Android reader and manga topbars, and ensured the 3-dots action menu automatically resets and closes when navigating, changing books, or tapping actions.
- **Library Mobile Scroll-to-Top Positioning** — Positioned the scroll-to-top button on the left in the mobile Library view so it never collides with or hides behind the primary `+` Import floating action button.
- **Fixed "Read" Action in Shelves Section** — Unified book opening in Shelves view to route through global reader actions and dialogs, ensuring reading progress resumes smoothly and books open immediately on click.
- **Removed Shelves Horizontal Slider / Overflow** — Eliminated unwanted horizontal scrollbar track and layout protrusion across Shelves grid and book details.
- **High-Speed Project Gutenberg Catalog on Homepage** — Populated Online Books homepage rails (Trending, Sci-Fi, Classics, Fantasy/Adventure) with 100% verified Project Gutenberg books featuring direct CDN cover artwork and instantaneous direct Gutenberg EPUB downloads.

# Release Notes (v2.3.33)

## Features & Improvements

- **Production Build CSP & Online Cover Network Connectivity** — Upgraded Tauri CSP `connect-src` and `img-src` to allow external image CDN requests and `shiori-proxy:` schemes, ensuring covers in trending and subject rails load reliably in production desktop and mobile builds.
- **Robust Book Card Image Loading** — Enhanced `ModernBookCard.tsx` with resilient synchronous image state management and automatic Google Books cover fallback resolution.

# Release Notes (v2.3.32)

## Features & Improvements

- **High-Definition Online Books Spotlight Banner & Ambient Color Trail** — Added rich atmospheric color trail effect sampling book cover palettes across the spotlight banner, un-magnified true-proportion illustrated book artwork, and elevated 3D foreground book card with glossy highlights.
- **Dedicated Hero Book Banner Component** — Created `HeroBookBanner.tsx` for Online Books, isolating book banner presentation from Manga.
- **Seamless Manga Hero Banner Blending** — Added alpha gradient masking and ambient glow to `HeroMangaBanner.tsx`, eliminating sharp rectangular edges.
- **Google Books Primary Cover Resolver & 404 Localhost Proxy Fix** — Upgraded `fetchCoverForBook` to query Google Books API first with direct HTTPS support, resolving missing cover errors and avoiding invalid local proxy routing for public CDN book artwork.

# Release Notes (v2.3.31)

## Features & Improvements

- **Reader Sidebar Tab Reordering** — Reorganized reader sidebar navigation to `Search` → `TOC` → `Notes` → `Highlights` for immediate search-first access.
- **Android Online Books Action Routing** — Replaced "Read Now" with "Download Now" on Android across Online Books spotlight banner, search cards, side panels, and Gutenberg/LibGen details dialogs.
- **Responsive Mobile & Android Catalog Grids** — Upgraded book and manga grids to adaptive CSS Grid (`grid-cols-2 min-[480px]:grid-cols-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6`) eliminating awkward auto-fill wraps on mobile viewports.
- **Online Manga Detail & Carousel Polish** — Refined hero header typography, mobile cover sizing, touch-friendly chapter row margins, and full-bleed horizontal content rows on mobile.

# Release Notes (v2.3.30)

## Bug Fixes & Android Layout Polish

- **Theme-Aware Annotation & Definition Hover Tooltips** — Created `ReaderAnnotationTooltip` with dynamic reader theme color integration (`Black`, `Dark`, `Paper`, `Paper-Dark`, `Sepia`, `Light`), rendering words, IPA phonetic pronunciation, part-of-speech badge, audio player, numbered definitions with quotes/examples, translations, and markdown notes.
- **Circular Pill Highlights & Theme Blend** — Refined reader highlights and notes with smooth circular pill curves (`border-radius: 9999px`), theme ink multiplication (`mix-blend-mode: multiply` on paper/sepia/light), and smooth ambient pill rings for notes/vocabulary.
- **EPUB Page Transition System (Slide, Fade, Instant)** — Fixed page transition trigger in `PageFlipEngine` across chapter loads and navigation, providing silky-smooth Slide and Fade transitions with configurable speed.
- **Android Annotations Categories Filter Visibility** — Resolved mobile clipping of the `Categories` filter button in `AnnotationsViewAndroid` by wrapping filter chips in a smooth horizontal scroll container with non-shrinking pills and whitespace preservation.
- **Android & Desktop Series View Layout Polish** — Eliminated broken grid sizing and large list gaps by replacing fragile virtualizer measurement with clean responsive CSS Grid (`grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6`) and stacked list layouts, ensuring volumes are cleanly spaced and 2-column on mobile.
- **Series Volume Jump Navigation** — Improved volume/chapter jump scrolling with smooth native scroll alignment and glowing ring animation.

# Release Notes (v2.3.29)

## Features & Improvements

- **Shelf Aesthetics & Glassmorphism** — Streamlined empty shelf presentation with soft ambient radial backdrops and floating frosted glass icon vessels.
- **Dedicated Bookshelf Navigation Icon** — Created a bespoke `BookshelfIcon` in the desktop NavigationRail and mobile BottomNav for intuitive collection browsing.
- **Inline Details Banner & Theme Lighting** — Restored dynamic inline book details banner in shelves view with active theme accent illumination, triangle caret indicator, and smooth unclipped ambient shadows.
- **Input & Search Alignment** — Fixed search input icon padding and text overlap across shelf views.

# Release Notes (v2.3.28)

## Features & Improvements

- **Shelves Overhaul (Desktop & Android)** — 3D book spine mockups, dynamic cover fan stacks, rich empty cards with "+ Add Books" actions, 3-dot action menus, search & filter chips bar (`All`, `Favorites`, `Smart`, `With Books`, `Empty`), and sort dropdowns.
- **Smart Shelf Presets** — 1-click templates for Currently Reading, Top Favorites, Manga & Comics, Novels & Fiction, and Plan to Read in shelf creation.
- **Inside-Shelf View** — Added Grid vs. List view switcher, in-shelf search/sort, reading progress % badges, and batch multi-select book removal.
- **Platform Separation & Touch Polish** — Android touch isolation for History (`HistoryViewAndroid`), Annotations, and Shelf cards with touch targets (≥36px).
- **Safe-Area Inset & Navigation Clearance** — Unified safe-area insets (`env(safe-area-inset-*)`) and bottom clearance (`pb-28`) across Library, Shelves, Online Manga, Online Books, and fullscreen dialogs.
- **Performance Optimization** — Collapsed sequential progress checks in Home tab to `getReadingProgressBatch()`, eliminating 20 IPC roundtrips per load.

# Release Notes (v2.3.27)

## Bug Fixes

- **AnnotationsViewDesktop** — Fixed `QuoteCardDialog` props to use correct `open`, `onOpenChange`, and `annotationData` interface.
- **HistoryView** — Corrected `saveReadingProgress` calls from object literal to positional arguments.
- **MangaHome** — Fixed Book property names (`file_format`, `added_date`), switched to per-book `getReadingProgress`, and corrected `StatsBar`/`ContinueReadingCard` props.
- **BookDetailsDialog** — Added missing `ConvertToEpubMenuItem` import.
- **SeriesView** — Added null guards for series in `DesktopSeriesHeader` and `MobileSeriesHeader`.
- **OnlineBooksView** — Added missing `api` import from `@/lib/tauri`.
- **OnlineMangaView** — Fixed `setSearchQuery` to pass required `'manga'` kind argument.

# Release Notes (v2.3.26)

## Improvements & Fixes

- **Reading Experience & Keyboard Navigation** — Disentangled `PageUp`/`PageDown` (page screen scrolling) from `Arrow` keys (line scrolling and chapter turns) across all reading modes.
- **Enhanced Dictionary & Vocabulary Workflow** — Added theme-styled tooltips with backdrop blur to dictionary actions and automated graceful exit animations upon saving definitions directly to notes/vocabulary.
- **Default Desktop Font Scaling** — Set default desktop book reader font size to 24px with enhanced typography scaling up to 48px.
- **Navigation & Library Polish** — Maintained clean desktop navigation hierarchy, enhanced book and manga cover sizing, reading analytics hero statistics, and mini activity heatmap.

# Release Notes (v2.3.25)

## Improvements

- **Source Health Checks** — Every online source now exposes a health status (Available / Unavailable / Blocked / Rate limited / Unknown) with a manual Check button in Settings → Online Sources; checks are conservative and never poll in the background.
- **Backend Source Enable/Disable** — The enable toggles now sync to the backend registry; disabled sources are rejected at the command layer (search, browse, chapters, pages, downloads, image proxy).
- **Structured Source Errors** — Sources now return typed errors (Network / Timeout / NotFound / RateLimited / AccessDenied / CloudflareChallenge / Parser / InvalidResponse) with friendly, human-readable messages instead of raw status codes.
- **Graceful Cloudflare Handling** — When a source requires browser verification, the app now detects it and explains it instead of retrying blindly. A **Verify in browser** button in the error panel lets you solve the challenge yourself (user-initiated, visible browser only — no automation). The previous automatic bypass machinery (headless stealth harvest, Turnstile auto-click, auto-solve windows, Playwright daemon) was removed in line with the security policy.
- **ToonGod Adapter Hardening** — Fetches through the shared Cloudflare-aware HTTP client (windowless), with 10-minute TTL caching for search and chapter lists.
- **MangaFire Adapter Hardening** — Health probe, structured error mapping, plain-HTTP XHR fast path with stored session cookies.
- **Shared Source Cache Module** — TTL-bounded generic cache used by both adapters.

## Testing

- Wiremock integration tests for ToonGod (search, popular, latest, chapters, pages, 403/404/429 mapping, cache single-fetch assertion) and registry enable/disable; 269 lib tests + 14 integration tests, all offline.

# Release Notes (v2.3.24)

## Improvements & Fixes

- **Direct Online Manga Library Navigation** — Clicking any online manga in your library directly opens that manga's full details and chapter list view instead of the generic browse homepage.
- **MangaFire Primary Source & Badge** — Set MangaFire as the top primary source across AniList import sync and updated library card badges to display MangaFire with quick-open actions.
- **High-Performance MangaFire Desktop RPC** — Connected the background Playwright browser daemon to MangaFire RPC requests with mutex locking and increased transfer chunk sizes, preventing timeout errors during parallel browse queries.
- **Scrollbar Consistency** — Enabled clean, theme-adaptive custom scrollbars across AniList Profile subviews, Dashboard, Reviews, Activities, Manga details dialogs, and Settings tabs.

# Release Notes (v2.3.23)

## Improvements & Fixes

- **Live Backup & Restore Progress with ETA** — Added real-time progress events from the Rust backend during backup creation and restoration, displaying percentage, processed items count, stage updates, and dynamic estimated time remaining.
- **Enhanced Sidebar Visual Hierarchy** — Fine-tuned desktop navigation sidebar layout to reach the bottom seamlessly, open all category groups by default, and scaled nested sub-item icons (16px) with clean row spacing for a clear subpart hierarchy.
- **Smooth Series Hero Banner** — Replaced sharp image division seams in manga and series detail views with full-width background coverage and multi-stop gradient masks.

# Release Notes (v2.3.22)

## Improvements & Fixes

- **AniList Profile & Activity Views** — Fully refreshed AniList user profile, activity feed, social tabs, and manga statistics views with theme-adaptive cards, smooth gradients, and Android-friendly touch targets.
- **AniList Reviews & Forum Discussions** — Added support for reading and opening AniList reviews as well as user forum discussion threads with rich previews and metric counters.
- **Redesigned AniList Import Dialog** — Upgraded the AniList manga import dialog to a spacious multi-column poster grid with high-resolution covers, live filters, and quick bulk actions.
- **Multi-Source Online Manga Fallback** — Added fast MangaDex lookup with resilient multi-source fallbacks (MangaFire, ToonGod, ManhwaRead) and timeout protection during AniList library sync.
- **Live Sync Dashboard** — Revamped the import progress view into an immersive split-canvas dashboard with a large hero cover showcase, smooth progress bar, and real-time sync queue.

# Release Notes (v2.3.17)

## Improvements & Fixes

- **Theme-Adaptive Custom Tooltips** — Replaced OS-level rectangular tooltips with rounded, frosted Radix tooltips with smooth entry animations.
- **Dynamic Reader Theme Matching** — Reader tooltips now reactively match the active reader theme (Sepia, Paper, Dark, OLED, Light) with matching palette backgrounds, text, and border styling.
- **Streamlined Menu Tooltips** — Cleaned up tooltips on menu dropdown items that already display visible text labels, keeping floating tooltips strictly on icon-only navigation and toolbar buttons.
- **Provider & Layout Safety** — Mounted `TooltipProvider` at the root and reader layout to ensure seamless tooltip rendering across all views and dialogs without runtime crashes.

# Release Notes (v2.3.15)

## Security

- **XSS chain closed** — AniList description HTML is now DOMPurify-sanitized in both detail views; RSS article links open in the system browser instead of hijacking the app webview; search-term highlighting HTML-escapes matches; backup restore only writes allow-listed `shiori-` localStorage keys; the debug store handle (`__PREFERENCES_STORE__`) is no longer exposed in production builds; pasted AniList tokens are shape-validated with clear errors instead of silently dropped.
- **SSRF hardening** — `is_safe_url` now blocks link-local (`169.254.0.0/16`), loopback `127.0.0.0/8`, CGNAT, IPv4-mapped IPv6, IPv6 loopback/link-local/ULA, and multicast ranges; fetches re-resolve DNS and pin the resolved public IP, and every redirect hop is re-validated; the guard is now applied to the manga image proxy, cover preview, Cloudflare image proxy (with host-match + cookie confinement), Discord resolve, ToonGod webview navigation and scraper chapter fetches; image proxies cap response size (25MB) and malformed URLs error instead of panicking.
- **Arbitrary file-write fixed** — annotation export (`write_text_to_file`) rejects NUL bytes, `.`/`..` segments and separator-terminated paths; Calibre conversion restricts `output_format` to alphanumerics; torrent downloads sanitize attacker-controlled filenames (CJK/space/multi-file paths preserved); library migration targets are confined to app-owned directories; `update_book` and background scans validate paths like `add_book` does.
- **Backup restore zip-slip fixed** — archive entries with traversal/absolute/NUL names are skipped and counted; restored database paths are validated (absolute, no traversal, parent must exist) so a crafted backup can no longer write outside extraction roots.
- **CSP tightened** — `script-src` drops `'unsafe-inline'` (no inline scripts exist; all three `eval` uses run in remote webviews, unaffected); dead scraper domains removed from `connect-src`; `fs:read-all` capability removed (zero usage); dev builds get a CSP meta tag.
- **Android update channel** — APK downloads are confined to GitHub release URLs, capped at 600MB, and SHA-256-verified against the release asset digest before install; release builds disable cleartext HTTP (debug keeps it for the dev server); `android:allowBackup` is disabled so the token-bearing database never leaves the device via adb/Drive backups.
- **Secrets & queries** — SQL limits from the frontend are clamped (0–1000); smart-shelf LIKE rules escape `%`/`_`; decompression bomb surfaces in FB2/MOBI/zip entry reads are capped; `embed_local_image` only inlines image-extension files ≤25MB; conversion temp dirs use 0700 `TempDir`; CBR extraction verifies all paths stay inside its temp root; poisoned-mutex unwraps replaced with `into_inner`; error messages no longer leak absolute paths.

## Bug Fixes

- **Migration data integrity** — v29 no longer drops six v8 preference columns (page-flip, paper-theme, doodle, adaptive-mode) on rebuild; new guarded v46 migration re-adds them for existing databases; v22 rebuild keeps the primary key and CHECK constraints; v5 normalizes lowercase conversion-job statuses so pre-v5 queued jobs resume correctly.
- **Misc** — shelf queries no longer return stale defaults for new book fields; trashed books stay visible in shelves as before (query parity across listing paths); conversion temp artifacts are cleaned up automatically.

# Release Notes (v2.3.12)

## Improvements

- **Smooth Advanced Filter Tab Transitions** — Switching between General, Metadata, Organization, and Status tabs now fades and glides content in with spring-animated sidebar pill highlights and a cross-fade panel transition.
- **Custom Theme-Aware Date Picker** — The calendar date picker now fully responds to pointer events inside Radix dialogs; selecting a date works correctly on all platforms.
- **Rating Section Layout** — Min/Max rating rows in Advanced Filters are now stacked full-width with a numeric value badge, preventing star rows from being clipped at the dialog edge.
- **Hidden Scrollbars** — Scrollbar sliders are now hidden across the main content area, Home section, filter panels, and dialogs while preserving full scroll functionality.
- **Collection Pills Redesign** — Favorites, Reading, Completed, and On Hold pills on the Home dashboard use `rounded-full` with proper padding so border outlines are always crisp and unclipped.
- **Theme Persistence Fix** — Fixed a `ReferenceError: Can't find variable: isDarkTheme` that blocked theme switching during onboarding and from the settings panel.
- **Recommended Section Icon** — The Recommended widget now shows a `ThumbsUp` icon instead of the generic Sparkles icon.

# Release Notes (v2.3.11)

## Improvements

- **Warmer Sepia Theme** — The Sepia palette has been richer and cozier: deeper golden parchment background (`hsl(36 50% 84%)`), warm cream book paper cards, and ultra-rich roasted coffee ink text. The theme now feels like a real vintage book rather than a plain off-white page.
- **Dialog Backdrop Blur** — All dialogs (Delete, Export, Settings, Metadata, etc.) now apply a clear `backdrop-filter: blur(12px)` with a comfortable semi-transparent dim behind them, so the library is softened instead of remaining fully visible or over-saturated.
- **Consistent Warning & Status Text Contrast** — Amber/warning banners (`bg-amber-500/10 border-amber-500/30 text-amber-900 dark:text-amber-200`), success badges (`text-emerald-800 dark:text-emerald-400`), and info alerts use proper high-contrast color pairs for both light/sepia and dark/OLED themes across AniList settings, backup restore, and storage mode indicators.

## Bug Fixes

- **No "Convert to EPUB" for comic archives** — CBZ and CBR formats no longer show the "Convert to EPUB" option in context menus or batch conversion, since comic archives are not convertible to EPUB.

# Release Notes (v2.3.10)

## Bug Fixes
- **Windows packaged builds: "Test Voice" failed with "Failed to initialize eSpeak-ng (code 0)"** — Tauri's canonicalized executable path carries a `\\?\` verbatim prefix on Windows, which espeak-ng's file APIs reject. The prefix is now stripped (`\\?\C:\` → `C:\`, `\\?\UNC\` → `\\`) before `PIPER_ESPEAKNG_DATA_DIRECTORY` is set, so bundled espeak-ng data resolves correctly in installed NSIS builds.

## Improvements
- **Real application logging** — Shiori now initializes `tauri-plugin-log` at startup, writing to `app_log_dir()/logs/shiori.log` (plus stdout). Piper/TTS diagnostics (resolved espeak-ng data path, searched candidates) are now visible in release builds on all platforms, including Windows where the console is hidden.

# Release Notes (v2.3.9)

## Improvements
- **Theme-aware notification toasts** — Sonner toasts and notification popups now adapt their colors to the active app theme instead of using a fixed dark navy style.
  - **Sepia / Light** (`[data-theme="white"]`): Warm Japanese parchment background (`#FAF6EC`), espresso ink text, sienna info badges, forest green success, ochre gold warning, terracotta error, and a soft warm shadow.
  - **OLED Midnight** (`[data-theme="black"]`): Pure pitch black (`#000000`), crisp white text, semi-transparent white border, and electric violet / neon emerald / radiant gold / vibrant coral type icons.
  - **Premium Dark** (`[data-theme="premium-dark"`): Deep obsidian charcoal (`#121218`), cool cream text, amber info, emerald success, amber warning, and crimson error icons.
- **Chapter Selector** — portaled to `document.body` on desktop (centered modal just below topbar) and a full bottom-sheet drawer on Android/mobile; no more Popper-flip collisions or out-of-bounds positions on either platform.
- **Floating Page Number icon** — replaced hash `#` with `FileDigit` icon on desktop to match the rest of the app.
- **Continuous Chapter Flow icon** — replaced the Sparkles icon with `Infinity` in both the sidebar and advanced settings panel for a clearer visual metaphor.

## Bug Fixes
- Fixed chapter list appearing upside down / outside viewport bounds on Android.
- Fixed syntax error in `MangaReaderHeader.tsx` that caused Vite's react-babel plugin to fail (`Unexpected token` at closing parenthesis).
- Fixed React hook-order error in `AdvancedSettingsPanel` caused by conditional hook calls.

# Release Notes (v2.3.5)

##  Performance
- **Scan/import cheap-first dedup** — rescanning a library no longer re-parses files or re-renders covers for books already known; scanning uses a bounded 3-thread pool.
- **Query layer** — new indexes for domain, reading status, trash, and progress; FTS is no longer reindexed on every reading-progress save; multi-word search fixed; formats lowercased for matching; bounded random sampling for recommendations; bucket-based duplicate finder.
- **Memory** — no whole-file reads: file-backed zip probing, CBZ/CBR cover reads touch a single entry, EPUB output streams, a decode-bomb guard, and lazy PDF text.
- **UI thread** — search, cleanup, thumbnail generation, and 10 more commands moved off the main thread.
- **Frontend** — search debounce, import payload cap, reader chapter cache, grid/page stability, per-download store subscriptions.

##  Bug Fixes
- **Backup restore is transactional** — a failed restore can no longer leave a half-wiped library.
- **Corrupt zip no longer panics** — malformed archives are handled gracefully.
- **Cancelled conversions stay cancelled**, and conversion workers survive panics instead of dying.
- **Temp files cleaned up** after conversions; stub conversions removed from the matrix.
- **Migrations no longer re-run on every startup**; the Cloudflare daemon is cleaned up.
- **Cover cache invalidation** fixed; MOBI/EPUB page-count display corrected.

##  Notes
- EPUB `page_count` is now chapter-based (spine length); MOBI `page_count` is `None` (word-scan removed).
- Full test suite green: 290 backend + 135 frontend tests.

# Release Notes (v2.3.3)

##  Bug Fixes
- **Android APK build fixed** — `createFileInTree` in the SAF plugin passed an unguarded nullable `mimeType` into `DocumentFile.createFile`, failing `:tauri-plugin-android-saf:compileReleaseKotlin` and blocking the release workflow's APK; coalesced to `*/*` default. The APK from v2.3.3 is the first to include the open-with ingestion and SAF Mode B features (v2.3.0/v2.3.2 desktop builds shipped without the Android artifact).

# Release Notes (v2.3.0)

##  New Features & Improvements
- **"Open with Shiori" ingestion (Android)** — file associations for epub/pdf/cbz/mobi/azw3/fb2: opening a book copies it into the managed library, indexes it (cover + metadata), and delete removes it; outcomes surface as toasts on launch/foreground; magic-byte sniffing handles extension-less content:// URIs.
- **SAF Mode B (Android)** — a user-chosen durable library folder via SAF that survives uninstall; one-time migration of managed books. App-private storage remains the default (wiped on uninstall — stated in the settings UI).
- **Selective backup/restore** — per-category selection (library/annotations/progress/preferences/sources/rss/covers/books), credentials off by default, conflict policy (skip/overwrite/keep both), uuid/hash re-linking, and a restore report. Old backups still restore (manifest v2, v1 treated as Everything); full backup/restore behaves like before.
- **Managed-book cleanup** — books owned by Shiori are removed from disk on delete instead of lingering.

##  Bug Fixes
- **Deleted books stay deleted** — a tombstone table (`deleted_books`) is written on permanent removal (recycle-bin-off delete, permanent delete, empty trash, 7-day auto-purge), so rescan/folder-watch no longer resurrects deleted books; managed (Shiori-owned) files are removed on delete. Explicit re-import of a tombstoned file prompts "Import anyway?" (clears the tombstone and re-imports); scans skip it silently.

##  Known Limitations
- No retroactive tombstones: books already resurrecting before this release can't be recovered automatically.
- Mode A folder is wiped on uninstall — use Mode B or backups.
- Android open-with and SAF Mode B need verification on a real device (emulator/desktop-tested code paths).
- The current library storage mode isn't shown after restart until a read command lands (cosmetic, tracked).

# Release Notes (v2.2.2)

##  New Features & Improvements
- **Android: keep screen on while reading** — the screen no longer dims mid-chapter (reader setting, default on).
- **Batch convert to EPUB** — multi-select books in the library → "Convert to EPUB" converts all, imports each and moves the originals to the recycle bin (per-book status in the dialog).
- **Bulk "Add to Shelf"** — assign multiple books to a shelf from the multi-select toolbar.
- **Download queue panel** — a Downloads slide-over shows every active book download with live progress (percent + MB); LibGen/Gutenberg register their titles.
- **Statistics: weekly trend chart** — pages-read and reading-time bars from real daily stats; reading-goal reached toast + badge.
- **MangaFire memory bound** — chapter/page caches capped at 50 series.

##  Bug Fixes
- `empty_trash` now also removes orphaned converted-EPUB files (only files no book references).
- Fixed a broken reference in OnlineMangaView (download-all button) and a missing reader-settings setter type (tsc clean).

# Release Notes (v2.2.0)

##  New Features & Improvements
- **Native multi-format reading**: PDF, MOBI, AZW3, DOCX, FB2, TXT, HTML and Markdown books now open in their original format — no more forced "Convert to EPUB" on open. Markdown (.md) is a fully supported new format (import, read, convert).
- **Convert-or-Open dialog**: opening a non-EPUB book offers "Convert to EPUB for the best reading experience" or "Open as-is" (per-book choice remembered for the session).
- **Convert to EPUB improvements**: live conversion percentage with stage labels; converted EPUB is auto-imported into the library and the original is moved to the recycle bin to avoid duplicates; the reader automatically swaps to the converted EPUB.
- **High-fidelity EPUB conversion**: real chapter/TOC/metadata/image extraction for every format (MOBI/AZW3 via the reader pipeline — 34 clean chapters vs. one giant blob before; PDF with line-based heading detection, no body text in titles, Info-dict title/author and embedded cover; DOCX with correct title/author; TXT with title heuristics; FB2/HTML/MD chapter structure). RSS "Generate Daily EPUB" output fixed and validated.
- **PDF reader matches the EPUB experience**: same topbar layout and controls, theme-adaptive pages (dark/black themes invert white PDFs, sepia/paper warm tints), typography settings applied to the text layer, "Page X of Y" indicator.
- **Book covers for every format**: embedded cover extraction for DOCX (first image) and FB2; Google Books → Open Library online lookup fallback when a book has no embedded cover.
- **Fixed the pdf.js worker**: worker bundled via Vite's worker pipeline + CSP worker-src + version-aligned pdfjs-dist — PDFs load reliably in built apps (previously stuck on "Rendering PDF Document…").

##  Bug Fixes
- MOBI: real decoder fixes — PalmDOC decompression (record padding, invalid matches), compression-2 books without huffman tables, hybrid UTF-8/cp1252 text decoding, vendored HUFF/CDIC decoder for huffman-compressed books. Garbled text is gone.
- DOCX: minimal-but-valid .docx files open and convert correctly (direct ZIP/XML fallback); corrupt files give a clean error.
- "Book N not opened" errors: TOC/chapter queries now lazy-open the book from the database — races on open are gone for every format.
- HTML/FB2/MOBI reader flicker on chapter change fixed (mount-effect churn guard + stale-response tokens); PDF endless loading loop fixed (same root cause class).
- EPUB conversion encoding: a byte-wise UTF-8 mangling bug corrupted every converted book ("â€™" mojibake) — all conversions are now byte-perfect.
- Light mode: "Convert to EPUB" menu item now visible on light themes.
- Android: convert-or-open dialog skipped on Android (Radix portal touch issues); verified with a full APK build, install and launch smoke test on an emulator.
- Converted EPUBs are written to a durable app-data location (survive reboots) and reliably auto-import (fixed a race where the 100% progress event skipped the import).

# Release Notes (v1.62.0)

##  New Features & Improvements
- **Auto-Updates**: Added background automatic update checking on startup!
  - **Desktop**: Automatically checks for updates and prompts you to install via the Tauri updater.
  - **Android**: Automatically checks the latest GitHub release and prompts you to download the newest `.apk`.
- **Text-to-Speech (TTS)**: Added a chapter-wise "Start Reading" button to Epub settings, allowing you to seamlessly start reading from the beginning of the current chapter without needing to highlight text.
- **Manga Reader - Floating Page Number**: Added a non-intrusive, theme-adaptive floating page number at the bottom of the manga reader to help you track your progress.
- **Manga Reader - Mobile UX**: Streamlined the Manga sidebar on Android, moving complex settings to the Advanced Settings panel to keep the interface smooth and lightweight.
- **Epub Reader - Mobile**: Disabled double page view for Android devices.

##  Bug Fixes
- Re-added the missing TTS controls/doodle icon on both Desktop and Android interfaces.
- Fixed the visual glitch and lingering loading spinner when switching from online books to online manga by implementing smooth skeleton loading screens.
