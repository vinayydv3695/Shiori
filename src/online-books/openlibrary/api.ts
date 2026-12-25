import { invoke } from '@tauri-apps/api/core';
import { hasRealTauriRuntime } from '../coverHostHealth';
import { OpenLibrarySearchResponse, OpenLibraryTrendingResponse, OpenLibraryWork, OpenLibrarySubjectResponse } from './types';

const GUTENDEX_BASE = 'https://gutendex.com/books';
const OPEN_LIBRARY_BASE = 'https://openlibrary.org';
const COVER_HIT_TTL_MS = 30 * 60 * 1000;
const COVER_MISS_TTL_MS = 5 * 60 * 1000;
const GOOGLE_BOOKS_BASE_BACKOFF_MS = 5 * 60 * 1000;
const GOOGLE_BOOKS_MAX_BACKOFF_MS = 30 * 60 * 1000;
const OPENLIBRARY_COOLDOWN_MS = 2 * 60 * 1000;
const GOOGLE_BACKOFF_STORAGE_KEY = 'shiori:gbooks-cooldown-until';
const MAX_CONCURRENT_COVER_LOOKUPS = 2;

async function fetchWithTimeout(url: string, timeoutMs: number = 3500): Promise<Response> {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { signal: controller.signal });
    clearTimeout(id);
    return response;
  } catch (err) {
    clearTimeout(id);
    throw err;
  }
}

export async function fetchTrendingBooks(gutenbergEnabled = true): Promise<OpenLibraryWork[]> {
  if (gutenbergEnabled) {
    try {
      const res = await fetchWithTimeout(`${GUTENDEX_BASE}/?topic=fiction`, 3000);
      if (res.ok) {
        const data = await res.json();
        if (data.results && data.results.length > 0) {
          const works: OpenLibraryWork[] = data.results.map((item: any) => ({
            key: `gutenberg-${item.id}`,
            title: item.title,
            author_name: (item.authors || []).map((a: any) => a.name),
            first_publish_year: undefined,
            cover_url: item.formats?.['image/jpeg'] || undefined,
          }));
          if (works.length > 0) return works;
        }
      }
    } catch {
      // fallback
    }
  }

  // 2. Fallback to OpenLibrary Trending Daily
  try {
    const response = await fetchWithTimeout(`${OPEN_LIBRARY_BASE}/trending/daily.json`, 3500);
    if (response.ok) {
      const data = (await response.json()) as OpenLibraryTrendingResponse;
      if (data.works && data.works.length > 0) {
        return data.works;
      }
    }
  } catch {
    // Ignore and let caller use cached/curated items
  }

  return [];
}

export async function fetchSubjectBooks(subject: string, limit: number = 36, gutenbergEnabled = true): Promise<any[]> {
  const gutendexTopicMap: Record<string, string> = {
    science_fiction: 'science fiction',
    classic_literature: 'classic',
    fantasy: 'adventure',
  };

  const topic = gutendexTopicMap[subject] || subject;

  if (gutenbergEnabled) {
    try {
      const res = await fetchWithTimeout(`${GUTENDEX_BASE}/?topic=${encodeURIComponent(topic)}`, 3000);
      if (res.ok) {
        const data = await res.json();
        if (data.results && data.results.length > 0) {
          const works = data.results.slice(0, limit).map((item: any) => ({
            key: `gutenberg-${item.id}`,
            title: item.title,
            authors: (item.authors || []).map((a: any) => ({ name: a.name })),
            first_publish_year: undefined,
            cover_url: item.formats?.['image/jpeg'] || undefined,
          }));
          if (works.length > 0) return works;
        }
      }
    } catch {
      // fallback
    }
  }

  // 2. Fallback to OpenLibrary subject API
  try {
    const response = await fetchWithTimeout(
      `${OPEN_LIBRARY_BASE}/subjects/${encodeURIComponent(subject.toLowerCase())}.json?limit=${limit}`,
      3500,
    );
    if (response.ok) {
      const data = (await response.json()) as OpenLibrarySubjectResponse;
      if (data.works && data.works.length > 0) {
        return data.works;
      }
    }
  } catch {
    // Ignore and let caller use cached/curated items
  }

  return [];
}

