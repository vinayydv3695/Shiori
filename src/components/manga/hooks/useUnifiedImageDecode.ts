import { registerMemoryCache } from '@/lib/lowMemory';
import { useState, useEffect, useCallback } from 'react';
import { forgetMangaPath, getMangaPageUrl } from './useMangaPreloader';
import { useMangaContentStore } from '@/store/mangaReaderStore';
import { api, isAndroid } from '@/lib/tauri';
import { logger } from '@/lib/logger';

const PROXIED_ONLINE_IMAGE_SOURCES = new Set([
    'toongod',
    'weebrook',
    'manhwahub',
    'mangafire',
    'toonily',
    'toontop',
    'manhwaread',
    'mangadex',
]);

// Cache encoded blobs, never a mounted page's object URL. Eviction and
// memory-pressure cleanup must not break images that are still decoding.
const blobs = new Map<string, Blob>();
const pending = new Map<string, Promise<Blob>>();
const byteLimit = (isAndroid ? 16 : 40) * 1024 * 1024;
let bytesHeld = 0;
let preloadWindow = 0;

function removeBlob(key: string) {
    bytesHeld -= blobs.get(key)?.size ?? 0;
    blobs.delete(key);
}

async function getBlob(source: string, chapter: string, url: string): Promise<Blob> {
    const key = `${source}:${chapter}:${url}`;
    const hit = blobs.get(key);
    if (hit) {
        blobs.delete(key);
        blobs.set(key, hit);
        return hit;
    }
    const active = pending.get(key);
    if (active) return active;
    const request = api.proxyMangaImage(source, url).then(bytes => {
        const blob = new Blob([bytes], { type: 'image/jpeg' });
        if (pending.get(key) === request && blob.size <= byteLimit) {
            while (blobs.size >= 40 || bytesHeld + blob.size > byteLimit) {
                removeBlob(blobs.keys().next().value!);
            }
            blobs.set(key, blob);
            bytesHeld += blob.size;
        }
        return blob;
    });
    pending.set(key, request);
    try {
        return await request;
    } finally {
        if (pending.get(key) === request) pending.delete(key);
    }
}

registerMemoryCache('manga-images', clearOnlineImageCache);

export function useUnifiedImageDecode(
    pageIndex: number, 
    maxDimension: number = 1600,
    overrideUrl?: string,
    overrideChapterId?: string,
    overrideSourceId?: string
) {
    const sourceType = useMangaContentStore(s => s.sourceType);
    const bookId = useMangaContentStore(s => s.bookId);
    const activeSourceId = useMangaContentStore(s => overrideSourceId || s.onlineSource?.sourceId);
    const activeChapterId = useMangaContentStore(s => overrideChapterId || s.onlineSource?.chapterId);
    const pageUrl = useMangaContentStore(s => overrideUrl || s.onlineSource?.pageUrls[pageIndex]);
    
    const [url, setUrl] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const [retryCount, setRetryCount] = useState(0);
    useEffect(() => {
        let cancelled = false;
        let objectUrl: string | undefined;
        setUrl(null);
        setLoading(true);
        setError(null);

        const loadImage = async () => {
            // retryCount is used to trigger re-fetches but doesn't affect the logic
            void retryCount;
            try {
                if (sourceType === 'local' && bookId !== null) {
                    // Local source: use existing IPC mechanism
                    const imageUrl = await getMangaPageUrl(bookId, pageIndex, maxDimension);
                    if (cancelled) return;
                    setUrl(imageUrl);
                    setLoading(false);
                } else if (sourceType === 'online' && activeSourceId && activeChapterId) {
                    // Online source
                    if (!pageUrl) {
                        throw new Error(`No URL for page ${pageIndex + 1}`);
                    }

                    const needsProxy = PROXIED_ONLINE_IMAGE_SOURCES.has(activeSourceId);
                    
                    if (needsProxy) {
                        const blob = await getBlob(activeSourceId, activeChapterId, pageUrl);
                        if (cancelled) return;
                        objectUrl = URL.createObjectURL(blob);
                        setUrl(objectUrl);
                        setLoading(false);
                    } else {
                        // Direct image URL
                        if (cancelled) return;
                        setUrl(pageUrl);
                        setLoading(false);
                    }
                } else {
                    // No valid source
                    setUrl(null);
                    setLoading(false);
                }
            } catch (err) {
                if (cancelled) return;
                logger.error(`[useUnifiedImageDecode] Failed to load page ${pageIndex}:`, err);
                setError(err instanceof Error ? err.message : String(err));
                setLoading(false);
            }
        };

        loadImage();

        return () => {
            cancelled = true;
            if (objectUrl) URL.revokeObjectURL(objectUrl);
        };
    }, [sourceType, bookId, pageIndex, maxDimension, retryCount, pageUrl, activeChapterId, activeSourceId]);

    const retry = useCallback(() => {

        if (sourceType === 'local' && bookId != null) forgetMangaPath(bookId, pageIndex, maxDimension);
        if (sourceType === 'online' && activeSourceId && activeChapterId && pageUrl) {
            const cacheKey = `${activeSourceId}:${activeChapterId}:${pageUrl}`;
            removeBlob(cacheKey);
            pending.delete(cacheKey);
        }
        setRetryCount(c => c + 1);
    }, [sourceType, bookId, maxDimension, pageIndex, activeSourceId, activeChapterId, pageUrl]);

    return { url, loading, error, retry };
}

export function clearOnlineImageCache(): void {
    preloadWindow++;
    pending.clear();
    blobs.clear();
    bytesHeld = 0;
}

export async function preloadOnlinePages(
    sourceId: string,
    chapterId: string,
    pageUrls: string[],
    centerPage: number,
    radius: number = 3
): Promise<void> {
    const windowId = ++preloadWindow;
    if (!PROXIED_ONLINE_IMAGE_SOURCES.has(sourceId)) return;
    const ahead = Math.min(radius, isAndroid ? 4 : 8);
    for (let offset = 1; offset <= ahead; offset++) {
        for (const index of [centerPage + offset, centerPage - offset]) {
            if (windowId !== preloadWindow || document.hidden) return;
            const url = pageUrls[index];
            if (!url) continue;
            try {
                await getBlob(sourceId, chapterId, url);
            } catch {
                // A visible page retries through the normal error UI.
            }
        }
    }
}
