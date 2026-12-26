import { registerMemoryCache } from '@/lib/lowMemory';
import { isAndroid } from '@/lib/tauri';
import { lruGet, lruSet } from '@/lib/lruCache';
import { logger } from '@/lib/logger';
import { useCallback } from 'react';
import { useMangaContentStore, useMangaSettingsStore, type ReadingMode } from '@/store/mangaReaderStore';

/**
 * Image preloader with LRU path cache.
 * Manages background preloading and memory-bounded caching.
 */

/** Derive the maxDimension used for IPC from the store's imageQuality setting (0 = native fast passthrough). */
export function getEffectiveMaxDimension(mode?: ReadingMode): number {
    const { imageQuality, readingMode } = useMangaSettingsStore.getState();
    // When quality is high/default (>= 0.95), pass 0 to stream raw archive bytes directly in <1ms without CPU re-encoding
    if (imageQuality >= 0.95) {
        return 0;
    }
    const effectiveMode = mode ?? readingMode;
    // Scroll modes use lower res since images are scaled to viewport width anyway
    const baseMax = (effectiveMode === 'strip' || effectiveMode === 'webtoon' || effectiveMode === 'manhwa') ? 1200 : 1600;
    return Math.round(baseMax * imageQuality);
}

// Local images are file paths. The native disk cache owns the bytes.
const paths = new Map<string, string>();
const pendingRequests = new Map<string, Promise<string>>();
let generation = 0;
let queued: Array<() => Promise<string>> = [];
let active = 0;

export const imageCache = {
    clear() {
        generation++;
        paths.clear();
        queued = [];
    },
};
registerMemoryCache('manga-paths', imageCache.clear);

export function forgetMangaPath(bookId: number, index: number, dimension: number) {
    paths.delete(`${bookId}:${index}:${dimension}`);
}

export async function getMangaPageUrl(
    bookId: number,
    pageIndex: number,
    maxDimension?: number
): Promise<string> {
    const dim = maxDimension ?? getEffectiveMaxDimension();
    const key = `${bookId}:${pageIndex}:${dim}`;
    const cached = lruGet(paths, key);
    if (cached) return cached;
    const pending = pendingRequests.get(key);
    if (pending) return pending;
    const epoch = generation;
    const request = import('@tauri-apps/api/core').then(async ({ invoke, convertFileSrc }) => {
        const file = await invoke<string>('get_manga_page_path', { bookId, pageIndex, maxDimension: dim });
        const url = convertFileSrc(file);
        if (epoch === generation) lruSet(paths, key, url, 80);
        return url;
    });
    pendingRequests.set(key, request);
    try {
        return await request;
    } catch (error) {
        logger.error(`[MangaPreloader] Failed to load page ${pageIndex}:`, error);
        throw error;
    } finally {
        pendingRequests.delete(key);
    }
}

// Replace stale scroll windows instead of spawning another worker pool per page.
// Visible pages can still bypass this background queue.
function pump() {
    if (document.hidden) { queued = []; return; }
    while (active < (isAndroid ? 1 : 2) && queued.length) {
        const load = queued.shift()!;
        active++;
        void load().catch(() => {}).finally(() => { active--; pump(); });
    }
}

export function preloadPages(bookId: number, pageIndices: number[], maxDimension?: number): void {
    const dim = maxDimension ?? getEffectiveMaxDimension();
    queued = [...new Set(pageIndices)].filter(index => {
        const key = `${bookId}:${index}:${dim}`;
        return !paths.has(key) && !pendingRequests.has(key);
    }).map(index => () => getMangaPageUrl(bookId, index, dim));
    pump();
}

/**
 * Hook: Preload adjacent pages based on current page and reading mode
 */
export function useMangaPreloader() {
    const bookId = useMangaContentStore(s => s.bookId);
    const totalPages = useMangaContentStore(s => s.totalPages);
    const readingMode = useMangaSettingsStore(s => s.readingMode);
    const preloadIntensity = useMangaSettingsStore(s => s.preloadIntensity);

    const preloadAround = useCallback((page: number) => {
        if (!bookId || totalPages === 0) return;

        const pagesToPreload: number[] = [];

        if (readingMode === 'single' || readingMode === 'comic') {
            const behind = preloadIntensity === 'light' ? 1 : preloadIntensity === 'aggressive' ? 2 : 1;
            const ahead = preloadIntensity === 'light' ? 2 : preloadIntensity === 'aggressive' ? 5 : 3;
            for (let i = -behind; i <= ahead; i++) {
                const target = page + i;
                if (target >= 0 && target < totalPages && target !== page) {
                    pagesToPreload.push(target);
                }
            }
        }
        // Strip, webtoon, and manhwa: handled by virtualizer overscan + view-level preloading

        if (pagesToPreload.length > 0) {
            preloadPages(bookId, pagesToPreload);
        }
    }, [bookId, totalPages, readingMode, preloadIntensity]);

    return { preloadAround, getMangaPageUrl, clearCache: () => imageCache.clear() };
}
