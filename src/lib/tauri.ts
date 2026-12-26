import { invoke, convertFileSrc } from "@tauri-apps/api/core"
import { open, save } from "@tauri-apps/plugin-dialog"
import { listen, type UnlistenFn } from "@tauri-apps/api/event"
import type { UserPreferences, PreferenceOverride, OnboardingState, WatchFolder } from "../types/preferences"
import { logger } from '@/lib/logger'

// Generate correct shiori-proxy URL based on platform
export function getProxyUrl(sourceId: string, url: string): string {
  if (!isTauri) {
    return url;
  }
  if (
    url.startsWith('shiori-proxy:') ||
    url.includes('://shiori-proxy.localhost') ||
    url.startsWith('blob:') ||
    url.startsWith('data:')
  ) {
    return url;
  }
  // Sources whose cover hosts are publicly fetchable (no hotlink/bot protection)
  // bypass the proxy entirely and load straight from https — the WebView loads
  // those fine and the CSP already allows img-src https:.
  if (
    (PUBLIC_COVER_SOURCES.has(sourceId) ||
      /^https:\/\/(www\.)?(gutenberg\.org|covers\.openlibrary\.org|books\.google\.com)/i.test(url)) &&
    /^https:\/\//i.test(url)
  ) {
    return url;
  }
  let baseProxyUrl = convertFileSrc('', 'shiori-proxy');
  if (baseProxyUrl.endsWith('/')) {
    baseProxyUrl = baseProxyUrl.slice(0, -1);
  }
  return `${baseProxyUrl}?source=${sourceId}&url=${encodeURIComponent(url)}`;
}

// Build an absolute shiori-epub:// URL for an EPUB chapter resource (image,
// font, media, or a CSS file). The base mirrors getProxyUrl's convertFileSrc
// pattern:
//   desktop: shiori-epub://localhost/<bookId>/<path>
//   android: http://shiori-epub.localhost/<bookId>/<path>
//   windows: tauri://shiori-epub.localhost/<bookId>/<path>
// resourcePath must already be cleaned (no ../ ./ prefixes, no fragment); each
// path segment is percent-encoded. The WebView fetches these lazily through the
// shiori-epub custom protocol (served by AppState + RenderingService in Rust).
export function getEpubResourceUrl(bookId: number, resourcePath: string): string {
  let base = convertFileSrc('', 'shiori-epub');
  if (base.endsWith('/')) {
    base = base.slice(0, -1);
  }
  const encoded = resourcePath.split('/').map((seg) => encodeURIComponent(seg)).join('/');
  return `${base}/${bookId}/${encoded}`;
}

// Cover hosts that serve images publicly (no Referer/UA/bot-challenge requirement).
// MangaDex now blocks WebKit browser UAs unless fetched via shiori-proxy with Shiori/1.0 UA.
const PUBLIC_COVER_SOURCES = new Set([
  'gutenberg',
  'openlibrary',
]);

// Check if we're running in Tauri environment (or browser simulator mock)
export const isTauri = (() => {
  if (typeof window === 'undefined') return false
  // Check for __TAURI__ or __TAURI_INTERNALS__ (Tauri v2) or active mock IPC
  const hasTauri = '__TAURI__' in window || '__TAURI_INTERNALS__' in window || Boolean((window as any).__TAURI_IS_MOCK__)
  logger.debug('[Tauri Detection]', hasTauri ? 'Running in Tauri mode' : 'Running in browser mode')
  return Boolean(hasTauri)
})()

export function hasTauriOrMock(): boolean {
  if (typeof window === 'undefined') return false;
  return isTauri || '__TAURI_INTERNALS__' in window || Boolean((window as any)?.__TAURI_IS_MOCK__);
}

// Reliable Android detection independent of user-agent spoofing in DevTools
export const isAndroid = (() => {
  if (typeof window === 'undefined') return false;

  // 1. Explicit simulator override via query param or localStorage
  try {
    if (typeof location !== 'undefined') {
      const p = new URLSearchParams(location.search);
      if (p.get('android') === 'false' || p.get('desktop') === 'true') return false;
      if (p.has('android') || p.get('platform') === 'android') return true;
    }
    const simStorage = localStorage.getItem('shiori_simulate_android');
    if (simStorage === 'false') return false;
    if (simStorage === 'true') return true;
  } catch {
    // Ignore storage errors
  }

  // 2. Unit test environment (Vitest in jsdom) -> always desktop
  const proc = (globalThis as unknown as { process?: { env?: { NODE_ENV?: string; VITEST?: string } } }).process;
  if (proc && (proc.env?.NODE_ENV === 'test' || proc.env?.VITEST)) {
    return false;
  }

  // 3. Real Tauri v2 Android OS plugin or internals
  // @ts-ignore
  if (window.__TAURI_OS_PLUGIN_INTERNALS__?.os_type === 'android') return true;
  // @ts-ignore
  if (window.__TAURI_INTERNALS__?.platform === 'android') return true;

  // 4. Real Android User-Agent (native WebView, mobile Chrome, Firefox Android, etc.)
  if (typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent)) {
    return true;
  }

  // 5. If running in pure browser (Vite dev server without native Tauri desktop shell), default to Android simulation
  const isNativeTauriDesktop =
    ('__TAURI__' in window || '__TAURI_INTERNALS__' in window) &&
    !(window as any).__TAURI_IS_MOCK__;
  if (!isNativeTauriDesktop) {
    return true;
  }

  return false;
})();

// Linux desktop detection (Android UAs also contain "Linux", so exclude Android)
export const isLinux = (() => {
  if (typeof window === 'undefined') return false;
  // @ts-expect-error - Check for Tauri v2 OS plugin
  if (window.__TAURI_OS_PLUGIN_INTERNALS__?.os_type === 'linux') return true;
  // @ts-expect-error - Fallback for generic Tauri internals
  if (window.__TAURI_INTERNALS__?.platform === 'linux') return true;

  // Fallback for browsers or old Tauri (only check UA if we are reasonably sure it's Tauri)
  const isTauriEnv = '__TAURI__' in window || '__TAURI_INTERNALS__' in window;
  return isTauriEnv && /linux/i.test(navigator.userAgent) && !isAndroid;
})();

export interface Book {
  id?: number
  uuid: string
  title: string
  sort_title?: string
  isbn?: string
  isbn13?: string
  publisher?: string
  pubdate?: string
  series?: string
  series_index?: number
  rating?: number
  file_path: string
  file_format: string
  file_size?: number
  file_hash?: string
  cover_path?: string
  page_count?: number
  word_count?: number
  language?: string
  added_date: string
  modified_date?: string
  last_opened?: string
  notes?: string
  online_metadata_fetched?: boolean
  metadata_source?: string
  metadata_last_sync?: string
  anilist_id?: string
  is_favorite?: boolean
  reading_status?: string
  domain?: string
  is_wishlist?: boolean
  in_trash?: boolean
  deleted_at?: string
  metadata_locked?: Record<string, boolean>
  authors?: Author[]
  tags?: Tag[]
}


export interface LibraryStats {
  total_books: number
  total_manga: number
  total_size_bytes: number
}
export interface BookSummary {
  id?: number
  uuid: string
  title: string
  sort_title?: string
  file_path: string
  file_format: string
  file_size?: number
  cover_path?: string
  added_date: string
  is_favorite?: boolean
  is_wishlist?: boolean
  reading_status?: string
  domain?: string
  manga_series_id?: number
  series_index?: number
  in_trash?: boolean
  deleted_at?: string
}

export interface Author {
  id?: number
  name: string
  sort_name?: string
  link?: string
}

export interface Tag {
  id?: number
  name: string
  color?: string
}

export interface VoiceInfo {
  id: string
  name: string
  lang: string
  quality: string
  download_url_onnx: string
  download_url_json: string
  is_downloaded: boolean
}

export interface MangaSeries {
  id?: number
  title: string
  sort_title?: string
  cover_path?: string
  status?: string
  added_date: string
}

export interface MangaVolume {
  id?: number
  manga_series_id: number
  book_id: number
  volume_number?: number
}

/** Lean per-volume row for the series view (slice F2-a) — mirrors the Rust
 * `SeriesBookItem`. Subset of `Book` without authors/tags/notes. */
export interface SeriesBookItem {
  id: number
  title: string
  sort_title?: string | null
  series_index?: number | null
  cover_path?: string | null
  reading_status: string
  page_count?: number | null
  last_opened?: string | null
  file_format: string
  file_path: string
  added_date: string
}

export interface SearchQuery {
  query?: string
  domain?: string
  authors?: string[]
  tags?: string[]
  formats?: string[]
  languages?: string[]
  publishers?: string[]
  series?: string
  series_list?: string[]
  isbns?: string[]
  isbn13s?: string[]
  min_rating?: number
  max_rating?: number
  date_from?: string
  date_to?: string
  reading_status?: string[]
  is_favorite?: boolean
  sort_by?: string
  sort_order?: string
  limit?: number
  offset?: number
  in_trash?: boolean
  before_added_date?: string | null
  before_id?: number | null
}

export interface SearchResult {
  books: Book[]
  total: number
  query: string
}

export interface PluginSearchResult {
  id: string
  title: string
  coverUrl?: string | null
  cover_url?: string | null
  description: string | null
  sourceId?: string
  source_id?: string
  extra: Record<string, string>
}

export interface PluginSearchResponse {
  items: PluginSearchResult[]
  total: number | null
  offset: number | null
  limit: number | null
  diagnostics: unknown | null
}

export interface AnnasMagnetItem {
  title: string
  size: string
  magnet: string | null
  md5: string
  shardOnly: boolean
}

export interface ImportResult {
  success: string[]
  failed: [string, string][]
  duplicates: string[]
  previouslyDeleted: string[]
}

export interface SerialManifest {
  sourceId: string;
  contentId: string;
  title: string;
  authors: string[];
  language: string;
  chapters: Array<{
    id: string;
    ordinal: number;
    title: string;
    url: string;
    availability: 'available' | 'loginRequired' | 'locked' | 'unavailable';
  }>;
}