interface CoverCacheEntry {
  url: string | null;
  cachedAt: number;
}

// In-memory cache + in-flight deduplication for book cover lookups to prevent 429 bursts.
const coverCache = new Map<string, CoverCacheEntry>();
const inFlightCovers = new Map<string, Promise<string | null>>();

let googleBooksRateLimitedUntil = readGoogleBooksCooldown();
let googleBooks429Streak = 0;
let googleBooksQueueTail: Promise<unknown> = Promise.resolve();

let openLibraryCooldownUntil = 0;
let openLibraryConsecutiveFailures = 0;

let activeCoverLookups = 0;
const pendingCoverWaiters: Array<() => void> = [];

function readGoogleBooksCooldown(): number {
  try {
    const raw = sessionStorage.getItem(GOOGLE_BACKOFF_STORAGE_KEY);
    if (!raw) return 0;
    const until = Number(raw);
    return Number.isFinite(until) && until > Date.now() ? until : 0;
  } catch {
    return 0;
  }
}

function writeGoogleBooksCooldown(until: number): void {
  try {
    if (until > Date.now()) {
      sessionStorage.setItem(GOOGLE_BACKOFF_STORAGE_KEY, String(until));
    } else {
      sessionStorage.removeItem(GOOGLE_BACKOFF_STORAGE_KEY);
    }
  } catch {
    // Ignore restricted storage environments.
  }
}

async function runWithLookupSlot<T>(task: () => Promise<T>): Promise<T> {
  if (activeCoverLookups >= MAX_CONCURRENT_COVER_LOOKUPS) {
    await new Promise<void>((resolve) => pendingCoverWaiters.push(resolve));
  }
  activeCoverLookups += 1;
  try {
    return await task();
  } finally {
    activeCoverLookups -= 1;
    const next = pendingCoverWaiters.shift();
    if (next) next();
  }
}

