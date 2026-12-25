import { invoke } from '@tauri-apps/api/core';
import { GutendexResponse } from './types';
import type { OnlineAdvancedFilters } from '@/store/onlineSearchStore';

const API_BASE = 'https://gutendex.com/books/';

/**
 * fetchGutenbergBooks with a 1h client-side cache (performance plan Slice 7):
 * gutendex.com is slow and rate-limited; repeat identical searches are served
 * from localStorage. `signal` lets the caller abort a stale request.
 */
const GUTENBERG_CACHE_TTL = 60 * 60 * 1000; // 1h

// Hard cap on gutenberg requests. gutendex.com is slow, rate-limited, and on
// some networks (mobile carriers / filtered regions) it blackholes requests
// entirely — without this cap an unanswered fetch made the books search
// spinner spin forever (Promise.allSettled waits for every fetcher).
const GUTENBERG_FETCH_TIMEOUT_MS = 5_000;

/**
 * fetch() with a timeout, still abortable by the caller's signal.
 * Whichever fires first (timeout or external abort) cancels the request.
 */
async function fetchWithTimeout(url: string, signal?: AbortSignal): Promise<GutendexResponse> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GUTENBERG_FETCH_TIMEOUT_MS);
  const onOuterAbort = () => controller.abort();
  signal?.addEventListener('abort', onOuterAbort);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) throw new Error('Catalog unavailable');
    const data = await response.json();
    if (!Array.isArray(data?.results)) throw new Error('Invalid catalog response');
    return data;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onOuterAbort);
  }
}

function gutenbergCacheKey(url: string): string {
  return `gutenberg-cache:${url}`;
}

function readGutenbergCache(url: string): GutendexResponse | null {
  try {
    const raw = localStorage.getItem(gutenbergCacheKey(url));
    if (!raw) return null;
    const { at, data } = JSON.parse(raw) as { at: number; data: GutendexResponse };
    if (Date.now() - at > GUTENBERG_CACHE_TTL) {
      localStorage.removeItem(gutenbergCacheKey(url));
      return null;
    }
    return data;
  } catch {
    return null;
  }
}

function writeGutenbergCache(url: string, data: GutendexResponse): void {
  try {
    localStorage.setItem(gutenbergCacheKey(url), JSON.stringify({ at: Date.now(), data }));
  } catch {
    // Storage full/blocked — skip caching, never crash the search.
  }
}

export async function fetchGutenbergBooks(
  query?: string,
  page: number = 1,
  filters?: OnlineAdvancedFilters,
  signal?: AbortSignal,
): Promise<GutendexResponse> {
  const url = new URL(API_BASE);
  
  if (query) {
    url.searchParams.set('search', query);
  }
  
  if (filters) {
    if (filters.author) {
      // Gutenberg searches author + title in 'search' param, so append it
      const currentSearch = url.searchParams.get('search') || '';
      url.searchParams.set('search', currentSearch ? `${currentSearch} ${filters.author}` : filters.author);
    }
    if (filters.yearStart !== undefined) {
      url.searchParams.set('author_year_start', filters.yearStart.toString());
    }
    if (filters.yearEnd !== undefined) {
      url.searchParams.set('author_year_end', filters.yearEnd.toString());
    }
    if (filters.language) {
      url.searchParams.set('languages', filters.language);
    }
  }

  if (page > 1) {
    url.searchParams.set('page', page.toString());
  }

  const urlStr = url.toString();
  const cached = readGutenbergCache(urlStr);
  if (cached) {
    return cached;
  }

  let data: GutendexResponse;
  try {
    data = await fetchWithTimeout(urlStr, signal);
  } catch (error) {
    signal?.throwIfAborted();
    // The direct catalog has no structured language or author-year filters.
    if (filters?.language || filters?.yearStart != null || filters?.yearEnd != null) throw error;
    data = await invoke<GutendexResponse>('search_gutenberg_catalog', {
      query: url.searchParams.get('search') || '', page,
    });
    signal?.throwIfAborted();
  }
  writeGutenbergCache(urlStr, data);
  return data;
}

export function fetchPopularGutenbergBooks(): Promise<GutendexResponse> {
  return fetchGutenbergBooks('');
}