export interface SourceDownloadJob {
  libraryPath?: string;
  jobId: string;
  sourceId: string;
  contentId: string;
  title: string;
  status: 'queued' | 'downloading' | 'paused' | 'assembling' | 'importing' | 'completed' | 'error' | 'cancelled';
  completedUnits: number;
  totalUnits: number | null;
  unit: 'chapters';
  reason: string | null;
  blockedChapterId?: string | null;
  verificationUrl?: string | null;
}

// Result of ingesting one "Open with Shiori" file. status is one of
// 'imported' | 'duplicate' | 'previously_deleted' | 'unsupported' — the
// frontend shows one toast per file.
export interface IngestResult {
  status: 'imported' | 'duplicate' | 'previously_deleted' | 'unsupported'
  path: string
  bookId?: number
  title?: string
}

// Result of migrating managed books into a user-chosen SAF tree (Mode B).
// `failed` is [managedRelpath, error][] — per-file failures never abort the run.
export interface MigrateReport {
  migrated: number
  failed: [string, string][]
}

export interface ReadingProgress {
  id?: number
  bookId: number
  currentLocation: string
  progressPercent: number
  currentPage?: number
  totalPages?: number
  cfiLocation?: string
  lastRead: string
}

export interface Annotation {
  id?: number
  bookId: number
  annotationType: 'highlight' | 'note' | 'bookmark' | 'vocabulary'
  location: string
  cfiRange?: string
  selectedText?: string
  noteContent?: string
  color: string
  createdAt: string
  updatedAt: string
  categoryId?: number
  chapterTitle?: string
}

export interface AnnotationCategory {
  id?: number;
  name: string;
  color: string;
  icon?: string;
  sortOrder: number;
  createdAt: string;
}

export interface AnnotationExportOptions {
  format: string;              // "markdown", "json", "text"
  book_id?: number;            // undefined = all books
  annotation_types?: string[]; // filter by type
  category_ids?: number[];     // filter by category
  include_book_info: boolean;
}

export interface AnnotationExportData {
  content: string;
  format: string;
  annotation_count: number;
}

export interface AnnotationSearchResult {
  annotation: Annotation;
  book_title: string;
  book_author: string;
}

export interface BookMap {
  id: number;
  bookId: number;
  title: string;
  imageUrl: string;
  width?: number | null;
  height?: number | null;
  isAutoExtracted: boolean;
  createdAt: string;
}

export interface BookMapPin {
  id: number;
  mapId: number;
  bookId: number;
  label: string;
  notes?: string | null;
  chapterIndex?: number | null;
  xPercent: number;
  yPercent: number;
  color: string;
  createdAt: string;
}

export interface VocabularyWord {
  id: number;
  bookId?: number | null;
  word: string;
  cleanWord: string;
  reading?: string | null;
  definition: string;
  sentenceContext?: string | null;
  chapterTitle?: string | null;
  tags: string;
  reps: number;
  intervalDays: number;
  easeFactor: number;
  dueDate: string;
  createdAt: string;
  lastReviewed?: string | null;
}

export interface VocabularyStats {
  totalCards: number;
  dueToday: number;
  learned: number;
  newToday: number;
}

export interface ReaderSettings {
  id?: number
  userId: string
  fontFamily: string
  fontSize: number
  lineHeight: number
  theme: string
  pageMode: 'paginated' | 'scrolled'
  marginSize: number
  updatedAt: string
}

export interface Shelf {
  id?: number
  name: string
  description?: string
  parentId?: number
  isSmart: boolean
  smartRules?: string
  icon?: string
  color?: string
  shelfType: string  // "regular" | "shelf" | "favorites"
  sortOrder: number
  createdAt: string
  updatedAt: string
  bookCount?: number
  children: Shelf[]
}

export interface SmartRule {
  field: string
  operator: string
  value: string
  matchType: string
}

export interface ExportOptions {
  format: string  // "csv", "json", "markdown"
  include_metadata: boolean
  include_shelves: boolean
  include_reading_progress: boolean
  file_path: string
}

// Phase 2 Rendering System Types
export interface BookMetadata {
  title: string
  author: string | null
  total_chapters: number
  total_pages: number | null
  format: string
  cover_path?: string | null
}

export interface TocEntry {
  label: string
  location: string
  level: number
  children: TocEntry[]
}

export interface Chapter {
  index: number
  title: string
  content: string
  location: string
}

export interface BookSearchResult {
  chapter_index: number
  chapter_title: string
  snippet: string
  location: string
  match_count: number
}

export interface CacheStats {
  total_size_bytes: number
  item_count: number
  hit_count: number
  miss_count: number
  hit_rate: number
}

/** Online disk-cache stats (backend: services/source_cache.rs). */
export interface OnlineCacheStat {
  entries: number
  size_bytes: number
  max_bytes: number
}

export interface MangaMetadata {
  title: string
  page_count: number
  has_comic_info: boolean
  series: string | null
  volume: number | null
  writer: string | null
  page_dimensions: [number, number][]
}

export interface Doodle {
  id?: number
  book_id: number
  page_number: string
  strokes_json: string
  created_at: string
  updated_at: string
}

// Phase 3: Reading Statistics Types
export interface ReadingSession {
  id: string
  book_id: number
  started_at: string
  ended_at: string | null
  duration_seconds: number
  pages_start: number | null
  pages_end: number | null
  created_at: string
}

export interface DailyReadingStats {
  date: string;
  total_seconds: number;
  books_count: number;
  sessions_count: number;
  book_pages_read: number;
  manga_pages_read: number;
}

export interface ReadingGoal {
    id?: number
    daily_minutes_target: number
    yearly_books_target?: number
    is_active: boolean
    created_at: string
    updated_at: string
}

export interface ReadingStreak {
  current_streak: number
  longest_streak: number
  total_reading_days: number
}

export interface BookReadingStats {
  book_id: number
  total_seconds: number
  sessions_count: number
  last_read: string | null
  average_session_minutes: number
}

export interface WrappedTopBook {
  book_id: number;
  title: string;
  author: string | null;
  cover_path: string | null;
  domain: string | null;
  file_format: string | null;
  total_seconds: number;
  sessions_count: number;
  completed: boolean;
}

export interface WrappedHourlyBucket {
  hour: number;
  total_seconds: number;
  sessions_count: number;
}

export interface WrappedWeekdayBucket {
  day: number;
  day_name: string;
  total_seconds: number;
}

export interface WrappedGenreStat {
  name: string;
  count: number;
  total_seconds: number;
}

export interface ReadingWrappedData {
  year: number;
  total_seconds: number;
  total_sessions: number;
  total_reading_days: number;
  total_pages_read: number;
  books_completed: number;
  top_books: WrappedTopBook[];
  hourly_distribution: WrappedHourlyBucket[];
  weekday_distribution: WrappedWeekdayBucket[];
  genre_distribution: WrappedGenreStat[];
  longest_streak: number;
  primary_rhythm: string;
  persona_title: string;
  persona_description: string;
}

export interface BackupInfo {
  version: string
  created_at: string
  app_version: string
  book_count: number
  annotation_count: number
  shelf_count: number
  includes_books: boolean
  total_size_bytes: number
  // v2 manifest fields
  schema_version: number
  categories: string[]
  category_counts: Record<string, number>
  skipped_files: string[]
  book_files: Record<string, string>
}

export type BackupCategory =
  | 'library'
  | 'annotations'
  | 'progress'
  | 'preferences'
  | 'sources'
  | 'rss'
  | 'covers'
  | 'books'

export interface BackupSelection {
  categories: BackupCategory[]
  includeCredentials: boolean
  includeBooks: boolean
  frontendSettings: boolean
}

export type ConflictPolicy = 'skip' | 'overwrite' | 'keepBoth'

export interface RestoreSelection {
  categories: BackupCategory[]
  conflictPolicy: ConflictPolicy
  includeCredentials: boolean
}

export interface RestoreInfo {
  restored: Record<string, number>
  skipped: number
  errors: string[]
  frontend_settings: string | null
  books_restored: number
  annotations_restored: number
  shelves_restored: number
  covers_restored: number
  settings_restored: boolean
}

export interface BackupProgressPayload {
  stage: string
  message: string
  current: number
  total: number
  percentage: number
  bytesProcessed: number
  totalBytesEstimate: number
  etaSeconds: number | null
}

export interface RestoreProgressPayload {
  stage: string
  message: string
  current: number
  total: number
  percentage: number
  bytesProcessed: number
  totalBytesEstimate: number
  etaSeconds: number | null
}

export interface DictionaryMeaning {
  part_of_speech: string
  definitions: DictionaryDefinition[]
}

export interface DictionaryDefinition {
  definition: string
  example: string | null
  synonyms: string[]
  antonyms: string[]
}

export interface OfflineDictionary {
  id: number
  name: string
  lang_src: string
  lang_target: string
  format: string
  file_path: string | null
  entry_count: number
  is_enabled: boolean
  created_at: string
}

export interface DictionaryResponse {
  word: string
  phonetic: string | null
  audio_url: string | null
  meanings: DictionaryMeaning[]
  source_url: string | null
  reading?: string | null
  jlpt_level?: number | null
  is_offline?: boolean | null
}

export interface TranslationResponse {
  translated_text: string
  source_language: string
  target_language: string
  provider: string
}

export interface AnnaArchiveConfig {
  baseUrl?: string | null
  authKey?: string | null
  membershipKey?: string | null
  authCookie?: string | null
  apiKey: string | null
}

export interface VerifyTorboxKeyResult {
  valid: boolean
  message: string
}

export interface SendToTorboxResult {
  importedPath: string
  filename?: string | null
  importResult: ImportResult
}

export interface AddToTorboxQueueResult {
  torrentId?: number
  torrent_id?: number
}

export interface ProwlarrResult {
  title: string
  size: number | null
  seeders: number | null
  leechers: number | null
  downloadUrl: string | null
  magnetUrl: string | null
  infoUrl: string | null
  indexer: string | null
  indexerId: number | null
  categories: number[]
  publishDate: string | null
  guid: string | null
}

export interface DebridResolveResult {
  provider: string
  selectedLink: string
  importedPath: string
}

