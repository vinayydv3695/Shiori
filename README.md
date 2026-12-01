<div align="center">
  <img src="public/logo.png" alt="Shiori Logo" width="136" />

  <h1>Shiori</h1>

  <p>
    <strong>An offline-first library and reading platform for books, manga, comics, and RSS digests.</strong><br />
    Zero accounts, zero telemetry, local-first storage backed by Rust, SQLite FTS5, and Tauri 2.
  </p>

  <p>
    <a href="https://github.com/vinayydv3695/Shiori-releases/releases"><img src="https://img.shields.io/github/v/release/vinayydv3695/Shiori-releases?label=RELEASE&style=for-the-badge&color=9a3412" alt="Latest Release" /></a>
    <a href="https://github.com/vinayydv3695/Shiori/actions/workflows/release.yml"><img src="https://img.shields.io/github/actions/workflow/status/vinayydv3695/Shiori/release.yml?branch=main&label=BUILD&style=for-the-badge&color=15803d" alt="Build Status" /></a>
    <a href="https://github.com/vinayydv3695/Shiori-releases/releases"><img src="https://img.shields.io/github/downloads/vinayydv3695/Shiori-releases/total?label=DOWNLOADS&style=for-the-badge&color=0369a1" alt="Total Downloads" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/LICENSE-GPL--3.0-b91c1c?style=for-the-badge" alt="GPL-3.0 License" /></a>
  </p>
  <p>
    <a href="#installation"><img src="https://img.shields.io/badge/PLATFORM-WINDOWS%20%7C%20MACOS%20%7C%20LINUX%20%7C%20ANDROID-1e293b?style=for-the-badge" alt="Supported Platforms" /></a>
    <a href="#architecture--stack"><img src="https://img.shields.io/badge/STACK-TAURI%202%20%7C%20REACT%2019%20%7C%20RUST-4338ca?style=for-the-badge" alt="Tech Stack" /></a>
    <a href="https://discord.gg/nS7g56mab"><img src="https://img.shields.io/badge/DISCORD-COMMUNITY-5865F2?style=for-the-badge&logo=discord&logoColor=white" alt="Discord Community" /></a>
  </p>

  <p>
    <a href="#showcase">Showcase</a> &bull;
    <a href="#features">Features</a> &bull;
    <a href="#supported-formats--integrations">Formats &amp; Sources</a> &bull;
    <a href="#installation">Installation</a> &bull;
    <a href="#architecture--stack">Architecture</a> &bull;
    <a href="#contributing">Contributing</a>
  </p>

  <br />

  <img src="docs/demo_assets/home.webp" alt="Shiori Home Dashboard" width="92%" />
</div>

---

## Showcase

<table>
  <tr>
    <td width="50%" align="center">
      <strong>Book Reader &amp; Vocabulary Lookup</strong><br /><br />
      <img src="docs/demo_assets/epub_reader.webp" alt="Shiori EPUB Reader with inline vocabulary definition" />
    </td>
    <td width="50%" align="center">
      <strong>Manga &amp; Comic Surface</strong><br /><br />
      <img src="assets/mangareader.png" alt="Shiori Manga Reader with single, strip, and webtoon modes" />
    </td>
  </tr>
</table>

<details>
  <summary><strong>More Desktop Views</strong> (Library Grid, Shelves, Themes, Online Sources, RSS, TorBox, AniList)</summary>
  <br />

| Library Grid | Collection Shelf |
| :---: | :---: |
| ![Library Grid](docs/demo_assets/library_grid.webp) | ![Collection Shelf](docs/demo_assets/shelf_detail.webp) |

| Book Reader | Series View |
| :---: | :---: |
| ![Book Reader](assets/bookreader.png) | ![Series View](assets/seriesview.png) |

| Online Books | Online Manga |
| :---: | :---: |
| ![Online Books](assets/onlinebooks.png) | ![Online Manga](assets/onlinemangacard.png) |

| RSS Digests | TorBox Cloud |
| :---: | :---: |
| ![RSS Feed](assets/rssfeed.png) | ![TorBox](assets/torbox.png) |

| AniList Sync | Home (Dark) |
| :---: | :---: |
| ![AniList](assets/anilist.png) | ![Dark Home](assets/home.png) |

| OLED Midnight Theme | Sepia Theme |
| :---: | :---: |
| ![OLED Midnight](assets/oledmidniht.png) | ![Sepia](assets/sepia.png) |

</details>

<details>
  <summary><strong>Android Mobile Views</strong> (Reader, Library, Discovery, RSS, AniList)</summary>
  <br />

| Home | Library | Series | Manga Reader |
| :---: | :---: | :---: | :---: |
| ![Android Home](assets/home.jpg) | ![Android Library](assets/library.jpg) | ![Android Series](assets/seriesview.jpg) | ![Android Manga Reader](assets/mangareading.jpg) |