function enqueueGoogleBooks<T>(task: () => Promise<T>): Promise<T> {
  const next = googleBooksQueueTail.then(task, task);
  googleBooksQueueTail = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

async function lookupOpenLibraryCover(cleanTitle: string, cleanAuthor: string): Promise<string | null> {
  if (Date.now() < openLibraryCooldownUntil) {
    return null;
  }
  let query = `title=${encodeURIComponent(cleanTitle)}`;
  if (cleanAuthor) {
    query += `&author=${encodeURIComponent(cleanAuthor)}`;
  }
  try {
    const response = await fetchWithTimeout(`${OPEN_LIBRARY_BASE}/search.json?${query}&limit=1`, 2500);
    if (response.ok) {
      openLibraryConsecutiveFailures = 0;
      const data = (await response.json()) as OpenLibrarySearchResponse;
      if (data.docs && data.docs.length > 0 && data.docs[0].cover_i) {
        return `https://covers.openlibrary.org/b/id/${data.docs[0].cover_i}-L.jpg`;
      }
      return null;
    }
    if (response.status >= 500 || response.status === 429) {
      openLibraryConsecutiveFailures += 1;
      if (openLibraryConsecutiveFailures >= 2) {
        openLibraryCooldownUntil = Date.now() + OPENLIBRARY_COOLDOWN_MS;
      }
    }
  } catch {
    openLibraryConsecutiveFailures += 1;
    if (openLibraryConsecutiveFailures >= 2) {
      openLibraryCooldownUntil = Date.now() + OPENLIBRARY_COOLDOWN_MS;
    }
  }
  return null;
}

async function lookupGoogleBooksCover(cleanTitle: string, cleanAuthor: string): Promise<string | null> {
  return enqueueGoogleBooks(async () => {
    if (Date.now() <= googleBooksRateLimitedUntil) {
      return null;
    }
    try {
      let q = `intitle:${encodeURIComponent(cleanTitle)}`;
      if (cleanAuthor) {
        q += `+inauthor:${encodeURIComponent(cleanAuthor)}`;
      }
      const gRes = await fetchWithTimeout(`https://www.googleapis.com/books/v1/volumes?q=${q}&maxResults=1`, 2500);
      if (gRes.status === 429) {
        googleBooks429Streak += 1;
        const backoff = Math.min(
          GOOGLE_BOOKS_BASE_BACKOFF_MS * 2 ** Math.max(0, googleBooks429Streak - 1),
          GOOGLE_BOOKS_MAX_BACKOFF_MS,
        );
        googleBooksRateLimitedUntil = Date.now() + backoff;
        writeGoogleBooksCooldown(googleBooksRateLimitedUntil);
        return null;
      }
      if (gRes.ok) {
        googleBooks429Streak = 0;
        const gData = await gRes.json();
        if (gData.items && gData.items.length > 0 && gData.items[0].volumeInfo?.imageLinks) {
          const links = gData.items[0].volumeInfo.imageLinks;
          const cover = links.extraLarge || links.large || links.medium || links.thumbnail || links.smallThumbnail;
          if (cover) {
            return String(cover).replace('http:', 'https:').replace('&edge=curl', '');
          }
        }
      }
    } catch {
      // Fallback exhausted
    }
    return null;
  });
}

export async function fetchCoverForBook(title: string, author?: string): Promise<string | null> {
  const cleanTitle = title.replace(/\(.*?\)/g, '').replace(/\[.*?\]/g, '').trim();
  const cleanAuthor = author && author !== 'Unknown Author' ? author.replace(/Unknown Author/i, '').trim() : '';
  if (!cleanTitle) return null;
  const cacheKey = `${cleanTitle.toLowerCase()}:${cleanAuthor.toLowerCase()}`;

  const cached = coverCache.get(cacheKey);
  if (cached) {
    const ttl = cached.url ? COVER_HIT_TTL_MS : COVER_MISS_TTL_MS;
    if (Date.now() - cached.cachedAt < ttl) {
      return cached.url;
    }
    coverCache.delete(cacheKey);
  }

  const inFlight = inFlightCovers.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const lookupPromise = runWithLookupSlot(async () => {
    let cover: string | null = null;

    if (hasRealTauriRuntime()) {
      try {
        cover = await invoke<string | null>('lookup_book_cover_url', {
          title: cleanTitle,
          author: cleanAuthor || null,
        });
        coverCache.set(cacheKey, { url: cover || null, cachedAt: Date.now() });
        return cover || null;
      } catch {
        // Fall through to web lookup if backend command is unavailable.
      }
    }

    // 1. Try OpenLibrary first (no API-key burst quota).
    cover = await lookupOpenLibraryCover(cleanTitle, cleanAuthor);

    // 2. Fallback to serialized Google Books query (prevents concurrent 429 storms).
    if (!cover) {
      cover = await lookupGoogleBooksCover(cleanTitle, cleanAuthor);
    }

    coverCache.set(cacheKey, { url: cover, cachedAt: Date.now() });
    return cover;
  }).finally(() => {
    inFlightCovers.delete(cacheKey);
  });

  inFlightCovers.set(cacheKey, lookupPromise);
  return lookupPromise;
}

export function resetCoverLookupStateForTests(): void {
  coverCache.clear();
  inFlightCovers.clear();
  googleBooksRateLimitedUntil = 0;
  googleBooks429Streak = 0;
  googleBooksQueueTail = Promise.resolve();
  openLibraryCooldownUntil = 0;
  openLibraryConsecutiveFailures = 0;
  writeGoogleBooksCooldown(0);
}