export interface SAFDocumentInfo {
  uri: string
  name: string
  size: number
  realPath?: string
}

export interface SAFEnumerateTreeResponse {
  files: SAFDocumentInfo[]
  /** Directory names that could not be enumerated (provider returned no data). */
  skippedDirs?: string[]
  /** True when at least one directory failed to enumerate — files may be missing. */
  hadErrors?: boolean
}

export interface SAFSelectedFilesResponse {
  files: SAFDocumentInfo[]
}

export interface SAFCopyDocumentResponse {
  path: string
}

function normalizeReadingProgress(raw: unknown): ReadingProgress | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>

  const bookId = Number(obj.bookId ?? obj.book_id)
  const progressPercent = Number(obj.progressPercent ?? obj.progress_percent ?? 0)
  const currentLocationRaw = obj.currentLocation ?? obj.current_location
  const currentLocation = typeof currentLocationRaw === 'string' ? currentLocationRaw : ''
  const lastReadRaw = obj.lastRead ?? obj.last_read
  const lastRead = typeof lastReadRaw === 'string' ? lastReadRaw : new Date().toISOString()

  const idRaw = obj.id
  const currentPageRaw = obj.currentPage ?? obj.current_page
  const totalPagesRaw = obj.totalPages ?? obj.total_pages
  const cfiRaw = obj.cfiLocation ?? obj.cfi_location

  return {
    id: typeof idRaw === 'number' ? idRaw : undefined,
    bookId: Number.isFinite(bookId) ? bookId : 0,
    currentLocation,
    progressPercent: Number.isFinite(progressPercent) ? progressPercent : 0,
    currentPage: typeof currentPageRaw === 'number' ? currentPageRaw : undefined,
    totalPages: typeof totalPagesRaw === 'number' ? totalPagesRaw : undefined,
    cfiLocation: typeof cfiRaw === 'string' ? cfiRaw : undefined,
    lastRead,
  }
}

// Mock data for development (when not in Tauri)
const mockBooks: Book[] = [
  {
    uuid: "mock-1",
    title: "The Great Gatsby",
    authors: [{ name: "F. Scott Fitzgerald" }],
    tags: [{ name: "Classic" }, { name: "Fiction" }],
    file_path: "/mock/gatsby.epub",
    file_format: "epub",
    file_size: 245000,
    language: "en",
    rating: 4.5,
    added_date: new Date().toISOString(),
    modified_date: new Date().toISOString(),
    publisher: "Scribner",
    pubdate: "1925",
  },
  {
    uuid: "mock-2",
    title: "1984",
    authors: [{ name: "George Orwell" }],
    tags: [{ name: "Dystopian" }, { name: "Classic" }],
    file_path: "/mock/1984.epub",
    file_format: "epub",
    file_size: 328000,
    language: "en",
    rating: 5,
    added_date: new Date().toISOString(),
    modified_date: new Date().toISOString(),
    publisher: "Secker & Warburg",
    pubdate: "1949",
  },
]

/** Structured conversion report carried on convert responses (mirrors backend conversion/report.rs). */
export interface ConversionReportPayload {
  warnings?: { level: string; code: string; message: string }[]
  heuristics_used?: string[]
  fallback_used?: string | null
  confidence?: number
  chapter_count?: number
  toc_entries?: number
}

export interface LibraryMetadataImportPreview {
  fingerprint: string
  total: number
  matched: number
  unmatched: number
  wouldUpdate: number
  updated: number
  unchanged: number
}