| Book Reader | Online Books | Online Manga | RSS Feed |
| :---: | :---: | :---: | :---: |
| ![Android Book Reader](assets/bookreading.jpg) | ![Android Online Books](assets/onlinebook.jpg) | ![Android Online Manga](assets/onlinemanga.jpg) | ![Android RSS](assets/rssfeed.jpg) |

| AniList | AniList Home | Annotations |
| :---: | :---: | :---: |
| ![Android AniList](assets/anilist.jpg) | ![Android AniList Home](assets/anilsithomepage.jpg) | ![Android Annotations](assets/annonations.jpg) |

</details>

---

## Features

| Area | Capabilities |
| :--- | :--- |
| **Dedicated Readers** | Custom book surface (Sepia, OLED Midnight, light/dark themes, typography controls, inline dictionary/vocabulary lookup, TTS playback) and manga/comic surface (Single, Strip, Webtoon, Manhwa, Comic layouts). |
| **Library & Search** | Local SQLite database with FTS5 full-text indexing across titles, metadata, and annotations; nested collections, tags, favorites, series auto-grouping, folder watching, and duplicate detection. |
| **Annotations & Study** | Categorized highlights, margin notes, bookmarks, searchable annotation hub, export workflows, and optional AI summarization/translation (OpenAI, Anthropic, or local Ollama). |
| **Format Conversion** | Persistent background conversion queue (`tokio` worker pool) converting imported documents and archives to clean EPUB or PDF with job state recovery. |
| **Online Discovery & Debrid** | Pluggable Rust source connectors for public-domain catalogs, web serials, and manga providers, plus TorBox cloud caching/download queue management. |
| **RSS to EPUB** | Scheduled RSS/Atom feed fetching (`tokio-cron-scheduler`) that compiles daily reading digests directly into your library. |
| **Analytics & Sync** | Local session telemetry (streaks, daily duration, per-book stats), AniList GraphQL tracker sync, optional WebDAV remote backups, and Discord Rich Presence. |
| **Privacy & LAN Sharing** | No developer servers, no analytics SDKs, and explicit network allowlists; share individual books over LAN via an embedded Axum HTTP server with QR codes, Argon2 passwords, and expiry limits. |

---

## Supported Formats & Integrations

### File Formats

| Category | Formats | Notes |
| :--- | :--- | :--- |
| **E-Books & Documents** | `EPUB`, `PDF`, `MOBI`, `AZW`, `AZW3`, `PRC`, `DOCX`, `FB2`, `FBZ`, `RTF`, `HTML`, `XHTML`, `TXT`, `MD` | Native parsing and background normalization to EPUB/PDF |
| **Manga & Comics** | `CBZ`, `CBR`, `ZIP` | Archive image extraction (`CBR` requires optional `unrar` feature) |
| **Audio** | Common audiobook containers (`lofty` / `symphonia`) | Local metadata parsing and audio decoding support |

### Online Sources & Optional Services

> Network calls to third-party sources and services only occur when you explicitly browse, query, or configure credentials. See [`PRIVACY.md`](PRIVACY.md) for details.

| Category | Built-in Integrations |
| :--- | :--- |
| **Books & Serial Fiction** | Open Library, Project Gutenberg, Anna's Archive, LibGen, Royal Road, Scribble Hub, Torrents-CSV |
| **Manga & Manhwa** | MangaDex, MangaFire, ToonGod, Toonily, ManhwaRead, ManhwaHub, ToonTop, Weebrook, Nyaa |
| **Trackers, Debrid & Sync** | AniList (OAuth), TorBox (API key), WebDAV backup/sync, Microsoft Edge TTS, Discord RPC, OpenAI / Anthropic / Ollama |

---

## Installation

### Prebuilt Binaries

