import { registerMemoryCache } from '@/lib/lowMemory';
import { api, isAndroid } from '@/lib/tauri';
import type { Chapter } from '@/lib/tauri';
import { applySearchHighlight, processEpubHtml } from './epubProcessing';

// Hold only processed base HTML. Highlighted search results belong to the
// active reader, so successive searches cannot evict neighboring chapters.
let generation = 0;
const MAX_PROCESSED_CHAPTERS = isAndroid ? 3 : 5;
const MAX_PROCESSED_CHAPTER_BYTES = (isAndroid ? 8 : 32) * 1024 * 1024;
const processedChapterCache = new Map<string, Chapter>();
let processedChapterCacheBytes = 0;
// Book whose chapters are currently cached; used to drop the previous book's
// entries when the user switches books mid-session (the cache is keyed by
// bookId, so stale entries from Book A would otherwise linger behind Book B).
let cachedBookId: number | undefined = undefined;
// In-flight processed-chapter fetches keyed by book+index. Both readers
// (PremiumEpubReader's loadChapter/preloads and ContinuousEpubView's batch
// loader) can request the same chapter concurrently; without this they would
// duplicate the IPC fetch and the processing pass.
const inFlightProcessedChapters = new Map<string, Promise<Chapter>>();
registerMemoryCache('epub-chapters', clearProcessedChapterCache);

function estimateProcessedChapterBytes(chapter: Chapter): number {
  // JS strings are UTF-16; the rewritten protocol URLs still keep browser-side
  // decoded resources alive, so this is deliberately conservative not exact.
  return chapter.content.length * 2;
}

function getCachedChapter(bookId: number, index: number): Chapter | undefined {
  const key = `${bookId}:${index}`;
  const hit = processedChapterCache.get(key);
  if (hit !== undefined) {
    // Refresh recency
    processedChapterCache.delete(key);
    processedChapterCache.set(key, hit);
  }
  return hit;
}

function setCachedChapter(bookId: number, index: number, chapter: Chapter): void {
  const key = `${bookId}:${index}`;
  const size = estimateProcessedChapterBytes(chapter);
  const previous = processedChapterCache.get(key);
  if (previous) {
    processedChapterCacheBytes -= estimateProcessedChapterBytes(previous);
    processedChapterCache.delete(key);
  }
  if (size > MAX_PROCESSED_CHAPTER_BYTES) return;

  while (
    processedChapterCache.size > 0 &&
    (processedChapterCache.size >= MAX_PROCESSED_CHAPTERS ||
      processedChapterCacheBytes + size > MAX_PROCESSED_CHAPTER_BYTES)
  ) {
    const oldest = processedChapterCache.keys().next().value;
    if (oldest === undefined) break;
    const oldChapter = processedChapterCache.get(oldest);
    if (oldChapter) processedChapterCacheBytes -= estimateProcessedChapterBytes(oldChapter);
    processedChapterCache.delete(oldest);
  }

  processedChapterCache.set(key, chapter);
  processedChapterCacheBytes += size;
}

export function clearProcessedChapterCache(bookId?: number): void {
  if (bookId !== undefined && bookId !== cachedBookId) return;
  generation++;
  cachedBookId = undefined;
  inFlightProcessedChapters.clear();
  processedChapterCache.clear();
  processedChapterCacheBytes = 0;
}

async function loadBaseChapter(bookId: number, index: number): Promise<Chapter> {
  if (cachedBookId !== undefined && cachedBookId !== bookId) clearProcessedChapterCache();
  cachedBookId = bookId;
  const epoch = generation;
  const base = getCachedChapter(bookId, index);
  if (base) return base;
  const key = `${bookId}:${index}`;
  const pending = inFlightProcessedChapters.get(key);
  if (pending) return pending;

  const request = (async () => {
    const chapter = await api.getBookChapter(bookId, index);
    const processed = await processEpubHtml(bookId, chapter.content);
    const processedChapter: Chapter = { ...chapter, content: processed };
    // Never cache empty chapters — the caller throws on them, so a cached empty
    // string would only poison the LRU slot.
    if (epoch === generation && chapter.content?.trim() && processed.trim()) {
      setCachedChapter(bookId, index, processedChapter);
    }
    return processedChapter;
  })();
  inFlightProcessedChapters.set(key, request);
  try {
    return await request;
  } finally {
    if (inFlightProcessedChapters.get(key) === request) {
      inFlightProcessedChapters.delete(key);
    }
  }
}

export async function loadProcessedChapter(bookId: number, index: number, term?: string | null): Promise<Chapter> {
  const base = await loadBaseChapter(bookId, index);
  return term?.trim() ? { ...base, content: applySearchHighlight(base.content, term) } : base;
}