export const api = {
  async previewLibraryMetadataImport(filePath: string): Promise<LibraryMetadataImportPreview> {
    return invoke("preview_library_metadata_import", { filePath })
  },

  async importLibraryMetadata(filePath: string, expectedFingerprint: string): Promise<LibraryMetadataImportPreview> {
    return invoke("import_library_metadata", { filePath, expectedFingerprint })
  },

  // Library operations
  async getBooks(limit: number = 50, offset: number = 0): Promise<BookSummary[]> {
    if (!hasTauriOrMock()) {
      logger.warn("Running in browser mode - using mock data")
      return Promise.resolve(mockBooks)
    }
    try {
      logger.debug('[API] Calling get_book_summaries command')
      const books = await invoke<BookSummary[]>("get_book_summaries", { limit, offset })
      logger.debug('[API] Got book summaries:', books.length)
      return books
    } catch (error) {
      logger.error('[API] Failed to get books:', error)
      throw error
    }
  },

  async getBooksByPaths(paths: string[]): Promise<Book[]> {
    try {
      const books = await invoke<Book[]>("get_books_by_paths", { paths })
      return books
    } catch (error) {
      logger.error('Failed to get books by paths:', error)
      throw error
    }
  },

  async getTotalBooks(): Promise<number> {
    if (!hasTauriOrMock()) {
      return Promise.resolve(mockBooks.length)
    }
    return invoke("get_total_books")
  },

  async getBook(id: number): Promise<Book> {
    if (!hasTauriOrMock()) {
      const book = mockBooks[0]
      return Promise.resolve({ ...book, id })
    }
    return invoke("get_book", { id })
  },

  async addBook(book: Book): Promise<number> {
    return invoke("add_book", { book })
  },

  async updateBook(book: Book): Promise<void> {
    return invoke("update_book", { book })
  },

  async deleteBook(id: number): Promise<void> {
    return invoke("delete_book", { id })
  },

  async findDuplicateBooks(criteria: string, threshold?: number): Promise<Book[][]> {
    return invoke("find_duplicate_books", { criteria, threshold })
  },

  async deleteBooks(ids: number[]): Promise<void> {
    return invoke("delete_books", { ids })
  },

  permanentDeleteBooks: async (ids: number[]): Promise<void> => {
    return invoke("permanent_delete_books", { ids })
  },

  restoreBook: async (id: number): Promise<void> => {
    return invoke('restore_book', { id })
  },

  permanentDeleteBook: async (id: number): Promise<void> => {
    return invoke('permanent_delete_book', { id })
  },

  emptyTrash: async (): Promise<void> => {
    return invoke('empty_trash')
  },

  clearTombstone: async (filePath: string, fileHash?: string): Promise<void> => {
    return invoke('clear_tombstone', { filePath, fileHash })
  },

  // ── "Open with Shiori" managed ingestion (Slice 2) ──────────────────
  // Android/mobile only: RunEvent::Opened never fires on Linux desktop.

  /** Drain URLs buffered from a cold-start "Open with" intent (call once on mount). */
  async takeOpenedUrls(): Promise<string[]> {
    return invoke<string[]>('take_opened_urls')
  },

  /** Ingest one opened file into the managed library. */
  async ingestOpenedFile(url: string): Promise<IngestResult> {
    return invoke<IngestResult>('ingest_opened_file', { url })
  },

  /** Subscribe to the `opened` event (warm-start intents). */
  async onOpened(callback: (urls: string[]) => void): Promise<UnlistenFn> {
    return listen<string[]>('opened', (event) => callback(event.payload))
  },

  // ── Library root mode (Slice 3, Mode B — SAF managed storage) ─────────
  // Android only: the user picks a durable folder (ACTION_OPEN_DOCUMENT_TREE)
  // and managed books live there, surviving uninstall. Desktop stubs return
  // null / error; the settings UI gates these behind isAndroid.

  /** Persist the library-root mode: 'app' (default) or 'saf' (+ picked tree uri). */
  async setLibraryMode(mode: 'app' | 'saf', uri?: string | null): Promise<void> {
    return invoke('set_library_mode', { mode, uri: uri ?? null })
  },

  /** Android: launch the SAF folder picker, return the chosen tree uri (null = cancelled/desktop). */
  async pickLibraryRoot(): Promise<string | null> {
    return invoke<string | null>('pick_library_root')
  },

  /** One-time copy of all managed books into the SAF tree; flips mode on clean migration. */
  async migrateLibraryToSaf(uri: string): Promise<MigrateReport> {
    return invoke<MigrateReport>('migrate_library_to_saf', { uri })
  },

  async cleanUpDatabase(): Promise<[number, number]> {
    return invoke("clean_up_database")
  },

  async importBooks(paths: string[]): Promise<ImportResult> {
    logger.debug('[API] importBooks called with:', paths)
    try {
      const result = await invoke<ImportResult>("import_books", { paths })
      logger.debug('[API] importBooks result:', result)
      this._autoFetchMetadata(result)
      return result
    } catch (error) {
      logger.error('[API] importBooks error:', error)
      throw error
    }
  },

  async sourceDownloadBook(sourceId: string, contentId: string, titleHint: string): Promise<string> {
    return invoke<string>('source_download_book', { sourceId, contentId, titleHint });
  },

  async getSerialManifest(sourceId: string, contentId: string): Promise<SerialManifest> {
    return invoke<SerialManifest>('get_serial_manifest', { sourceId, contentId });
  },

  async startSourceDownload(request: { kind: 'serialEpub'; sourceId: string; contentId: string }): Promise<SourceDownloadJob> {
    return invoke<SourceDownloadJob>('start_source_download', { request });
  },

  async listSourceDownloads(): Promise<SourceDownloadJob[]> {
    return invoke<SourceDownloadJob[]>('list_source_downloads');
  },

  async pauseSourceDownload(jobId: string): Promise<SourceDownloadJob> {
    return invoke<SourceDownloadJob>('pause_source_download', { jobId });
  },

  async resumeSourceDownload(jobId: string): Promise<SourceDownloadJob> {
    return invoke<SourceDownloadJob>('resume_source_download', { jobId });
  },

  async cancelSourceDownload(jobId: string): Promise<SourceDownloadJob> {
    return invoke<SourceDownloadJob>('cancel_source_download', { jobId });
  },

  async prepareAudiobookFile(filename: string): Promise<string> {
    return invoke<string>("prepare_audiobook_file", { filename });
  },

  async appendAudiobookChunk(destPath: string, bytes: number[]): Promise<void> {
    return invoke<void>("append_audiobook_chunk", { destPath, bytes });
  },

  async saveAudiobookToLibrary(params: {
    sourceBookId?: number | null;
    title: string;
    author?: string | null;
    filename: string;
    bytes?: number[] | null;
    filePath?: string | null;
    durationSeconds?: number | null;
    notes?: string | null;
  }): Promise<Book> {
    logger.debug('[API] saveAudiobookToLibrary called for:', params.title);
    return invoke<Book>("save_audiobook_to_library", {
      sourceBookId: params.sourceBookId ?? null,
      title: params.title,
      author: params.author ?? null,
      filename: params.filename,
      bytes: params.bytes ?? null,
      filePath: params.filePath ?? null,
      durationSeconds: params.durationSeconds ?? null,
      notes: params.notes ?? null,
    });
  },

  async readBookBinary(filePath: string): Promise<number[]> {
    return invoke<number[]>("read_book_binary", { filePath });
  },

  async enrichBookMetadata(bookId: number): Promise<boolean> {
    return invoke("enrich_book_metadata", { bookId })
  },

  async _autoFetchMetadata(result: ImportResult) {
    if (result.success && result.success.length > 0) {
      try {
        const books = await this.getBooksByPaths(result.success);
        for (const book of books) {
          if (book.id !== undefined) {
            this.enrichBookMetadata(book.id).catch(e => 
              logger.error(`[API] Auto fetch metadata failed for book ${book.id}:`, e)
            );
          }
        }
      } catch (e) {
        logger.error("[API] Failed to query books for auto metadata fetch:", e);
      }
    }
  },

  async _autoGroupMangaIfEnabled() {
    try {
      const prefs = await this.getUserPreferences();
      if (prefs?.autoGroupManga) {
        await this.autoGroupMangaVolumes();
        logger.debug('[API] Auto-grouped manga after import');
      }
    } catch (e) {
      logger.error("[API] Failed to auto-group manga:", e);
    }
  },

  // Search
  async searchBooks(query: SearchQuery): Promise<SearchResult> {
    return invoke("search_books", { query })
  },

  // Tags
  async getTags(): Promise<Tag[]> {
    return invoke("get_tags")
  },

  async getBookTagIds(bookId: number): Promise<number[]> {
    return invoke("get_book_tag_ids", { bookId })
  },

  async createTag(name: string, color?: string): Promise<number> {
    return invoke("create_tag", { name, color })
  },

  async addTagToBook(bookId: number, tagId: number): Promise<void> {
    return invoke("add_tag_to_book", { bookId, tagId })
  },

  async removeTagFromBook(bookId: number, tagId: number): Promise<void> {
    return invoke("remove_tag_from_book", { bookId, tagId })
  },

  // Reader - Reading Progress
  async getReadingProgress(bookId: number): Promise<ReadingProgress | null> {
    try {
      const raw = await invoke<unknown>("get_reading_progress", { bookId })
      return normalizeReadingProgress(raw)
    } catch (err) {
      logger.warn('[getReadingProgress] IPC failed:', err);
      return null;
    }
  },

  async getReadingProgressBatch(bookIds: number[]): Promise<Record<number, ReadingProgress>> {
    if (!bookIds || bookIds.length === 0) return {};
    try {
      const raw = await invoke<Record<string, unknown>>("get_reading_progress_batch", { bookIds })
      const result: Record<number, ReadingProgress> = {};
      for (const [key, value] of Object.entries(raw)) {
        const normalized = normalizeReadingProgress(value);
        if (normalized) {
          result[Number(key)] = normalized;
        }
      }
      return result;
    } catch (err) {
      logger.warn('[getReadingProgressBatch] IPC failed:', err);
      return {};
    }
  },

  async saveReadingProgress(
    bookId: number,
    currentLocation: string,
    progressPercent: number,
    currentPage?: number,
    totalPages?: number,
    cfiLocation?: string
  ): Promise<ReadingProgress> {
    try {
      const raw = await invoke<unknown>("save_reading_progress", {
        bookId,
        currentLocation,
        progressPercent,
        currentPage,
        totalPages,
        cfiLocation,
      })
      const normalized = normalizeReadingProgress(raw)
      if (!normalized) {
        return {
          bookId,
          currentLocation,
          progressPercent,
          currentPage,
          totalPages,
          cfiLocation,
          lastRead: new Date().toISOString(),
        }
      }
      return normalized
    } catch (err) {
      logger.warn('[saveReadingProgress] IPC failed:', err);
      return {
        bookId,
        currentLocation,
        progressPercent,
        currentPage,
        totalPages,
        cfiLocation,
        lastRead: new Date().toISOString(),
      };
    }
  },

  // Reader - Annotations
  async getAnnotations(bookId: number): Promise<Annotation[]> {
    const res = await invoke<Annotation[] | null>("get_annotations", { bookId });
    return Array.isArray(res) ? res : [];
  },

  async createAnnotation(
    bookId: number,
    annotationType: string,
    location: string,
    cfiRange?: string,
    selectedText?: string,
    noteContent?: string,
    color?: string,
    categoryId?: number,
    chapterTitle?: string
  ): Promise<Annotation> {
    return invoke("create_annotation", {
      bookId,
      annotationType,
      location,
      cfiRange,
      selectedText,
      noteContent,
      color: color || "#fbbf24",
      categoryId,
      chapterTitle,
    })
  },

  async updateAnnotation(
    id: number,
    noteContent?: string,
    color?: string,
    categoryId?: number
  ): Promise<void> {
    return invoke("update_annotation", { id, noteContent, color, categoryId })
  },

  async deleteAnnotation(id: number): Promise<void> {
    return invoke("delete_annotation", { id })
  },

  // Annotation Categories
  async getAnnotationCategories(): Promise<AnnotationCategory[]> {
    const res = await invoke<AnnotationCategory[] | null>("get_annotation_categories");
    return Array.isArray(res) ? res : [];
  },

  async createAnnotationCategory(name: string, color: string, icon?: string): Promise<AnnotationCategory> {
    return invoke("create_annotation_category", { name, color, icon })
  },

  async updateAnnotationCategory(id: number, name?: string, color?: string, icon?: string): Promise<void> {
    return invoke("update_annotation_category", { id, name, color, icon })
  },

  async deleteAnnotationCategory(id: number): Promise<void> {
    return invoke("delete_annotation_category", { id })
  },

  // Global Annotation Search
  async searchAnnotationsGlobal(
    query: string,
    bookId?: number,
    annotationType?: string,
    categoryId?: number,
    limit?: number,
    offset?: number
  ): Promise<AnnotationSearchResult[]> {
    return invoke("search_annotations_global", { query, bookId, annotationType, categoryId, limit: limit || 50, offset: offset || 0 })
  },

  async getAllAnnotations(
    bookId?: number,
    annotationType?: string,
    categoryId?: number,
    limit?: number,
    offset?: number
  ): Promise<AnnotationSearchResult[]> {
    return invoke("get_all_annotations", { bookId, annotationType, categoryId, limit: limit || 50, offset: offset || 0 })
  },

  // Annotation Export
  async exportAnnotations(options: AnnotationExportOptions): Promise<AnnotationExportData> {
    return invoke("export_annotations", { options })
  },

  async writeTextToFile(filePath: string, contents: string): Promise<void> {
    if (isAndroid && filePath.startsWith('content://')) {
      const { appCacheDir, join } = await import('@tauri-apps/api/path')
      const cacheDir = await appCacheDir()
      const tmpName = `shiori_text_export_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.tmp`
      const tmpPath = await join(cacheDir, tmpName)
      try {
        await invoke("write_text_to_file", { filePath: tmpPath, contents })
        await this.writeDocument(filePath, tmpPath)
      } finally {
        try {
          const { remove } = await import('@tauri-apps/plugin-fs')
          await remove(tmpPath)
        } catch {
          // Best-effort cleanup of temp cache file
        }
      }
      return
    }
    return invoke("write_text_to_file", { filePath, contents })
  },

  async writeBinaryToFile(filePath: string, data: Uint8Array): Promise<void> {
    const { writeFile, remove } = await import('@tauri-apps/plugin-fs')
    if (isAndroid && filePath.startsWith('content://')) {
      const { appCacheDir, join } = await import('@tauri-apps/api/path')
      const cacheDir = await appCacheDir()
      const tmpName = `shiori_bin_export_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.tmp`
      const tmpPath = await join(cacheDir, tmpName)
      try {
        await writeFile(tmpPath, data)
        await this.writeDocument(filePath, tmpPath)
      } finally {
        try {
          await remove(tmpPath)
        } catch {
          // Best-effort cleanup of temp cache file
        }
      }
      return
    }
    await writeFile(filePath, data)
  },

  // Reader - Settings
  async getReaderSettings(userId: string): Promise<ReaderSettings> {
    return invoke("get_reader_settings", { userId })
  },

  async saveReaderSettings(
    userId: string,
    fontFamily: string,
    fontSize: number,
    lineHeight: number,
    theme: string,
    pageMode: string,
    marginSize: number
  ): Promise<ReaderSettings> {
    return invoke("save_reader_settings", {
      userId,
      fontFamily,
      fontSize,
      lineHeight,
      theme,
      pageMode,
      marginSize,
    })
  },

  // Reader - Book File Access
  async getBookFilePath(bookId: number): Promise<string> {
    return invoke("get_book_file_path", { bookId })
  },

  // Reader - Format Detection
  async detectBookFormat(path: string): Promise<string> {
    return invoke("detect_book_format", { path })
  },

  async validateBookFile(path: string, format: string): Promise<boolean> {
    return invoke("validate_book_file", { path, format })
  },

  // Shelfs
  async searchShelfNames(query: string): Promise<Shelf[]> {
    return invoke("search_shelf_names", { query })
  },

  async getShelfs(): Promise<Shelf[]> {
    return invoke("get_shelves")
  },

  async getBookShelfIds(bookId: number): Promise<number[]> {
    return invoke("get_book_shelf_ids", { bookId })
  },

  async getShelf(id: number): Promise<Shelf> {
    return invoke("get_shelf", { id })
  },

  async createShelf(data: {
    name: string;
    description?: string | null;
    parent_id?: number | null;
    is_smart?: boolean;
    smart_rules?: string | null;
    icon?: string | null;
    color?: string | null;
    shelf_type?: string | null;
  }): Promise<Shelf> {
    return invoke("create_shelf", {
      name: data.name,
      description: data.description,
      parentId: data.parent_id,
      isSmart: data.is_smart || false,
      smartRules: data.smart_rules,
      icon: data.icon,
      color: data.color,
      shelfType: data.shelf_type || 'regular',
    })
  },

  async updateShelf(
    id: number,
    data: {
      name: string;
      description?: string | null;
      parent_id?: number | null;
      is_smart?: boolean;
      smart_rules?: string | null;
      icon?: string | null;
      color?: string | null;
    }
  ): Promise<Shelf> {
    return invoke("update_shelf", {
      id,
      name: data.name,
      description: data.description,
      parentId: data.parent_id,
      smartRules: data.smart_rules,
      icon: data.icon,
      color: data.color,
    })
  },

  async deleteShelf(id: number): Promise<void> {
    return invoke("delete_shelf", { id })
  },

  async addBookToShelf(shelfId: number, bookId: number): Promise<void> {
    return invoke("add_book_to_shelf", { shelfId, bookId })
  },

  async removeBookFromShelf(shelfId: number, bookId: number): Promise<void> {
    return invoke("remove_book_from_shelf", { shelfId, bookId })
  },

  async addBooksToShelf(shelfId: number, bookIds: number[]): Promise<void> {
    return invoke("add_books_to_shelf", { shelfId, bookIds })
  },

  async getShelfBooks(shelfId: number): Promise<Book[]> {
    return invoke("get_shelf_books", { shelfId })
  },

  async getNestedShelfs(): Promise<Shelf[]> {
    return invoke("get_nested_shelves")
  },

  async toggleBookFavorite(bookId: number): Promise<boolean> {
    return invoke("toggle_book_favorite", { bookId })
  },

  async getFavoriteBookIds(): Promise<number[]> {
    return invoke("get_favorite_book_ids")
  },

  async getShelfsByType(shelfType: string): Promise<Shelf[]> {
    return invoke("get_shelves_by_type", { shelfType })
  },

  async previewSmartShelf(smartRules: string): Promise<number> {
    return invoke("preview_smart_shelf", { smartRules })
  },

  async scanFolderUnified(folderPath: string): Promise<ImportResult> {
    if (!isTauri) {
      return Promise.resolve({
        success: [],
        failed: [],
        duplicates: [],
        previouslyDeleted: []
      })
    }
    try {
      const result = await invoke<ImportResult>("scan_folder_unified", { folderPath })
      this._autoFetchMetadata(result)
      this._autoGroupMangaIfEnabled()
      return result
    } catch (error) {
      logger.error('[API] scanFolderUnified error:', error)
      throw error
    }
  },

  // Domain-separated import
  async importManga(paths: string[]): Promise<ImportResult> {
    logger.debug('[API] importManga called with:', paths)
    try {
      const result = await invoke<ImportResult>("import_manga", { paths })
      logger.debug('[API] importManga result:', result)
      this._autoFetchMetadata(result)
      this._autoGroupMangaIfEnabled()
      return result
    } catch (error) {
      logger.error('[API] importManga error:', error)
      throw error
    }
  },

  async scanFolderForManga(folderPath: string): Promise<ImportResult> {
    try {
      const result = await invoke<ImportResult>("scan_folder_for_manga", { folderPath })
      this._autoFetchMetadata(result)
      this._autoGroupMangaIfEnabled()
      return result
    } catch (error) {
      logger.error('[API] scanFolderForManga error:', error)
      throw error
    }
  },

  async importComics(paths: string[]): Promise<ImportResult> {
    logger.debug('[API] importComics called with:', paths)
    try {
      const result = await invoke<ImportResult>("import_comics", { paths })
      logger.debug('[API] importComics result:', result)
      this._autoFetchMetadata(result)
      this._autoGroupMangaIfEnabled()
      return result
    } catch (error) {
      logger.error('[API] importComics error:', error)
      throw error
    }
  },

  async scanFolderForComics(folderPath: string): Promise<ImportResult> {
    try {
      const result = await invoke<ImportResult>("scan_folder_for_comics", { folderPath })
      this._autoFetchMetadata(result)
      this._autoGroupMangaIfEnabled()
      return result
    } catch (error) {
      logger.error('[API] scanFolderForComics error:', error)
      throw error
    }
  },

  async getBooksByDomain(domain: 'books' | 'manga_comics', limit: number = 50, offset: number = 0): Promise<BookSummary[]> {
    return invoke("get_book_summaries_by_domain", { domain, limit, offset })
  },



  async getThumbnail(bookId: number): Promise<string | null> {
    if (!hasTauriOrMock()) return null
    return invoke("get_thumbnail", { bookId })
  },

  async getRecommendedBooks(limit: number = 20): Promise<BookSummary[]> {
    if (!hasTauriOrMock()) return []
    return invoke("get_recommended_books", { limit })
  },

  async getLibraryStats(): Promise<LibraryStats> {
    if (!hasTauriOrMock()) {
      return Promise.resolve({ total_books: 10, total_manga: 5, total_size_bytes: 1024 * 1024 * 500 })
    }
    return invoke("get_library_stats")
  },

  async getTotalBooksByDomain(domain: 'books' | 'manga_comics'): Promise<number> {
    if (!hasTauriOrMock()) {
      return Promise.resolve(mockBooks.length) // Mock return
    }
    return invoke("get_total_books_by_domain", { domain })
  },

  async updateReadingStatus(bookId: number, status: string): Promise<void> {
    return invoke("update_reading_status", { bookId, status })
  },

  /** Batch reading-status update (slice F2-a): one IPC + one transaction. */
  async updateReadingStatusBatch(ids: number[], status: string): Promise<number> {
    return invoke("update_reading_status_batch", { ids, status })
  },

  /** Lean series volumes for the series view (slice F2-a). */
  async getSeriesBooksByName(series: string): Promise<SeriesBookItem[]> {
    return invoke("get_series_books_by_name", { series })
  },

  /** Single-row series lookup (replaces getMangaSeriesList(1000,0)+find). */
  async getMangaSeriesByTitle(title: string): Promise<MangaSeries | null> {
    return invoke("get_manga_series_by_title", { title })
  },

  /** Batched book hydration: one IPC for N ids (replaces N× getBook). */
  async getBooksByIds(ids: number[]): Promise<Book[]> {
    return invoke("get_books_by_ids", { ids })
  },

  /** Cancel an in-flight chapter download (slice F9). Partial pages are kept
   * on disk, so re-running the download resumes instead of re-fetching. */
  async cancelMangaChapterDownload(chapterId: string): Promise<boolean> {
    return invoke("cancel_manga_chapter_download", { chapterId })
  },

 async getBooksByReadingStatus(status: string, limit: number = 50, offset: number = 0, domain?: 'books' | 'manga_comics'): Promise<Book[]> {
 return invoke("get_books_by_reading_status", { status, limit, offset, ...(domain ? { domain } : {}) })
  },

  async getReadingHistory(limit: number = 50, offset: number = 0): Promise<Book[]> {
    return invoke("get_reading_history", { limit, offset })
  },

  async resetDatabase(): Promise<void> {
    return invoke("reset_database")
  },

  async exportLibrary(options: ExportOptions): Promise<string> {
    if (isAndroid && options.file_path.startsWith('content://')) {
      const { appCacheDir, join } = await import('@tauri-apps/api/path')
      const cacheDir = await appCacheDir()
      const fmt = options.format.toLowerCase()
      const ext = fmt === 'markdown' || fmt === 'md' ? 'md' : fmt === 'json' ? 'json' : 'csv'
      const tmpName = `shiori_library_export_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${ext}`
      const tmpPath = await join(cacheDir, tmpName)
      try {
        await invoke<string>("export_library", { options: { ...options, file_path: tmpPath } })
        await this.writeDocument(options.file_path, tmpPath)
        return options.file_path
      } finally {
        try {
          const { remove } = await import('@tauri-apps/plugin-fs')
          await remove(tmpPath)
        } catch {
          // Best-effort cleanup of temp cache file
        }
      }
    }
    return invoke("export_library", { options })
  },

  // File dialogs
  async openFileDialog(options?: {
    multiple?: boolean
    title?: string
    filters?: Array<{ name: string; extensions: string[] }>
  }): Promise<string[] | null> {
    if (!isTauri) {
      logger.warn("File dialogs only work in Tauri environment. Please run: npm run tauri dev")
      return Promise.resolve(null)
    }

    if (isAndroid) {
      try {
        logger.debug('[API] Requesting storage permission')
        await invoke("plugin:android-saf|request_storage_permission")
        logger.debug('[API] Opening Android SAF file dialog')
        const result = await invoke<SAFSelectedFilesResponse>("plugin:android-saf|select_files")
        const localPaths = await Promise.all(
          result.files.map(async (file) => {
            if (file.realPath) {
              return file.realPath
            }
            const copied = await api.copyDocument(file.uri, file.name)
            return copied.path
          })
        )
        if (options?.multiple === false && localPaths.length > 0) {
          return [localPaths[0]]
        }
        return localPaths
      } catch (error) {
        logger.error('[API] SAF file selection error:', error)
        if (typeof error === 'string') {
            if (error.toLowerCase().includes('permission denied')) throw error;
            if (error.toLowerCase().includes('user cancelled')) return null;
        }
        // Instead of returning null, throw the error so the caller knows it failed
        throw error;
      }
    }

    try {
      logger.debug('[API] Opening file dialog')
      const result = await open({
        multiple: options?.multiple ?? true,
        ...(options?.title ? { title: options.title } : {}),
        filters: options?.filters ?? [
          {
            name: "Books",
            extensions: ["epub", "pdf", "mobi", "azw", "azw3", "txt", "cbz", "cbr", "fb2", "docx", "html", "htm", "md"],
          },
        ],
      }) as string[] | string | null
      logger.debug('[API] File dialog result:', result)
      if (result === null) return null
      return Array.isArray(result) ? result : [result]
    } catch (error) {
      logger.error('[API] File dialog error:', error)
      throw error
    }
  },

  async openFolderDialog(): Promise<string | null> {
    if (!isTauri) {
      logger.warn("File dialogs only work in Tauri environment. Please run: npm run tauri dev")
      return Promise.resolve("/mock/library/path")
    }
    
    if (isAndroid) {
      try {
        logger.debug('[API] Requesting storage permission')
        await invoke("plugin:android-saf|request_storage_permission")
        logger.debug('[API] Opening Android SAF folder dialog')
        const result = await invoke<{uri: string, realPath?: string}>("plugin:android-saf|select_folder")
        if (result.realPath) {
          return result.realPath
        }
        return result.uri
      } catch (error) {
        logger.error('[API] SAF folder selection error:', error)
        if (typeof error === 'string') {
            if (error.toLowerCase().includes('permission denied')) throw error;
            if (error.toLowerCase().includes('user cancelled')) return null;
        }
        throw error;
      }
    }
    
    return open({
      directory: true,
    }) as Promise<string | null>
  },

  async enumerateTree(uri: string): Promise<SAFEnumerateTreeResponse> {
    if (!isAndroid) {
      throw new Error("SAF enumeration is only supported on Android");
    }
    return invoke<SAFEnumerateTreeResponse>("plugin:android-saf|enumerate_tree", { uri });
  },

  async copyDocument(uri: string, name: string): Promise<SAFCopyDocumentResponse> {
    if (!isAndroid) {
      throw new Error("SAF document copying is only supported on Android");
    }
    return invoke<SAFCopyDocumentResponse>("plugin:android-saf|copy_document", { uri, name });
  },

  async saveFileDialog(
    defaultPath?: string,
    filters?: Array<{ name: string; extensions: string[] }>
  ): Promise<string | null> {
    if (!isTauri) {
      logger.warn("File dialogs only work in Tauri environment. Please run: npm run tauri dev")
      return Promise.resolve(null)
    }

    if (isAndroid) {
      try {
        const ext = defaultPath ? defaultPath.split('.').pop()?.toLowerCase() : null
        const mimeMap: Record<string, string> = {
          json: 'application/json',
          zip: 'application/zip',
          shiori: 'application/zip',
          csv: 'text/csv',
          md: 'text/markdown',
          markdown: 'text/markdown',
          tsv: 'text/tab-separated-values',
          txt: 'text/plain',
          epub: 'application/epub+zip',
          mp3: 'audio/mpeg',
        }
        const mimeType = (ext && mimeMap[ext]) || '*/*'

        const rawName = defaultPath ? defaultPath.split('/').pop() || defaultPath.split('\\').pop() : undefined
        const fileName = rawName || 'export'
        const result = await invoke<{uri: string}>("plugin:android-saf|create_document", { mimeType, fileName })
        return result.uri
      } catch (error) {
        logger.error('[API] SAF save file dialog error:', error)
        if (typeof error === 'string') {
            if (error.toLowerCase().includes('permission denied')) throw error;
            if (error.toLowerCase().includes('user cancelled')) return null;
        }
        throw error;
      }
    }

    return save({
      defaultPath,
      ...(filters ? { filters } : {}),
    }) as Promise<string | null>
  },

  async writeDocument(uri: string, path: string): Promise<void> {
    if (!isAndroid) {
      throw new Error("SAF document writing is only supported on Android");
    }
    return invoke("plugin:android-saf|write_document", { uri, path });
  },

  // Phase 2 Rendering System
  async openBookRenderer(bookId: number, path: string, format: string): Promise<BookMetadata> {
    return invoke("open_book_renderer", { bookId, path, format })
  },

  async closeBookRenderer(bookId: number): Promise<void> {
    return invoke("close_book_renderer", { bookId })
  },

  async getBookToc(bookId: number): Promise<TocEntry[]> {
    return invoke("get_book_toc", { bookId })
  },

  async getBookChapter(bookId: number, chapterIndex: number): Promise<Chapter> {
    return invoke("get_book_chapter", { bookId, chapterIndex })
  },

  async getBookChapterCount(bookId: number): Promise<number> {
    return invoke("get_book_chapter_count", { bookId })
  },

  async searchInBook(bookId: number, query: string): Promise<BookSearchResult[]> {
    return invoke("search_in_book", { bookId, query })
  },

  async getRendererCacheStats(): Promise<CacheStats> {
    return invoke("get_renderer_cache_stats")
  },

  async clearRendererCache(): Promise<void> {
    return invoke("clear_renderer_cache")
  },

  async getEpubResource(bookId: number, resourcePath: string): Promise<Uint8Array> {
    return invoke("get_epub_resource", { bookId, resourcePath })
  },

  // Intrinsic [path, width, height] for image resources, so the reader can
  // reserve layout space and images don't reflow/jump the scroll on decode.
  async getEpubImageSizes(bookId: number, paths: string[]): Promise<Array<[string, number, number]>> {
    return invoke("get_epub_image_sizes", { bookId, paths })
  },

  async renderPdfPage(bookId: number, pageIndex: number, scale: number = 1.0): Promise<number[]> {
    return invoke("render_pdf_page", { bookId, pageIndex, scale })
  },

  async getPdfPageDimensions(bookId: number, pageIndex: number): Promise<[number, number]> {
    return invoke("get_pdf_page_dimensions", { bookId, pageIndex })
  },

  async getPdfFileSize(bookId: number): Promise<number> {
    return invoke("get_pdf_file_size", { bookId })
  },

  async readPdfRange(bookId: number, offset: number, length: number): Promise<Uint8Array> {
    const raw = await invoke<ArrayBuffer | number[]>("read_pdf_range", { bookId, offset, length })
    return raw instanceof Uint8Array ? raw : new Uint8Array(raw)
  },

  // Manga Reader System
  async openManga(bookId: number, path: string): Promise<MangaMetadata> {
    return invoke("open_manga", { bookId, path })
  },

  async getMangaPage(bookId: number, pageIndex: number, maxDimension: number = 1600): Promise<number[]> {
    return invoke("get_manga_page", { bookId, pageIndex, maxDimension })
  },

  async preloadMangaPages(bookId: number, pageIndices: number[], maxDimension: number = 1600): Promise<void> {
    return invoke("preload_manga_pages", { bookId, pageIndices, maxDimension })
  },

  async getMangaPageDimensions(bookId: number, pageIndices: number[]): Promise<[number, number][]> {
    return invoke("get_manga_page_dimensions", { bookId, pageIndices })
  },

  async closeManga(bookId: number): Promise<void> {
    return invoke("close_manga", { bookId })
  },

  // Preferences System (v2.0)
  async getUserPreferences(): Promise<UserPreferences> {
    if (!isTauri) {
      return Promise.resolve({
        theme: 'system',
        language: 'en',
        libraryPath: '',
        mangaLibraryPath: '',
        defaultView: 'grid',
        readingMode: 'continuous',
        compactMode: false,
        autoSync: true,
        downloadTorbox: false,
        torboxApiKey: '',
        preferredContentType: 'both',
        libraryViewMode: 'grid',
        mangaViewMode: 'grid',
        showRecentInHome: true,
        autoGroupMangaVolumes: false,
        groupMangaThreshold: 2,
        readerSettings: {
          fontFamily: 'Inter',
          fontSize: 16,
          lineHeight: 1.5,
          theme: 'dark',
          pageMode: 'single',
          marginSize: 40
        }
      } as unknown as UserPreferences)
    }
    return invoke("get_user_preferences")
  },

  async getThemeSync(): Promise<string> {
    if (!isTauri) return Promise.resolve('system')
    return invoke("get_theme_sync")
  },

  async updateUserPreferences(updates: Partial<UserPreferences>): Promise<void> {
    if (!isTauri) return Promise.resolve()
    return invoke("update_user_preferences", { updates })
  },

  async getBookPreferenceOverrides(): Promise<PreferenceOverride[]> {
    return invoke("get_book_preference_overrides")
  },

  async setBookPreferenceOverride(bookId: number, overrides: Record<string, unknown>): Promise<void> {
    return invoke("set_book_preference_override", { bookId, overrides })
  },

  async clearBookPreferenceOverride(bookId: number): Promise<void> {
    return invoke("clear_book_preference_override", { bookId })
  },

  async getMangaPreferenceOverrides(): Promise<PreferenceOverride[]> {
    return invoke("get_manga_preference_overrides")
  },

  async setMangaPreferenceOverride(bookId: number, overrides: Record<string, unknown>): Promise<void> {
    return invoke("set_manga_preference_override", { bookId, overrides })
  },

  async clearMangaPreferenceOverride(bookId: number): Promise<void> {
    return invoke("clear_manga_preference_override", { bookId })
  },

  async getOnboardingState(): Promise<OnboardingState> {
    if (!isTauri) {
      return Promise.resolve({
        has_completed_onboarding: false,
        completed_steps: [],
        skipped_steps: [],
        last_step: '',
        updated_at: new Date().toISOString(),
        completed: false,
        completedAt: null,
        version: 1,
        skippedSteps: []
      })
    }
    return invoke("get_onboarding_state")
  },

  async completeOnboarding(skippedSteps: string[]): Promise<void> {
    if (!isTauri) return Promise.resolve()
    return invoke("complete_onboarding", { skippedSteps })
  },

  async resetOnboarding(): Promise<void> {
    if (!isTauri) return Promise.resolve()
    return invoke("reset_onboarding")
  },

  // Doodle System
  async saveDoodle(bookId: number, pageNumber: string, strokesJson: string): Promise<Doodle> {
    return invoke("save_doodle", { bookId, pageNumber, strokesJson })
  },

  async getDoodle(bookId: number, pageNumber: string): Promise<Doodle | null> {
    return invoke("get_doodle", { bookId, pageNumber })
  },

  async deleteDoodle(bookId: number, pageNumber: string): Promise<void> {
    return invoke("delete_doodle", { bookId, pageNumber })
  },

  async deleteBookDoodles(bookId: number): Promise<number> {
    return invoke("delete_book_doodles", { bookId })
  },

  // Reading Sessions & Statistics
  async startReadingSession(bookId: number, pagesStart?: number): Promise<ReadingSession> {
    return invoke("start_reading_session", { bookId, pagesStart })
  },

  async endReadingSession(sessionId: string, pagesEnd?: number): Promise<void> {
    return invoke("end_reading_session", { sessionId, pagesEnd })
  },

  async heartbeatReadingSession(sessionId: string, durationSeconds: number): Promise<void> {
    return invoke("heartbeat_reading_session", { sessionId, durationSeconds })
  },

  async getDailyReadingStats(days?: number): Promise<DailyReadingStats[]> {
    return invoke("get_daily_reading_stats", { days })
  },

  async getBookReadingStats(bookId: number): Promise<BookReadingStats> {
    return invoke("get_book_reading_stats", { bookId })
  },

  async getReadingStreak(): Promise<ReadingStreak> {
    return invoke("get_reading_streak")
  },

  async getReadingGoal(): Promise<ReadingGoal> {
    return invoke("get_reading_goal")
  },

  async updateReadingGoal(dailyMinutesTarget: number, yearlyBooksTarget?: number): Promise<ReadingGoal> {
    return invoke("update_reading_goal", { dailyMinutesTarget, yearlyBooksTarget })
  },

  async getTodayReadingTime(): Promise<number> {
    return invoke("get_today_reading_time")
  },

  async getReadingWrapped(year?: number): Promise<ReadingWrappedData> {
    return invoke("get_reading_wrapped", { year })
  },

  // Backup & Restore
  // Accepts either the new BackupSelection or the legacy options shape
  // ({ include_books, frontend_settings }) so existing callers keep working.
  async createBackup(
    backupPath: string,
    selection: BackupSelection | { include_books: boolean; frontend_settings?: string },
    frontendSettingsJson?: string,
  ): Promise<BackupInfo> {
    let sel: BackupSelection
    let settingsJson: string | undefined = frontendSettingsJson
    if ('categories' in selection) {
      sel = selection
    } else {
      sel = {
        categories: [],
        includeCredentials: false,
        includeBooks: selection.include_books,
        frontendSettings: !!selection.frontend_settings,
      }
      settingsJson = selection.frontend_settings ?? frontendSettingsJson
    }
    return invoke("create_backup", { backupPath, selection: sel, frontendSettings: settingsJson })
  },

  async restoreBackup(backupPath: string, selection?: RestoreSelection): Promise<RestoreInfo> {
    const sel: RestoreSelection = selection ?? { categories: [], conflictPolicy: 'skip', includeCredentials: false }
    return invoke("restore_backup", { backupPath, selection: sel })
  },

  async getBackupInfo(backupPath: string): Promise<BackupInfo> {
    return invoke("get_backup_info", { backupPath })
  },

  async dictionaryLookup(word: string, lang?: string): Promise<DictionaryResponse> {
    return invoke("dictionary_lookup", { word, lang })
  },

  async getOfflineDictionaries(): Promise<OfflineDictionary[]> {
    return invoke("get_offline_dictionaries")
  },

  async importDictionary(filePath: string): Promise<OfflineDictionary> {
    return invoke("import_dictionary", { filePath })
  },

  async deleteOfflineDictionary(id: number): Promise<void> {
    return invoke("delete_offline_dictionary", { id })
  },

  async toggleOfflineDictionary(id: number, enabled: boolean): Promise<void> {
    return invoke("toggle_offline_dictionary", { id, enabled })
  },

  async translateText(text: string, targetLang: string, sourceLang?: string): Promise<TranslationResponse> {
    return invoke("translate_text", { text, sourceLang, targetLang })
  },

  async getMangaSeriesList(limit?: number, offset?: number): Promise<MangaSeries[]> {
    return invoke("get_manga_series_list", { limit, offset })
  },

  async getSeriesVolumes(seriesId: number): Promise<MangaVolume[]> {
    return invoke("get_series_volumes", { seriesId })
  },

  async autoGroupMangaVolumes(): Promise<number> {
    return invoke("auto_group_manga_volumes")
  },

  async createMangaSeries(title: string): Promise<number> {
    return invoke("create_manga_series", { title })
  },

  async updateMangaSeries(seriesId: number, updates: Partial<MangaSeries>): Promise<void> {
    return invoke("update_manga_series", { seriesId, updates })
  },

  async assignBookToSeries(bookId: number, seriesTitle: string, chapterNumber?: number): Promise<void> {
    return invoke("assign_book_to_series", { bookId, seriesTitle, chapterNumber })
  },

  async removeBookFromSeries(bookId: number): Promise<void> {
    return invoke("remove_book_from_series", { bookId })
  },

  async deleteMangaSeries(seriesId: number): Promise<void> {
    return invoke("delete_manga_series", { seriesId })
  },

  async mergeMangaSeries(sourceIds: number[], targetId: number): Promise<void> {
    return invoke("merge_manga_series", { sourceIds, targetId })
  },

  async startFolderWatch(): Promise<void> {
    return invoke("start_folder_watch")
  },

  async stopFolderWatch(): Promise<void> {
    return invoke("stop_folder_watch")
  },

  async addWatchFolder(path: string, enabled: boolean): Promise<void> {
    return invoke("add_watch_folder", { path, enabled })
  },

  async removeWatchFolder(path: string): Promise<void> {
    return invoke("remove_watch_folder", { path })
  },

  async getWatchFolders(): Promise<WatchFolder[]> {
    return invoke("get_watch_folders")
  },

  async getWatchStatus(): Promise<{ is_running: boolean; watched_folders_count: number; enabled_folders_count: number }> {
    return invoke("get_watch_status")
  },

  // Torbox Integration
  async torboxSetApiKey(apiKey: string | null): Promise<void> {
    return invoke("torbox_set_api_key", { apiKey })
  },

  async torboxGetApiKey(): Promise<string | null> {
    return invoke("torbox_get_api_key")
  },

  async torboxAddMagnet(magnet: string): Promise<number> {
    return invoke("torbox_add_magnet", { magnet })
  },

  async torboxGetStatus(torrentId: number): Promise<{ id: number; name: string; size: number; progress: number; downloadSpeed: number; status: string; files: { id: number; name: string; size: number }[] | null }> {
    return invoke("torbox_get_status", { torrentId })
  },

  async torboxGetDownloadLink(torrentId: number, fileId?: number): Promise<string> {
    return invoke("torbox_get_download_link", { torrentId, fileId })
  },

  async torboxDownloadAndImport(magnet: string, filenameHint?: string): Promise<string> {
    return invoke("torbox_download_and_import", { magnet, filenameHint })
  },

  async verifyTorboxKey(apiKey: string): Promise<VerifyTorboxKeyResult> {
    if (!isTauri) return Promise.resolve({ valid: true, email: "mock@example.com", plan: 1, message: "Mocked key" })
    return invoke<VerifyTorboxKeyResult>("verify_torbox_key", { apiKey })
  },

  async sendToTorbox(magnetLink: string, filenameHint?: string): Promise<SendToTorboxResult> {
    return invoke<SendToTorboxResult>("send_to_torbox", { magnetLink, filenameHint })
  },

  async getTorboxInstant(torrentId: number): Promise<{ id: number; name: string; size: number; progress: number; downloadSpeed: number; status: string; files: { id: number; name: string; size: number }[] | null }> {
    return invoke("get_torbox_instant", { torrentId })
  },

  async addToTorboxQueue(magnetLink: string): Promise<AddToTorboxQueueResult> {
    return invoke<AddToTorboxQueueResult>("add_to_torbox_queue", { magnetLink })
  },

  async saveTorboxKey(apiKey: string): Promise<void> {
    if (!isTauri) return Promise.resolve()
    return invoke("save_torbox_key", { apiKey })
  },

  async getTorboxKey(): Promise<string | null> {
    if (!isTauri) return Promise.resolve("mock_torbox_key_123")
    return invoke("get_torbox_key")
  },

  async importFromTorbox(magnetLink: string, filenameHint?: string): Promise<string> {
    return invoke("import_from_torbox", { magnetLink, filenameHint })
  },

  async importExistingTorboxTarget(torrentId: number, fileId?: number, filenameHint?: string): Promise<string> {
    return invoke("import_existing_torbox_target", { torrentId, fileId, filenameHint })
  },

  async resolveTorboxDownload(torrentId: number, fileId?: number): Promise<string> {
    return invoke("resolve_torbox_download", { torrentId, fileId })
  },

  async waitForTorboxCompletion(torrentId: number, maxWaitSeconds?: number): Promise<{ id: number; name: string; size: number; progress: number; downloadSpeed: number; status: string; files: { id: number; name: string; size: number }[] | null }> {
    return invoke("wait_for_torbox_completion", { torrentId, maxWaitSeconds })
  },

  async annasArchiveDownload(contentId: string, titleHint?: string): Promise<string> {
    return invoke("annas_archive_download", { contentId, titleHint })
  },

  async searchAnnasArchive(query: string): Promise<AnnasMagnetItem[]> {
    const res = await invoke<PluginSearchResponse>("plugin_search_with_meta", { sourceId: "annas-archive", query, page: 1, limit: 10 })
    const results: AnnasMagnetItem[] = []
    
    // We only take the top 5 to avoid spamming the backend
    for (const item of res.items.slice(0, 5)) {
      const md5 = item.extra.md5
      if (!md5) continue
      
      try {
        const links = await invoke<{ url: string; downloadType: string; label?: string }[]>("annas_archive_get_torrent_links", { contentId: md5 })
        const magnetLink = links.find(l => l.url.startsWith('magnet:'))
        if (magnetLink) {
          results.push({
            title: item.title,
            magnet: magnetLink.url,
            size: magnetLink.label || 'Unknown',
            md5,
            shardOnly: false
          })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : typeof err === 'object' && err !== null ? JSON.stringify(err) : String(err)
        const technicalDetails = typeof err === 'object' && err !== null && 'technicalDetails' in err ? String((err as { technicalDetails?: unknown }).technicalDetails ?? '') : ''
        if (msg.includes('shard torrents') || technicalDetails.includes('shard torrents')) {
          // Expected case: book lives in a public dataset shard, no per-book magnet.
          results.push({
            title: item.title,
            size: 'Dataset shard',
            magnet: null,
            md5,
            shardOnly: true
          })
        } else {
          console.warn(`Failed to fetch magnet for ${md5}`, err)
        }
      }
    }
    return results
  },

  async searchNyaa(query: string): Promise<{ title: string, magnet: string, size: string, seeders: string }[]> {
    const res = await invoke<PluginSearchResponse>("plugin_search_with_meta", { sourceId: "nyaa", query: query, page: 1, limit: 75 })
    return res.items
      .filter(item => item.extra.magnet)
      .map(item => ({
        title: item.title,
        magnet: item.extra.magnet,
        size: item.description?.replace('Size: ', '') || 'Unknown',
        seeders: '0' // Nyaa RSS doesn't return seeders easily
      }))
  },

  async annasArchiveGetTorrentLinks(contentId: string): Promise<{ url: string; downloadType: string; label?: string }[]> {
    return invoke("annas_archive_get_torrent_links", { contentId })
  },

  async annasArchiveSendToTorbox(contentId: string, filenameHint?: string): Promise<string> {
    return invoke("annas_archive_send_to_torbox", { contentId, filenameHint })
  },

  async annasArchiveBookSources(contentId: string): Promise<{ hasDirect: boolean; hasMagnet: boolean; hasLibgenShard: boolean; hasZlibShard: boolean }> {
    return invoke("annas_archive_book_sources", { contentId })
  },

  async annaArchiveGetConfig(): Promise<AnnaArchiveConfig> {
    return invoke("anna_archive_get_config")
  },

  async annaArchiveSetConfig(config: AnnaArchiveConfig): Promise<void> {
    return invoke("anna_archive_set_config", { config })
  },

  async debridResolveAndImport(provider: 'auto' | 'torbox', candidateLinks: string[], filenameHint?: string): Promise<DebridResolveResult> {
    return invoke("debrid_resolve_and_import", { provider, candidateLinks, filenameHint })
  },

  async proxyMangaImage(sourceId: string, imageUrl: string): Promise<Uint8Array<ArrayBuffer>> {
    return invoke<ArrayBuffer>('proxy_manga_image', { sourceId, imageUrl }).then(arr => new Uint8Array(arr))
  },

  // ── Online cache management (performance plan Slices 3/4/9) ──

  /** Combined disk-cache stats: entries + bytes per cache (source data, images). */
  async getOnlineCacheStats(): Promise<{ source: OnlineCacheStat; images: OnlineCacheStat }> {
    return invoke('get_online_cache_stats')
  },

  /** Clear the online caches. which: 'source' | 'images' | 'all'. */
  async clearOnlineCache(which: 'source' | 'images' | 'all'): Promise<void> {
    return invoke('clear_online_cache', { which })
  },

  // Calibre Conversion
  async checkCalibreAvailable(): Promise<boolean> {
    return invoke("check_calibre_available")
  },

  async convertWithCalibre(
    inputPath: string,
    outputFormat: string,
    replaceOriginal: boolean,
    bookId?: number
  ): Promise<{ success: boolean; output_path: string; message: string }> {
    return invoke("convert_with_calibre", {
      inputPath,
      outputFormat,
      replaceOriginal,
      bookId,
    })
  },

  // Auto-Convert on Open (legacy destructive path — kept for backend compat, no UI calls it)
  async convertAndReplaceBook(
    bookId: number
  ): Promise<{ new_path: string; new_format: string; title: string; cover_path: string | null; report?: ConversionReportPayload | null }> {
    return invoke("convert_and_replace_book", { bookId })
  },

  // ── Convert to EPUB (menu-triggered, NON-destructive) ──

  /**
   * Convert a book to EPUB on demand. Non-destructive: the original file and
   * DB row are left untouched. Uses the conversion engine job queue and emits
   * `conversion:progress` / `conversion:complete` / `conversion:error` events.
   */
  async convertBook(
    bookId: number
  ): Promise<{ new_path: string; new_format: string; report?: ConversionReportPayload | null }> {
    return invoke("convert_book", { bookId })
  },

  // ── New v2.1: native Rust conversion pipeline with real-time progress ──

  /** Returns true if the file at bookPath needs format conversion before reading. */
  async bookNeedsConversion(bookPath: string): Promise<boolean> {
    return invoke("book_needs_conversion", { bookPath })
  },

  /**
   * Open a book for reading — converts it to EPUB on the fly if needed.
   * Emits `conversion-progress` events to the window during conversion.
   * Returns the path to the (possibly converted) EPUB file.
   */
  async openBookForReading(bookId: number): Promise<string> {
    return invoke("open_book_for_reading", { bookId })
  },

  /** Delete all converted EPUBs from the Shiori temp cache directory. */
  async cleanupConvertedCache(): Promise<void> {
    return invoke("cleanup_converted_cache")
  },

  // ── Prowlarr ──────────────────────────────────────────────────

  /** Test connectivity to a Prowlarr instance. Returns true on success. */
  async prowlarrTestConnection(url: string, apiKey: string): Promise<boolean> {
    return invoke("test_prowlarr_connection", { url, apiKey })
  },

  /** Search Prowlarr for releases. categories: Newznab IDs e.g. [7000, 8000]. */
  async prowlarrSearch(url: string, apiKey: string, query: string, categories: number[]): Promise<ProwlarrResult[]> {
    return invoke("search_prowlarr", { url, apiKey, query, categories })
  },

  /** Grab a Prowlarr release by guid + indexerId. Returns magnet/download URL. */
  async prowlarrGrabRelease(url: string, apiKey: string, guid: string, indexerId: number): Promise<string> {
    return invoke("grab_prowlarr_release", { url, apiKey, guid, indexerId })
  },

  // ── Piper TTS ─────────────────────────────────────────────────

  async getAvailableVoices(): Promise<VoiceInfo[]> {
    return invoke("get_available_voices")
  },

  async downloadVoice(voice: VoiceInfo): Promise<void> {
    return invoke("download_voice", { voice })
  },

  async synthesizeSpeech(text: string, voiceId: string): Promise<string> {
    return invoke("synthesize_speech", { text, voiceId })
  },

  async synthesizeEdgeTts(
    text: string,
    voice?: string,
    rate?: number,
    pitch?: number
  ): Promise<number[]> {
    return invoke("synthesize_edge_tts", { text, voice, rate, pitch })
  },

  // ── Cartography (Book Maps & Journey Pins) ───────────────────────

  async getBookMaps(bookId: number): Promise<BookMap[]> {
    return invoke("get_book_maps", { bookId })
  },

  async addBookMap(
    bookId: number,
    title: string,
    imageUrl: string,
    width?: number,
    height?: number
  ): Promise<BookMap> {
    return invoke("add_book_map", { bookId, title, imageUrl, width, height })
  },

  async deleteBookMap(mapId: number): Promise<void> {
    return invoke("delete_book_map", { mapId })
  },

  async getMapPins(mapId: number): Promise<BookMapPin[]> {
    return invoke("get_map_pins", { mapId })
  },

  async saveMapPin(params: {
    pinId?: number
    mapId: number
    bookId: number
    label: string
    notes?: string
    chapterIndex?: number
    xPercent: number
    yPercent: number
    color?: string
  }): Promise<BookMapPin> {
    return invoke("save_map_pin", {
      pinId: params.pinId,
      mapId: params.mapId,
      bookId: params.bookId,
      label: params.label,
      notes: params.notes,
      chapterIndex: params.chapterIndex,
      xPercent: params.xPercent,
      yPercent: params.yPercent,
      color: params.color,
    })
  },

  async deleteMapPin(pinId: number): Promise<void> {
    return invoke("delete_map_pin", { pinId })
  },

  // ── Vocabulary & Spaced Repetition Auto-Deck ────────────────────

  async addVocabularyWord(params: {
    bookId?: number
    word: string
    cleanWord?: string
    reading?: string
    definition: string
    sentenceContext?: string
    chapterTitle?: string
  }): Promise<VocabularyWord> {
    return invoke("add_vocabulary_word", {
      bookId: params.bookId,
      word: params.word,
      cleanWord: params.cleanWord || params.word.toLowerCase(),
      reading: params.reading,
      definition: params.definition,
      sentenceContext: params.sentenceContext,
      chapterTitle: params.chapterTitle,
    })
  },

  async getVocabularyWords(bookId?: number, dueOnly = false): Promise<VocabularyWord[]> {
    return invoke("get_vocabulary_words", { bookId, dueOnly })
  },

  async reviewVocabularyWord(cardId: number, grade: number): Promise<VocabularyWord> {
    return invoke("review_vocabulary_word", { cardId, grade })
  },

  async deleteVocabularyWord(cardId: number): Promise<void> {
    return invoke("delete_vocabulary_word", { cardId })
  },

  async getVocabularyStats(bookId?: number): Promise<VocabularyStats> {
    return invoke("get_vocabulary_stats", { bookId })
  },

  async exportVocabularyAnki(bookId?: number): Promise<string> {
    return invoke("export_vocabulary_anki", { bookId })
  },

  async searchBookMetadata(title: string, author?: string, providers?: Array<'openlibrary' | 'anilist' | 'wikipedia'>): Promise<any[]> {
    return invoke('search_book_metadata', { title, author: author ?? null, providers });
  },
}

/**
 * Sets the native desktop webview zoom level.
 * Uses native WebKitGTK / WebView2 / WKWebView zoom instead of CSS zoom.
 * This guarantees that DOM element coordinates and Radix UI / Floating UI
 * popovers, dropdowns, and selects remain 100% pixel-aligned without displacement.
 */
export async function setNativeZoom(scale: number): Promise<void> {
  if (!isTauri || isAndroid) return;
  const clamped = Math.max(0.5, Math.min(2.5, Number.isFinite(scale) ? scale : 1.0));
  try {
    const { getCurrentWebview } = await import('@tauri-apps/api/webview');
    await getCurrentWebview().setZoom(clamped);
  } catch {
    try {
      await invoke('set_window_zoom', { scale: clamped });
    } catch (e) {
      logger.warn('[setNativeZoom] Failed to set native webview zoom', e);
    }
  }
}