Prebuilt installers and mobile packages are published on **[Shiori Releases](https://github.com/vinayydv3695/Shiori-releases/releases)**:

| Platform | Package | Install / Notes |
| :--- | :--- | :--- |
| **Windows** | `.exe` (NSIS) | Standard Windows desktop installer |
| **macOS** | `.dmg` | Universal / Apple Silicon (`aarch64`) and Intel (`x86_64`) builds |
| **Linux (Arch)** | `shiorii-bin` / `shiorii-git` | `yay -S shiorii-bin` (or `yay -S shiorii-git`) via AUR |
| **Linux (Debian / Ubuntu)** | `.deb` | `sudo apt install ./Shiori_<version>_amd64.deb` (requires WebKitGTK) |
| **Linux (Fedora / RHEL)** | `.rpm` | `sudo dnf install ./Shiori-<version>-1.x86_64.rpm` |
| **Linux (Universal)** | `.AppImage` | `chmod +x Shiori_<version>_amd64.AppImage && ./Shiori_<version>_amd64.AppImage` |
| **Android** | `.apk` | Signed split-ABI APKs with native Storage Access Framework (SAF) support |

### Build from Source

**Prerequisites:** Node.js 18+, Rust stable toolchain (`1.80+`), and [Tauri v2 system dependencies](https://v2.tauri.app/start/prerequisites/).

```bash
git clone https://github.com/vinayydv3695/Shiori.git
cd Shiori
npm install

# Run desktop app in development mode
npm run dev

# Build production application bundle
npm run build
```

Useful verification commands:

```bash
npm run test                  # Run Vitest frontend unit suite
npm run lint                  # Run ESLint across TypeScript sources
npm run test:source-bridges   # Validate online source bridge contracts
npm run test:cf-verification  # Run Cloudflare verification & Android boundary checks
cd src-tauri && cargo test    # Run Rust backend unit & integration tests
```

---

## Architecture & Stack

Shiori uses a local-first desktop and mobile architecture where React UI state communicates over Tauri IPC with Rust domain services and a bundled SQLite FTS5 database. For component diagrams and data flow details, see [`docs/architecture.md`](docs/architecture.md).

| Layer | Technologies |
| :--- | :--- |
| **Desktop & Mobile Shell** | Tauri 2 (`tauri`, `tauri-plugin-store`, `tauri-plugin-dialog`, custom Android SAF plugin) |
| **Frontend** | React 19, TypeScript, Tailwind CSS, Zustand |
| **Backend Runtime** | Rust (`edition = 2021`), Tokio, Reqwest (`rustls`), Axum, `tokio-cron-scheduler`, `wasmi` |
| **Persistence & Search** | Bundled SQLite with FTS5 (`rusqlite`, `r2d2_sqlite`), local filesystem cover/content storage |
| **Format Engines** | `epub`, `lopdf`, `mobi`, `docx-rs`, `quick-xml`, `pulldown-cmark`, `printpdf`, `image` (`webp`), `symphonia` |

### Documentation

- [`docs/architecture.md`](docs/architecture.md) — Frontend/backend layering, IPC boundary, and startup flow
- [`docs/CHANGELOG.md`](docs/CHANGELOG.md) — Release history and per-version highlights
- [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) — Branch conventions, PR checklist, and repository layout
- [`docs/CODE_OF_CONDUCT.md`](docs/CODE_OF_CONDUCT.md) — Community participation standards
- [`PRIVACY.md`](PRIVACY.md) — Local storage guarantees and optional network disclosures

---

## Roadmap

Roadmap priorities are tracked through issues and discussions:

- [ ] Complete import-from-export dataset workflow support
- [ ] Continue chunk-size and route-splitting optimizations for heavy reader views
- [ ] Improve format adapter fidelity across DOCX, FB2, and PDF extraction paths
- [ ] Harden online source connectors, BrowserRPC recovery, and extension runtime isolation
- [ ] Strengthen RSS-to-library handoff and sync reliability

---

## Contributing

Contributions are welcome across Rust backend services, format adapters, React reader surfaces, and tests.

1. Fork the repository and branch from `main` (`feat/...`, `fix/...`, `docs/...`).
2. Add tests covering new behavior or bug fixes.
3. Verify frontend and Rust checks pass before opening a pull request.
4. Submit a pull request describing the problem, root cause, and verification results.

Review [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) and [`docs/CODE_OF_CONDUCT.md`](docs/CODE_OF_CONDUCT.md) before getting started.

---

## Similar Projects

If you want a self-hosted web media server instead of an offline-first desktop and mobile application, consider these open-source projects:

- **[Kavita](https://github.com/Kareadita/Kavita)** — Self-hosted digital library server for manga, comics, and books
- **[Stump](https://github.com/stumpapp/stump)** — Open-source comic, manga, and digital book server built in Rust
- **[Komga](https://github.com/gotson/komga)** — Media server for comics, manga, BDs, and magazines
- **[Calibre-Web](https://github.com/janeczku/calibre-web)** — Web interface for browsing, reading, and downloading Calibre eBook libraries

---

## License

Shiori is licensed under the [GNU General Public License v3.0](LICENSE).

<div align="center">
  <br />
  <sub>
    Built with Tauri, Rust, and React &bull;
    <a href="https://github.com/vinayydv3695/Shiori/issues">Report Bug</a> &bull;
    <a href="https://github.com/vinayydv3695/Shiori/discussions">Discussions</a> &bull;
    <a href="PRIVACY.md">Privacy Policy</a> &bull;
    <a href="https://star-history.com/#vinayydv3695/Shiori&Date">Star History</a> &bull;
    <a href="https://github.com/vinayydv3695/Shiori-releases/releases">Releases</a>
  </sub>
</div>
